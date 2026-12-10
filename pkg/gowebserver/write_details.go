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
	"encoding/json"
	"io/fs"
	"log/slog"
	"mime"
	"net/http"
	"path"
	"strings"
	"time"
)

// maxDetailsNames is the most names one POST FOLDER/?details may give.
const maxDetailsNames = 200

// detailsHandler answers POST FOLDER/?details, the facts the select mode
// shows under each item; everything else goes to base. It's a read, so a
// folder that can't be written still answers.
type detailsHandler struct {
	base http.Handler
	fsys fs.FS
	ws   *writeSetup
	info *mediaInfoHandler
}

// newDetailsHandler answers POST FOLDER/?details for fsys, as set up by
// ws, with the details info makes (cached), and passes everything else to
// base.
func newDetailsHandler(base http.Handler, fsys fs.FS, ws *writeSetup, info *mediaInfoHandler) http.Handler {
	return &detailsHandler{base: base, fsys: fsys, ws: ws, info: info}
}

type detailsRequest struct {
	Names []string `json:"names"`
}

// detailsResult is one name's facts. Absent fields are unknown; a folder
// has only its name.
type detailsResult struct {
	Name     string  `json:"name"`
	Size     *int64  `json:"size,omitempty"`
	W        int     `json:"w,omitempty"`
	H        int     `json:"h,omitempty"`
	Duration float64 `json:"duration,omitempty"` // seconds
	Bitrate  int64   `json:"bitrate,omitempty"`  // bits per second
	Taken    string  `json:"taken,omitempty"`    // RFC 3339
	Error    string  `json:"error,omitempty"`    // not-found or invalid
}

func (h *detailsHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	folder := r.URL.Path == "" || strings.HasSuffix(r.URL.Path, "/")
	if !folder || !r.URL.Query().Has("details") {
		h.base.ServeHTTP(w, r)
		return
	}
	setRequestHandler(r, handlerDetails)
	start := time.Now()
	fail := func(status int, code string) {
		if diagEnabled() {
			diagEvent("server", "details", map[string]any{"why": code, "ms": time.Since(start).Milliseconds()})
		}
		if status == http.StatusMethodNotAllowed {
			w.Header().Set("Allow", "POST")
		}
		writeJSON(w, status, map[string]string{"error": code})
	}
	if r.Method != http.MethodPost {
		fail(http.StatusMethodNotAllowed, "method")
		return
	}
	if mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err != nil || mt != "application/json" {
		fail(http.StatusUnsupportedMediaType, "content-type")
		return
	}
	if !sameOrigin(r, h.ws.cfg.AllowedOrigins) {
		fail(http.StatusForbidden, "cross-origin")
		return
	}
	dir := strings.Trim(r.URL.Path, "/")
	if dir != "" && (!fs.ValidPath(dir) || strings.ContainsAny(dir, "\\\x00")) {
		fail(http.StatusBadRequest, "invalid")
		return
	}
	var req detailsRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxWriteBody)).Decode(&req); err != nil || len(req.Names) > maxDetailsNames {
		fail(http.StatusBadRequest, "invalid")
		return
	}

	results := make([]detailsResult, len(req.Names))
	var media, cached, errs int
	for i, name := range req.Names {
		if r.Context().Err() != nil {
			return
		}
		results[i] = h.details(r, dir, name, &media, &cached)
		if results[i].Error != "" {
			errs++
		}
	}
	if diagEnabled() {
		diagEvent("server", "details", map[string]any{
			"names": len(req.Names), "media": media, "cached": cached, "errors": errs,
			"ms": time.Since(start).Milliseconds(),
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"results": results})
}

// details is name's facts. It never fails: a file whose metadata can't be
// read has its size.
func (h *detailsHandler) details(r *http.Request, dir, name string, media, cached *int) detailsResult {
	res := detailsResult{Name: name}
	if !validName(name) {
		res.Error = "invalid"
		return res
	}
	p := path.Join(dir, name)
	info, err := fs.Stat(h.fsys, p)
	if err != nil {
		res.Error = "not-found"
		return res
	}
	if info.IsDir() {
		return res
	}
	size := info.Size()
	res.Size = &size
	kind := mediaKind(name)
	if kind == "" || !info.Mode().IsRegular() {
		return res
	}
	*media++
	doc, mi, wasCached, err := h.info.document(r.Context(), p, kind, info)
	if doc == nil {
		slog.Debug("cannot read a file's details", "path", p, "error", err)
		return res
	}
	if wasCached {
		*cached++
		mi = &mediaInfo{}
		if json.Unmarshal(doc, mi) != nil {
			return res
		}
	}
	res.W, res.H = mi.Width, mi.Height
	if kind != "image" && mi.Duration > 0 {
		res.Duration = mi.Duration
		res.Bitrate = int64(float64(size) * 8 / mi.Duration)
	}
	res.Taken = detailsTaken(mi.Taken)
	return res
}

// detailsTaken is a mediaInfo's Taken as RFC 3339, "" for a song's year
// or any other that isn't a date and time. A camera's wall clock, which
// has no offset, is given as UTC.
func detailsTaken(s string) string {
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t.Format(time.RFC3339)
	}
	if t, err := time.Parse("2006-01-02T15:04:05", s); err == nil {
		return t.Format(time.RFC3339)
	}
	return ""
}
