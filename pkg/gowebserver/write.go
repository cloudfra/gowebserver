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
	"errors"
	"io/fs"
	"log/slog"
	"mime"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"

	"github.com/cloudfra/ufs/drivers/types"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/metric"
	"go.opentelemetry.io/otel/metric/noop"
	"go.opentelemetry.io/otel/trace"
)

// The operations of POST FOLDER/?write.
const (
	writeOpDelete  = "delete"
	writeOpUnknown = "unknown" // the op label of a request refused before its op was known
)

// What became of a write request, the "result" of write_operations_total.
const (
	writeResultOK       = "ok"       // every item was done
	writeResultPartial  = "partial"  // some were
	writeResultFailed   = "failed"   // none were
	writeResultRejected = "rejected" // the request itself was refused
)

const (
	// maxWriteBody is the largest request body read.
	maxWriteBody = 1 << 20
	// maxWritePaths is the most names one request may give.
	maxWritePaths = 1000
)

// writeMessages is the human message for each error code. They are fixed
// so that no message carries a path on the server's disk.
var writeMessages = map[string]string{
	"not-found":  "It isn't there any more.",
	"exists":     "Something with that name is already there.",
	"permission": "The server isn't allowed to change it.",
	"locked":     "Another program is using it.",
	"no-trash":   "There's no trash for it here, so it was left where it is.",
	"read-only":  "It can't be changed from here.",
	"invalid":    "That isn't a name in this folder.",
	"io":         "It couldn't be moved to the trash.",
}

type writeRequest struct {
	Op    string   `json:"op"`
	Paths []string `json:"paths"`
}

type writeResult struct {
	Path    string `json:"path"`
	OK      bool   `json:"ok"`
	Error   string `json:"error,omitempty"`
	Message string `json:"message,omitempty"`
}

type writeResponse struct {
	Results []writeResult `json:"results"`
}

// writeMetrics are write_operations_total, write_items_total and
// write_operation_duration_seconds, and the write spans.
type writeMetrics struct {
	tracer     trace.Tracer
	operations metric.Int64Counter
	items      metric.Int64Counter
	duration   metric.Float64Histogram
}

// newWriteMetrics makes the write metrics. An instrument that can't be
// made is a no-op one, so the metrics returned always work, with the
// error too.
func newWriteMetrics(mc *monitoringContext) (*writeMetrics, error) {
	m := mc.getMeterProvider().Meter("write")
	wm := &writeMetrics{tracer: mc.getTraceProvider().Tracer("write")}
	var err, errs error
	if wm.operations, err = m.Int64Counter("write_operations_total",
		metric.WithDescription("Write requests (POST FOLDER/?write), by op (delete, or unknown when refused before it was read) and result (ok, partial, failed, rejected).")); err != nil {
		wm.operations, errs = noop.Int64Counter{}, errors.Join(errs, err)
	}
	if wm.items, err = m.Int64Counter("write_items_total",
		metric.WithDescription("Items of write requests, by op and result (ok, or the error code: not-found, exists, permission, locked, no-trash, read-only, invalid, io).")); err != nil {
		wm.items, errs = noop.Int64Counter{}, errors.Join(errs, err)
	}
	if wm.duration, err = m.Float64Histogram("write_operation_duration_seconds",
		metric.WithDescription("How long a write request took, by op."),
		metric.WithUnit("s"), metric.WithExplicitBucketBoundaries(durationSeconds...)); err != nil {
		wm.duration, errs = noop.Float64Histogram{}, errors.Join(errs, err)
	}
	return wm, errs
}

// writeHandler answers POST FOLDER/?write; everything else goes to base.
type writeHandler struct {
	base    http.Handler
	fsys    fs.FS
	ws      *writeSetup
	metrics *writeMetrics
}

// newWriteHandler answers POST FOLDER/?write for fsys, as set up by ws,
// and passes everything else to base.
func newWriteHandler(base http.Handler, fsys fs.FS, ws *writeSetup, mc *monitoringContext) http.Handler {
	metrics, err := newWriteMetrics(mc)
	if err != nil {
		// Writes still work; what failed isn't counted.
		slog.Warn("write metrics", "error", err)
	}
	return &writeHandler{base: base, fsys: fsys, ws: ws, metrics: metrics}
}

// writeRefusal is a request refused as a whole.
type writeRefusal struct {
	status int
	code   string
	reason string
}

func (h *writeHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	folder := r.URL.Path == "" || strings.HasSuffix(r.URL.Path, "/")
	if !folder || !r.URL.Query().Has("write") {
		h.base.ServeHTTP(w, r)
		return
	}
	setRequestHandler(r, handlerWrite)
	start := time.Now()
	ctx, span := h.metrics.tracer.Start(r.Context(), "write")
	defer span.End()
	dir := strings.Trim(r.URL.Path, "/")

	op := writeOpUnknown
	var results []writeResult
	refusal := h.check(ctx, w, r, dir, &op, &results)
	result := writeResultRejected
	if refusal == nil {
		result = operationResult(results)
	}
	span.SetAttributes(attribute.String("op", op), attribute.String("result", result), attribute.Int("items", len(results)))
	opAttr := attribute.String("op", op)
	mctx := context.WithoutCancel(ctx)
	h.metrics.operations.Add(mctx, 1, metric.WithAttributes(opAttr, attribute.String("result", result)))
	h.metrics.duration.Record(mctx, time.Since(start).Seconds(), metric.WithAttributes(opAttr))

	if diagEnabled() {
		fields := map[string]any{"dir": anonDir(dir), "kind": op, "result": result, "ms": time.Since(start).Milliseconds(), "items": len(results)}
		if refusal != nil {
			fields["why"] = refusal.code
		}
		diagEvent("server", "write", fields)
	}

	if refusal != nil {
		doc := map[string]string{"error": refusal.code}
		if refusal.reason != "" {
			doc["reason"] = refusal.reason
		}
		writeJSON(w, refusal.status, doc)
		return
	}
	writeJSON(w, http.StatusOK, writeResponse{Results: results})
}

