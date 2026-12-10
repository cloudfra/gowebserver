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
	_ "embed"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	gowsTesting "github.com/cloudfra/gowebserver/internal/gowebserver/testing"
	"github.com/google/go-cmp/cmp"
)

//go:embed testdata/test-modernindex.html
var testModernIndexHTML []byte

//go:embed testdata/test-modernindex-write.html
var testModernIndexWriteHTML []byte

func TestIndexHTTPHandlerServeHTTP(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	const sourceFile = "pkg/gowebserver/testdata/test-modernindex.html"

	h, err := newIndexHTTPHandler([]string{"/ok", "/abc"})
	if err != nil {
		t.Fatal(err)
	}
	hs := httptest.NewServer(h)
	defer hs.Close()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, hs.URL+"/", nil)
	if err != nil {
		t.Fatalf("cannot create request for %s, %s", hs.URL+"/", err)
	}
	resp, err := hs.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer gowsTesting.DeferClose(t, resp.Body)()

	data, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Error(err)
	}

	if diff := cmp.Diff(string(testModernIndexHTML), string(data)); diff != "" {
		t.Errorf("index mismatch (-want +got):\n%s", diff)

		t.Errorf("Wanted:\n%s", string(testModernIndexHTML))
		t.Errorf("Got:\n%s", string(data))
		baseFile := filepath.Base(sourceFile)
		dir, err := os.MkdirTemp("", baseFile)
		if err != nil {
			t.Errorf("cannot create directory %q, %s", dir, err)
		} else {
			outputFile := filepath.Join(os.TempDir(), baseFile)
			gowsTesting.MustFile(t, outputFile, data)
			t.Errorf("Fix the HTML mismatch\ncp %s %s", outputFile, sourceFile)
		}
	}
}

// The same page with write.enabled and write.delete.enabled on, as a
// writable folder's listing is.
func TestIndexHTMLWrite(t *testing.T) {
	t.Parallel()
	const sourceFile = "pkg/gowebserver/testdata/test-modernindex-write.html"

	params, _ := indexReport([]string{"/ok", "/abc"})
	params.Write = &pageWrite{Ops: pageWriteOps{Delete: deleteOn.DeleteOn()}, Undo: 15000, Pending: []pendingStatus{}, ReadOnly: false}
	var buf bytes.Buffer
	if err := executeTemplate(customIndexHTML, params, &buf); err != nil {
		t.Fatal(err)
	}
	data := buf.Bytes()

	if diff := cmp.Diff(string(testModernIndexWriteHTML), string(data)); diff != "" {
		t.Errorf("index mismatch (-want +got):\n%s", diff)
		outputFile := filepath.Join(os.TempDir(), filepath.Base(sourceFile))
		gowsTesting.MustFile(t, outputFile, data)
		t.Errorf("Fix the HTML mismatch\ncp %s %s", outputFile, sourceFile)
	}
}
