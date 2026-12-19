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
	writeOpUndo    = "undo"
	writeOpRename  = "rename"
	writeOpMkdir   = "mkdir"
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
	"not-found":   "It isn't there any more.",
	"exists":      "Something with that name is already there.",
	"permission":  "The server isn't allowed to change it.",
	"locked":      "Another program is using it.",
	"no-trash":    "There's no trash for it here, so it was left where it is.",
	"no-rename":   "This folder can't change names.",
	"no-mkdir":    "This folder can't create folders.",
	"read-only":   "It can't be changed from here.",
	"invalid":     "That isn't a name in this folder.",
	"io":          "It couldn't be moved.",
	"too-big":     "That file is bigger than this server takes.",
	"unsupported": "This folder can't take files.",
	"stopping":    "The server is stopping; try again in a moment.",
	"no-metadata": "There's no rule for it, or nothing in it to name it from.",
	"pending":     "It's on its way to the trash; take it back first.",
}

type writeRequest struct {
	Op    string   `json:"op"`
	Paths []string `json:"paths"`
	// IDs are the queued items an undo cancels.
	IDs []string `json:"ids"`
	// DryRun answers the names a rename would give, moving nothing.
	DryRun bool `json:"dryRun"`
	// To is a rename's name as the person typed it (the info panel's
	// Name), instead of the one the rules make. One name of the batch
	// may have it, since a typed name is one file's.
	To string `json:"to"`
	// Name is a mkdir's folder name, empty when the selection is to
	// suggest it.
	Name string `json:"name"`
}

type writeResult struct {
	Path    string `json:"path"`
	OK      bool   `json:"ok"`
	Error   string `json:"error,omitempty"`
	Message string `json:"message,omitempty"`
	// ID is a queued delete's, which undo and status take; Remaining
	// is how long it can still be undone, in ms.
	ID        string `json:"id,omitempty"`
	Remaining int64  `json:"remaining,omitempty"`
	// To is a rename's new name, the same name when the file already
	// had the name its metadata gives it.
	To string `json:"to,omitempty"`
	// Entry is the item as it is now, in the form the page's lists take
	// it (DirEntry.ListJS), so it patches them instead of loading the
	// folder again. Absent when the item can't be looked at again.
	Entry json.RawMessage `json:"entry,omitempty"`
}

type writeResponse struct {
	Results []writeResult `json:"results"`
	// Folder is the new folder of a mkdir, its name even in a dry run
	// that creates nothing.
	Folder *writeFolder `json:"folder,omitempty"`
}

// writeFolder is a mkdir answer's new folder: what it's called, and,
// once created, its place in the folder as the page's lists take an
// item.
type writeFolder struct {
	Name  string          `json:"name"`
	Entry json.RawMessage `json:"entry,omitempty"`
	// Previews are the folder's moved photos and videos, in a folder
	// preview's shape (folderpreview.go), so the page fills the new
	// row's filmstrip with them instead of waiting for its ?preview.
	Previews *folderPreview `json:"previews,omitempty"`
}

// pendingResponse is the answer to undo and to GET FOLDER/?write&ids=.
type pendingResponse struct {
	Results []pendingStatus `json:"results"`
}

// writeOutcome is what a request that wasn't refused did: its answer,
// what became of it (write_operations_total's result) and how many items
// it had.
type writeOutcome struct {
	answer any
	result string
	items  int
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
		metric.WithDescription("Write requests (POST FOLDER/?write), by op (delete, undo, rename, or unknown when refused before it was read) and result (ok, partial, failed, rejected).")); err != nil {
		wm.operations, errs = noop.Int64Counter{}, errors.Join(errs, err)
	}
	if wm.items, err = m.Int64Counter("write_items_total",
		metric.WithDescription("Items of write requests, by op and result (ok, or the error code: not-found, exists, permission, locked, no-trash, read-only, invalid, no-rename, no-mkdir, no-metadata, pending, io).")); err != nil {
		wm.items, errs = noop.Int64Counter{}, errors.Join(errs, err)
	}
	if wm.duration, err = m.Float64Histogram("write_operation_duration_seconds",
		metric.WithDescription("How long a write request took, by op."),
		metric.WithUnit("s"), metric.WithExplicitBucketBoundaries(durationSeconds...)); err != nil {
		wm.duration, errs = noop.Float64Histogram{}, errors.Join(errs, err)
	}
	return wm, errs
}

// writeHandler answers POST FOLDER/?write and POST FOLDER/?upload;
// everything else goes to base.
type writeHandler struct {
	base    http.Handler
	fsys    fs.FS
	ws      *writeSetup
	metrics *writeMetrics
	// upMetrics counts the uploads of POST FOLDER/?upload.
	upMetrics *uploadMetrics
	// info reads the metadata a rename names a file from; nil when
	// there is none to read (a proxy's mount).
	info *mediaInfoHandler
}

