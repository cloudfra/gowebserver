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
	"path/filepath"
	"runtime"
	"strings"
)

// trashGOOS is the operating system trashURI is for; a test may set it.
var trashGOOS = runtime.GOOS

// trashURI returns the ufs URI that opens localPath, a local directory,
// in trash mode: file:///ABS?ufs.localfs.trash=true. The path is not
// percent-escaped, as ufs takes what follows "file://" as the path. ok
// is false for anything that isn't a local directory (archive file, git,
// http, null://, missing), for a path with '#' or '?', which a URI can't
// carry unescaped, and on Windows, where the Recycle Bin deletes for
// good what it can't take (too big for it, or the bin turned off).
func trashURI(localPath string) (uri string, ok bool) {
	if trashGOOS == "windows" || isSupportedGit(localPath) || isSupportedHTTP(localPath) {
		return "", false
	}
	abs, err := filepath.Abs(localPath)
	if err != nil || strings.ContainsAny(abs, "#?") {
		return "", false
	}
	if fi, err := os.Stat(abs); err != nil || !fi.IsDir() {
		return "", false
	}
	return "file://" + filepath.ToSlash(abs) + "?ufs.localfs.trash=true", true
}

// mountReason is why a serve entry can't be written: "" (writable),
// "archive" (the source is an archive file, or not a local directory),
// "git", "proxy", "unsupported" (a local directory that can't be opened
// in trash mode: its path has '#' or '?', or the server runs on Windows).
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
}

// writeSetups returns the setup for the handler that serves everything
// (root and mounts together) and, for each serve path's httpPath, the one
// for a handler of that mount alone. Both are nil when write is off.
func writeSetups(w Write, serve []servePath) (all *writeSetup, each map[string]*writeSetup) {
	if !w.Enabled {
		return nil, nil
	}
	all = &writeSetup{cfg: w, mounts: map[string]string{}}
	each = map[string]*writeSetup{}
	for _, sp := range serve {
		reason := mountReason(sp.localPath)
		all.mounts[strings.Trim(sp.httpPath, "/")] = reason
		each[sp.httpPath] = &writeSetup{cfg: w, mounts: map[string]string{"": reason}}
	}
	return all, each
}
