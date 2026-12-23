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
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// webDAVPropFindBody is the PROPFIND request body a real client sends,
// asking for every property of the target.
const webDAVPropFindBody = `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:allprop/></d:propfind>`

// webDAVTree is a directory with a file and a subfolder for WebDAV
// requests to work on, and the handler that serves it.
func webDAVTree(t *testing.T, readOnly bool) (string, http.Handler) {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "hello.txt"), []byte("hello webdav\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(dir, "sub"), 0o700); err != nil {
		t.Fatal(err)
	}
	h, err := newWebDAVHandler("", dir, readOnly, nil)
	if err != nil {
		t.Fatal(err)
	}
	return dir, h
}

// webDAVDo sends one WebDAV request to h and returns the answer.
func webDAVDo(tb testing.TB, h http.Handler, method, target, body string, headers map[string]string) *httptest.ResponseRecorder {
	tb.Helper()
	req := httptest.NewRequestWithContext(tb.Context(), method, target, strings.NewReader(body))
	req.Header.Set("Depth", "1")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestWebDAVPropFind(t *testing.T) {
	_, h := webDAVTree(t, false)
	rec := webDAVDo(t, h, "PROPFIND", "/", webDAVPropFindBody, nil)
	if rec.Code != http.StatusMultiStatus {
		t.Fatalf("PROPFIND / = %d, want %d: %s", rec.Code, http.StatusMultiStatus, rec.Body)
	}
	body := rec.Body.String()
	if !strings.Contains(body, "multistatus") {
		t.Errorf("PROPFIND answered without multistatus:\n%s", body)
	}
	for _, name := range []string{"hello.txt", "sub"} {
		if !strings.Contains(body, name) {
			t.Errorf("PROPFIND lacks %s:\n%s", name, body)
		}
	}
}

func TestWebDAVGet(t *testing.T) {
	_, h := webDAVTree(t, false)
	rec := webDAVDo(t, h, http.MethodGet, "/hello.txt", "", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /hello.txt = %d, want %d: %s", rec.Code, http.StatusOK, rec.Body)
	}
	if got := rec.Body.String(); got != "hello webdav\n" {
		t.Errorf("GET body = %q, want the file's contents", got)
	}
}

func TestWebDAVPut(t *testing.T) {
	dir, h := webDAVTree(t, false)
	rec := webDAVDo(t, h, http.MethodPut, "/sub/new.txt", "written over webdav", nil)
	if rec.Code != http.StatusCreated && rec.Code != http.StatusOK {
		t.Fatalf("PUT /sub/new.txt = %d, want 200 or 201: %s", rec.Code, rec.Body)
	}
	got := readAt(t, filepath.Join(dir, "sub", "new.txt"))
	if string(got) != "written over webdav" {
		t.Errorf("the file on disk = %q, want what was put", got)
	}
}

func TestWebDAVDelete(t *testing.T) {
	dir, h := webDAVTree(t, false)
	rec := webDAVDo(t, h, http.MethodDelete, "/hello.txt", "", nil)
	if rec.Code != http.StatusNoContent && rec.Code != http.StatusOK {
		t.Fatalf("DELETE /hello.txt = %d, want 200 or 204: %s", rec.Code, rec.Body)
	}
	if _, err := os.Stat(filepath.Join(dir, "hello.txt")); !os.IsNotExist(err) {
		t.Errorf("hello.txt is still there: %v", err)
	}
}

// The methods that change the tree answer 403 in read-only mode; the
// ones that only look are served.
func TestWebDAVReadOnly(t *testing.T) {
	_, h := webDAVTree(t, true)
	for _, tc := range []struct {
		method  string
		target  string
		body    string
		headers map[string]string
	}{
		{method: http.MethodPut, target: "/new.txt", body: "no"},
		{method: http.MethodDelete, target: "/hello.txt"},
		{method: "MKCOL", target: "/newdir"},
		{method: "PROPPATCH", target: "/hello.txt", body: `<?xml version="1.0" encoding="utf-8"?><d:propertyupdate xmlns:d="DAV:"><d:set><d:prop><x xmlns="urn:x"/></d:prop></d:set></d:propertyupdate>`},
		{method: "MOVE", target: "/hello.txt", headers: map[string]string{"Destination": "/moved.txt"}},
		{method: "COPY", target: "/hello.txt", headers: map[string]string{"Destination": "/copied.txt"}},
	} {
		rec := webDAVDo(t, h, tc.method, tc.target, tc.body, tc.headers)
		if rec.Code != http.StatusForbidden {
			t.Errorf("read-only %s %s = %d, want 403: %s", tc.method, tc.target, rec.Code, rec.Body)
		}
	}
	rec := webDAVDo(t, h, http.MethodGet, "/hello.txt", "", nil)
	if rec.Code != http.StatusOK {
		t.Errorf("read-only GET /hello.txt = %d, want 200", rec.Code)
	}
	rec = webDAVDo(t, h, "PROPFIND", "/", webDAVPropFindBody, nil)
	if rec.Code != http.StatusMultiStatus {
		t.Errorf("read-only PROPFIND / = %d, want 207", rec.Code)
	}
}

// WebDAV wants a real filesystem, so the first local directory is
// mounted and archives, git repositories and HTTP servers are passed
// over.
func TestWebDAVSource(t *testing.T) {
	dir := t.TempDir()
	zip := filepath.Join(dir, "archive.zip")
	if err := os.WriteFile(zip, []byte("not really a zip"), 0o600); err != nil {
		t.Fatal(err)
	}

	serve := []servePath{
		{localPath: "https://example.com", httpPath: "/proxy"},
		{localPath: filepath.Join(dir, "missing"), httpPath: "/missing"},
		{localPath: zip, httpPath: "/zip"},
		{localPath: filepath.Join(t.TempDir(), "fixture.git"), httpPath: "/git"},
		{localPath: dir, httpPath: "/"},
	}
	got, ok := webDAVSource(serve)
	if !ok || got != dir {
		t.Errorf("webDAVSource() = %q, %v, want %q, true", got, ok, dir)
	}

	if got, ok := webDAVSource(serve[:4]); ok {
		t.Errorf("webDAVSource() with no local directory = %q, true", got)
	}
}

func TestWebDAVHandlerNeedsDirectory(t *testing.T) {
	if _, err := newWebDAVHandler("", filepath.Join(t.TempDir(), "missing"), false, nil); err == nil {
		t.Error("newWebDAVHandler() took a path that isn't a directory")
	}
	zip := filepath.Join(t.TempDir(), "archive.zip")
	if err := os.WriteFile(zip, []byte("not a directory"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := newWebDAVHandler("", zip, true, nil); err == nil {
		t.Error("newWebDAVHandler() took a file")
	}
}

// The full server: WebDAV is served at its path prefix, its requests are
// measured as webdav, and it goes through auth like every other endpoint.
func TestServeWebDAV(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "hello.txt"), []byte("hello webdav\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	baseURL, closer := serveAsync(t, &Config{
		Serve:      []Serve{{Source: dir, Endpoint: "/"}},
		WebDAV:     WebDAV{Enabled: true},
		Auth:       Auth{Username: "files", Password: "hunter2"},
		Monitoring: Monitoring{Metrics: Metrics{Enabled: true, Path: "/metrics"}},
	})
	defer closer()

	dav := func(method, target, body string, auth bool) *http.Response {
		t.Helper()
		req, err := http.NewRequestWithContext(t.Context(), method, baseURL+target, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Depth", "1")
		if auth {
			req.SetBasicAuth("files", "hunter2")
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return resp
	}

	resp := dav("PROPFIND", "/webdav/", webDAVPropFindBody, false)
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	if err := resp.Body.Close(); err != nil {
		t.Error(err)
	}
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("WebDAV without a credential = %d, want 401: %s", resp.StatusCode, body)
	}

	resp = dav("PROPFIND", "/webdav/", webDAVPropFindBody, true)
	body, err = io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	if err := resp.Body.Close(); err != nil {
		t.Error(err)
	}
	if resp.StatusCode != http.StatusMultiStatus {
		t.Fatalf("WebDAV PROPFIND = %d, want 207: %s", resp.StatusCode, body)
	}
	if !strings.Contains(string(body), "hello.txt") {
		t.Errorf("PROPFIND lacks hello.txt:\n%s", body)
	}

	resp = dav(http.MethodPut, "/webdav/put.txt", "put over the wire", true)
	if err := resp.Body.Close(); err != nil {
		t.Error(err)
	}
	if resp.StatusCode != http.StatusCreated && resp.StatusCode != http.StatusOK {
		t.Errorf("PUT = %d, want 200 or 201", resp.StatusCode)
	}
	if _, err := os.Stat(filepath.Join(dir, "put.txt")); err != nil {
		t.Errorf("the put file isn't on disk: %v", err)
	}

	metrics := get(t, baseURL+"/metrics")
	if !strings.Contains(metrics, `handler="webdav"`) {
		t.Errorf("the metrics don't count the WebDAV requests:\n%s", metrics)
	}
}

// TestServeWebDAVPaths checks that the paths in a request's headers and in
// answers are those of the server, under the path WebDAV is served at.
func TestServeWebDAVPaths(t *testing.T) {
	for _, davPath := range []string{"", "/files/dav"} {
		dir := t.TempDir()
		writeFile(t, filepath.Join(dir, "hello.txt"), "hello webdav\n")
		writeFile(t, filepath.Join(dir, "sub", "old.txt"), "old\n")
		baseURL, closer := serveAsync(t, &Config{
			Serve:  []Serve{{Source: dir, Endpoint: "/"}},
			WebDAV: WebDAV{Enabled: true, Path: davPath},
		})
		defer closer()
		root := strings.TrimSuffix(normalizeHTTPPath(davPath), "/")
		if root == "" {
			root = "/webdav"
		}

		do := func(method, target string, headers map[string]string) (int, string) {
			t.Helper()
			req, err := http.NewRequestWithContext(t.Context(), method, baseURL+target, nil)
			mustNoError(t, err)
			for k, v := range headers {
				req.Header.Set(k, v)
			}
			resp, err := http.DefaultClient.Do(req)
			mustNoError(t, err)
			defer closeLogged(t, resp.Body)
			body, err := io.ReadAll(resp.Body)
			mustNoError(t, err)
			return resp.StatusCode, string(body)
		}

		for _, tc := range []struct {
			method, from, to string
			headers          map[string]string
			want             int
			body             string
		}{
			{method: "COPY", from: "/hello.txt", to: "/sub/copied file.txt", want: http.StatusCreated, body: "hello webdav\n"},
			{method: "COPY", from: "/hello.txt", to: "/sub/old.txt", want: http.StatusNoContent, body: "hello webdav\n"},
			{method: "COPY", from: "/sub", to: "/copied", want: http.StatusCreated},
			{method: "MOVE", from: "/hello.txt", to: "/sub/moved.txt", want: http.StatusCreated, body: "hello webdav\n"},
			{method: "MOVE", from: "/copied", to: "/moved", want: http.StatusCreated},
		} {
			to := (&url.URL{Path: root + tc.to}).String()
			status, body := do(tc.method, root+tc.from, map[string]string{"Destination": baseURL + to})
			if status != tc.want {
				t.Errorf("%s %s to %s = %d %q, want %d", tc.method, root+tc.from, to, status, body, tc.want)
				continue
			}
			if tc.body != "" {
				expectEqual(t, tc.body, string(readInRoot(t, dir, strings.TrimPrefix(tc.to, "/"))), tc.method+" "+tc.to)
			}
			_, err := os.Stat(filepath.Join(dir, tc.from))
			if moved := os.IsNotExist(err); moved != (tc.method == "MOVE") {
				t.Errorf("%s %s: the source is gone = %v", tc.method, tc.from, moved)
			}
		}

		status, _ := do("MOVE", root+"/sub/moved.txt", map[string]string{"Destination": baseURL + "/elsewhere/moved.txt"})
		expectEqual(t, http.StatusNotFound, status, "MOVE out of WebDAV")

		status, body := do("PROPFIND", root+"/sub/", map[string]string{"Depth": "1"})
		expectEqual(t, http.StatusMultiStatus, status, "PROPFIND")
		for _, href := range []string{root + "/sub/", root + "/sub/moved.txt"} {
			if !strings.Contains(body, "<D:href>"+href+"</D:href>") {
				t.Errorf("PROPFIND %s/sub/ lacks the path %s:\n%s", root, href, body)
			}
		}
	}
}
