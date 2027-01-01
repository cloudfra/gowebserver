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
	"io/fs"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/cloudfra/ufs/drivers/types"
)

// op: "rename" gives every name of the batch the name its rule's
// pattern and its own metadata make (see rename_pattern.go); a video
// takes its sidecars with it. Nothing is overwritten and nothing moves
// between folders: a name already taken gets its file a time or a
// counter, and a file the rules don't cover stays where it is, with
// the reason as its result. The whole batch is named before any file
// moves, so the answer doesn't depend on the order the renames happen
// to run in.

// renamePlan is one file of a rename batch: what it's called now, what
// its pattern makes of it (base and lower-cased extension, the place a
// distinguishing time fits, its taken time), the sidecars that go with
// it — or the reason it stays.
type renamePlan struct {
	from     string
	base     string
	ext      string
	timeAt   int // end of the last date token in base, -1 with no date
	clock    string
	sidecars []renameSidecar
	when     string // sorts the batch by its taken time, then name
	to       string
	code     string
	err      error
	// manual marks the plan for a typed name: renameSetNames leaves it
	// as it is, since only a name out of a pattern has a date to step
	// aside or a counter to take.
	manual bool
}

// renameSidecar is a file that moves with its video: its old name and
// what follows the video's stem in it.
type renameSidecar struct {
	from, suffix string
}

// renameItems renames each of names, in the folder dir, and returns a
// result for each, in the request's order. Each carries its new name in
// To, the same name when it already had it. dryRun answers the names
// without touching the folder. to is a name as the person typed it,
// which takes the place of the rules for the whole request: one name
// may be given with it, and a name the folder already has is refused
// instead of moved aside.
func (h *writeHandler) renameItems(ctx context.Context, dir string, names []string, to string, dryRun bool) []writeResult {
	rfs, ok := h.fsys.(types.RenameFS)
	results := make([]writeResult, len(names))
	if !ok {
		for i, name := range names {
			results[i] = writeResult{Path: name, Error: "no-rename", Message: writeMessages["no-rename"]}
		}
		return results
	}
	if to != "" && len(names) != 1 {
		for i, name := range names {
			results[i] = writeResult{Path: name, Error: "invalid", Message: writeMessages["invalid"]}
		}
		return results
	}
	// An empty zone is the machine's own, which time.LoadLocation("") is
	// not: that one is UTC. Config.validate accepted the name at startup.
	loc := time.Local
	if zone := h.ws.cfg.Rename.Zone; zone != "" {
		if z, err := time.LoadLocation(zone); err == nil {
			loc = z
		}
	}
	// The folder's file names, read once: they say which names are in
	// use and which files are sidecars.
	files := folderFiles(h.fsys, dir)
	// A name still waiting to be trashed has a tombstone standing for
	// it in the page: moving the file would leave that tombstone over
	// nothing.
	waiting := h.pendingNames(dir)
	plans := make([]renamePlan, len(names))
	for i, name := range names {
		if waiting[name] {
			plans[i] = renamePlan{from: name, code: "pending", timeAt: -1}
			continue
		}
		if to != "" {
			plans[i] = h.renameManualPlan(dir, name, to, files)
			continue
		}
		plans[i] = h.renamePlan(ctx, dir, name, files, loc)
	}
	renameSetNames(plans, files)
	// An item renamed onto another item of the batch goes after it; a
	// pair that would swap names can't have both, and the second
	// reports "exists".
	var deferred []int
	for i, p := range plans {
		if !dryRun && p.code == "" && p.to != p.from && planHolds(plans, p.to) {
			deferred = append(deferred, i)
			continue
		}
		results[i] = h.renameOne(ctx, rfs, dir, p, dryRun)
	}
	for _, i := range deferred {
		results[i] = h.renameOne(ctx, rfs, dir, plans[i], dryRun)
	}
	return results
}

// pendingNames are the names of dir still waiting in the undo queue.
func (h *writeHandler) pendingNames(dir string) map[string]bool {
	out := map[string]bool{}
	if h.ws.queue == nil {
		return out
	}
	for _, s := range h.ws.queue.Pending(h.ws, dir) {
		if s.State == pendingStatePending {
			out[s.Name] = true
		}
	}
	return out
}

