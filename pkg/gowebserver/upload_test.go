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
	"bytes"
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"testing"

	gowsTesting "github.com/cloudfra/gowebserver/internal/gowebserver/testing"
	"github.com/google/go-cmp/cmp"
)

func TestUploadHTML(t *testing.T) {
	if len(uploadHTML) < 50 {
		t.Errorf("template/upload/upload.html was not stored")
	}
}

func TestUpload(t *testing.T) {
	ctx := t.Context()
	zipPath := gowsTesting.MustZipFilePath(t)
	tmpDir, closer, err := createTempDirectory()
	if err != nil {
		t.Fatal(err)
	}
	defer closer()

	cfg := &Config{
		Serve: []Serve{
			{
				Source:   tmpDir,
				Endpoint: "/",
			},
		},
		Upload: Serve{
			Source:   tmpDir,
			Endpoint: "/upload",
		},
	}

	baseURL, closer := serveAsync(t, cfg)
	defer closer()
	fp, err := os.Open(zipPath) // #nosec G304 -- a path the test itself chose
	if err != nil {
		t.Fatal(err)
	}
	defer gowsTesting.DeferClose(t, fp)()

	req, err := newUploadFormRequest(ctx, baseURL+"/upload", "test.zip", fp, map[string]string{})
	if err != nil {
		t.Error(err)
	}
	hc := &http.Client{}
	resp, err := hc.Do(req)
	if err != nil {
		t.Error(err)
	}
	if resp == nil {
		t.Fatal("response is nil")
	}
	if resp.StatusCode != 200 {
		t.Errorf("http status code is '%d'", resp.StatusCode)
	}
	if err := resp.Body.Close(); err != nil {
		t.Errorf("cannot close response body, %s", err)
	}

	got := sha256File(t, filepath.Join(tmpDir, "test.zip"))
	want := sha256File(t, zipPath)
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("sha256 upload mismatch (-want +got):\n%s", diff)
	}

	req, err = http.NewRequestWithContext(ctx, http.MethodGet, baseURL+"/upload", nil)
	if err != nil {
		t.Error(err)
	}
	resp, err = hc.Do(req)
	if err != nil {
		t.Error(err)
	}
	if resp == nil {
		t.Fatal("response is nil")
	}
	if resp.StatusCode != 200 {
		t.Errorf("http status code is '%d'", resp.StatusCode)
	}
	if err := resp.Body.Close(); err != nil {
		t.Errorf("cannot close response body, %s", err)
	}
}

// Many files in one request used to keep every file handle open until the
// request ended, because the loop deferred their Close calls to ServeHTTP.
func TestUpload_ManyFilesInOneRequest(t *testing.T) {
	ctx := t.Context()
	tmpDir, closer, err := createTempDirectory()
	if err != nil {
		t.Fatal(err)
	}
	defer closer()

	cfg := &Config{
		Serve: []Serve{
			{
				Source:   tmpDir,
				Endpoint: "/",
			},
		},
		Upload: Serve{
			Source:   tmpDir,
			Endpoint: "/upload",
		},
	}

	baseURL, closer := serveAsync(t, cfg)
	defer closer()

	const count = 100
	body := &bytes.Buffer{}
	writer := multipart.NewWriter(body)
	for i := range count {
		part, err := writer.CreateFormFile(uploadFileFormName, fmt.Sprintf("note-%03d.txt", i))
		if err != nil {
			t.Fatal(err)
		}
		if _, err := fmt.Fprintf(part, "contents of note %03d\n", i); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, baseURL+"/upload", body)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", writer.FormDataContentType())

	hc := &http.Client{}
	resp, err := hc.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer closeLogged(t, resp.Body)

	if resp.StatusCode != http.StatusOK {
		body, err := io.ReadAll(resp.Body)
		t.Fatalf("http status code is '%d' (%q, %v), want %d", resp.StatusCode, body, err, http.StatusOK)
	}

	for i := range count {
		name := fmt.Sprintf("note-%03d.txt", i)
		got, err := os.ReadFile(filepath.Join(tmpDir, name)) // #nosec G304 -- a path the test itself chose
		if err != nil {
			t.Fatal(err)
		}
		want := fmt.Sprintf("contents of note %03d\n", i)
		if diff := cmp.Diff(want, string(got)); diff != "" {
			t.Errorf("uploaded %s mismatch (-want +got):\n%s", name, diff)
		}
	}
}

func TestUpload_CrossOriginRejected(t *testing.T) {
	ctx := t.Context()
	zipPath := gowsTesting.MustZipFilePath(t)
	tmpDir, closer, err := createTempDirectory()
	if err != nil {
		t.Fatal(err)
	}
	defer closer()

	cfg := &Config{
		Serve: []Serve{
			{
				Source:   tmpDir,
				Endpoint: "/",
			},
		},
		Upload: Serve{
			Source:   tmpDir,
			Endpoint: "/upload",
		},
	}

	baseURL, closer := serveAsync(t, cfg)
	defer closer()
	fp, err := os.Open(zipPath) // #nosec G304 -- a path the test itself chose
	if err != nil {
		t.Fatal(err)
	}
	defer gowsTesting.DeferClose(t, fp)()

	req, err := newUploadFormRequest(ctx, baseURL+"/upload", "evil.zip", fp, map[string]string{})
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Origin", "https://evil.example.com")

	hc := &http.Client{}
	resp, err := hc.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer closeLogged(t, resp.Body)

	if resp.StatusCode != http.StatusForbidden {
		t.Errorf("http status code is '%d', want %d", resp.StatusCode, http.StatusForbidden)
	}

	if _, err := os.Stat(filepath.Join(tmpDir, "evil.zip")); !os.IsNotExist(err) {
		t.Errorf("cross-origin upload should not have been written, stat err = %v", err)
	}
}

func sha256File(tb testing.TB, localPath string) string {
	f, err := os.Open(localPath) // #nosec G304 -- a path the test itself chose
	if err != nil {
		tb.Fatal(err)
	}
	defer gowsTesting.DeferClose(tb, f)()

	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		tb.Fatal(err)
	}

	return fmt.Sprintf("%x", h.Sum(nil))
}

// https://matt.aimonetti.net/posts/2013-07-golang-multipart-file-upload-example/
func newUploadFormRequest(ctx context.Context, requestURL string, fileName string, reader io.Reader, formEntries map[string]string) (*http.Request, error) {
	body := &bytes.Buffer{}
	writer := multipart.NewWriter(body)

	part, err := writer.CreateFormFile(uploadFileFormName, fileName)
	if err != nil {
		return nil, err
	}

	bytesRead, err := io.Copy(part, reader)
	if err != nil {
		return nil, err
	}
	slog.Info("bytes read", "bytesRead", bytesRead)

	for k, v := range formEntries {
		err = writer.WriteField(k, v)
		if err != nil {
			return nil, err
		}
	}

	err = writer.Close()
	if err != nil {
		return nil, err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, requestURL, body)
	if err != nil {
		return nil, err
	}

	req.Header.Set("Content-Type", writer.FormDataContentType())

	return req, nil
}
