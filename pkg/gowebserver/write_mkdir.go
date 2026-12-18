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
	"io/fs"
	"path"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"facette.io/natsort"
	"github.com/cloudfra/ufs/drivers/types"
)

// mkdirDateRange joins two taken dates the way a folder name says a
// span of days.
const mkdirDateSep = " – "

// mkdirDefault is the folder name of a selection that suggests nothing.
const mkdirDefault = "New folder"

// mkdirItems moves each of names into a new folder in dir, and answers a
// result for each, in the request's order, plus the new folder. name is
// the folder's name when the page chose one; empty lets the selection
// suggest it. Each moved item carries its path in the folder in To.
// dryRun answers the name and the moves, creating and moving nothing.
func (h *writeHandler) mkdirItems(ctx context.Context, dir string, names []string, name string, dryRun bool) ([]writeResult, *writeFolder) {
	rfs, rok := h.fsys.(types.RenameFS)
	mfs, mok := h.fsys.(types.MkdirFS)
	results := make([]writeResult, len(names))
	if !rok || !mok {
		for i, n := range names {
			results[i] = writeResult{Path: n, Error: "no-mkdir", Message: writeMessages["no-mkdir"]}
		}
		return results, nil
	}
	name = strings.TrimSpace(name)
	waiting := h.pendingNames(dir)
	infos := make([]fs.FileInfo, len(names))
	for i, n := range names {
		info, code, err := h.checkItem(dir, n)
		if code == "" && waiting[n] {
			code, err = "pending", nil
		}
		if code != "" {
			_, span := h.metrics.tracer.Start(ctx, "write.item")
			results[i] = h.itemDone(ctx, span, "write-item", writeOpMkdir, dir, n, code, err)
			span.End()
			continue
		}
		infos[i] = info
	}
	folder, code, err := h.mkdirName(ctx, dir, names, infos, name)
	movable := false
	for _, info := range infos {
		if info != nil {
			movable = true
			break
		}
	}
	if !movable {
		return results, nil
	}
	if code == "" && name != "" && h.folderExists(dir, folder) {
		// It answers exists rather than joining a folder that
		// appeared between the check and the create: MkdirAll would
		// reuse it, and the selection would move into someone else's
		// folder.
		code, err = "exists", nil
	}
	if code != "" {
		for i, n := range names {
			if infos[i] == nil {
				continue // its own error is already in
			}
			_, span := h.metrics.tracer.Start(ctx, "write.item")
			results[i] = h.itemDone(ctx, span, "write-item", writeOpMkdir, dir, n, code, err)
			span.End()
		}
		return results, nil
	}
	files := folderFiles(h.fsys, dir)
	moved := make([]string, 0, len(names))
	if !dryRun {
		if err := mfs.Mkdir(path.Join(dir, folder), 0o755); err != nil {
			code := errCode(err)
			for i, n := range names {
				if infos[i] == nil {
					continue
				}
				_, span := h.metrics.tracer.Start(ctx, "write.item")
				results[i] = h.itemDone(ctx, span, "write-item", writeOpMkdir, dir, n, code, err)
				span.End()
			}
			return results, nil
		}
	}
	for i, n := range names {
		if infos[i] == nil {
			continue
		}
		_, span := h.metrics.tracer.Start(ctx, "write.item")
		code, err := "", error(nil)
		if !dryRun {
			code, err = h.moveInto(rfs, dir, folder, n, infos[i], files)
		}
		result := h.itemDone(ctx, span, "write-item", writeOpMkdir, dir, n, code, err)
		span.End()
		if code == "" {
			result.To = folder + "/" + n
			if !dryRun && !infos[i].IsDir() {
				moved = append(moved, n)
			}
		}
		results[i] = result
	}
	out := &writeFolder{Name: folder}
	if !dryRun {
		out.Entry = h.entryJSON(dir, folder)
		out.Previews = movedPreviews(moved)
	}
	return results, out
}

// movedPreviews are the moved items a folder preview would show, in the
// order the folder lists them: the page fills the new row's filmstrip
// with them as the items land.
func movedPreviews(names []string) *folderPreview {
	var items []previewItem
	for _, n := range names {
		switch {
		case isImage(n):
			items = append(items, previewItem{File: n})
		case isVideo(n):
			items = append(items, previewItem{File: n, Video: true})
		}
	}
	if len(items) == 0 {
		return nil
	}
	slices.SortFunc(items, func(a, b previewItem) int {
		switch {
		case a.File == b.File:
			return 0
		case natsort.Compare(a.File, b.File):
			return -1
		default:
			return 1
		}
	})
	if len(items) > folderPreviewItems {
		items = items[:folderPreviewItems]
	}
	return &folderPreview{Items: items}
}

