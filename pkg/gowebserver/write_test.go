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
	"archive/zip"
	"bytes"
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/cloudfra/ufs"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// deleteOn is a write configuration with delete on.
var deleteOn = Write{Enabled: true, Delete: WriteDelete{Enabled: true}}

// writeTestDir makes a folder to serve, with the trash in a folder of its
// own (XDG_DATA_HOME), and returns both.
func writeTestDir(t *testing.T) (dir, data string) {
	t.Helper()
	data = t.TempDir()
	t.Setenv("XDG_DATA_HOME", data)
	return t.TempDir(), data
}

// writeTestServer serves dir as the server does with cfg: in ufs's trash
// mode when delete is on and the folder can be, with the write handler
// when cfg is enabled.
func writeTestServer(t *testing.T, dir string, cfg Write, mc *monitoringContext) *httptest.Server {
	t.Helper()
	var ws *writeSetup
	if cfg.Enabled {
		ws = &writeSetup{cfg: cfg, mounts: map[string]string{"": mountReason(dir)}, locals: map[string]string{"": dir}}
	}
	return writeTestServerSpec(t, dir, ws, mc)
}

// writeTestServerSpec serves dir with the write setup ws as given.
func writeTestServerSpec(t *testing.T, dir string, ws *writeSetup, mc *monitoringContext) *httptest.Server {
	t.Helper()
	spec := dir
	if ws != nil && ws.cfg.DeleteOn() {
		if uri, ok := trashURI(dir); ok {
			spec = uri
		}
	}
	h, closeFS, err := newHandlerFromFS(spec, mc, nil, nil, ws, nil)
	require.NoError(t, err)
	ts := httptest.NewServer(h)
	t.Cleanup(func() {
		ts.Close()
		assert.NoError(t, closeFS())
	})
	return ts
}

func writeFile(t *testing.T, name, content string) {
	t.Helper()
	require.NoError(t, os.MkdirAll(filepath.Dir(name), 0o0750))
	require.NoError(t, os.WriteFile(name, []byte(content), 0o0600))
}

type writeAnswer struct {
	status      int
	contentType string
	allow       string
	body        string
}

// postWrite posts body to url with the JSON content type and headers.
func postWrite(t *testing.T, method, url, contentType, body string, headers map[string]string) writeAnswer {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), method, url, strings.NewReader(body))
	require.NoError(t, err)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	b, err := io.ReadAll(resp.Body)
	require.NoError(t, err)
	require.NoError(t, resp.Body.Close())
	return writeAnswer{status: resp.StatusCode, contentType: resp.Header.Get("Content-Type"), allow: resp.Header.Get("Allow"), body: string(b)}
}

func deleteBody(t *testing.T, paths ...string) string {
	t.Helper()
	b, err := json.Marshal(writeRequest{Op: "delete", Paths: paths})
	require.NoError(t, err)
	return string(b)
}

// writeError is the error document of a refused request.
func writeError(t *testing.T, a writeAnswer) map[string]string {
	t.Helper()
	var got map[string]string
	require.NoError(t, json.Unmarshal([]byte(a.body), &got), a.body)
	return got
}

func TestWriteMethod(t *testing.T) {
	dir, _ := writeTestDir(t)
	ts := writeTestServer(t, dir, deleteOn, nil)
	a := postWrite(t, http.MethodPut, ts.URL+"/?write", "application/json", deleteBody(t, "a.txt"), nil)
	assert.Equal(t, http.StatusMethodNotAllowed, a.status)
	assert.Equal(t, "GET, POST", a.allow)
}

