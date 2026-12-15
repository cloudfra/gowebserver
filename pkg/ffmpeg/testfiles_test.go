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

package ffmpeg

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// The tests write a stub ffmpeg and a fake download into temp folders and
// read the files back by a path they built. gosec reads a path in a variable
// as a file-inclusion risk and wants the open scoped to a folder, so these
// helpers do the scoping once: the file is reached through an os.Root of the
// folder it lives in, so it can only be in that folder. The gowebserver
// package's util_test.go holds the same helpers: a test file can't be
// imported from another package, so change the two copies together.

// readAt reads a file by its full path, scoped to the folder it is in.
func readAt(tb testing.TB, path string) []byte {
	tb.Helper()
	data, err := readErrAt(path)
	if err != nil {
		tb.Fatalf("cannot read file '%s', %s", path, err)
	}
	return data
}

// readErrAt reads a file by its full path and hands the error back: for the
// test asking, a file that isn't there is one of the answers.
func readErrAt(path string) (data []byte, err error) {
	root, err := os.OpenRoot(filepath.Dir(path))
	if err != nil {
		return nil, err
	}
	defer func() {
		err = errors.Join(err, root.Close())
	}()
	return root.ReadFile(filepath.Base(path))
}

// writeAt writes data to a file by its full path, scoped to the folder it is in.
func writeAt(tb testing.TB, path string, data []byte, perm os.FileMode) {
	tb.Helper()
	root, err := os.OpenRoot(filepath.Dir(path))
	if err != nil {
		tb.Fatalf("cannot open folder '%s', %s", filepath.Dir(path), err)
	}
	defer func() {
		if err := root.Close(); err != nil {
			tb.Errorf("cannot close folder '%s', %s", filepath.Dir(path), err)
		}
	}()
	if err := root.WriteFile(filepath.Base(path), data, perm); err != nil {
		tb.Fatalf("cannot write file '%s', %s", path, err)
	}
}
