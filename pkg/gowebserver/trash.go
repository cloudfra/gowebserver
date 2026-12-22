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
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"path"
	"runtime"
	"strings"
	"syscall"

	"github.com/cloudfra/ufs/drivers/types"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/metric"
	"go.opentelemetry.io/otel/trace"
)

// op: "delete" moves each name to the trash through the filesystem's
// Remove (a file) or RemoveAll (a folder). gowebserver has no trash of
// its own: the filesystem is ufs opened in trash mode
// (file:///DIR?ufs.localfs.trash=true), which moves what it removes to
// the trash, and the caller has checked that the folder is in one
// (folderReason). When it fails, the item stays where it is.

// errNoRemove is the error for a filesystem that can't remove anything.
var errNoRemove = fmt.Errorf("the filesystem can't remove: %w", errors.ErrUnsupported)

// deleteItems trashes each of names, in the folder dir, and returns a
// result for each, in order. With an undo window, each is checked now
// and queued, to be trashed when the window ends (commitDelete).
func (h *writeHandler) deleteItems(ctx context.Context, dir string, names []string) []writeResult {
	results := make([]writeResult, len(names))
	for i, name := range names {
		if h.ws.cfg.Delete.Undo > 0 {
			results[i] = h.queueItem(ctx, dir, name)
		} else {
			results[i] = h.deleteItem(ctx, dir, name)
		}
	}
	return results
}

func (h *writeHandler) deleteItem(ctx context.Context, dir, name string) writeResult {
	_, span := h.metrics.tracer.Start(ctx, "write.item")
	defer span.End()
	code, err := h.trash(dir, name)
	return h.itemDone(ctx, span, "write-item", writeOpDelete, dir, name, code, err)
}

// queueItem checks the item name of the folder dir and queues it for the
// undo window. What's refused now is answered now, never queued.
func (h *writeHandler) queueItem(ctx context.Context, dir, name string) writeResult {
	// The commit's span is linked to the request's.
	link := trace.LinkFromContext(ctx)
	_, span := h.metrics.tracer.Start(ctx, "write.item")
	defer span.End()
	if _, code, err := h.checkItem(dir, name); code != "" {
		return h.itemDone(ctx, span, "write-item", writeOpDelete, dir, name, code, err)
	}
	st := h.ws.queue.Enqueue(h.ws, dir, name, h.ws.cfg.Delete.Undo, func() writeResult {
		return h.commitDelete(link, dir, name)
	})
	span.SetAttributes(attribute.String("op", writeOpDelete), attribute.String("state", st.State))
	switch st.State {
	case pendingStateStopping:
		// The server stopped between the request's check and this item:
		// it's left where it is.
		return writeResult{Path: name, Error: pendingStateStopping, Message: writeMessages[pendingStateStopping]}
	case pendingStatePending:
		return writeResult{Path: name, OK: true, ID: st.ID, Remaining: st.Remaining}
	}
	return writeResult{Path: name, OK: true, ID: st.ID}
}

// commitDelete trashes a queued item once its window is over: the folder
// and the item are checked again, as they may have changed since. It
// has no request: its span is a new root, linked to the request's.
func (h *writeHandler) commitDelete(link trace.Link, dir, name string) (result writeResult) {
	ctx, span := h.metrics.tracer.Start(context.Background(), "write.commit",
		trace.WithNewRoot(), trace.WithLinks(link))
	defer span.End()
	defer func() {
		// A commit runs on a timer: what it can't do is its result, never
		// the server's end.
		if v := recover(); v != nil {
			slog.Error("A queued delete failed", "file", anonPath(path.Join(dir, name)), "panic", panicCategory(v))
			result = h.itemDone(ctx, span, "write-commit", writeOpDelete, dir, name, "io", nil)
		}
	}()
	var code string
	var err error
	if folderReason(h.fsys, h.ws, dir) != "" {
		code = "read-only"
	} else {
		code, err = h.trash(dir, name)
	}
	return h.itemDone(ctx, span, "write-commit", writeOpDelete, dir, name, code, err)
}

// panicCategory is what a recovered panic value may be logged as: its
// type, and an error's category, never its text, which may hold a path.
func panicCategory(v any) string {
	if err, ok := v.(error); ok {
		return fmt.Sprintf("%T: %s", v, errCategory(err))
	}
	return fmt.Sprintf("%T", v)
}

