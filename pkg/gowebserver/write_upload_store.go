// Copyright 2026 Cloudfra
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//	http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

package gowebserver

import (
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// The staging area of dropped uploads: TOP/.gowebserver/staging/ID/NAME
// with the manifest ID.json beside it, TOP the highest directory of the
// mount on the target folder's device, so that committing is always a
// rename on one device.
const (
	uploadHiddenDir   = ".gowebserver"
	uploadStagingDir  = "staging"
	uploadManifestExt = ".json"
	// uploadFinalPerm is the mode a committed file gets, the one ufs's
	// localfs gives files it writes.
	uploadFinalPerm = 0o0644
)

// uploadManifest is the ID.json of a staged upload: enough to commit it
// after a restart.
type uploadManifest struct {
	// Target is the folder the upload is destined for, a local path.
	Target string `json:"target"`
	// Root is the staging root holding the item and its manifest: the
	// target itself or one of its parents, so a restart finds them.
	Root string `json:"root"`
	// Dir is the target as the handler that made the upload knows it,
	// and Name the staged file's name.
	Dir  string `json:"dir"`
	Name string `json:"name"`
	// Size is the staged file's, a guard against a half-written one.
	Size int64 `json:"size"`
	// CommitAt is when the upload joins the folder, unless it is
	// canceled first.
	CommitAt time.Time `json:"commitAt"`
}

// uploadItem is one staged upload as the running server holds it.
type uploadItem struct {
	id     string
	dir    string // the target folder as the handler knows it
	name   string
	target string // the target folder's local path
	staged string // the staged file's local path
	root   string // the staging root holding the item and its manifest
	due    time.Time

	// running is set when the commit has been claimed; until it
	// finishes the item is still pending to the page.
	running bool
	state   string
	final   string
	failed  string // the error code, failed only
	timer   writeTimer
	done    chan struct{}
}

// uploadStore holds the staged uploads of a server: their timers, their
// states for undo and GET FOLDER/?write&ids=, and the manifests that let
// a restart finish what was waiting. Unlike the delete queue nothing
// about it is only in memory: the files themselves wait on disk, and
// stopping the server leaves them for the next start. One store serves a
// server's mounts, so that a staged file is only ever managed once; its
// scope is the folder's mount.
type uploadStore struct {
	// roots are the mounts' local directories, whose staging areas a
	// restart finds the uploads in.
	roots []string
	clock writeClock

	mu    sync.Mutex
	items map[string]*uploadItem
}

// newUploadStore makes the store of the mounts at roots and picks up
// their staging areas' uploads: past their time they join at once.
func newUploadStore(roots []string, clock writeClock) *uploadStore {
	s := &uploadStore{roots: roots, clock: clock, items: map[string]*uploadItem{}}
	s.scan()
	return s
}

// stage stores one uploaded file in the staging area of dir (a folder as
// the handler ws serves it) and returns its id, the size staged and, in
// ms, how long it waits before joining the folder. A file larger than
// write.upload.maxbytes leaves nothing behind and says too-big.
func (s *uploadStore) stage(ws *writeSetup, dir, name string, src io.Reader) (id string, size, remaining int64, code string, err error) {
	key, ok := mountOf(ws, dir)
	if !ok {
		return "", 0, 0, "unsupported", nil
	}
	localRoot := ws.locals[key]
	target := filepath.Join(localRoot, filepath.FromSlash(strings.TrimPrefix(strings.TrimPrefix(dir, key), "/")))
	root := stagingRoot(localRoot, target)
	id = newPendingID()
	stagedDir := filepath.Join(root, id)
	if err := os.MkdirAll(stagedDir, 0o0750); err != nil {
		return "", 0, 0, "io", err
	}
	staged := filepath.Join(stagedDir, name)
	size, err = writeStagedFile(staged, src, ws.cfg.Upload.MaxBytes)
	if err != nil {
		if rerr := os.RemoveAll(stagedDir); rerr != nil {
			slog.Warn("Removing a staged upload", "upload", id, "error", errCategory(rerr))
		}
		if errors.Is(err, errUploadTooBig) {
			return "", 0, 0, "too-big", nil
		}
		return "", 0, 0, "io", err
	}

	it := &uploadItem{
		id:     id,
		dir:    dir,
		name:   name,
		target: target,
		staged: staged,
		root:   root,
		due:    s.clock.Now().Add(ws.cfg.Upload.Delay),
		state:  pendingStatePending,
		done:   make(chan struct{}),
	}
	if err := s.writeManifest(it, size); err != nil {
		s.dropStaged(it)
		return "", size, 0, "io", err
	}

	s.mu.Lock()
	s.items[id] = it
	if ws.cfg.Upload.Delay <= 0 {
		s.mu.Unlock()
		s.runCommit(it)
		if code := s.status(id, ws).Error; code != "" {
			return id, size, 0, code, nil
		}
		return id, size, 0, "", nil
	}
	it.timer = s.clock.AfterFunc(ws.cfg.Upload.Delay, func() { s.fire(id) })
	left := it.due.Sub(s.clock.Now()).Milliseconds()
	s.mu.Unlock()
	return id, size, left, "", nil
}

// errUploadTooBig is writeStagedFile's sign that the file went over
// write.upload.maxbytes.
var errUploadTooBig = errors.New("upload over maxbytes")

// writeStagedFile copies src to the staging file staged, at most
// maxBytes (0 is no limit), and returns its size.
func writeStagedFile(staged string, src io.Reader, maxBytes int64) (int64, error) {
	f, err := os.OpenFile(staged, os.O_WRONLY|os.O_CREATE|os.O_EXCL, uploadFinalPerm) // #nosec G302 G304 -- the path is this function's staging area, the name uploadName's
	if err != nil {
		return 0, err
	}
	var size int64
	if maxBytes > 0 {
		size, err = io.Copy(f, io.LimitReader(src, maxBytes+1))
		if size > maxBytes {
			// The file goes no further; its staging directory is
			// removed with it.
			return size, errors.Join(errUploadTooBig, f.Close())
		}
	} else {
		size, err = io.Copy(f, src)
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	return size, err
}

// stagingRoot is the staging root for the local folder target of the
// mount whose served root is localRoot: under the highest directory of
// localRoot's path that is on target's device, never above the mount
// root. A mount root that sits on a device its parent doesn't (a
// partition mounted in) comes to a copy instead of a rename: the one
// case staging can't stay on one device, and staging is never served
// or scanned above a mount root.
func stagingRoot(localRoot, target string) string {
	top := target
	for top != localRoot && within(top, localRoot) {
		next := filepath.Dir(top)
		if next == top || !sameDevice(next, target) {
			break
		}
		top = next
	}
	return filepath.Join(top, uploadHiddenDir, uploadStagingDir)
}

// within reports whether dir is inside root, both clean absolute paths.
func within(dir, root string) bool {
	return strings.HasPrefix(dir, root+string(filepath.Separator))
}

// writeManifest puts ID.json beside the staging directory.
func (s *uploadStore) writeManifest(it *uploadItem, size int64) error {
	b, err := json.Marshal(uploadManifest{
		Target: it.target, Root: it.root, Dir: it.dir, Name: it.name,
		Size: size, CommitAt: it.due,
	})
	if err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(it.root, it.id+uploadManifestExt), b, 0o0600); err != nil {
		return err
	}
	return nil
}

// scan picks up the uploads left in the mounts' staging areas: past
// their time they commit now, later ones get a timer again. A manifest
// whose target folder is gone is left where it is and logged.
func (s *uploadStore) scan() {
	for _, localRoot := range s.roots {
		s.scanRoot(filepath.Join(localRoot, uploadHiddenDir, uploadStagingDir))
	}
}

func (s *uploadStore) scanRoot(root string) {
	entries, err := os.ReadDir(root)
	if err != nil {
		return
	}
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		id := e.Name()
		b, err := os.ReadFile(filepath.Join(root, id+uploadManifestExt)) // #nosec G304 -- a name read from this store's staging area
		if err != nil {
			continue
		}
		var m uploadManifest
		if err := json.Unmarshal(b, &m); err != nil || m.Name == "" || m.Target == "" {
			continue
		}
		staged := filepath.Join(root, id, m.Name)
		if fi, err := os.Stat(staged); err != nil || fi.Size() != m.Size {
			continue
		}
		if fi, err := os.Stat(m.Target); err != nil || !fi.IsDir() {
			slog.Info("A staged upload has no folder to join; it is left where it is", "upload", id)
			continue
		}
		it := &uploadItem{
			id:     id,
			dir:    m.Dir,
			name:   m.Name,
			target: m.Target,
			staged: staged,
			root:   root,
			due:    m.CommitAt,
			state:  pendingStatePending,
			done:   make(chan struct{}),
		}
		s.mu.Lock()
		if _, seen := s.items[id]; !seen {
			s.items[id] = it
			if left := m.CommitAt.Sub(s.clock.Now()); left > 0 {
				it.timer = s.clock.AfterFunc(left, func() { s.fire(id) })
			} else {
				s.mu.Unlock()
				s.runCommit(it)
				continue
			}
		}
		s.mu.Unlock()
	}
}

