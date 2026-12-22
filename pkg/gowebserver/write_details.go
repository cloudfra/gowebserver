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
	"context"
	"encoding/json"
	"fmt"
	"io/fs"
	"log/slog"
	"mime"
	"net/http"
	"path"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	// maxDetailsNames is the most names one POST FOLDER/?details may give.
	maxDetailsNames = 200
	// detailsParallel is how many of them are read at once.
	detailsParallel = 4
)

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
	// Taken is for later use: the select mode's line doesn't show it yet.
	// Taken is RFC 3339 with the time's UTC offset when the file gives
	// one; a camera's wall clock has none and is sent without ("2024-10-12T21:04:00").
	Taken string `json:"taken,omitempty"`
	Error string `json:"error,omitempty"` // not-found or invalid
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
	var media, cached, errs atomic.Int64
	// A few names at a time: a file's headers may be far away (an
	// archive's) or need ffmpeg. The answer keeps the request's order.
	sem := make(chan struct{}, detailsParallel)
	var wg sync.WaitGroup
	ctx := r.Context()
	for i, name := range req.Names {
		select {
		case sem <- struct{}{}:
		case <-ctx.Done():
		}
		if ctx.Err() != nil {
			break
		}
		wg.Add(1)
		go func() {
			defer func() { <-sem; wg.Done() }()
			var wasMedia, wasCached bool
			results[i], wasMedia, wasCached = h.details(ctx, dir, name)
			if wasMedia {
				media.Add(1)
			}
			if wasCached {
				cached.Add(1)
			}
			if results[i].Error != "" {
				errs.Add(1)
			}
		}()
	}
	wg.Wait()
	if ctx.Err() != nil {
		return
	}
	if diagEnabled() {
		diagEvent("server", "details", map[string]any{
			"names": len(req.Names), "media": media.Load(), "cached": cached.Load(), "errors": errs.Load(),
			"ms": time.Since(start).Milliseconds(),
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"results": results})
}

// details is name's facts. It never fails: a file whose metadata can't be
// read has its size. media says it was a photo, video or song, cached
// that its facts were already known.
func (h *detailsHandler) details(ctx context.Context, dir, name string) (res detailsResult, media, cached bool) {
	res = detailsResult{Name: name}
	if !validName(name) {
		res.Error = "invalid"
		return res, false, false
	}
	p := path.Join(dir, name)
	info, err := fs.Stat(h.fsys, p)
	if err != nil {
		res.Error = "not-found"
		return res, false, false
	}
	if info.IsDir() {
		return res, false, false
	}
	size := info.Size()
	res.Size = &size
	kind := mediaKind(name)
	if kind == "" || !info.Mode().IsRegular() {
		return res, false, false
	}
	f, wasCached, err := h.info.detailsFacts(ctx, p, kind, info)
	if err != nil {
		slog.Debug("cannot read a file's details", "path", p, "error", err)
	}
	res.W, res.H = f.Width, f.Height
	if kind != "image" && f.Duration > 0 {
		res.Duration = f.Duration
		res.Bitrate = f.Bitrate
		if res.Bitrate == 0 {
			res.Bitrate = int64(float64(size) * 8 / f.Duration)
		}
	}
	res.Taken = detailsTaken(f.Taken)
	return res, true, wasCached
}

// detailsTaken is a mediaInfo's Taken when it's a date and time, else "".
// A time with a known UTC offset keeps it; a camera's wall clock, which
// has none, is given without one, as is.
func detailsTaken(s string) string {
	if _, err := time.Parse(time.RFC3339, s); err == nil {
		return s
	}
	if _, err := time.Parse("2006-01-02T15:04:05", s); err == nil {
		return s
	}
	return ""
}

// detailsFacts are what FOLDER/?details answers for a photo, video or
// song, besides its size.
type detailsFacts struct {
	Width, Height int
	Duration      float64 // seconds
	Bitrate       int64   // bits per second, 0 when the headers don't say
	Taken         string
}

// detailsFacts reads name's facts from its headers only: no timed tracks
// or SEI, and ffmpeg only when the headers lack a video's frame size or a
// video's or song's length. They're kept per file version, apart from the
// documents NAME?info keeps. err is for the log; the facts are what could
// be read.
func (h *mediaInfoHandler) detailsFacts(ctx context.Context, name, kind string, info fs.FileInfo) (f detailsFacts, cached bool, err error) {
	key := h.source + "/" + name + "@" + fileVersion(info) + fmt.Sprintf("|ffmpeg=%t", h.vm.ff != nil)
	h.mu.Lock()
	f, cached = h.facts[key]
	h.mu.Unlock()
	if cached {
		return f, true, nil
	}
	h.builds.Add(1)
	doc := &mediaInfo{Kind: kind, Name: path.Base(name), Size: info.Size()}
	c := newMediaCollector(doc)
	file, err := h.fsys.Open(name)
	if err != nil {
		return f, false, err
	}
	perr := parseMedia(newMediaSource(file, info.Size()), c)
	if cerr := file.Close(); cerr != nil {
		slog.Error("failed to close a file after reading its details", "path", name, "error", cerr)
	}
	c.applyEmbedded()
	c.finishMP4()
	if (kind == "video" && (doc.Width == 0 || doc.Height == 0 || doc.Duration == 0)) || (kind == "audio" && doc.Duration == 0) {
		if probe, perr2 := h.probe(ctx, name, info); probe != nil {
			c.applyProbe(probe)
		} else if perr == nil {
			perr = perr2
		}
	}
	f = detailsFacts{Width: doc.Width, Height: doc.Height, Duration: doc.Duration, Bitrate: int64(c.audioBps), Taken: doc.Taken}
	if ctx.Err() == nil {
		h.mu.Lock()
		if len(h.facts) >= mediaInfoCacheMax {
			h.facts = map[string]detailsFacts{}
		}
		h.facts[key] = f
		h.mu.Unlock()
	}
	return f, false, perr
}