// newWriteHandler answers POST FOLDER/?write and POST FOLDER/?upload for
// fsys, as set up by ws, naming files from info's metadata, and passes
// everything else to base.
func newWriteHandler(base http.Handler, fsys fs.FS, ws *writeSetup, info *mediaInfoHandler, mc *monitoringContext) http.Handler {
	metrics, err := newWriteMetrics(mc)
	if err != nil {
		// Writes still work; what failed isn't counted.
		slog.Warn("write metrics", "error", err)
	}
	upMetrics, err := newUploadMetrics(mc)
	if err != nil {
		slog.Warn("upload metrics", "error", err)
	}
	return &writeHandler{base: base, fsys: fsys, ws: ws, metrics: metrics, upMetrics: upMetrics, info: info}
}

// writeRefusal is a request refused as a whole.
type writeRefusal struct {
	status int
	code   string
	reason string
}

// answer says the refusal in JSON, naming the mount's kind when it has
// one: git, archive, proxy or unsupported.
func (f *writeRefusal) answer(w http.ResponseWriter) {
	doc := map[string]string{"error": f.code}
	if f.reason != "" {
		doc["reason"] = f.reason
	}
	writeJSON(w, f.status, doc)
}

func (h *writeHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	folder := r.URL.Path == "" || strings.HasSuffix(r.URL.Path, "/")
	q := r.URL.Query()
	if !folder {
		h.base.ServeHTTP(w, r)
		return
	}
	if q.Has("upload") {
		h.serveUpload(w, r)
		return
	}
	if !q.Has("write") {
		h.base.ServeHTTP(w, r)
		return
	}
	setRequestHandler(r, handlerWrite)
	if r.Method == http.MethodGet {
		h.serveStatus(w, r)
		return
	}
	start := time.Now()
	ctx, span := h.metrics.tracer.Start(r.Context(), "write")
	defer span.End()
	dir := strings.Trim(r.URL.Path, "/")

	op := writeOpUnknown
	var out writeOutcome
	refusal := h.check(ctx, w, r, dir, &op, &out)
	result := writeResultRejected
	if refusal == nil {
		result = out.result
	}
	span.SetAttributes(attribute.String("op", op), attribute.String("result", result), attribute.Int("items", out.items))
	opAttr := attribute.String("op", op)
	mctx := context.WithoutCancel(ctx)
	h.metrics.operations.Add(mctx, 1, metric.WithAttributes(opAttr, attribute.String("result", result)))
	h.metrics.duration.Record(mctx, time.Since(start).Seconds(), metric.WithAttributes(opAttr))

	if diagEnabled() {
		fields := map[string]any{"dir": anonDir(dir), "kind": op, "result": result, "ms": time.Since(start).Milliseconds(), "items": out.items}
		if refusal != nil {
			fields["why"] = refusal.code
		}
		diagEvent("server", "write", fields)
	}

	if refusal != nil {
		refusal.answer(w)
		return
	}
	writeJSON(w, http.StatusOK, out.answer)
}

// serveStatus answers GET FOLDER/?write&ids=ID,ID: the state of each
// queued item, unknown for one this handler didn't queue. It changes
// nothing, so it isn't counted as a write.
func (h *writeHandler) serveStatus(w http.ResponseWriter, r *http.Request) {
	if !sameOrigin(r, h.ws.cfg.AllowedOrigins) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "cross-origin"})
		return
	}
	q := r.URL.Query()
	if !q.Has("ids") {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid"})
		return
	}
	var ids []string
	for _, id := range strings.Split(q.Get("ids"), ",") {
		if id != "" {
			ids = append(ids, id)
		}
	}
	if len(ids) > maxWritePaths {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid"})
		return
	}
	results := make([]pendingStatus, len(ids))
	for i, id := range ids {
		results[i] = h.status(id)
	}
	writeJSON(w, http.StatusOK, pendingResponse{Results: results})
}

// status is an id's state: a queued delete's if this handler queued it,
// else an upload's of this handler's setup, else unknown. A committed
// upload also carries its file, so a page seeing it for the first time
// can put it in its list.
func (h *writeHandler) status(id string) pendingStatus {
	if st := h.pending(id, h.ws.queue.Status); st.State != pendingStateUnknown {
		return st
	}
	if h.ws.uploads == nil {
		return pendingStatus{ID: id, State: pendingStateUnknown}
	}
	st := h.ws.uploads.status(id, h.ws)
	if st.State == pendingStateCommitted {
		st.Entry, st.Media = h.ws.uploads.entry(h, id)
	}
	return st
}

