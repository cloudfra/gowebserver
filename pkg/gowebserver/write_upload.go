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
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/metric"
	"go.opentelemetry.io/otel/metric/noop"
	"go.opentelemetry.io/otel/trace"
)

// What became of an upload request, the "result" of
// upload_request_duration_seconds. The per-file result is ok or the
// error code.
const (
	uploadOK       = "ok"       // every file joined its folder
	uploadPartial  = "partial"  // some did
	uploadRejected = "rejected" // the request's fault: another origin, or not a form
	uploadFailed   = "failed"   // the server couldn't store a file
)

// uploadSeconds are the histogram buckets for how long uploads take,
// which is mostly how long the client takes to send the files.
var uploadSeconds = []float64{0.01, 0.05, 0.1, 0.5, 1, 5, 10, 30, 60, 300, 900}

// uploadMetrics are uploaded_bytes_total, uploaded_files_total and
// upload_request_duration_seconds, and the upload spans.
type uploadMetrics struct {
	tracer   trace.Tracer
	bytes    metric.Int64Counter
	files    metric.Int64Counter
	duration metric.Float64Histogram
}

// newUploadMetrics makes the upload metrics. An instrument that can't be
// made is a no-op one, so the metrics returned always work, with the
// error too.
func newUploadMetrics(mc *monitoringContext) (*uploadMetrics, error) {
	m := mc.getMeterProvider().Meter("upload")
	um := &uploadMetrics{tracer: mc.getTraceProvider().Tracer("upload")}
	var err, errs error
	if um.bytes, err = m.Int64Counter("uploaded_bytes_total",
		metric.WithDescription("Bytes of files dropped on the page, by result (ok, or the error code: too-big, io, unsupported).")); err != nil {
		um.bytes, errs = noop.Int64Counter{}, errors.Join(errs, err)
	}
	if um.files, err = m.Int64Counter("uploaded_files_total",
		metric.WithDescription("Files dropped on the page, by result (ok, or the error code: too-big, io, unsupported, invalid).")); err != nil {
		um.files, errs = noop.Int64Counter{}, errors.Join(errs, err)
	}
	if um.duration, err = m.Float64Histogram("upload_request_duration_seconds",
		metric.WithDescription("How long an upload request (POST FOLDER/?upload) took, by result (ok, partial, failed, rejected)."),
		metric.WithUnit("s"), metric.WithExplicitBucketBoundaries(uploadSeconds...)); err != nil {
		um.duration, errs = noop.Float64Histogram{}, errors.Join(errs, err)
	}
	return um, errs
}

// uploadRequest is one file of a POST FOLDER/?upload.
type uploadRequest struct {
	// Path is the file's sanitized name in the folder, with a counter
	// when the name was taken; on too-big or io the name as the client
	// sent it.
	Path string `json:"path"`
	OK   bool   `json:"ok"`
	// Error is too-big, io, unsupported or invalid.
	Error   string `json:"error,omitempty"`
	Message string `json:"message,omitempty"`
	// Entry and Media are the file that joined as the page's file list
	// and media array take an item, one of the two, so the page can put
	// it where its skeleton stands without loading the folder again.
	Entry json.RawMessage `json:"entry,omitempty"`
	Media json.RawMessage `json:"media,omitempty"`
}

// uploadResponse is the answer to POST FOLDER/?upload.
type uploadResponse struct {
	Uploads []uploadRequest `json:"uploads"`
}