func TestWriteStatusChecks(t *testing.T) {
	dir, _ := writeTestDir(t)
	ts, _, _ := queuedTestServer(t, dir, 15*time.Second, nil)

	a := postWrite(t, http.MethodGet, ts.URL+"/?write&ids=x", "", "", map[string]string{"Sec-Fetch-Site": "cross-site"})
	assert.Equal(t, http.StatusForbidden, a.status)
	assert.Equal(t, map[string]string{"error": "cross-origin"}, writeError(t, a))

	a = postWrite(t, http.MethodPut, ts.URL+"/?write&ids=x", "", "", nil)
	assert.Equal(t, http.StatusMethodNotAllowed, a.status)
	assert.Equal(t, "GET, POST", a.allow)

	many := make([]string, maxWritePaths+1)
	for i := range many {
		many[i] = "x"
	}
	a = postWrite(t, http.MethodGet, ts.URL+"/?write&ids="+strings.Join(many, ","), "", "", nil)
	assert.Equal(t, http.StatusBadRequest, a.status)
	assert.Equal(t, map[string]string{"error": "invalid"}, writeError(t, a))
	b, err := json.Marshal(writeRequest{Op: "undo", IDs: many})
	require.NoError(t, err)
	a = postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", string(b), nil)
	assert.Equal(t, http.StatusBadRequest, a.status)

	a = postWrite(t, http.MethodGet, ts.URL+"/?write", "", "", nil)
	assert.Equal(t, http.StatusBadRequest, a.status, "no ids")
	// Nor is an undo of nothing (it would count as one that worked).
	for _, body := range []string{`{"op":"undo"}`, `{"op":"undo","ids":[]}`} {
		a = postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", body, nil)
		assert.Equal(t, http.StatusBadRequest, a.status, body)
		assert.Equal(t, map[string]string{"error": "invalid"}, writeError(t, a), body)
	}

	assert.Equal(t, []pendingStatus{{ID: "nope", State: "unknown"}}, writeStatus(t, ts, "/", "nope"))
	assert.Equal(t, []pendingStatus{{ID: "nope", State: "unknown"}}, undoWrite(t, ts, "/", "nope"))

	// Undo is a delete's: with delete off, it's refused.
	off := writeTestServer(t, dir, Write{Enabled: true}, nil)
	a = postWrite(t, http.MethodPost, off.URL+"/?write", "application/json", `{"op":"undo","ids":["x"]}`, nil)
	assert.Equal(t, http.StatusForbidden, a.status)
	assert.Equal(t, map[string]string{"error": "disabled"}, writeError(t, a))
}

// An id is known only to the handler that queued it.
func TestWriteStatusScope(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "a.txt"), "a")
	ts, ws, _ := queuedTestServer(t, dir, 15*time.Second, nil)
	other := &writeSetup{cfg: ws.cfg, mounts: ws.mounts, queue: ws.queue}
	ts2 := writeTestServerSpec(t, dir, other, nil)

	id := postDelete(t, ts, "/", "a.txt")[0].ID
	assert.Equal(t, []pendingStatus{{ID: id, State: "unknown"}}, writeStatus(t, ts2, "/", id))
	assert.Equal(t, []pendingStatus{{ID: id, State: "unknown"}}, undoWrite(t, ts2, "/", id))
	assert.Equal(t, "pending", writeStatus(t, ts, "/", id)[0].State)
}

func TestWriteContentType(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "a.txt"), "a")
	ts := writeTestServer(t, dir, deleteOn, nil)
	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "text/plain", deleteBody(t, "a.txt"), nil)
	assert.Equal(t, http.StatusUnsupportedMediaType, a.status)
	assert.FileExists(t, filepath.Join(dir, "a.txt"))

	// Parameters are allowed.
	a = postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json; charset=utf-8", deleteBody(t, "missing"), nil)
	assert.Equal(t, http.StatusOK, a.status, a.body)
}

func TestWriteCrossOrigin(t *testing.T) {
	dir, _ := writeTestDir(t)
	for _, tc := range []struct {
		name    string
		headers map[string]string
		allowed []string
		want    int
	}{
		{"cross-site fetch", map[string]string{"Sec-Fetch-Site": "cross-site"}, nil, http.StatusForbidden},
		{"same-site fetch", map[string]string{"Sec-Fetch-Site": "same-site"}, nil, http.StatusForbidden},
		{"same-origin fetch through a proxy", map[string]string{"Sec-Fetch-Site": "same-origin", "Origin": "https://proxy.example"}, nil, http.StatusOK},
		{"origin elsewhere", map[string]string{"Origin": "https://evil.example"}, nil, http.StatusForbidden},
		{"origin allowed", map[string]string{"Origin": "https://evil.example"}, []string{"https://EVIL.example"}, http.StatusOK},
		{"origin allowed with another scheme", map[string]string{"Origin": "http://evil.example"}, []string{"https://evil.example"}, http.StatusForbidden},
		{"origin is the host", map[string]string{"Origin": "http://{host}"}, nil, http.StatusOK},
		{"null origin", map[string]string{"Origin": "null"}, nil, http.StatusForbidden},
		{"neither", nil, nil, http.StatusOK},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg := deleteOn
			cfg.AllowedOrigins = tc.allowed
			ts := writeTestServer(t, dir, cfg, nil)
			headers := map[string]string{}
			for k, v := range tc.headers {
				headers[k] = strings.ReplaceAll(v, "{host}", strings.TrimPrefix(ts.URL, "http://"))
			}
			a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", deleteBody(t, "missing"), headers)
			assert.Equal(t, tc.want, a.status, a.body)
			if tc.want == http.StatusForbidden {
				assert.Equal(t, map[string]string{"error": "cross-origin"}, writeError(t, a))
			}
		})
	}
}