// pending is f(id) for an item this handler queued, else unknown: an id
// of another handler's is no more known here than one never given.
func (h *writeHandler) pending(id string, f func(string) pendingStatus) pendingStatus {
	if h.ws.queue == nil || !h.ws.queue.InScope(h.ws, id) {
		return pendingStatus{ID: id, State: pendingStateUnknown}
	}
	return f(id)
}

// undoUpload is an undo's state for one id: a queued delete's if this
// handler queued it, else one of this setup's staged uploads, taking
// its staging away and counting it canceled.
func (h *writeHandler) undoUpload(id string, deadline time.Time) pendingStatus {
	if st := h.pending(id, func(id string) pendingStatus { return h.ws.queue.UndoBy(id, deadline) }); st.State != pendingStateUnknown {
		return st
	}
	if h.ws.uploads == nil {
		return pendingStatus{ID: id, State: pendingStateUnknown}
	}
	st := h.ws.uploads.undo(id, h.ws, deadline)
	if st.State == pendingStateCanceled {
		h.upMetrics.files.Add(context.WithoutCancel(context.Background()), 1,
			metric.WithAttributes(attribute.String("result", uploadCanceled)))
	}
	return st
}

// undoResult is what became of an undo with these results: ok when
// every item was canceled.
func undoResult(results []pendingStatus) string {
	done := 0
	for _, r := range results {
		if r.State == pendingStateCanceled {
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

// check refuses the request, or does it: the checks in order, then the
// operation, whose outcome it puts in out. op is set once it's known.
// ctx is the request's write span's.
func (h *writeHandler) check(ctx context.Context, w http.ResponseWriter, r *http.Request, dir string, op *string, out *writeOutcome) *writeRefusal {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "GET, POST")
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
	case writeOpRename:
		*op = req.Op
		if !h.ws.cfg.RenameOn() {
			return &writeRefusal{status: http.StatusForbidden, code: "disabled"}
		}
	case writeOpMkdir:
		*op = req.Op
		if !h.ws.cfg.MkdirOn() {
			return &writeRefusal{status: http.StatusForbidden, code: "disabled"}
		}
		// A folder from no selection is a mistake, not a request for
		// one called "New folder".
		if len(req.Paths) == 0 || len(req.Paths) > maxWritePaths {
			return &writeRefusal{status: http.StatusBadRequest, code: "invalid"}
		}
	case writeOpUndo:
		*op = req.Op
		// Undo is how an upload's cancel undoes its staged file, so
		// it stands whenever either of the two has something to undo.
		if !h.ws.cfg.DeleteOn() && !h.ws.cfg.UploadOn() {
			return &writeRefusal{status: http.StatusForbidden, code: "disabled"}
		}
		// An undo of nothing is refused, as a status of nothing is.
		if len(req.IDs) == 0 || len(req.IDs) > maxWritePaths {
			return &writeRefusal{status: http.StatusBadRequest, code: "invalid"}
		}
		// An undo touches no filesystem: its ids may be of any folder
		// of this handler's. The request has one wait: commits that hang
		// answer pending once it's over, however many there are.
		deadline := time.Now().Add(writeQueueUndoWait)
		results := make([]pendingStatus, len(req.IDs))
		for i, id := range req.IDs {
			results[i] = h.undoUpload(id, deadline)
		}
		*out = writeOutcome{answer: pendingResponse{Results: results}, result: undoResult(results), items: len(results)}
		return nil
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
	// A typed name belongs to a rename alone.
	if req.To != "" && req.Op != writeOpRename {
		return &writeRefusal{status: http.StatusBadRequest, code: "invalid"}
	}
	// Once the server is stopping, a delete that would wait out its
	// window is refused whole: nothing is queued to be lost, nor trashed
	// without its window.
	if req.Op == writeOpDelete && h.ws.cfg.Delete.Undo > 0 && h.ws.queue != nil && h.ws.queue.Stopping() {
		return &writeRefusal{status: http.StatusServiceUnavailable, code: "stopping"}
	}
	var results []writeResult
	var folder *writeFolder
	switch req.Op {
	case writeOpRename:
		results = h.renameItems(ctx, dir, req.Paths, req.To, req.DryRun)
	case writeOpMkdir:
		results, folder = h.mkdirItems(ctx, dir, req.Paths, req.Name, req.DryRun)
	default:
		results = h.deleteItems(ctx, dir, req.Paths)
	}
	*out = writeOutcome{answer: writeResponse{Results: results, Folder: folder}, result: operationResult(results), items: len(results)}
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
