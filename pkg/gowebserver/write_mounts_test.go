// Copyright 2022 Cloudfra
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
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/cloudfra/ufs"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	gowsTesting "github.com/cloudfra/gowebserver/internal/gowebserver/testing"
)

func TestTrashURI(t *testing.T) {
	dir := t.TempDir()
	uri, ok := trashURI(dir)
	require.True(t, ok)
	u, err := url.Parse(uri)
	require.NoError(t, err)
	assert.Equal(t, "file", u.Scheme)
	assert.Equal(t, "true", u.Query().Get("ufs.localfs.trash"))
	// Refused, never deleted for good, where the trash can't take an item.
	assert.Equal(t, "error", u.Query().Get("ufs.localfs.trashUnavailable"))

	for _, bad := range []string{
		gowsTesting.MustZipFilePath(t),
		"https://example.com/x",
		"https://example.com/repo.git",
		"null://",
		filepath.Join(dir, "missing"),
	} {
		_, ok := trashURI(bad)
		assert.False(t, ok, bad)
	}
}

func TestTrashURIOddNames(t *testing.T) {
	data := t.TempDir()
	t.Setenv("XDG_DATA_HOME", data)
	base := t.TempDir()
	for _, name := range []string{"My Photos", "50%", "café"} {
		dir := filepath.Join(base, name)
		require.NoError(t, os.MkdirAll(dir, 0o0750))
		require.NoError(t, os.WriteFile(filepath.Join(dir, "f.txt"), []byte("f"), 0o0600))
		uri, ok := trashURI(dir)
		require.True(t, ok, name)
		fs, err := ufs.New(context.Background(), uri)
		require.NoError(t, err, name)
		_, err = fs.Stat("f.txt")
		require.NoError(t, err, name)
		if runtime.GOOS == "linux" {
			require.NoError(t, fs.Remove("f.txt"), name)
			assert.NoFileExists(t, filepath.Join(dir, "f.txt"), name)
			assert.DirExists(t, filepath.Join(data, "Trash", "files"), name)
		}
		require.NoError(t, fs.Close(), name)
		assert.Equal(t, "", mountReason(dir))
	}

	dir := filepath.Join(base, "a#b")
	require.NoError(t, os.MkdirAll(dir, 0o0750))
	_, ok := trashURI(dir)
	assert.False(t, ok)
	assert.Equal(t, "unsupported", mountReason(dir))
}

// A serve source names a server, and is served by proxy, only by its scheme:
// one that merely begins with the same letters ("httpdocs") is a local folder,
// as it is for ufs, which opens anything without a scheme as a local file
// system. So it is opened in trash mode and written to, not refused as a proxy.
func TestIsSupportedHTTPName(t *testing.T) {
	for _, local := range []string{"httpdocs", "http", "https_notes", "http/v1"} {
		assert.False(t, isSupportedHTTP(local), local)
	}
	for _, proxy := range []string{"http://example.com", "https://example.com/x", "HTTP://example.com"} {
		assert.True(t, isSupportedHTTP(proxy), proxy)
	}

	// Gone from "proxy", and a missing folder is "archive" like any other source
	// that isn't a local directory.
	assert.Equal(t, "archive", mountReason("httpdocs"))
}

func TestWriteSetups(t *testing.T) {
	zip := gowsTesting.MustZipFilePath(t)
	dir := t.TempDir()
	serve := []servePath{
		{localPath: dir, httpPath: "/"},
		{localPath: zip, httpPath: "/e/"},
		{localPath: "https://example.com/x", httpPath: "/p/"},
	}
	all, each := writeSetups(Write{Enabled: true}, serve)
	assert.Equal(t, map[string]string{"": "", "e": "archive", "p": "proxy"}, all.mounts)
	assert.Equal(t, map[string]string{"": "archive"}, each["/e/"].mounts)
	assert.Equal(t, map[string]string{"": ""}, each["/"].mounts)

	all, each = writeSetups(Write{}, serve)
	assert.Nil(t, all)
	assert.Nil(t, each)
}

func TestTrashURIRemoveGoesToTrash(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("the trash location is checked for Linux")
	}
	data := t.TempDir()
	t.Setenv("XDG_DATA_HOME", data)
	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, "a.txt"), []byte("a"), 0o0600))
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "d"), 0o0750))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "d", "b"), []byte("b"), 0o0600))

	uri, ok := trashURI(dir)
	require.True(t, ok)
	fs, err := ufs.New(context.Background(), uri)
	require.NoError(t, err)
	require.NoError(t, fs.Remove("a.txt"))
	require.NoError(t, fs.RemoveAll("d"))

	assert.NoFileExists(t, filepath.Join(dir, "a.txt"))
	assert.NoDirExists(t, filepath.Join(dir, "d"))
	assert.FileExists(t, filepath.Join(data, "Trash", "files", "a.txt"))
	assert.FileExists(t, filepath.Join(data, "Trash", "files", "d", "b"))
	assert.FileExists(t, filepath.Join(data, "Trash", "info", "a.txt.trashinfo"))
}

func TestTrashURIAsMount(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("the trash location is checked for Linux")
	}
	data := t.TempDir()
	t.Setenv("XDG_DATA_HOME", data)
	root, other := t.TempDir(), t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(other, "x.txt"), []byte("x"), 0o0600))

	rootURI, ok := trashURI(root)
	require.True(t, ok)
	otherURI, ok := trashURI(other)
	require.True(t, ok)
	spec, err := ufs.CreateURI(rootURI, map[string]string{"m": otherURI})
	require.NoError(t, err)
	fs, err := ufs.New(context.Background(), spec)
	require.NoError(t, err)
	require.NoError(t, fs.Remove("m/x.txt"))

	assert.NoFileExists(t, filepath.Join(other, "x.txt"))
	assert.FileExists(t, filepath.Join(data, "Trash", "files", "x.txt"))
}

func TestMountReason(t *testing.T) {
	assert.Equal(t, "", mountReason(t.TempDir()))
	assert.Equal(t, "archive", mountReason(gowsTesting.MustZipFilePath(t)))
	assert.Equal(t, "git", mountReason("https://example.com/repo.git"))
	assert.Equal(t, "proxy", mountReason("https://example.com/x"))
}