// renamePlan is what the rules make of the file name of the folder dir,
// or the reason it stays. files is the folder's file names, loc the
// zone a date stored as UTC is read in.
func (h *writeHandler) renamePlan(ctx context.Context, dir, name string, files map[string]bool, loc *time.Location) renamePlan {
	plan := renamePlan{from: name, timeAt: -1}
	info, code, err := h.checkItem(dir, name)
	if code != "" {
		plan.code, plan.err = code, err
		return plan
	}
	if info.IsDir() {
		plan.code = "no-metadata"
		return plan
	}
	rule := renameRuleFor(h.ws.cfg.RenameRules(), name)
	if rule == nil {
		plan.code = "no-metadata"
		return plan
	}
	tokens, err := parseRenamePattern(rule.Pattern) // accepted at startup
	if err != nil {
		plan.code, plan.err = "io", err
		return plan
	}
	kind := mediaKind(name)
	var mi *mediaInfo
	if kind != "" && h.info != nil {
		if _, m, _, err := h.info.document(ctx, path.Join(dir, name), kind, info); err == nil {
			mi = m
		}
	}
	ext := path.Ext(name)
	stem := name[:len(name)-len(ext)]
	year, month, day, clock := renameTaken(takenWhen(mi), info, loc)
	v := renameValues{
		year: year, month: month, day: day,
		original: renameOriginal(tokens, stem),
		camera:   renameField(mi, "Camera", "Camera"),
		artist:   renameField(mi, "Song", "Artist"),
		album:    renameField(mi, "Song", "Album"),
		title:    renameField(mi, "Song", "Title"),
		track:    renameTrack(renameField(mi, "Song", "Track")),
	}
	if mi != nil {
		v.res = renameFrame(mi.Width, mi.Height)
		v.duration = renameDurationName(mi.Duration)
	}
	base, timeAt := renderRename(tokens, v)
	plan.base, plan.ext = renameSanitized(base), strings.ToLower(ext)
	if plan.base == "" {
		plan.code = "no-metadata"
		return plan
	}
	plan.timeAt, plan.clock = timeAt, clock
	plan.when = year + "-" + pad2(month) + "-" + pad2(day) + " " + clock + "\x00" + name
	if isVideo(name) {
		plan.sidecars = renameSidecars(files, name, stem)
	}
	return plan
}

// renameManualPlan is the plan for the name a person typed (the info
// panel's Name, or a row's inline rename) instead of what the rules
// make. The typed name is kept as it was typed but for what a file name
// can't hold, and the file's own suffix when the typed name has none,
// so the item keeps being the kind of file it is. A name the folder
// already has fails as it is: nothing moves aside and no counter is
// added. files is the folder's file names, read by the caller.
func (h *writeHandler) renameManualPlan(dir, name, to string, files map[string]bool) renamePlan {
	plan := renamePlan{from: name, timeAt: -1, manual: true}
	info, code, err := h.checkItem(dir, name)
	if code != "" {
		plan.code, plan.err = code, err
		return plan
	}
	// A folder takes the typed name as it is: it has no suffix to keep
	// and no sidecars to follow. (An archive listed as a folder is a
	// file here, so it keeps the file's rules and its own suffix.)
	if info.IsDir() {
		plan.to = renameSanitized(strings.TrimSpace(to))
		if !validName(plan.to) {
			plan.code = "invalid"
			return plan
		}
		if plan.to != name {
			if _, err := fs.Lstat(h.fsys, path.Join(dir, plan.to)); err == nil {
				plan.code = "exists"
				return plan
			}
		}
		return plan
	}
	ext := path.Ext(name)
	typed := renameSanitized(strings.TrimSpace(to))
	// A typed name that says nothing once the characters a name can't
	// hold are replaced, or that is the folder itself or above it.
	if !validName(typed) {
		plan.code = "invalid"
		return plan
	}
	if path.Ext(typed) == "" {
		typed += ext
	}
	plan.to, plan.ext = typed, path.Ext(typed)
	if typed != name {
		if _, err := fs.Lstat(h.fsys, path.Join(dir, typed)); err == nil {
			plan.code = "exists"
			return plan
		}
	}
	if isVideo(name) {
		plan.sidecars = renameSidecars(files, name, name[:len(name)-len(ext)])
	}
	return plan
}

