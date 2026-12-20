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
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// Dropped uploads land in TOP/.gowebserver/staging/ID/NAME first, TOP
// the highest directory of the mount on the target folder's device, so
// joining the folder is always a rename on one device. The spool only
// spans the request: the file joins its folder as soon as its bytes
// have arrived, and the staging area is gone by the time the answer is
// written. A server that died mid-upload leaves its half-files in the
// spool; the next start clears it.
const (
	uploadHiddenDir  = ".gowebserver"
	uploadStagingDir = "staging"
	// uploadFinalPerm is the mode a committed file gets, the one ufs's
	// localfs gives files it writes.
	uploadFinalPerm = 0o0644
)

// uploadStore is the spool a server's uploads pass through. Its only
// standing duty is to clear what a previous run left behind.
type uploadStore struct {
	// roots are the mounts' local directories, whose spools a start clears.
	roots []string
}

// newUploadStore makes the spool of the mounts at roots and clears what
// an earlier run left in them.
func newUploadStore(roots []string) *uploadStore {
	s := &uploadStore{roots: roots}
	s.purge()
	return s
}

// purge empties the spools: anything still there was never joined to a
// folder, and only this server's own files live under its staging dirs.
func (s *uploadStore) purge() {
	for _, localRoot := range s.roots {
		dir := filepath.Join(localRoot, uploadHiddenDir, uploadStagingDir)
		if err := os.RemoveAll(dir); err != nil {
			slog.Warn("Clearing the upload spool", "error", errCategory(err))
		}
	}
}

// stage stores one uploaded file in the spool of dir (a folder as the
// handler ws serves it) and joins it to the folder at once, with a
// counter after the name if it is taken. It answers the name the file
// got and its size, and too-big or io when it got nowhere; unsupported
// when dir is not a local folder it may write.
func (s *uploadStore) stage(ws *writeSetup, dir, name string, src io.Reader) (final string, size int64, code string, err error) {
	key, ok := mountOf(ws, dir)
	if !ok {
		return "", 0, "unsupported", nil
	}
	localRoot := ws.locals[key]
	target := filepath.Join(localRoot, filepath.FromSlash(strings.TrimPrefix(strings.TrimPrefix(dir, key), "/")))
	root := stagingRoot(localRoot, target)
	stagedDir := filepath.Join(root, newPendingID())
	if err := os.MkdirAll(stagedDir, 0o0750); err != nil {
		return "", 0, "io", err
	}
	defer func() {
		if rerr := os.RemoveAll(stagedDir); rerr != nil {
			slog.Warn("Removing a staged upload", "error", errCategory(rerr))
		}
	}()
	staged := filepath.Join(stagedDir, name)
	if size, err = writeStagedFile(staged, src, ws.cfg.Upload.MaxBytes); err != nil {
		if errors.Is(err, errUploadTooBig) {
			return "", size, "too-big", nil
		}
		return "", size, "io", err
	}
	final, code, err = placeStaged(staged, target, name)
	return final, size, code, err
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

// placeStaged joins the staged file to the folder target under its
// name, the next counter up when the name is taken, without replacing
// what may appear between the look and the move.
func placeStaged(staged, target, name string) (final, code string, err error) {
	ext := filepath.Ext(name)
	stem := strings.TrimSuffix(name, ext)
	for n := 0; ; n++ {
		final := name
		if n > 0 {
			final = stem + "_" + strconv.Itoa(n) + ext
		}
		to := filepath.Join(target, final)
		if _, err := os.Lstat(to); err == nil {
			continue // taken: the next counter
		} else if !os.IsNotExist(err) {
			return "", "io", err
		}
		if err := moveStagedFile(staged, to); err != nil {
			if errors.Is(err, os.ErrExist) {
				continue // it appeared after the look: the next counter
			}
			return "", "io", err
		}
		return final, "", nil
	}
}

// stagingRoot is the spool root for the local folder target of the
// mount whose served root is localRoot: under the highest directory of
// localRoot's path that is on target's device, never above the mount
// root. A mount root that sits on a device its parent doesn't (a
// partition mounted in) comes to a copy instead of a rename: the one
// case the spool can't stay on one device, and the spool is never
// served or scanned above a mount root.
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
