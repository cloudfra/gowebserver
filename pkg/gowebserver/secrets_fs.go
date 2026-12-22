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
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"path"
	"strings"

	"github.com/cloudfra/ufs/drivers/types"
	"golang.org/x/net/webdav"
)

// guardedFS is what secretFS needs of the file system it guards.
type guardedFS interface {
	types.WriteFS
	types.RenameFS
	types.MkdirFS
	types.MountedArchiveDirFS
}

// secretFS is a file system without the files its guard hides, which are
// missing from it. It has only the operations the handlers use: one that
// isn't here can't be a way around the guard. A new one has to ask the guard.
type secretFS struct {
	inner guardedFS
	guard *secretGuard
}

var (
	_ fs.StatFS                 = (*secretFS)(nil)
	_ fs.ReadDirFS              = (*secretFS)(nil)
	_ fs.ReadLinkFS             = (*secretFS)(nil)
	_ types.RenameFS            = (*secretFS)(nil)
	_ types.RemoveFS            = (*secretFS)(nil)
	_ types.RemoveAllFS         = (*secretFS)(nil)
	_ types.MkdirFS             = (*secretFS)(nil)
	_ types.MountedArchiveDirFS = (*secretFS)(nil)
)

// wrap is fsys without what g hides.
func (g *secretGuard) wrap(fsys types.WriteFS) (*secretFS, error) {
	inner, ok := fsys.(guardedFS)
	if !ok {
		return nil, fmt.Errorf("security.hideSecrets can't guard a %T", fsys)
	}
	return &secretFS{inner: inner, guard: g}, nil
}

func (s *secretFS) missing(op, name string) error {
	return &fs.PathError{Op: op, Path: name, Err: fs.ErrNotExist}
}

// Open refuses a file whose content is a private key, which its name doesn't
// say, with [fs.ErrPermission].
func (s *secretFS) Open(name string) (fs.File, error) {
	if s.guard.hides(name) {
		return nil, s.missing("open", name)
	}
	f, err := s.inner.Open(name)
	if err != nil {
		return nil, err
	}
	if dir, ok := f.(fs.ReadDirFile); ok {
		if info, err := f.Stat(); err == nil && info.IsDir() {
			return &secretDir{ReadDirFile: dir, name: name, guard: s.guard}, nil
		}
	}
	return refusePrivateKey(f, name, func() (fs.File, error) { return s.inner.Open(name) })
}

// refusePrivateKey returns f, at its start, or closes it and returns an error
// when it holds a private key in text. reopen gets another f when f can't be
// taken back to its start.
func refusePrivateKey[F fs.File](f F, name string, reopen func() (F, error)) (F, error) {
	var none F
	fail := func(err error) (F, error) {
		return none, errors.Join(&fs.PathError{Op: "open", Path: name, Err: err}, f.Close())
	}
	info, err := f.Stat()
	if err != nil {
		return fail(err)
	}
	if info.IsDir() || info.Size() > privateKeyMaxSize {
		return f, nil
	}
	content, err := io.ReadAll(io.LimitReader(f, privateKeyMaxSize))
	if err != nil {
		return fail(err)
	}
	if privateKeyText.Match(content) {
		return fail(fs.ErrPermission)
	}
	if seeker, ok := any(f).(io.Seeker); ok {
		if _, err := seeker.Seek(0, io.SeekStart); err == nil {
			return f, nil
		}
	}
	if err := f.Close(); err != nil {
		slog.Debug("cannot close a file read to look for a private key", "error", err)
	}
	return reopen()
}

// Stat implements [fs.StatFS].
func (s *secretFS) Stat(name string) (fs.FileInfo, error) {
	if s.guard.hides(name) {
		return nil, s.missing("stat", name)
	}
	return s.inner.Stat(name)
}

// Lstat implements [fs.ReadLinkFS].
func (s *secretFS) Lstat(name string) (fs.FileInfo, error) {
	if s.guard.hides(name) {
		return nil, s.missing("lstat", name)
	}
	return s.inner.Lstat(name)
}

// ReadLink implements [fs.ReadLinkFS].
func (s *secretFS) ReadLink(name string) (string, error) {
	if s.guard.hides(name) {
		return "", s.missing("readlink", name)
	}
	return s.inner.ReadLink(name)
}

// ReadDir implements [fs.ReadDirFS].
func (s *secretFS) ReadDir(name string) ([]fs.DirEntry, error) {
	if s.guard.hides(name) {
		return nil, s.missing("readdir", name)
	}
	entries, err := s.inner.ReadDir(name)
	return s.guard.visible(name, entries), err
}

// Rename also refuses a new name that is hidden: the file there can't be seen
// to be in the way, and would be replaced.
func (s *secretFS) Rename(oldPath, newPath string) error {
	if s.guard.hides(oldPath) {
		return s.missing("rename", oldPath)
	}
	if s.guard.hides(newPath) {
		return &fs.PathError{Op: "rename", Path: newPath, Err: fs.ErrPermission}
	}
	return s.inner.Rename(oldPath, newPath)
}

// Remove implements [types.RemoveFS].
func (s *secretFS) Remove(name string) error {
	if s.guard.hides(name) {
		return s.missing("remove", name)
	}
	return s.inner.Remove(name)
}

