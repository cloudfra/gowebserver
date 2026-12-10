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
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

// trashURI returns the ufs URI that opens localPath, a local directory,
// in trash mode: file:///ABS?ufs.localfs.trash=true (Windows:
// file:///C:/...). ok is false for anything that isn't a local directory
// (archive file, git, http, null://, missing).
func trashURI(localPath string) (uri string, ok bool) {
	if isSupportedGit(localPath) || isSupportedHTTP(localPath) {
		return "", false
	}
	abs, err := filepath.Abs(localPath)
	if err != nil {
		return "", false
	}
	if fi, err := os.Stat(abs); err != nil || !fi.IsDir() {
		return "", false
	}
	p := filepath.ToSlash(abs)
	if !strings.HasPrefix(p, "/") {
		p = "/" + p // a Windows drive: /C:/...
	}
	u := url.URL{Scheme: "file", Path: p, RawQuery: "ufs.localfs.trash=true"}
	return u.String(), true
}

// mountReason is why a serve entry can't be written: "" (writable),
// "archive" (the source is an archive file, or not a local directory),
// "git", "proxy".
func mountReason(localPath string) string {
	switch {
	case isSupportedGit(localPath):
		return "git"
	case isSupportedHTTP(localPath):
		return "proxy"
	}
	if _, ok := trashURI(localPath); !ok {
		return "archive"
	}
	return ""
}

// writeSetup is what newHandlerFromFS needs for writes; nil when
// write.enabled is off.
type writeSetup struct {
	cfg Write
	// mounts maps a mount point ("" for the root, else the httpPath
	// without slashes, as the keys given to ufs.CreateURI) to its
	// read-only reason, "" when writable.
	mounts map[string]string
}
