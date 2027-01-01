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
	"bytes"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// uploadOn is a write configuration with upload on.
var uploadOn = Write{Enabled: true, Upload: WriteUpload{Enabled: true}}

// uploadTestSetup is a setup of one mount, dir, with its store.
func uploadTestSetup(t *testing.T, dir string, cfg Write) *writeSetup {
	t.Helper()
	ws := &writeSetup{
		cfg:    cfg,
		mounts: map[string]string{"": mountReason(dir)},
		locals: map[string]string{"": dir},
		queue:  newWriteQueue(newFakeClock()),
	}
	ws.uploads = newUploadStore([]string{dir})
	return ws
}

// uploadTestServer serves dir with the setup ws.
func uploadTestServer(t *testing.T, dir string, ws *writeSetup) *httptest.Server {
	t.Helper()
	h, closeFS, err := newHandlerFromFS(dir, nil, nil, nil, ws, nil)
	require.NoError(t, err)
	ts := httptest.NewServer(h)
	t.Cleanup(func() {
		ts.Close()
		assert.NoError(t, closeFS())
	})
	return ts
}

// postUpload posts a multipart form to folder?upload: each file as a
// "file" field, each extra as a plain field.
func postUpload(t *testing.T, folder string, files map[string]string, extra ...map[string]string) writeAnswer {
	t.Helper()
	url := strings.TrimSuffix(folder, "/") + "/?upload"
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	for _, ex := range extra {
		for field, value := range ex {
			require.NoError(t, mw.WriteField(field, value))
		}
	}
	for name, content := range files {
		fw, err := mw.CreateFormFile("file", name)
		require.NoError(t, err)
		_, err = io.WriteString(fw, content)
		require.NoError(t, err)
	}
	require.NoError(t, mw.Close())

	req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, url, &body)
	require.NoError(t, err)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	b, err := io.ReadAll(resp.Body)
	require.NoError(t, err)
	require.NoError(t, resp.Body.Close())
	return writeAnswer{status: resp.StatusCode, contentType: resp.Header.Get("Content-Type"), body: string(b)}
}

// uploadAnswer is the parsed answer to POST FOLDER/?upload.
func uploadAnswer(t *testing.T, a writeAnswer) uploadResponse {
	t.Helper()
	var got uploadResponse
	require.NoError(t, json.Unmarshal([]byte(a.body), &got), a.body)
	return got
}

// stagedIn is a mount dir's staging area.
func stagedIn(dir string) string { return filepath.Join(dir, uploadHiddenDir, uploadStagingDir) }

func TestUploadImmediate(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "keep.txt"), "keep")
	ws := uploadTestSetup(t, dir, uploadOn)
	ts := uploadTestServer(t, dir, ws)

	a := postUpload(t, ts.URL+"/", map[string]string{"photo.jpg": "hello"})
	require.Equal(t, http.StatusOK, a.status)
	got := uploadAnswer(t, a)
	require.Len(t, got.Uploads, 1)
	assert.True(t, got.Uploads[0].OK)
	assert.Equal(t, "photo.jpg", got.Uploads[0].Path)

	// The answer comes only after the file is in the folder.
	b, err := os.ReadFile(filepath.Join(dir, "photo.jpg")) // #nosec G304 -- a path the test itself chose
	require.NoError(t, err)
	assert.Equal(t, "hello", string(b))
	entries, err := os.ReadDir(stagedIn(dir))
	require.NoError(t, err)
	assert.Empty(t, entries, "the spool is left empty")
	_, err = os.ReadFile(filepath.Join(dir, "keep.txt")) // #nosec G304 -- a path the test itself chose
	require.NoError(t, err)
}

func TestUploadCollision(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "photo.jpg"), "old")
	ws := uploadTestSetup(t, dir, uploadOn)
	ts := uploadTestServer(t, dir, ws)

	a := postUpload(t, ts.URL+"/", map[string]string{"photo.jpg": "new"})
	require.Equal(t, http.StatusOK, a.status)
	got := uploadAnswer(t, a)
	require.True(t, got.Uploads[0].OK)
	assert.Equal(t, "photo_1.jpg", got.Uploads[0].Path)

	b, err := os.ReadFile(filepath.Join(dir, "photo.jpg")) // #nosec G304 -- a path the test itself chose
	require.NoError(t, err)
	assert.Equal(t, "old", string(b), "a drop never replaces")
	b, err = os.ReadFile(filepath.Join(dir, "photo_1.jpg")) // #nosec G304 -- a path the test itself chose
	require.NoError(t, err)
	assert.Equal(t, "new", string(b))
}