// takenWhen is a document's date and time, "" for a file whose metadata
// couldn't be read or says nothing.
func takenWhen(mi *mediaInfo) string {
	if mi == nil {
		return ""
	}
	return mi.Taken
}

// pad2 is a date part, "00" when the file doesn't say it, only to sort
// a batch by its dates.
func pad2(part string) string {
	if part == "" {
		return "00"
	}
	return part
}

// renameSidecars are the files of the folder that are sidecars of the
// video, with what follows the video's stem in each name.
func renameSidecars(files map[string]bool, video, stem string) []renameSidecar {
	var out []renameSidecar
	for name := range files {
		if name == video || !strings.HasPrefix(name, stem+".") {
			continue
		}
		for _, role := range sidecarRoles(name) {
			if role.base == stem {
				out = append(out, renameSidecar{from: name, suffix: name[len(stem):]})
				break
			}
		}
	}
	return out
}

// renameSetNames settles the whole batch's names, in the order its
// files were taken: the pattern's name; its taken time after the date
// when another file of the batch shares it, when it's in use, or when
// the folder already has that name with a time after the date, from an
// earlier rename of the same day; and a counter when even the time is
// the same (a burst within one second). Re-running on the result gives
// the same names, except for a lone file of a day whose siblings went
// to the trash: it loses the time, as the day is alone again.
func renameSetNames(plans []renamePlan, files map[string]bool) {
	live := map[string]bool{}
	for name := range files {
		live[name] = true
	}
	own := map[string]bool{}
	for _, p := range plans {
		if p.code == "" {
			own[p.from] = true
		}
	}
	for name := range own {
		delete(live, name)
	}
	// First pass: what each file's pattern name is, and, once it needs
	// one, its timed name.
	var order []int
	bases := make([]string, len(plans))
	chosen := make([]string, len(plans))
	countBase := map[string]int{}
	for i, p := range plans {
		if p.code != "" || p.manual {
			continue
		}
		order = append(order, i)
		bases[i] = p.base + p.ext
		countBase[bases[i]]++
	}
	for _, i := range order {
		p := plans[i]
		cand := bases[i]
		if (countBase[cand] > 1 || live[cand] || renameHasTimed(files, own, p)) && p.timeAt >= 0 && p.clock != "" {
			cand = p.base[:p.timeAt] + "_" + p.clock + p.base[p.timeAt:] + p.ext
		}
		chosen[i] = cand
	}
	// Second pass, in taken order: a name the folder or an earlier file
	// of the batch has gets its counter.
	sort.Slice(order, func(a, b int) bool { return plans[order[a]].when < plans[order[b]].when })
	for _, i := range order {
		p := &plans[i]
		cand := chosen[i]
		if live[cand] {
			stem := cand[:len(cand)-len(p.ext)]
			for n := 1; ; n++ {
				try := stem + "_" + strconv.Itoa(n) + p.ext
				if !live[try] {
					cand = try
					break
				}
			}
		}
		p.to = cand
		live[cand] = true
	}
}

// renameHasTimed is whether the folder, apart from the batch's own
// files, already holds the pattern's name with a time after the date
// or a counter on it.
func renameHasTimed(files, own map[string]bool, p renamePlan) bool {
	if p.timeAt < 0 {
		return false
	}
	re := regexp.MustCompile(`^` + regexp.QuoteMeta(p.base[:p.timeAt]) + `(?:_\d{2}-\d{2}-\d{2})?(?:_\d+)?` +
		regexp.QuoteMeta(p.base[p.timeAt:]+p.ext) + `$`)
	for name := range files {
		if !own[name] && re.MatchString(name) {
			return true
		}
	}
	return false
}

