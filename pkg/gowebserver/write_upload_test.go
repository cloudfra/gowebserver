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
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// uploadOn is a write configuration with upload on and no delay: a
// dropped file joins its folder at once.
var uploadOn = Write{Enabled: true, Upload: WriteUpload{Enabled: true}}

// uploadTestSetup is a setup of one mount, dir, with a fake clock, and
// its store made on that clock.
func uploadTestSetup(t *testing.T, dir string, cfg Write) (*writeSetup, *fakeClock) {
	t.Helper()
	clock := newFakeClock()
	ws := &writeSetup{
		cfg:    cfg,
		mounts: map[string]string{"": mountReason(dir)},
		locals: map[string]string{"": dir},
		queue:  newWriteQueue(clock),
	}
	ws.uploads = newUploadStore([]string{dir}, clock)
	return ws, clock
}

// uploadTestServer serves dir with the setup ws.
func uploadTestServer(t *testing.T, dir string, ws *writeSetup) *httptest.Server {
	t.Helper()
	h, closeFS, err := newHandlerFromFS(dir, nil, nil, nil, ws)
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

// getWriteIDs asks GET FOLDER/?write&ids= for ids.
func getWriteIDs(t *testing.T, ts *httptest.Server, folder string, ids ...string) []pendingStatus {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, ts.URL+folder+"?write&ids="+strings.Join(ids, ","), nil)
	require.NoError(t, err)
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	b, err := io.ReadAll(resp.Body)
	require.NoError(t, err)
	require.NoError(t, resp.Body.Close())
	require.Equal(t, http.StatusOK, resp.StatusCode)
	var got pendingResponse
	require.NoError(t, json.Unmarshal(b, &got), string(b))
	return got.Results
}

// stagedIn is a mount dir's staging area.
func stagedIn(dir string) string { return filepath.Join(dir, uploadHiddenDir, uploadStagingDir) }

func TestUploadImmediate(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "keep.txt"), "keep")
	ws, _ := uploadTestSetup(t, dir, uploadOn)
	ts := uploadTestServer(t, dir, ws)

	a := postUpload(t, ts.URL+"/", map[string]string{"photo.jpg": "hello"})
	require.Equal(t, http.StatusOK, a.status)
	got := uploadAnswer(t, a)
	require.Len(t, got.Uploads, 1)
	assert.True(t, got.Uploads[0].OK)
	assert.Equal(t, "photo.jpg", got.Uploads[0].Path)
	assert.NotEmpty(t, got.Uploads[0].ID)
	assert.Zero(t, got.Uploads[0].Remaining)

	b, err := os.ReadFile(filepath.Join(dir, "photo.jpg")) // #nosec G304 -- a path the test itself chose
	require.NoError(t, err)
	assert.Equal(t, "hello", string(b))
	// The staging area is left empty, and nothing else moved.
	entries, err := os.ReadDir(stagedIn(dir))
	require.NoError(t, err)
	assert.Empty(t, entries)

	st := getWriteIDs(t, ts, "/", got.Uploads[0].ID)
	require.Len(t, st, 1)
	assert.Equal(t, pendingStateCommitted, st[0].State)
	assert.Equal(t, "photo.jpg", st[0].Name)
	// A photo is grid material, so it comes in the media array's form.
	assert.NotEmpty(t, st[0].Media)
	assert.Empty(t, st[0].Entry)
}