// itemDone records what became of an item (code "" when done) on span,
// write_items_total and, when it failed or was committed, the
// diagnostics event, and returns its result. op names the operation
// ("delete", "rename").
func (h *writeHandler) itemDone(ctx context.Context, span trace.Span, event, op, dir, name, code string, err error) writeResult {
	result := writeResult{Path: name, OK: code == ""}
	label := writeResultOK
	if code != "" {
		label = code
		result.Error = code
		result.Message = writeMessages[code]
		span.SetStatus(codes.Error, code)
	}
	if diagEnabled() && (code != "" || event == "write-commit") {
		diagEvent("server", event, map[string]any{
			"file": anonPath(path.Join(dir, name)), "kind": op, "result": label, "err": errCategory(err),
		})
	}
	span.SetAttributes(attribute.String("op", op), attribute.String("result", label))
	h.metrics.items.Add(context.WithoutCancel(ctx), 1, metric.WithAttributes(attribute.String("op", op), attribute.String("result", label)))
	return result
}

// validName reports whether name is the name of something directly in a
// folder.
func validName(name string) bool {
	return name != "" && name != "." && name != ".." && !strings.ContainsAny(name, "/\\\x00")
}

// trash moves the item name of the folder dir to the trash, and with a
// video its sidecars. It returns "" when done, else the error code and
// the error when there was one.
func (h *writeHandler) trash(dir, name string) (string, error) {
	info, code, err := h.checkItem(dir, name)
	if code != "" {
		return code, err
	}
	p := path.Join(dir, name)
	if info.IsDir() {
		rfs, ok := h.fsys.(types.RemoveAllFS)
		if !ok {
			return errCode(errNoRemove), errNoRemove
		}
		if err := rfs.RemoveAll(p); err != nil {
			return errCode(err), err
		}
		return "", nil
	}
	rfs, ok := h.fsys.(types.RemoveFS)
	if !ok {
		return errCode(errNoRemove), errNoRemove
	}
	// The sidecars are found before the video goes, as they're found by
	// it.
	var sidecars []videoSidecar
	if isVideo(name) {
		if sidecars, err = findSidecars(h.fsys, p); err != nil {
			h.sidecarFailed(p, writeOpDelete, err)
		}
	}
	if err := rfs.Remove(p); err != nil {
		return errCode(err), err
	}
	for _, s := range sidecars {
		if err := rfs.Remove(path.Join(dir, s.name)); err != nil {
			h.sidecarFailed(path.Join(dir, s.name), writeOpDelete, err)
		}
	}
	return "", nil
}

// checkItem is what can be told of the item name of the folder dir
// before it's trashed: its info, else the error code and the error when
// there was one.
func (h *writeHandler) checkItem(dir, name string) (fs.FileInfo, string, error) {
	if !validName(name) {
		return nil, "invalid", nil
	}
	p := path.Join(dir, name)
	// A mount point, or an archive's folder, belongs to another
	// filesystem: removing it would remove that filesystem's root, or ask
	// an archive to remove.
	if isMountPoint(h.ws, p) || isArchiveDir(h.fsys, p) {
		return nil, "read-only", nil
	}
	// RemoveAll of something that isn't there succeeds, so it's looked
	// for first. A symlink is itself, not what it points to: trashing it
	// moves the link alone, even one that leads out of the folder, which
	// ufs can't Stat through.
	info, err := fs.Lstat(h.fsys, p)
	if err != nil {
		return nil, errCode(err), err
	}
	return info, "", nil
}

// sidecarFailed logs a sidecar that couldn't be moved with its video,
// which was: the item isn't reported as failed.
func (h *writeHandler) sidecarFailed(p, op string, err error) {
	slog.Warn("A video's sidecar couldn't be moved", "file", anonPath(p), "op", op, "error", errCategory(err), "code", errCode(err))
	if diagEnabled() {
		diagEvent("server", "write-sidecar", map[string]any{
			"file": anonPath(p), "kind": op, "result": errCode(err), "err": errCategory(err),
		})
	}
}

// errCode is the error code for an error from Stat, Remove or RemoveAll.
func errCode(err error) string {
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return "not-found"
	case errors.Is(err, errors.ErrUnsupported):
		return "no-trash"
	case errors.Is(err, fs.ErrPermission):
		return "permission"
	case errors.Is(err, fs.ErrExist):
		return "exists"
	case errors.Is(err, fs.ErrInvalid):
		return "invalid"
	case isSharingViolation(err):
		return "locked"
	}
	return "io"
}

// isSharingViolation reports whether err is Windows saying that another
// program has the file open (ERROR_SHARING_VIOLATION,
// ERROR_LOCK_VIOLATION). Elsewhere those numbers mean other things.
func isSharingViolation(err error) bool {
	var errno syscall.Errno
	return runtime.GOOS == "windows" && errors.As(err, &errno) && (errno == 32 || errno == 33)
}