// planHolds is whether a file the batch isn't moving yet stands at
// name.
func planHolds(plans []renamePlan, name string) bool {
	for _, p := range plans {
		if p.code == "" && p.from == name && p.to != name {
			return true
		}
	}
	return false
}

// renameOne answers one plan: it moves the planned file, and its
// sidecars, when it's to be moved, and records the outcome as delete
// items record theirs.
func (h *writeHandler) renameOne(ctx context.Context, rfs types.RenameFS, dir string, p renamePlan, dryRun bool) writeResult {
	_, span := h.metrics.tracer.Start(ctx, "write.item")
	defer span.End()
	code, err := p.code, p.err
	if p.code == "" && p.to != p.from && !dryRun {
		code, err = h.renameFile(rfs, dir, p)
	}
	result := h.itemDone(ctx, span, "write-item", writeOpRename, dir, p.from, code, err)
	if code == "" {
		result.To = p.to
		// A dry run changed nothing, so there's no new item to show.
		if !dryRun {
			result.Entry = h.entryJSON(dir, p.to)
		}
	}
	return result
}

// entryJSON is the item dir/name as the page's lists take an item, which
// is how it patches a renamed one without loading the folder again. It's
// nil when the item can't be looked at, just after it moved.
func (h *writeHandler) entryJSON(dir, name string) json.RawMessage {
	d := h.pageEntry(dir, name)
	if d == nil {
		return nil
	}
	return json.RawMessage(d.ListJS(false))
}

// pageEntry is the file at dir/name (a slash path) as the page's lists
// take an item, or nil when it can't be looked at.
func (h *writeHandler) pageEntry(dir, name string) *DirEntry {
	p := path.Join(dir, name)
	info, err := fs.Stat(h.fsys, p)
	if err != nil {
		return nil
	}
	isArchive := isArchiveDir(h.fsys, p)
	isDir := info.IsDir() || isArchive
	icon := nameToIconClass(isDir, name)
	return &DirEntry{
		Name:       name,
		Size:       uint64(info.Size()), // #nosec G115 -- a file's size is not negative
		ModTime:    info.ModTime(),
		IsDir:      info.IsDir(),
		IsArchive:  isArchive,
		IsViewable: !isDir && isRichViewable(icon),
		IconClass:  icon,
	}
}

// renameFile moves the planned file to its name, then its sidecars.
func (h *writeHandler) renameFile(rfs types.RenameFS, dir string, p renamePlan) (string, error) {
	if err := renameTo(rfs, path.Join(dir, p.from), path.Join(dir, p.to)); err != nil {
		return errCode(err), err
	}
	newStem := p.to[:len(p.to)-len(p.ext)]
	for _, s := range p.sidecars {
		from := path.Join(dir, s.from)
		if err := renameTo(rfs, from, path.Join(dir, newStem+s.suffix)); err != nil {
			h.sidecarFailed(from, writeOpRename, err)
		}
	}
	return "", nil
}

// renameTo moves oldPath to newPath, going through a temporary name
// when only the case changes: a case-insensitive disk would take the
// rename for a file replacing itself.
func renameTo(rfs types.RenameFS, oldPath, newPath string) error {
	if oldPath != newPath && strings.EqualFold(oldPath, newPath) {
		for n := 0; ; n++ {
			temp := oldPath + ".gows-rename-" + strconv.Itoa(n)
			if _, err := fs.Stat(rfs, temp); err != nil {
				if err := rfs.Rename(oldPath, temp); err != nil {
					return err
				}
				oldPath = temp
				break
			}
		}
	}
	return rfs.Rename(oldPath, newPath)
}

// folderFiles is the names of the files directly in the folder dir of
// fsys, the root folder given as "" or "."; a folder that can't be
// listed has none.
func folderFiles(fsys fs.FS, dir string) map[string]bool {
	names := map[string]bool{}
	if dir == "" {
		dir = "."
	}
	entries, err := fs.ReadDir(fsys, dir)
	if err != nil {
		return names
	}
	for _, e := range entries {
		if !e.IsDir() {
			names[e.Name()] = true
		}
	}
	return names
}