// check refuses the request, or does it: the checks in order, then the
// operation, whose results it puts in results. op is set once it's known.
// ctx is the request's write span's.
func (h *writeHandler) check(ctx context.Context, w http.ResponseWriter, r *http.Request, dir string, op *string, results *[]writeResult) *writeRefusal {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		return &writeRefusal{status: http.StatusMethodNotAllowed, code: "method"}
	}
	if mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err != nil || mt != "application/json" {
		return &writeRefusal{status: http.StatusUnsupportedMediaType, code: "content-type"}
	}
	if !sameOrigin(r, h.ws.cfg.AllowedOrigins) {
		return &writeRefusal{status: http.StatusForbidden, code: "cross-origin"}
	}
	if dir != "" && (!fs.ValidPath(dir) || strings.ContainsAny(dir, "\\\x00")) {
		return &writeRefusal{status: http.StatusBadRequest, code: "invalid"}
	}
	var req writeRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxWriteBody))
	if err := dec.Decode(&req); err != nil {
		return &writeRefusal{status: http.StatusBadRequest, code: "invalid"}
	}
	switch req.Op {
	case writeOpDelete:
		*op = req.Op
		if !h.ws.cfg.DeleteOn() {
			return &writeRefusal{status: http.StatusForbidden, code: "disabled"}
		}
	default:
		return &writeRefusal{status: http.StatusBadRequest, code: "invalid"}
	}
	// Nothing below may touch the filesystem of a folder that isn't
	// writable: it may not be in trash mode.
	if reason := folderReason(h.fsys, h.ws, dir); reason != "" {
		return &writeRefusal{status: http.StatusForbidden, code: "read-only", reason: reason}
	}
	if len(req.Paths) > maxWritePaths {
		return &writeRefusal{status: http.StatusBadRequest, code: "invalid"}
	}
	*results = h.deleteItems(ctx, dir, req.Paths)
	return nil
}

// operationResult is what became of an operation with these results.
func operationResult(results []writeResult) string {
	done := 0
	for _, r := range results {
		if r.OK {
			done++
		}
	}
	switch {
	case done == len(results):
		return writeResultOK
	case done == 0:
		return writeResultFailed
	}
	return writeResultPartial
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	b, err := json.Marshal(v)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	if _, err := w.Write(b); err != nil {
		slog.Debug("write answer", "error", err)
	}
}

// mountOf is the mount point in ws.mounts that holds p (a slash-separated
// path relative to the handler's filesystem, "" for its root): the
// longest key that is p or a folder above it, "" for the root mount. ok
// is false when no mount holds it.
func mountOf(ws *writeSetup, p string) (key string, ok bool) {
	for k := range ws.mounts {
		if k == "" || k == p || strings.HasPrefix(p, k+"/") {
			if !ok || len(k) > len(key) {
				key, ok = k, true
			}
		}
	}
	return key, ok
}

// isMountPoint reports whether p is where another filesystem is mounted,
// or a folder above one: removing it would take the mount.
func isMountPoint(ws *writeSetup, p string) bool {
	for k := range ws.mounts {
		if k != "" && (k == p || strings.HasPrefix(k, p+"/")) {
			return true
		}
	}
	return false
}

// isArchiveDir reports whether p is a folder that is an archive mounted
// by ufs (x.zip.d).
func isArchiveDir(fsys fs.FS, p string) bool {
	a, ok := fsys.(types.MountedArchiveDirFS)
	return ok && a.IsMountedArchiveDir(p)
}

// folderReason is the read-only reason for the folder dir (a path
// relative to fsys, "" for its root): the reason of the mount holding it,
// else "archive" when it is in a mounted archive folder (x.zip.d), else
// "" (writable). A folder no mount holds is "unsupported": nothing says
// it was opened in trash mode.
func folderReason(fsys fs.FS, ws *writeSetup, dir string) string {
	key, ok := mountOf(ws, dir)
	if !ok {
		return "unsupported"
	}
	if reason := ws.mounts[key]; reason != "" {
		return reason
	}
	if fsys == nil {
		return "unsupported"
	}
	if dir == "" {
		return ""
	}
	p := ""
	for _, seg := range strings.Split(dir, "/") {
		p = path.Join(p, seg)
		if isArchiveDir(fsys, p) {
			return "archive"
		}
	}
	return ""
}

// sameOrigin reports whether r comes from a page of this server:
// Sec-Fetch-Site, when the browser sends it, must be same-origin; else an
// Origin must be the request's own host or one of allowed (scheme and
// host, any case); a request with neither (curl) is allowed.
func sameOrigin(r *http.Request, allowed []string) bool {
	if site := r.Header.Get("Sec-Fetch-Site"); site != "" {
		return site == "same-origin"
	}
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	o, err := url.Parse(origin)
	if err != nil || o.Host == "" {
		return false
	}
	if strings.EqualFold(o.Host, r.Host) {
		return true
	}
	for _, a := range allowed {
		u, err := url.Parse(a)
		if err == nil && u.Host != "" && strings.EqualFold(u.Scheme, o.Scheme) && strings.EqualFold(u.Host, o.Host) {
			return true
		}
	}
	return false
}