// fire is an item's timer: it commits the upload unless it was canceled
// or its commit is already running.
func (s *uploadStore) fire(id string) {
	s.mu.Lock()
	it := s.items[id]
	if it == nil || it.running || it.state != pendingStatePending {
		s.mu.Unlock()
		return
	}
	it.running = true
	s.mu.Unlock()
	s.run(it)
}

// runCommit claims an item and commits it: moveInto, outside the lock,
// and recording what it came to.
func (s *uploadStore) runCommit(it *uploadItem) {
	s.mu.Lock()
	if it.running {
		s.mu.Unlock()
		return
	}
	it.running = true
	s.mu.Unlock()
	s.run(it)
}

// run moves a claimed item into its folder and records the outcome. A
// commit that panics has failed (io): the item still finishes, so that
// undo never waits on it for ever.
func (s *uploadStore) run(it *uploadItem) {
	final, code, err := "", "", error(nil)
	defer func() {
		if v := recover(); v != nil {
			slog.Error("An upload commit panicked", "upload", it.id, "panic", panicCategory(v))
			code, err, final = "io", nil, ""
		}
		s.mu.Lock()
		if code == "" {
			it.state = pendingStateCommitted
			it.final = final
		} else {
			it.state = pendingStateFailed
			it.failed = code
			slog.Warn("A staged upload could not join its folder", "upload", it.id, "error", errCategory(err))
		}
		close(it.done)
		s.forgetLater(it)
		s.mu.Unlock()
	}()
	final, code, err = s.moveInto(it)
}