func TestUploadCollision(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "photo.jpg"), "old")
	ws, _ := uploadTestSetup(t, dir, uploadOn)
	ts := uploadTestServer(t, dir, ws)

	a := postUpload(t, ts.URL+"/", map[string]string{"photo.jpg": "new"})
	require.Equal(t, http.StatusOK, a.status)
	assert.True(t, uploadAnswer(t, a).Uploads[0].OK)

	b, err := os.ReadFile(filepath.Join(dir, "photo.jpg")) // #nosec G304 -- a path the test itself chose
	require.NoError(t, err)
	assert.Equal(t, "old", string(b), "a drop never replaces")
	b, err = os.ReadFile(filepath.Join(dir, "photo_1.jpg")) // #nosec G304 -- a path the test itself chose
	require.NoError(t, err)
	assert.Equal(t, "new", string(b))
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
	ws, _ := uploadTestSetup(t, dir, uploadOn)
	ts := uploadTestServer(t, dir, ws)

	a := postUpload(t, ts.URL+"/pics/", map[string]string{"a.txt": "one"})
	require.Equal(t, http.StatusOK, a.status)
	b, err := os.ReadFile(filepath.Join(dir, "pics", "a.txt")) // #nosec G304 -- a path the test itself chose
	require.NoError(t, err)
	assert.Equal(t, "one", string(b))

	st := getWriteIDs(t, ts, "/pics/", uploadAnswer(t, a).Uploads[0].ID)
	require.Len(t, st, 1)
	assert.Equal(t, "a.txt", st[0].Name)
	assert.Contains(t, string(st[0].Entry), `"a.txt"`)
	assert.Empty(t, st[0].Media)
}

func TestUploadDelayCommit(t *testing.T) {
	dir, _ := writeTestDir(t)
	cfg := Write{Enabled: true, Upload: WriteUpload{Enabled: true, Delay: 30 * time.Second}}
	ws, clock := uploadTestSetup(t, dir, cfg)
	ts := uploadTestServer(t, dir, ws)

	a := postUpload(t, ts.URL+"/", map[string]string{"a.txt": "one"})
	require.Equal(t, http.StatusOK, a.status)
	got := uploadAnswer(t, a)
	id := got.Uploads[0].ID
	assert.EqualValues(t, 30000, got.Uploads[0].Remaining)

	_, err := os.Stat(filepath.Join(dir, "a.txt"))
	assert.True(t, os.IsNotExist(err), "it waits in staging")
	_, err = os.Stat(filepath.Join(stagedIn(dir), id, "a.txt"))
	require.NoError(t, err)

	st := getWriteIDs(t, ts, "/", id)
	require.Equal(t, pendingStatePending, st[0].State)
	assert.Positive(t, st[0].Remaining)

	clock.Advance(30 * time.Second)
	st = getWriteIDs(t, ts, "/", id)
	assert.Equal(t, pendingStateCommitted, st[0].State)
	assert.Equal(t, "a.txt", st[0].Name)
	b, err := os.ReadFile(filepath.Join(dir, "a.txt")) // #nosec G304 -- a path the test itself chose
	require.NoError(t, err)
	assert.Equal(t, "one", string(b))
}

func TestUploadPageShowsStaged(t *testing.T) {
	dir, _ := writeTestDir(t)
	require.NoError(t, os.Mkdir(filepath.Join(dir, "sub"), 0o0750))
	cfg := Write{Enabled: true, Upload: WriteUpload{Enabled: true, Delay: 30 * time.Second}}
	ws, _ := uploadTestSetup(t, dir, cfg)
	ts := uploadTestServer(t, dir, ws)

	a := postUpload(t, ts.URL+"/", map[string]string{"a.txt": "one", "b.txt": "two"})
	require.Equal(t, http.StatusOK, a.status)
	require.Len(t, uploadAnswer(t, a).Uploads, 2)

	pw := pageWriteJSON(t, writeListing(t, dir, "/", ws))
	assert.Equal(t, int64(30000), pw.UploadDelay)
	require.Len(t, pw.Staged, 2)
	for _, p := range pw.Staged {
		assert.Equal(t, pendingStatePending, p.State)
		assert.NotEmpty(t, p.ID)
		assert.Positive(t, p.Remaining)
	}
	assert.Empty(t, pw.Pending, "a staged upload is not a queued delete")

	// A staged file belongs to the folder it was dropped on, not to one
	// below it.
	assert.Empty(t, pageWriteJSON(t, writeListing(t, dir, "/sub/", ws)).Staged)
}