// RemoveAll implements [types.RemoveAllFS]. A folder goes with everything in
// it, the hidden files too.
func (s *secretFS) RemoveAll(name string) error {
	if s.guard.hides(name) {
		return s.missing("removeall", name)
	}
	return s.inner.RemoveAll(name)
}

// Mkdir implements [types.MkdirFS].
func (s *secretFS) Mkdir(name string, perm fs.FileMode) error {
	if s.guard.hides(name) {
		return &fs.PathError{Op: "mkdir", Path: name, Err: fs.ErrPermission}
	}
	return s.inner.Mkdir(name, perm)
}

// IsMountedArchiveDir implements [types.MountedArchiveDirFS].
func (s *secretFS) IsMountedArchiveDir(name string) bool {
	return !s.guard.hides(name) && s.inner.IsMountedArchiveDir(name)
}

// Close closes the guarded file system.
func (s *secretFS) Close() error {
	return s.inner.Close()
}

// secretDir is an open folder that lists only what its guard lets be seen.
type secretDir struct {
	fs.ReadDirFile
	name  string
	guard *secretGuard
}

// ReadDir implements [fs.ReadDirFile].
func (d *secretDir) ReadDir(n int) ([]fs.DirEntry, error) {
	for {
		entries, err := d.ReadDirFile.ReadDir(n)
		visible := d.guard.visible(d.name, entries)
		// With n > 0 an empty answer has to come with an error.
		if n <= 0 || err != nil || len(visible) > 0 {
			return visible, err
		}
	}
}

// secretDAV is secretFS for WebDAV, which has a file system of its own.
type secretDAV struct {
	webdav.FileSystem
	guard *secretGuard
}

// name is a WebDAV path as the guard takes them.
func (secretDAV) name(p string) string {
	if name := strings.TrimPrefix(path.Clean("/"+p), "/"); name != "" {
		return name
	}
	return "."
}

// OpenFile implements [webdav.FileSystem].
func (s secretDAV) OpenFile(ctx context.Context, p string, flag int, perm os.FileMode) (webdav.File, error) {
	name := s.name(p)
	if s.guard.hides(name) {
		if flag&os.O_CREATE != 0 {
			return nil, &fs.PathError{Op: "open", Path: name, Err: fs.ErrPermission}
		}
		return nil, &fs.PathError{Op: "open", Path: name, Err: fs.ErrNotExist}
	}
	f, err := s.FileSystem.OpenFile(ctx, p, flag, perm)
	if err != nil {
		return nil, err
	}
	if flag&os.O_TRUNC == 0 {
		f, err = refusePrivateKey(f, name, func() (webdav.File, error) { return s.FileSystem.OpenFile(ctx, p, flag, perm) })
		if err != nil {
			return nil, err
		}
	}
	return &secretDAVFile{File: f, name: name, guard: s.guard}, nil
}

// Stat implements [webdav.FileSystem].
func (s secretDAV) Stat(ctx context.Context, p string) (os.FileInfo, error) {
	if name := s.name(p); s.guard.hides(name) {
		return nil, &fs.PathError{Op: "stat", Path: name, Err: fs.ErrNotExist}
	}
	return s.FileSystem.Stat(ctx, p)
}

// Mkdir implements [webdav.FileSystem].
func (s secretDAV) Mkdir(ctx context.Context, p string, perm os.FileMode) error {
	if name := s.name(p); s.guard.hides(name) {
		return &fs.PathError{Op: "mkdir", Path: name, Err: fs.ErrPermission}
	}
	return s.FileSystem.Mkdir(ctx, p, perm)
}

// RemoveAll implements [webdav.FileSystem]. A folder goes with everything in
// it, the hidden files too.
func (s secretDAV) RemoveAll(ctx context.Context, p string) error {
	if name := s.name(p); s.guard.hides(name) {
		return &fs.PathError{Op: "removeall", Path: name, Err: fs.ErrPermission}
	}
	return s.FileSystem.RemoveAll(ctx, p)
}

// Rename implements [webdav.FileSystem].
func (s secretDAV) Rename(ctx context.Context, oldPath, newPath string) error {
	for _, p := range []string{oldPath, newPath} {
		if name := s.name(p); s.guard.hides(name) {
			return &fs.PathError{Op: "rename", Path: name, Err: fs.ErrPermission}
		}
	}
	return s.FileSystem.Rename(ctx, oldPath, newPath)
}

// secretDAVFile is an open file or folder of a secretDAV.
type secretDAVFile struct {
	webdav.File
	name  string
	guard *secretGuard
}

// Readdir implements [http.File].
func (f *secretDAVFile) Readdir(n int) ([]fs.FileInfo, error) {
	for {
		infos, err := f.File.Readdir(n)
		var visible []fs.FileInfo
		for _, info := range infos {
			if len(f.guard.visible(f.name, []fs.DirEntry{fs.FileInfoToDirEntry(info)})) > 0 {
				visible = append(visible, info)
			}
		}
		if n <= 0 || err != nil || len(visible) > 0 {
			return visible, err
		}
	}
}

var _ http.File = (*secretDAVFile)(nil)