// serveUpload answers POST FOLDER/?upload: a multipart form whose
// file fields (named "file") land in dir through the staging area.
func (h *writeHandler) serveUpload(w http.ResponseWriter, r *http.Request) {
	setRequestHandler(r, handlerUpload)
	dir := strings.Trim(r.URL.Path, "/")
	refusal := h.checkUpload(w, r, dir)
	if refusal != nil {
		h.metricsUpload(r, time.Now(), uploadRejected)
		refusal.answer(w)
		return
	}
	start := time.Now()
	ctx, span := h.upMetrics.tracer.Start(r.Context(), "upload")
	defer span.End()

	mr, err := r.MultipartReader()
	if err != nil {
		h.metricsUpload(r, start, uploadRejected)
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid"})
		return
	}
	um := h.upMetrics
	var uploads []uploadRequest
	done := 0
	defer func() {
		result := uploadFailed
		switch {
		case done == len(uploads) && len(uploads) > 0:
			result = uploadOK
		case done > 0:
			result = uploadPartial
		}
		span.SetAttributes(attribute.String("result", result), attribute.Int("files", len(uploads)))
		h.metricsUpload(r, start, result)
		if diagEnabled() {
			diagEvent("server", "upload", map[string]any{
				"dir": anonDir(dir), "result": result, "ms": time.Since(start).Milliseconds(), "files": len(uploads),
			})
		}
	}()
	for {
		p, err := mr.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			slog.Debug("upload form", "error", err)
			uploads = append(uploads, uploadRequest{Error: "invalid", Message: writeMessages["invalid"]})
			break
		}
		if p.FormName() != "file" {
			closePart(p)
			continue // not a file field
		}
		name := uploadName(p.FileName())
		if name == "" {
			uploads = append(uploads, uploadRequest{Path: p.FileName(), Error: "invalid", Message: writeMessages["invalid"]})
			um.files.Add(ctx, 1, metric.WithAttributes(attribute.String("result", "invalid")))
			closePart(p)
			continue
		}
		final, size, code, serr := h.ws.uploads.stage(h.ws, dir, name, p)
		if serr != nil {
			slog.Debug("staging upload", "name", anonPath(name), "error", serr)
		}
		res := uploadRequest{Path: name, OK: code == ""}
		if code != "" {
			res.Path = p.FileName()
			res.Error, res.Message = code, writeMessages[code]
			um.files.Add(ctx, 1, metric.WithAttributes(attribute.String("result", code)))
		} else {
			res.Path = final
			res.Entry, res.Media = h.uploadEntry(dir, final)
			done++
			um.files.Add(ctx, 1, metric.WithAttributes(attribute.String("result", uploadOK)))
			um.bytes.Add(ctx, size, metric.WithAttributes(attribute.String("result", uploadOK)))
		}
		uploads = append(uploads, res)
		span.AddEvent("upload", trace.WithAttributes(attribute.String("name", anonPath(name)), attribute.String("result", firstString(code, uploadOK))))
		closePart(p)
	}

	writeJSON(w, http.StatusOK, uploadResponse{Uploads: uploads})
}

// checkUpload refuses an upload request the way check refuses a write:
// the same checks, in the same order, minus the JSON body.
func (h *writeHandler) checkUpload(w http.ResponseWriter, r *http.Request, dir string) *writeRefusal {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		return &writeRefusal{status: http.StatusMethodNotAllowed, code: "method"}
	}
	if mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err != nil || mt != "multipart/form-data" {
		return &writeRefusal{status: http.StatusUnsupportedMediaType, code: "content-type"}
	}
	if !sameOrigin(r, h.ws.cfg.AllowedOrigins) {
		return &writeRefusal{status: http.StatusForbidden, code: "cross-origin"}
	}
	if dir != "" && (!fs.ValidPath(dir) || strings.ContainsAny(dir, "\\\x00")) {
		return &writeRefusal{status: http.StatusBadRequest, code: "invalid"}
	}
	if !h.ws.cfg.UploadOn() || h.ws.uploads == nil {
		return &writeRefusal{status: http.StatusForbidden, code: "disabled"}
	}
	// A drop may only land where the write operations may work: the
	// same writable check every write makes, so that the folder is a
	// local directory opened for writes.
	if reason := folderReason(h.fsys, h.ws, dir); reason != "" {
		return &writeRefusal{status: http.StatusForbidden, code: "read-only", reason: reason}
	}
	return nil
}