func TestWriteDisabled(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "a.txt"), "a")
	ts := writeTestServer(t, dir, Write{Enabled: true}, nil)
	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", deleteBody(t, "a.txt"), nil)
	assert.Equal(t, http.StatusForbidden, a.status)
	assert.Equal(t, map[string]string{"error": "disabled"}, writeError(t, a))
	assert.FileExists(t, filepath.Join(dir, "a.txt"))

	// An operation there isn't.
	a = postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", `{"op":"shred","paths":["a.txt"]}`, nil)
	assert.Equal(t, http.StatusBadRequest, a.status)
	assert.Equal(t, map[string]string{"error": "invalid"}, writeError(t, a))
	assert.FileExists(t, filepath.Join(dir, "a.txt"))
}

func TestWriteInvalidRequest(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "a.txt"), "a")
	ts := writeTestServer(t, dir, deleteOn, nil)
	many := make([]string, maxWritePaths+1)
	for i := range many {
		many[i] = "a.txt"
	}
	for name, body := range map[string]string{
		"not JSON":       `{"op":`,
		"too many paths": deleteBody(t, many...),
		"too large":      `{"op":"delete","paths":["` + strings.Repeat("x", maxWriteBody) + `"]}`,
	} {
		a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", body, nil)
		assert.Equal(t, http.StatusBadRequest, a.status, name)
		assert.Equal(t, map[string]string{"error": "invalid"}, writeError(t, a), name)
	}
	assert.FileExists(t, filepath.Join(dir, "a.txt"))

	// A folder path no folder can have.
	a := postWrite(t, http.MethodPost, ts.URL+"/x%5Cy/?write", "application/json", deleteBody(t, "a.txt"), nil)
	assert.Equal(t, http.StatusBadRequest, a.status)
	assert.Equal(t, map[string]string{"error": "invalid"}, writeError(t, a))
}

// makeZip writes a zip archive holding files (name to content).
func makeZip(t *testing.T, name string, files map[string]string) {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for n, content := range files {
		w, err := zw.Create(n)
		require.NoError(t, err)
		_, err = w.Write([]byte(content))
		require.NoError(t, err)
	}
	require.NoError(t, zw.Close())
	require.NoError(t, os.WriteFile(name, buf.Bytes(), 0o0600))
}

func TestWriteReadOnly(t *testing.T) {
	dir, _ := writeTestDir(t)
	makeZip(t, filepath.Join(dir, "archive.zip"), map[string]string{"sub/f.txt": "f", "top.txt": "t"})
	ts := writeTestServer(t, dir, deleteOn, nil)
	for _, folder := range []string{"/archive.zip.d/", "/archive.zip.d/sub/"} {
		a := postWrite(t, http.MethodPost, ts.URL+folder+"?write", "application/json", deleteBody(t, "top.txt", "f.txt"), nil)
		assert.Equal(t, http.StatusForbidden, a.status, folder)
		assert.Equal(t, map[string]string{"error": "read-only", "reason": "archive"}, writeError(t, a), folder)
	}
	assert.FileExists(t, filepath.Join(dir, "archive.zip"))

	// A mount of a git repository, beside a writable root.
	ws := &writeSetup{cfg: deleteOn, mounts: map[string]string{"": "", "g": "git"}}
	ts = writeTestServerSpec(t, dir, ws, nil)
	a := postWrite(t, http.MethodPost, ts.URL+"/g/?write", "application/json", deleteBody(t, "x"), nil)
	assert.Equal(t, http.StatusForbidden, a.status)
	assert.Equal(t, map[string]string{"error": "read-only", "reason": "git"}, writeError(t, a))
}