func TestUploadUndoCancelsStaged(t *testing.T) {
	dir, _ := writeTestDir(t)
	cfg := Write{Enabled: true, Upload: WriteUpload{Enabled: true, Delay: 30 * time.Second}}
	ws, clock := uploadTestSetup(t, dir, cfg)
	ts := uploadTestServer(t, dir, ws)

	a := postUpload(t, ts.URL+"/", map[string]string{"a.txt": "one"})
	id := uploadAnswer(t, a).Uploads[0].ID

	body, err := json.Marshal(writeRequest{Op: "undo", IDs: []string{id}})
	require.NoError(t, err)
	answer := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", string(body), nil)
	require.Equal(t, http.StatusOK, answer.status)
	var pr pendingResponse
	require.NoError(t, json.Unmarshal([]byte(answer.body), &pr), answer.body)
	require.Len(t, pr.Results, 1)
	assert.Equal(t, pendingStateCanceled, pr.Results[0].State)

	_, err = os.Stat(filepath.Join(dir, "a.txt"))
	assert.True(t, os.IsNotExist(err))
	_, err = os.Stat(filepath.Join(stagedIn(dir), id))
	assert.True(t, os.IsNotExist(err), "the staging is gone")
	_, err = os.Stat(filepath.Join(stagedIn(dir), id+".json"))
	assert.True(t, os.IsNotExist(err), "and its manifest")

	clock.Advance(time.Minute) // the canceled timer must not commit
	st := getWriteIDs(t, ts, "/", id)
	assert.Equal(t, pendingStateCanceled, st[0].State)
	_, err = os.Stat(filepath.Join(dir, "a.txt"))
	assert.True(t, os.IsNotExist(err))
}

func TestUploadUndoAfterCommitSaysCommitted(t *testing.T) {
	dir, _ := writeTestDir(t)
	ws, _ := uploadTestSetup(t, dir, uploadOn) // no delay: committed at once
	ts := uploadTestServer(t, dir, ws)

	a := postUpload(t, ts.URL+"/", map[string]string{"a.txt": "one"})
	id := uploadAnswer(t, a).Uploads[0].ID

	body, err := json.Marshal(writeRequest{Op: "undo", IDs: []string{id}})
	require.NoError(t, err)
	answer := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", string(body), nil)
	var pr pendingResponse
	require.NoError(t, json.Unmarshal([]byte(answer.body), &pr), answer.body)
	require.Len(t, pr.Results, 1)
	assert.Equal(t, pendingStateCommitted, pr.Results[0].State)
}