// mkdirName is the folder's name: the page's when it gave one, else the
// selection's suggestion, a free one. code says why it can't be named.
func (h *writeHandler) mkdirName(ctx context.Context, dir string, names []string, infos []fs.FileInfo, name string) (string, string, error) {
	if name != "" {
		if !validName(name) {
			return "", "invalid", nil
		}
		return name, "", nil
	}
	base := mkdirPrefix(names, infos)
	date := h.mkdirDates(ctx, dir, names, infos)
	switch {
	case base != "" && date != "":
		name = base + " " + date
	case base != "":
		name = base
	case date != "":
		name = date
	default:
		name = mkdirDefault
	}
	free := name
	for n := 1; h.folderExists(dir, free); n++ {
		free = name + "_" + strconv.Itoa(n)
	}
	return free, "", nil
}

// folderExists is whether dir already holds name.
func (h *writeHandler) folderExists(dir, name string) bool {
	_, err := fs.Stat(h.fsys, path.Join(dir, name))
	return err == nil
}

// mkdirPrefix is the name the selection suggests by its names: the
// longest stem they share, cut back to its last separator (space, _, -,
// .) and without trailing digits and separators, when that's still
// three characters.
func mkdirPrefix(names []string, infos []fs.FileInfo) string {
	prefix := ""
	for i, n := range names {
		if infos[i] == nil {
			continue // an item that won't move doesn't name the folder
		}
		stem := n
		if !infos[i].IsDir() {
			ext := path.Ext(n)
			stem = n[:len(n)-len(ext)]
		}
		if prefix == "" {
			prefix = stem
			continue
		}
		prefix = sharedPrefix(prefix, stem)
	}
	if i := strings.LastIndexAny(prefix, " _-."); i >= 0 {
		prefix = prefix[:i]
	}
	prefix = strings.TrimRight(prefix, "0123456789 _-.")
	if len(prefix) < 3 {
		return ""
	}
	return prefix
}

// sharedPrefix is the start the two names have in common.
func sharedPrefix(a, b string) string {
	for i := 0; i < len(a) && i < len(b); i++ {
		if a[i] != b[i] {
			return a[:i]
		}
	}
	if len(a) < len(b) {
		return a
	}
	return b
}

// mkdirDates are the taken dates of the items that have one, as
// "2024-05-01", or "2024-05-01 – 2024-05-03" when they span days; ""
// when none says when it was taken.
func (h *writeHandler) mkdirDates(ctx context.Context, dir string, names []string, infos []fs.FileInfo) string {
	loc, err := time.LoadLocation(h.ws.cfg.Rename.Zone)
	if err != nil {
		loc = time.Local
	}
	var dates []string
	for i, n := range names {
		if infos[i] == nil || infos[i].IsDir() {
			continue
		}
		kind := mediaKind(n)
		if kind == "" || h.info == nil {
			continue
		}
		_, mi, _, err := h.info.document(ctx, path.Join(dir, n), kind, infos[i])
		if err != nil {
			continue
		}
		t, ok := takenTime(takenWhen(mi), loc)
		if !ok {
			continue
		}
		dates = append(dates, t.Format("2006-01-02"))
	}
	if len(dates) == 0 {
		return ""
	}
	sort.Strings(dates)
	oldest, newest := dates[0], dates[len(dates)-1]
	if oldest == newest {
		return oldest
	}
	return oldest + mkdirDateSep + newest
}

// takenTime is a file's date and time of being taken, in loc for a time
// stored as UTC only; false when the file says nothing, or not a whole
// date.
func takenTime(taken string, loc *time.Location) (time.Time, bool) {
	if taken == "" {
		return time.Time{}, false
	}
	if t, err := time.Parse(time.RFC3339, taken); err == nil {
		if strings.HasSuffix(taken, "Z") {
			t = t.In(loc)
		}
		return t, true
	}
	if t, err := time.Parse("2006-01-02T15:04:05", taken); err == nil {
		return t, true
	}
	if t, err := time.Parse("2006-01-02", taken); err == nil {
		return t, true
	}
	return time.Time{}, false
}

// moveInto moves the item name of dir into the folder, and with a video
// its sidecars.
func (h *writeHandler) moveInto(rfs types.RenameFS, dir, folder, name string, info fs.FileInfo, files map[string]bool) (string, error) {
	into := path.Join(dir, folder)
	if err := rfs.Rename(path.Join(dir, name), path.Join(into, name)); err != nil {
		return errCode(err), err
	}
	if !info.IsDir() && isVideo(name) {
		stem := name[:len(name)-len(path.Ext(name))]
		for _, s := range renameSidecars(files, name, stem) {
			from := path.Join(dir, s.from)
			if err := rfs.Rename(from, path.Join(into, stem+s.suffix)); err != nil {
				h.sidecarFailed(from, writeOpMkdir, err)
			}
		}
	}
	return "", nil
}