// A local folder ufs can't open in trash mode ('#' in its path) is
// opened without it, so nothing in it may be removed.
func TestWriteReadOnlyUnsupported(t *testing.T) {
	_, data := writeTestDir(t)
	dir := filepath.Join(t.TempDir(), "a#b")
	writeFile(t, filepath.Join(dir, "a.txt"), "a")
	require.Equal(t, "unsupported", mountReason(dir))
	ts := writeTestServer(t, dir, deleteOn, nil)
	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", deleteBody(t, "a.txt"), nil)
	assert.Equal(t, http.StatusForbidden, a.status)
	assert.Equal(t, map[string]string{"error": "read-only", "reason": "unsupported"}, writeError(t, a))
	assert.FileExists(t, filepath.Join(dir, "a.txt"))
	assert.NoDirExists(t, filepath.Join(data, "Trash"))
}

func TestWriteNotAFolder(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "a.txt"), "contents")
	ts := writeTestServer(t, dir, deleteOn, nil)
	a := postWrite(t, http.MethodPost, ts.URL+"/a.txt?write", "application/json", deleteBody(t, "a.txt"), nil)
	assert.Equal(t, http.StatusOK, a.status)
	assert.Equal(t, "contents", a.body)
	assert.FileExists(t, filepath.Join(dir, "a.txt"))

	// Without ?write, a folder is the base's too.
	a = postWrite(t, http.MethodPost, ts.URL+"/", "application/json", deleteBody(t, "a.txt"), nil)
	assert.NotContains(t, a.contentType, "application/json")
	assert.FileExists(t, filepath.Join(dir, "a.txt"))
}

func TestWriteOffNoHandler(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "a.txt"), "a")
	off := writeTestServer(t, dir, Write{}, nil)
	a := postWrite(t, http.MethodPost, off.URL+"/?write", "application/json", deleteBody(t, "a.txt"), nil)
	b := postWrite(t, http.MethodGet, off.URL+"/", "", "", nil)
	assert.Equal(t, b.status, a.status)
	assert.Equal(t, b.contentType, a.contentType)
	assert.NotContains(t, a.contentType, "application/json")
	assert.FileExists(t, filepath.Join(dir, "a.txt"))
}

// The point where another folder is mounted isn't a name in this one.
func TestWriteMountPoint(t *testing.T) {
	root, _ := writeTestDir(t)
	other := t.TempDir()
	writeFile(t, filepath.Join(other, "x.txt"), "x")
	ws := &writeSetup{cfg: deleteOn, mounts: map[string]string{"": "", "m": ""}}
	ts := writeTestServerSpec(t, root, ws, nil)
	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", deleteBody(t, "m"), nil)
	require.Equal(t, http.StatusOK, a.status, a.body)
	assert.Equal(t, []writeResult{{Path: "m", Error: "read-only", Message: writeMessages["read-only"]}}, deleteResults(t, a))
	assert.FileExists(t, filepath.Join(other, "x.txt"))
}

// mustUFS opens dir with ufs, closed when the test ends.
func mustUFS(t *testing.T, dir string) fs.FS {
	t.Helper()
	fsys, err := ufs.New(t.Context(), dir)
	require.NoError(t, err)
	t.Cleanup(func() { assert.NoError(t, fsys.Close()) })
	return fsys
}

func deleteResults(t *testing.T, a writeAnswer) []writeResult {
	t.Helper()
	require.Equal(t, http.StatusOK, a.status, a.body)
	assert.Equal(t, "application/json", a.contentType)
	var got writeResponse
	require.NoError(t, json.Unmarshal([]byte(a.body), &got), a.body)
	return got.Results
}

func TestFolderReason(t *testing.T) {
	dir, _ := writeTestDir(t)
	makeZip(t, filepath.Join(dir, "x.zip"), map[string]string{"s/f": "f"})
	ws := &writeSetup{cfg: deleteOn, mounts: map[string]string{"": "", "e": "archive", "a/b": "proxy", "u": "unsupported"}}
	fsys := mustUFS(t, dir)
	for dir, want := range map[string]string{
		"":           "",
		"d":          "",
		"x.zip.d":    "archive",
		"x.zip.d/s":  "archive",
		"e":          "archive",
		"e/deeper":   "archive",
		"a/b":        "proxy",
		"a/b/c":      "proxy",
		"a":          "",
		"u/x":        "unsupported",
		"uu":         "",
		"x.zip.dd/s": "",
	} {
		assert.Equal(t, want, folderReason(fsys, ws, dir), dir)
	}
	// Without a mount for the root, nothing is known to be writable.
	assert.Equal(t, "unsupported", folderReason(fsys, &writeSetup{cfg: deleteOn, mounts: map[string]string{"e": ""}}, "d"))
}