// moveInto renames the staged file into its folder, with a counter
// after the name if it is taken, and cleans the staging away.
func (s *uploadStore) moveInto(it *uploadItem) (string, string, error) {
	ext := filepath.Ext(it.name)
	stem := strings.TrimSuffix(it.name, ext)
	for n := 0; ; n++ {
		final := it.name
		if n > 0 {
			final = stem + "_" + strconv.Itoa(n) + ext
		}
		to := filepath.Join(it.target, final)
		if _, err := os.Lstat(to); err == nil {
			continue // taken: the next counter
		} else if !os.IsNotExist(err) {
			return "", "io", err
		}
		if err := moveStagedFile(it.staged, to); err != nil {
			if errors.Is(err, os.ErrExist) {
				continue // it appeared after the look: the next counter
			}
			return "", "io", err
		}
		s.dropStaged(it)
		return final, "", nil
	}
}

// dropStaged removes a staged upload's directory and manifest: the one
// place the server deletes, and only its own staging.
func (s *uploadStore) dropStaged(it *uploadItem) {
	if err := os.RemoveAll(filepath.Dir(it.staged)); err != nil {
		slog.Warn("Removing a staged upload", "upload", it.id, "error", errCategory(err))
	}
	if err := os.Remove(filepath.Join(it.root, it.id+uploadManifestExt)); err != nil && !os.IsNotExist(err) {
		slog.Warn("Removing an upload manifest", "upload", it.id, "error", errCategory(err))
	}
}

// forgetLater drops a finished item writeQueueKeep after it finished, as
// the delete queue does, so an id asked about after that is unknown.
func (s *uploadStore) forgetLater(it *uploadItem) {
	s.clock.AfterFunc(writeQueueKeep, func() {
		s.mu.Lock()
		if cur, ok := s.items[it.id]; ok && cur == it && cur.state != pendingStatePending {
			delete(s.items, it.id)
		}
		s.mu.Unlock()
	})
}