// TestUploadTwoBatches posts one batch while another is already in the
// folder: both join, each under its own name, with no staging in
// between to collide over.
func TestUploadTwoBatches(t *testing.T) {
	dir, _ := writeTestDir(t)
	ws := uploadTestSetup(t, dir, uploadOn)
	ts := uploadTestServer(t, dir, ws)

	a := uploadAnswer(t, postUpload(t, ts.URL+"/", map[string]string{"one.txt": "1", "two.txt": "2"}))
	require.Len(t, a.Uploads, 2)
	for _, u := range a.Uploads {
		assert.True(t, u.OK)
	}
	b := uploadAnswer(t, postUpload(t, ts.URL+"/", map[string]string{"one.txt": "again"}))
	require.Len(t, b.Uploads, 1)
	require.True(t, b.Uploads[0].OK)
	assert.Equal(t, "one_1.txt", b.Uploads[0].Path)

	for _, name := range []string{"one.txt", "two.txt", "one_1.txt"} {
		_, err := os.Stat(filepath.Join(dir, name)) // #nosec G304 -- a path the test itself chose
		require.NoError(t, err, name)
	}
}

// TestUploadManyBatches is what the review ran into: several batches in the
// air at the same time, with the same name in more than one of them. Every
// file joins, each taken name with its own counter, none of them refused, and
// the spool is empty when the last request answers - no half-written state
// left for the next batch to trip over.
func TestUploadManyBatches(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "echo.txt"), "already here")
	ws := uploadTestSetup(t, dir, uploadOn)
	ts := uploadTestServer(t, dir, ws)

	batches := []map[string]string{
		{"alpha.txt": "first", "echo.txt": "one"},
		{"echo.txt": "two", "bravo.txt": "second"},
		{"echo.txt": "three", "charlie.txt": "third"},
	}
	var mu sync.Mutex
	var paths []string
	var wg sync.WaitGroup
	for _, files := range batches {
		wg.Add(1)
		go func(files map[string]string) {
			defer wg.Done()
			a := postUpload(t, ts.URL+"/", files)
			if !assert.Equal(t, http.StatusOK, a.status) {
				return
			}
			got := uploadAnswer(t, a)
			mu.Lock()
			defer mu.Unlock()
			for _, u := range got.Uploads {
				if !assert.True(t, u.OK, "%s: %s", u.Path, u.Message) {
					continue
				}
				paths = append(paths, u.Path)
			}
		}(files)
	}
	wg.Wait()

	require.Len(t, paths, 6, "every file of every batch answered with a place")
	assert.ElementsMatch(t, []string{
		"alpha.txt", "bravo.txt", "charlie.txt",
		"echo_1.txt", "echo_2.txt", "echo_3.txt",
	}, paths, "the folder's own echo.txt keeps its name, the drops take counters")
	assert.Equal(t, []string{
		"alpha.txt", "bravo.txt", "charlie.txt", "echo.txt",
		"echo_1.txt", "echo_2.txt", "echo_3.txt",
	}, folderNames(t, dir))
	entries, err := os.ReadDir(stagedIn(dir)) // #nosec G304 -- a path the test itself chose
	if err == nil {
		assert.Empty(t, entries, "the spool is empty once the requests are done")
	}
}

// TestUploadCopyKeepsAFileThatGotThereFirst checks the copy a
// filesystem that takes no hard links uses keeps the promise the hard
// link path makes: a name that appeared after the look is not replaced.
func TestUploadCopyKeepsAFileThatGotThereFirst(t *testing.T) {
	dir, _ := writeTestDir(t)
	staged, final := filepath.Join(dir, "staged.dat"), filepath.Join(dir, "final.dat")
	writeFile(t, staged, "new")
	writeFile(t, final, "old")
	assert.ErrorIs(t, copyStagedFile(staged, final), os.ErrExist)
	assert.Equal(t, "old", string(mustFile(t, final)))
	assert.Equal(t, []string{"final.dat", "staged.dat"}, folderNames(t, dir), "the half-written copy is left behind")
}