func TestUploadRecovery(t *testing.T) {
	dir, _ := writeTestDir(t)
	cfg := Write{Enabled: true, Upload: WriteUpload{Enabled: true, Delay: time.Hour}}
	ws, clock := uploadTestSetup(t, dir, cfg)

	// One upload waiting an hour, one whose time has already gone by,
	// one whose folder is gone: a store made over the same dir takes
	// them as they are.
	id, _, _, code, err := ws.uploads.stage(ws, "", "later.txt", strings.NewReader("later"))
	require.NoError(t, err)
	require.Empty(t, code)
	nowID, _, _, code, err := ws.uploads.stage(ws, "", "now.txt", strings.NewReader("now"))
	require.NoError(t, err)
	require.Empty(t, code)

	// Its time gone by while the server was down: the manifest says a
	// commit at once, whatever this test's clock is.
	name := filepath.Join(stagedIn(dir), nowID+uploadManifestExt)
	b, err := os.ReadFile(name) // #nosec G304 -- a path the test itself chose
	require.NoError(t, err)
	var man uploadManifest
	require.NoError(t, json.Unmarshal(b, &man))
	man.CommitAt = clock.Now().Add(-time.Minute)
	b, err = json.Marshal(man)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(name, b, 0o0600))

	gone := filepath.Join(stagedIn(dir), "gone")
	require.NoError(t, os.MkdirAll(gone, 0o0750))
	require.NoError(t, os.WriteFile(filepath.Join(gone, "orphan.txt"), []byte("o"), 0o0600))
	manifest, err := json.Marshal(uploadManifest{Target: filepath.Join(dir, "nope"), Root: stagedIn(dir), Dir: "", Name: "orphan.txt", Size: 1, CommitAt: clock.Now().Add(time.Hour)})
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(filepath.Join(stagedIn(dir), "gone.json"), manifest, 0o0600))

	// The new store: the hour-later one keeps waiting, the past-due
	// one joins at once, and the manifest whose folder is gone stays.
	fresh, _ := uploadTestSetup(t, dir, cfg)
	st := fresh.uploads.status(id, fresh)
	require.Equal(t, pendingStatePending, st.State)
	assert.Positive(t, st.Remaining)
	_, err = os.Stat(filepath.Join(dir, "later.txt"))
	assert.True(t, os.IsNotExist(err), "its hour isn't up")
	_, err = os.Stat(filepath.Join(stagedIn(dir), id, "later.txt"))
	require.NoError(t, err, "and it is still staged")
	_, err = os.Stat(filepath.Join(dir, "now.txt"))
	require.NoError(t, err, "past its time: joined at startup")

	_, err = os.Stat(filepath.Join(stagedIn(dir), "gone", "orphan.txt"))
	require.NoError(t, err, "a manifest whose folder is gone is left")
}

func TestUploadTooBig(t *testing.T) {
	dir, _ := writeTestDir(t)
	cfg := Write{Enabled: true, Upload: WriteUpload{Enabled: true, MaxBytes: 4}}
	ws, _ := uploadTestSetup(t, dir, cfg)
	ts := uploadTestServer(t, dir, ws)

	a := postUpload(t, ts.URL+"/", map[string]string{"big.txt": "too big"})
	require.Equal(t, http.StatusOK, a.status)
	got := uploadAnswer(t, a)
	require.Len(t, got.Uploads, 1)
	assert.False(t, got.Uploads[0].OK)
	assert.Equal(t, "too-big", got.Uploads[0].Error)
	assert.NotEmpty(t, got.Uploads[0].Message)
	entries, err := os.ReadDir(stagedIn(dir))
	require.NoError(t, err)
	assert.Empty(t, entries, "a refused file leaves nothing")

	a = postUpload(t, ts.URL+"/", map[string]string{"ok.txt": "fits"})
	assert.True(t, uploadAnswer(t, a).Uploads[0].OK)
}

func TestUploadChecks(t *testing.T) {
	dir, _ := writeTestDir(t)
	ws, _ := uploadTestSetup(t, dir, uploadOn)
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
	ws, _ := uploadTestSetup(t, dir, Write{Enabled: true, Rename: WriteRename{Enabled: true}})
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
	ws.uploads = newUploadStore([]string{dir}, newFakeClock())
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

func TestUploadStoreUnknownID(t *testing.T) {
	dir, _ := writeTestDir(t)
	ws, _ := uploadTestSetup(t, dir, uploadOn)
	ts := uploadTestServer(t, dir, ws)

	st := getWriteIDs(t, ts, "/", "nope")
	require.Len(t, st, 1)
	assert.Equal(t, pendingStateUnknown, st[0].State)

	body, err := json.Marshal(writeRequest{Op: "undo", IDs: []string{"nope"}})
	require.NoError(t, err)
	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", string(body), nil)
	var pr pendingResponse
	require.NoError(t, json.Unmarshal([]byte(a.body), &pr), a.body)
	require.Len(t, pr.Results, 1)
	assert.Equal(t, pendingStateUnknown, pr.Results[0].State)
}