// inScope reports whether the upload's folder is one of ws's mounts. An
// item a restart found is scoped by its target's path, as one staged in
// this run is.
func (it *uploadItem) inScope(ws *writeSetup) bool {
	for _, local := range ws.locals {
		if it.target == local || within(it.target, local) {
			return true
		}
	}
	return false
}

// undo cancels a staged upload before its commit, removing the staging
// files. An upload whose commit is running answers that commit's
// outcome once it's done, or pending (with no time left) when it isn't
// within the deadline; a committed one its outcome, as the queue's undo
// does: the page offers to trash the file instead.
func (s *uploadStore) undo(id string, ws *writeSetup, deadline time.Time) pendingStatus {
	s.mu.Lock()
	it, ok := s.items[id]
	if !ok || !it.inScope(ws) {
		s.mu.Unlock()
		return pendingStatus{ID: id, State: pendingStateUnknown}
	}
	if it.state == pendingStatePending && !it.running {
		it.timer.Stop()
		it.state = pendingStateCanceled
		close(it.done)
		s.forgetLater(it)
		s.mu.Unlock()
		s.dropStaged(it)
		return pendingStatus{ID: id, Name: it.name, State: pendingStateCanceled}
	}
	if it.state != pendingStatePending {
		st := s.statusLocked(it)
		s.mu.Unlock()
		return st
	}
	st := s.statusLocked(it)
	s.mu.Unlock()
	wait := time.NewTimer(time.Until(deadline))
	defer wait.Stop()
	select {
	case <-it.done:
		return s.status(id, ws)
	case <-wait.C:
		// The commit hangs: the page keeps asking.
		return st
	}
}

// status is an upload's state as the page is told it.
func (s *uploadStore) status(id string, ws *writeSetup) pendingStatus {
	s.mu.Lock()
	defer s.mu.Unlock()
	it, ok := s.items[id]
	if !ok || !it.inScope(ws) {
		return pendingStatus{ID: id, State: pendingStateUnknown}
	}
	return s.statusLocked(it)
}

func (s *uploadStore) statusLocked(it *uploadItem) pendingStatus {
	if it == nil {
		return pendingStatus{ID: "", State: pendingStateUnknown}
	}
	st := pendingStatus{ID: it.id, Name: it.name, State: it.state}
	switch it.state {
	case pendingStatePending:
		// A running commit can no longer be canceled.
		if left := it.due.Sub(s.clock.Now()); left > 0 && !it.running {
			st.Remaining = left.Milliseconds()
		}
	case pendingStateFailed:
		st.Error = it.failed
		st.Message = writeMessages[it.failed]
	case pendingStateCommitted:
		st.Name = it.final
	}
	return st
}

// Pending is the uploads of ws's folder at dir that are still waiting, by
// the time each joins; never nil. A page drawn over such a folder shows
// their cards again, so that a refresh doesn't take away the way to call
// one off.
func (s *uploadStore) Pending(ws *writeSetup, dir string) []pendingStatus {
	s.mu.Lock()
	defer s.mu.Unlock()
	var items []*uploadItem
	for _, it := range s.items {
		if it.dir == dir && it.state == pendingStatePending && it.inScope(ws) {
			items = append(items, it)
		}
	}
	sort.Slice(items, func(i, j int) bool {
		if !items[i].due.Equal(items[j].due) {
			return items[i].due.Before(items[j].due)
		}
		return items[i].name < items[j].name
	})
	out := make([]pendingStatus, 0, len(items))
	for _, it := range items {
		out = append(out, s.statusLocked(it))
	}
	return out
}

// entry is a committed upload's file as the page's lists take an item:
// the file list's form, or, for a photo or a video, the media array's.
// Both are nil when it isn't committed or can't be looked at; the
// handler makes them with its own filesystem, the store only knows local
// paths.
func (s *uploadStore) entry(h *writeHandler, id string) (list, media json.RawMessage) {
	s.mu.Lock()
	it := s.items[id]
	committed := it != nil && it.state == pendingStateCommitted
	dir, final := "", ""
	if committed {
		dir, final = it.dir, it.final
	}
	s.mu.Unlock()
	if !committed {
		return nil, nil
	}
	d := h.pageEntry(dir, final)
	if d == nil {
		return nil, nil
	}
	if m := d.MediaJS(); m != "" {
		return nil, json.RawMessage(m)
	}
	return json.RawMessage(d.ListJS(false)), nil
}