func TestUploadToSubfolder(t *testing.T) {
	dir, _ := writeTestDir(t)
	require.NoError(t, os.Mkdir(filepath.Join(dir, "pics"), 0o0750))
	ws := uploadTestSetup(t, dir, uploadOn)
	ts := uploadTestServer(t, dir, ws)

	a := postUpload(t, ts.URL+"/pics/", map[string]string{"a.txt": "one"})
	require.Equal(t, http.StatusOK, a.status)
	assert.Equal(t, "a.txt", uploadAnswer(t, a).Uploads[0].Path)
	b, err := os.ReadFile(filepath.Join(dir, "pics", "a.txt")) // #nosec G304 -- a path the test itself chose
	require.NoError(t, err)
	assert.Equal(t, "one", string(b))
}

// TestUploadSpoolCleared: a store made over a mount takes away what an
// earlier run left mid-upload, and nothing else.
func TestUploadSpoolCleared(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "keep.txt"), "keep")
	stale := filepath.Join(stagedIn(dir), "left", "half.txt")
	writeFile(t, stale, "half a file")

	uploadTestSetup(t, dir, uploadOn) // its store construction is the purge

	_, err := os.Stat(stale)
	assert.True(t, os.IsNotExist(err), "the spool is gone")
	b, err := os.ReadFile(filepath.Join(dir, "keep.txt")) // #nosec G304 -- a path the test itself chose
	require.NoError(t, err)
	assert.Equal(t, "keep", string(b))
}

func TestUploadTooBig(t *testing.T) {
	dir, _ := writeTestDir(t)
	cfg := Write{Enabled: true, Upload: WriteUpload{Enabled: true, MaxBytes: 4}}
	ws := uploadTestSetup(t, dir, cfg)
	ts := uploadTestServer(t, dir, ws)

	a := postUpload(t, ts.URL+"/", map[string]string{"big.txt": "too big"})
	require.Equal(t, http.StatusOK, a.status)
	got := uploadAnswer(t, a)
	require.Len(t, got.Uploads, 1)
	assert.False(t, got.Uploads[0].OK)
	assert.Equal(t, "too-big", got.Uploads[0].Error)
	assert.NotEmpty(t, got.Uploads[0].Message)
	_, err := os.Stat(filepath.Join(dir, "big.txt"))
	assert.True(t, os.IsNotExist(err))
	entries, err := os.ReadDir(stagedIn(dir))
	require.NoError(t, err)
	assert.Empty(t, entries, "a refused file leaves nothing")

	a = postUpload(t, ts.URL+"/", map[string]string{"ok.txt": "fits"})
	assert.True(t, uploadAnswer(t, a).Uploads[0].OK)
}

func TestUploadChecks(t *testing.T) {
	dir, _ := writeTestDir(t)
	ws := uploadTestSetup(t, dir, uploadOn)
	ts := uploadTestServer(t, dir, ws)

	a := postWrite(t, http.MethodGet, ts.URL+"/?upload", "", "", nil)
	assert.Equal(t, http.StatusMethodNotAllowed, a.status)
	assert.Equal(t, "POST", a.allow)

	a = postWrite(t, http.MethodPost, ts.URL+"/?upload", "application/json", "{}", nil)
	assert.Equal(t, http.StatusUnsupportedMediaType, a.status)
	assert.Equal(t, "content-type", writeError(t, a)["error"])

	a = postUpload(t, ts.URL+"/", map[string]string{"a.txt": "x"}, nil) // same-origin by its own URL
	assert.Equal(t, http.StatusOK, a.status)

	a = postWrite(t, http.MethodPost, ts.URL+"/?upload", "multipart/form-data", "", map[string]string{"Origin": "https://elsewhere.example"})
	assert.Equal(t, http.StatusForbidden, a.status)
	assert.Equal(t, "cross-origin", writeError(t, a)["error"])

	// A folder that isn't a folder path is the file handler's.
	resp, err := http.Post(ts.URL+"/a.txt?upload", "multipart/form-data", strings.NewReader("")) //nolint:noctx // the client is the test's
	require.NoError(t, err)
	require.NoError(t, resp.Body.Close())
	assert.NotEqual(t, http.StatusUnsupportedMediaType, resp.StatusCode)
}