// metricsUpload counts one upload request under
// upload_request_duration_seconds' result label, however many files it
// carried: the name and buckets of the endpoint's old metric.
func (h *writeHandler) metricsUpload(r *http.Request, start time.Time, result string) {
	h.upMetrics.duration.Record(context.WithoutCancel(r.Context()), time.Since(start).Seconds(),
		metric.WithAttributes(attribute.String("result", result)))
}

// uploadEntry is the file at dir/final (slash paths) as the page's
// lists take an item: the media array's form for a photo or a video,
// the file list's for the rest.
func (h *writeHandler) uploadEntry(dir, final string) (entry, media json.RawMessage) {
	d := h.pageEntry(dir, final)
	if d == nil {
		return nil, nil
	}
	if m := d.MediaJS(); m != "" {
		return nil, json.RawMessage(m)
	}
	return json.RawMessage(d.ListJS(false)), nil
}

// uploadName is the safe name an uploaded file gets in its folder: the
// base name with the characters no folder name takes, trimmed, the same
// rules a rename's name goes through; "" when nothing is left, or the
// name is the staging directory's.
func uploadName(name string) string {
	n := renameSanitized(filepath.Base(filepath.FromSlash(strings.ReplaceAll(name, "\\", "/"))))
	if n == "" || n == uploadHiddenDir || n == "." || n == ".." {
		return ""
	}
	return n
}

// firstString is the first of its arguments that isn't empty.
func firstString(ss ...string) string {
	for _, s := range ss {
		if s != "" {
			return s
		}
	}
	return ""
}

// closePart closes one part of the upload's form: its contents are in
// the staging file by then, or weren't wanted at all.
func closePart(p io.Closer) {
	if err := p.Close(); err != nil {
		slog.Debug("closing an upload form part", "error", err)
	}
}

// moveStagedFile puts from at to without replacing what may have
// appeared there: a hard link and an unlink, or, where links don't
// work, a copy through a name only this commit moves on from.
func moveStagedFile(from, to string) error {
	if err := os.Link(from, to); err == nil {
		return os.Remove(from)
	} else if !os.IsExist(err) {
		return copyStagedFile(from, to)
	}
	return os.ErrExist
}

// copyStagedFile copies a file onto a filesystem that takes no hard
// links, through a name no one else would move on from. The staging
// area is on the target's device, so this is about linkless filesystems
// (FAT, some shares), not about devices.
func copyStagedFile(from, to string) error {
	tmp, err := os.OpenFile(to+".gowebserver-upload", os.O_WRONLY|os.O_CREATE|os.O_EXCL, uploadFinalPerm) // #nosec G302 G304 -- beside the file it becomes, a name this function made
	if err != nil {
		return err
	}
	src, err := os.Open(from) // #nosec G304 -- the staging file this server made
	if err != nil {
		if cerr := tmp.Close(); cerr != nil {
			slog.Warn("closing a staged upload's copy", "error", errCategory(cerr))
		}
		dropTmp(tmp.Name())
		return err
	}
	_, err = io.Copy(tmp, src)
	if cerr := src.Close(); err == nil {
		err = cerr
	}
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		dropTmp(tmp.Name())
		return err
	}
	// os.Rename would take the copy for the file it is replacing, which
	// is what the hard link above refuses to do; the window between the
	// look and the move is as small as a linkless filesystem allows.
	if _, err := os.Lstat(to); err == nil {
		dropTmp(tmp.Name())
		return os.ErrExist
	}
	if err := os.Rename(tmp.Name(), to); err != nil {
		dropTmp(tmp.Name())
		return err
	}
	return os.Remove(from)
}

// dropTmp removes the half-written copy of a staged upload.
func dropTmp(name string) {
	if err := os.Remove(name); err != nil && !os.IsNotExist(err) {
		slog.Warn("Removing a staged upload's copy", "error", errCategory(err))
	}
}
