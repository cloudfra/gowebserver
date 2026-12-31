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
	"context"
	"io/fs"
	"net/http"
	"os"
	"path"
	"strings"

	"github.com/cloudfra/ufs/drivers/wrappers/restrictfs"
	"golang.org/x/net/webdav"
)

// secretDAV is a WebDAV file system that asks guarded, the same folder from
// [openServed], before it opens or changes anything. A listing leaves out what
// can't be opened, as [webdav.Handler] does with any such file.
type secretDAV struct {
	webdav.FileSystem
	guarded fs.FS
}

// davName is a WebDAV path as a file system takes it.
func davName(p string) string {
	if name := strings.TrimPrefix(path.Clean("/"+p), "/"); name != "" {
		return name
	}
	return "."
}

// OpenFile implements [webdav.FileSystem]. What a file held doesn't matter when
// it's replaced.
func (s secretDAV) OpenFile(ctx context.Context, p string, flag int, perm os.FileMode) (webdav.File, error) {
	check := restrictfs.Check
	if flag&os.O_TRUNC != 0 {
		check = restrictfs.CheckTree
	}
	if err := check(s.guarded, davName(p)); err != nil {
		return nil, err
	}
	return s.FileSystem.OpenFile(ctx, p, flag, perm)
}

// Stat implements [webdav.FileSystem].
func (s secretDAV) Stat(ctx context.Context, p string) (os.FileInfo, error) {
	info, err := s.FileSystem.Stat(ctx, p)
	if err != nil {
		return nil, err
	}
	// A folder with a secret in it is no secret, and neither is the name of a
	// file with a key in it.
	check := restrictfs.CheckTree
	if info.IsDir() {
		check = restrictfs.Check
	}
	if err := check(s.guarded, davName(p)); err != nil {
		return nil, err
	}
	return info, nil
}

// Mkdir implements [webdav.FileSystem].
func (s secretDAV) Mkdir(ctx context.Context, p string, perm os.FileMode) error {
	if err := restrictfs.Check(s.guarded, davName(p)); err != nil {
		return err
	}
	return s.FileSystem.Mkdir(ctx, p, perm)
}

// RemoveAll implements [webdav.FileSystem].
func (s secretDAV) RemoveAll(ctx context.Context, p string) error {
	if err := restrictfs.CheckTree(s.guarded, davName(p)); err != nil {
		return err
	}
	return s.FileSystem.RemoveAll(ctx, p)
}

// Rename implements [webdav.FileSystem].
func (s secretDAV) Rename(ctx context.Context, oldPath, newPath string) error {
	for _, p := range []string{oldPath, newPath} {
		if err := restrictfs.CheckTree(s.guarded, davName(p)); err != nil {
			return err
		}
	}
	return s.FileSystem.Rename(ctx, oldPath, newPath)
}

// refuseSecretSource answers a MOVE or COPY of a secret, or of a folder with one
// in it, before [webdav.Handler] removes what is at the destination.
func refuseSecretSource(h http.Handler, prefix string, guarded fs.FS) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "MOVE" || r.Method == "COPY" {
			if err := restrictfs.CheckTree(guarded, davName(strings.TrimPrefix(r.URL.Path, prefix))); err != nil {
				http.Error(w, http.StatusText(http.StatusForbidden), http.StatusForbidden)
				return
			}
		}
		h.ServeHTTP(w, r)
	})
}