func TestUploadDisabled(t *testing.T) {
	dir, _ := writeTestDir(t)
	ws := uploadTestSetup(t, dir, Write{Enabled: true, Rename: WriteRename{Enabled: true}})
	ts := uploadTestServer(t, dir, ws)

	a := postUpload(t, ts.URL+"/", map[string]string{"a.txt": "x"}, nil)
	assert.Equal(t, http.StatusForbidden, a.status)
	assert.Equal(t, "disabled", writeError(t, a)["error"])
}

func TestUploadReadOnlyMount(t *testing.T) {
	dir, _ := writeTestDir(t)
	ws := &writeSetup{
		cfg:    uploadOn,
		mounts: map[string]string{"": "archive"},
		locals: map[string]string{"": dir},
	}
	ws.uploads = newUploadStore([]string{dir})
	ts := uploadTestServer(t, dir, ws)

	a := postUpload(t, ts.URL+"/", map[string]string{"a.txt": "x"}, nil)
	assert.Equal(t, http.StatusForbidden, a.status)
	doc := writeError(t, a)
	assert.Equal(t, "read-only", doc["error"])
	assert.Equal(t, "archive", doc["reason"])
}

func TestUploadName(t *testing.T) {
	for name, want := range map[string]string{
		"photo.jpg":              "photo.jpg",
		`C:\evil\photo.jpg`:      "photo.jpg",
		"../../etc/passwd":       "passwd",
		".gowebserver":           "",
		"...":                    "",
		"   ":                    "",
		"weird\x00name\x01.txt":  "weird-name-.txt",
		"a/b/c.webm":             "c.webm",
		"photo (2).jpg":          "photo (2).jpg",
		"日本語 — dash.jpg":         "日本語 — dash.jpg",
		"trailing.jpg   .":       "trailing.jpg",
		":con?q:":                "-con-q-",
		filepath.Base("a\\b\\c"): "c",
		".hidden.txt":            ".hidden.txt",
		".":                      "",
		"..":                     "",
	} {
		assert.Equal(t, want, uploadName(name), name)
	}
}

func TestStagingRootSameDevice(t *testing.T) {
	dir := t.TempDir()
	deep := filepath.Join(dir, "a", "b")
	require.NoError(t, os.MkdirAll(deep, 0o0750))
	assert.Equal(t, filepath.Join(dir, uploadHiddenDir, uploadStagingDir), stagingRoot(dir, deep))
	assert.Equal(t, filepath.Join(dir, uploadHiddenDir, uploadStagingDir), stagingRoot(dir, dir))
}

func TestStagingRootCrossDevice(t *testing.T) {
	// A filesystem whose root is a mount of its own: /proc is read-only
	// and needs no mkdir, and its root is where the staging goes.
	if _, err := os.Stat("/proc"); err == nil {
		assert.Equal(t, filepath.Join("/proc", uploadHiddenDir, uploadStagingDir), stagingRoot("/proc", "/proc"))
	}

	// A writable filesystem of its own, so that the climb has a device
	// to stop at: /dev/shm, tmpfs on the Linux dev machines.
	shm := "/dev/shm"
	if _, err := os.Stat(shm); err != nil {
		t.Skip("/dev/shm isn't here")
	}
	deep := filepath.Join(shm, "gows-test-a", "b")
	require.NoError(t, os.MkdirAll(deep, 0o0750))
	t.Cleanup(func() {
		if err := os.RemoveAll(filepath.Join(shm, "gows-test-a")); err != nil {
			t.Logf("removing %s: %v", filepath.Join(shm, "gows-test-a"), err)
		}
	})

	// The mount root is the deep one: never above it.
	assert.Equal(t, filepath.Join(deep, uploadHiddenDir, uploadStagingDir), stagingRoot(deep, deep))
	// The mount root is the filesystem's own: the staging goes there,
	// which is where the target's device ends anyway.
	assert.Equal(t, filepath.Join(shm, uploadHiddenDir, uploadStagingDir), stagingRoot(shm, deep))
}
