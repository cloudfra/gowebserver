// Copyright 2022 Cloudfra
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
	"os"
	"path"
	"path/filepath"
	"strings"
)

// trashURI returns the ufs URI that opens localPath, a local directory,
// in trash mode: file:///ABS?ufs.localfs.trash=true (Windows:
// file:///C:/...), with ufs.localfs.trashUnavailable=error spelled out so
// an item the trash can't take (on Windows: too big for the Recycle Bin,
// or the bin turned off) is refused, never deleted for good, whatever
// ufs's default. The path is not percent-escaped, as ufs takes what
// follows "file://" as the path. ok is false for anything that isn't a
// local directory (archive file, git, http, null://, missing) and for a
// path with '#' or '?', which a URI can't carry unescaped.
func trashURI(localPath string) (uri string, ok bool) {
	if isSupportedGit(localPath) || isSupportedHTTP(localPath) {
		return "", false
	}
	abs, err := filepath.Abs(localPath)
	if err != nil || strings.ContainsAny(abs, "#?") {
		return "", false
	}
	if fi, err := os.Stat(abs); err != nil || !fi.IsDir() {
		return "", false
	}
	p := filepath.ToSlash(abs)
	if !strings.HasPrefix(p, "/") {
		p = "/" + p // a Windows drive: /C:/...
	}
	return "file://" + p + "?ufs.localfs.trash=true&ufs.localfs.trashUnavailable=error", true
}

// mountReason is why a serve entry can't be written: "" (writable),
// "archive" (the source is an archive file, or not a local directory),
// "git", "proxy", "unsupported" (a local directory that can't be opened
// in trash mode: its path has '#' or '?').
func mountReason(localPath string) string {
	switch {
	case isSupportedGit(localPath):
		return "git"
	case isSupportedHTTP(localPath):
		return "proxy"
	}
	if _, ok := trashURI(localPath); ok {
		return ""
	}
	if abs, err := filepath.Abs(localPath); err == nil {
		if fi, err := os.Stat(abs); err == nil && fi.IsDir() {
			return "unsupported"
		}
	}
	return "archive"
}

// writeSetup is what newHandlerFromFS needs for writes; nil when
// write.enabled is off.
type writeSetup struct {
	cfg Write
	// mounts maps a mount point ("" for the root, else the httpPath
	// trimmed of slashes, as the keys given to ufs.CreateURI) to its
	// read-only reason, "" when writable. A handler registered for one
	// mount alone (behind StripPrefix) sees paths relative to it, so its
	// setup has the single key "".
	mounts map[string]string
	// locals maps the same keys to each mount's local directory, the
	// paths uploads stage and commit on. Only the setups of a server's
	// own filesystems have it; a setup built without serve paths (a
	// test's) has none, and uploads refuse.
	locals map[string]string
	// queue holds deletes for their undo window. One queue is shared by
	// every setup writeSetups returns; an item's scope is its setup.
	queue *writeQueue
	// uploads holds dropped files for their delay. Setups made by
	// writeSetups share one store when write.upload.enabled is on; a
	// setup built by hand has none, and its uploads are refused.
	uploads *uploadStore
}

// deleting reports whether a delete of name, a clean path relative to
// the mount, is queued: the entry still stands, and its move to the
// trash comes. ffmpeg-backed answers hold off on such an entry, as its
// move can't complete while ffmpeg has it open. An entry inside a
// queued folder is held too: moving the folder is one move of its whole
// tree.
func (ws *writeSetup) deleting(name string) bool {
	if ws == nil || ws.queue == nil {
		return false
	}
	for {
		dir, base := path.Split(name)
		if base == "" {
			return false
		}
		if ws.queue.deleting(ws, strings.TrimSuffix(dir, "/"), base) {
			return true
		}
		name = strings.TrimSuffix(dir, "/")
	}
}

// writeSetups returns the setup for the handler that serves everything
// (root and mounts together) and, for each serve path's httpPath, the one
// for a handler of that mount alone. Both are nil when write is off.
func writeSetups(w Write, serve []servePath) (all *writeSetup, each map[string]*writeSetup) {
	if !w.Enabled {
		return nil, nil
	}
	queue := newWriteQueue(realClock{})
	all = &writeSetup{cfg: w, mounts: map[string]string{}, locals: map[string]string{}, queue: queue}
	each = map[string]*writeSetup{}
	roots := make([]string, 0, len(serve))
	for _, sp := range serve {
		reason := mountReason(sp.localPath)
		key := strings.Trim(sp.httpPath, "/")
		all.mounts[key] = reason
		all.locals[key] = sp.localPath
		roots = append(roots, sp.localPath)
		each[sp.httpPath] = &writeSetup{cfg: w, mounts: map[string]string{"": reason}, locals: map[string]string{"": sp.localPath}, queue: queue}
	}
	if w.UploadOn() {
		// One store for every setup: uploads pass through the spool on
		// the served folders' devices, which one server clears once.
		uploads := newUploadStore(roots)
		all.uploads = uploads
		for _, ws := range each {
			ws.uploads = uploads
		}
	}
	return all, each
}
