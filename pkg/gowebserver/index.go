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
	"log/slog"
	"net/http"
	"strings"
	"time"
)

type indexHTTPHandler struct {
	page []byte
	// folders is the answer to "/?folders": the serve paths, in the
	// order they were configured, which is the order the page lists
	// them in.
	folders []subfolder
}

func newIndexHTTPHandler(servePaths []string) (*indexHTTPHandler, error) {
	params, folders := indexReport(servePaths)
	w := &bytes.Buffer{}
	slog.Debug("newIndexHTTPHandler", "params", params)
	if err := executeTemplate(customIndexHTML, params, w); err != nil {
		return nil, err
	}

	return &indexHTTPHandler{
		page:    w.Bytes(),
		folders: folders,
	}, nil
}

// indexReport is the page that lists servePaths, and the answer to
// "/?folders".
func indexReport(servePaths []string) (*customIndexReport, []subfolder) {
	entries := make([]*DirEntry, len(servePaths))
	folders := make([]subfolder, len(servePaths))
	for idx, servePath := range servePaths {
		folders[idx] = subfolder{Name: strings.Trim(servePath, "/")}
		entries[idx] = &DirEntry{
			Name:      strings.Trim(servePath, "/"),
			IsDir:     true,
			IsArchive: false,
			IconClass: "folder",
			ModTime:   time.Time{},
		}
	}
	return &customIndexReport{
		Root:             "/",
		RootName:         "/",
		DirEntries:       entries,
		SortBy:           "name",
		UseTimestamp:     false,
		HasNonMediaEntry: true,
	}, folders
}

func (h *indexHTTPHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/" && r.URL.Query().Has("folders") {
		writeSubfolders(w, h.folders)
		return
	}
	w.Header().Add("Content-Type", "text/html")
	if _, err := w.Write(h.page); err != nil { // #nosec G705 -- the page is built once, from the configured servePaths, not from a request
		slog.Warn("cannot write index response", "error", err)
	}
}
