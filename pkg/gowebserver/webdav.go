// Copyright 2026 Cloudfra
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

package gowebserver

import (
	"fmt"
	"io/fs"
	"net/http"
	"os"

	"golang.org/x/net/webdav"
)

// webDAVDefaultPath is the URL path prefix the WebDAV endpoint takes when
// it's turned on without one.
const webDAVDefaultPath = "/webdav/"

// webDAVWriteMethods are the methods that change the tree; read-only
// WebDAV answers them with 403. LOCK and UNLOCK are left through: locks
// only matter to a client that can write, and an in-memory lock system
// costs nothing to answer.
var webDAVWriteMethods = map[string]bool{
	http.MethodPut:    true,
	http.MethodDelete: true,
	"MKCOL":           true,
	"PROPPATCH":       true,
	"MOVE":            true,
	"COPY":            true,
}

// newWebDAVHandler serves the tree under localPath over WebDAV, which is
// how a client mounts it as a network drive. prefix is the path it's served
// at, without a slash at the end: it stays on the requests, because the paths
// in their Destination header and in the answers have it too. readOnly answers the methods
// that change files with 403. Locks are in memory: they last as long as
// the server does. guarded is localPath from [openServed], which says what is kept
// from being served, nil when nothing is.
func newWebDAVHandler(prefix, localPath string, readOnly bool, guarded fs.FS) (http.Handler, error) {
	fi, err := os.Stat(localPath)
	if err != nil {
		return nil, fmt.Errorf("webdav: %w", err)
	}
	if !fi.IsDir() {
		return nil, fmt.Errorf("webdav: %s is not a directory", localPath)
	}
	var fsys webdav.FileSystem = webdav.Dir(localPath)
	if guarded != nil {
		fsys = secretDAV{FileSystem: fsys, guarded: guarded}
	}
	var h http.Handler = &webdav.Handler{
		Prefix:     prefix,
		FileSystem: fsys,
		LockSystem: webdav.NewMemLS(),
	}
	if guarded != nil {
		h = refuseSecretSource(h, prefix, guarded)
	}
	if !readOnly {
		return h, nil
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if webDAVWriteMethods[r.Method] {
			http.Error(w, "WebDAV is read-only", http.StatusForbidden)
			return
		}
		h.ServeHTTP(w, r)
	}), nil
}

// webDAVSource is the first of serve whose source is a local directory:
// WebDAV mounts a real filesystem, so archive, git and HTTP sources can't
// be it.
func webDAVSource(serve []servePath) (string, bool) {
	for _, sp := range serve {
		if isSupportedGit(sp.localPath) || isSupportedHTTP(sp.localPath) {
			continue
		}
		if fi, err := os.Stat(sp.localPath); err == nil && fi.IsDir() {
			return sp.localPath, true
		}
	}
	return "", false
}
