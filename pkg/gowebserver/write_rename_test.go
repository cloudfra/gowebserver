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
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	gowstesting "github.com/cloudfra/gowebserver/internal/gowebserver/testing"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// renameOn is a write configuration with rename on and its built-in rules.
var renameOn = Write{Enabled: true, Rename: WriteRename{Enabled: true}}

func renameBody(t *testing.T, paths ...string) string {
	t.Helper()
	b, err := json.Marshal(writeRequest{Op: "rename", Paths: paths})
	require.NoError(t, err)
	return string(b)
}

// renameToBody is a rename to a typed name (the info panel's Name).
func renameToBody(t *testing.T, name, to string) string {
	t.Helper()
	b, err := json.Marshal(writeRequest{Op: "rename", Paths: []string{name}, To: to})
	require.NoError(t, err)
	return string(b)
}

// requestBody is a write request as JSON, however odd of it.
func requestBody(t *testing.T, req writeRequest) string {
	t.Helper()
	b, err := json.Marshal(req)
	require.NoError(t, err)
	return string(b)
}

// renamedTo is each item's new name, in the request's order.
func renamedTo(t *testing.T, a writeAnswer) []string {
	t.Helper()
	res := deleteResults(t, a)
	out := make([]string, 0, len(res))
	for _, r := range res {
		out = append(out, r.To)
	}
	return out
}

// folderNames is the files directly in dir, sorted.
func folderNames(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	require.NoError(t, err)
	var names []string
	for _, e := range entries {
		if !e.IsDir() {
			names = append(names, e.Name())
		}
	}
	slices.Sort(names)
	return names
}

func TestRenameDisabled(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "a.txt"), "a")
	ts := writeTestServer(t, dir, deleteOn, nil)
	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", renameBody(t, "a.txt"), nil)
	assert.Equal(t, http.StatusForbidden, a.status)
	assert.Equal(t, "disabled", writeError(t, a)["error"])
	assert.Equal(t, []string{"a.txt"}, folderNames(t, dir))
}

func TestRenamePhoto(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "IMG_0001.jpg"), string(gowstesting.MustMediaFile(t, "eiffel-tower.jpg")))
	ts := writeTestServer(t, dir, renameOn, nil)
	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", renameBody(t, "IMG_0001.jpg"), nil)
	assert.Equal(t, []string{"2024-05-01.jpg"}, renamedTo(t, a))
	assert.Equal(t, []string{"2024-05-01.jpg"}, folderNames(t, dir))
}

// TestRenameResultEntry checks a rename answers with the item as the
// page's lists take it, which is how the page changes its rows and
// tiles without loading the folder again.
func TestRenameResultEntry(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "IMG_0001.jpg"), string(gowstesting.MustMediaFile(t, "eiffel-tower.jpg")))
	ts := writeTestServer(t, dir, renameOn, nil)
	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", renameBody(t, "IMG_0001.jpg"), nil)
	res := deleteResults(t, a)
	require.Len(t, res, 1)
	var entry []any
	require.NoError(t, json.Unmarshal(res[0].Entry, &entry), string(res[0].Entry))
	require.Len(t, entry, 6)
	assert.Equal(t, float64(listKindFile), entry[0])
	assert.Equal(t, "2024-05-01.jpg", entry[1])
	assert.Equal(t, "2024-05-01.jpg", entry[2])
	assert.Equal(t, "image", entry[3])
}

func TestRenameSubFolder(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "2024", "IMG_0001.jpg"), string(gowstesting.MustMediaFile(t, "eiffel-tower.jpg")))
	ts := writeTestServer(t, dir, renameOn, nil)
	a := postWrite(t, http.MethodPost, ts.URL+"/2024/?write", "application/json", renameBody(t, "IMG_0001.jpg"), nil)
	assert.Equal(t, []string{"2024-05-01.jpg"}, renamedTo(t, a))
	assert.Equal(t, []string{"2024-05-01.jpg"}, folderNames(t, filepath.Join(dir, "2024")))
}

// TestRenamePending checks a name still waiting in the undo queue is not
// renamed: the page's tombstone stands for that file, and the queued
// delete would then move nothing. Taking it back lets the rename work.
func TestRenamePending(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "IMG_0001.jpg"), string(gowstesting.MustMediaFile(t, "eiffel-tower.jpg")))
	cfg := renameOn
	cfg.Delete = WriteDelete{Enabled: true, Undo: time.Minute}
	ws := &writeSetup{cfg: cfg, mounts: map[string]string{"": mountReason(dir)}, queue: newWriteQueue(newFakeClock())}
	ts := writeTestServerSpec(t, dir, ws, nil)

	d := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", deleteBody(t, "IMG_0001.jpg"), nil)
	id := deleteResults(t, d)[0].ID
	require.NotEmpty(t, id)

	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", renameBody(t, "IMG_0001.jpg"), nil)
	res := deleteResults(t, a)
	require.Len(t, res, 1)
	assert.Equal(t, "pending", res[0].Error, a.body)
	assert.False(t, res[0].OK)

	require.Equal(t, pendingStateCanceled, undoWrite(t, ts, "/", id)[0].State)
	a = postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", renameBody(t, "IMG_0001.jpg"), nil)
	assert.Equal(t, []string{"2024-05-01.jpg"}, renamedTo(t, a))
	assert.Equal(t, []string{"2024-05-01.jpg"}, folderNames(t, dir))
}

// TestRenameDryRun checks a dry run answers the names a batch would get,
// and leaves the folder as it was.
func TestRenameDryRun(t *testing.T) {
	dir, _ := writeTestDir(t)
	photo := gowstesting.MustMediaFile(t, "eiffel-tower.jpg")
	writeFile(t, filepath.Join(dir, "IMG_0001.jpg"), string(photo))
	writeFile(t, filepath.Join(dir, "IMG_0002.jpg"), string(photo))
	ts := writeTestServer(t, dir, renameOn, nil)

	b, err := json.Marshal(writeRequest{Op: "rename", Paths: []string{"IMG_0001.jpg", "IMG_0002.jpg"}, DryRun: true})
	require.NoError(t, err)
	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", string(b), nil)
	assert.Equal(t, []string{"2024-05-01_18-45-10.jpg", "2024-05-01_18-45-10_1.jpg"}, renamedTo(t, a))
	for _, r := range deleteResults(t, a) {
		assert.Empty(t, r.Entry, r.Path)
	}
	assert.Equal(t, []string{"IMG_0001.jpg", "IMG_0002.jpg"}, folderNames(t, dir))
}

// TestRenameBurst checks the names of photos taken within one second of
// each other, and that renaming them again changes nothing.
func TestRenameBurst(t *testing.T) {
	dir, _ := writeTestDir(t)
	photo := gowstesting.MustMediaFile(t, "eiffel-tower.jpg")
	writeFile(t, filepath.Join(dir, "IMG_0001.jpg"), string(photo))
	writeFile(t, filepath.Join(dir, "IMG_0002.jpg"), string(photo))
	ts := writeTestServer(t, dir, renameOn, nil)
	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", renameBody(t, "IMG_0001.jpg", "IMG_0002.jpg"), nil)
	// One second, so the time can't tell them apart and the counter does.
	assert.Equal(t, []string{"2024-05-01_18-45-10.jpg", "2024-05-01_18-45-10_1.jpg"}, renamedTo(t, a))
	names := folderNames(t, dir)
	assert.Equal(t, []string{"2024-05-01_18-45-10.jpg", "2024-05-01_18-45-10_1.jpg"}, names)

	a = postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", renameBody(t, names...), nil)
	assert.Equal(t, names, renamedTo(t, a), "renaming what's already named changes nothing")
	assert.Equal(t, names, folderNames(t, dir))
}

// TestRenameAfterTrash checks the file left alone for a day keeps its
// time, which another file of the same day renamed later needs.
func TestRenameAfterTrash(t *testing.T) {
	dir, _ := writeTestDir(t)
	photo := gowstesting.MustMediaFile(t, "eiffel-tower.jpg")
	writeFile(t, filepath.Join(dir, "IMG_0001.jpg"), string(photo))
	writeFile(t, filepath.Join(dir, "IMG_0002.jpg"), string(photo))
	cfg := Write{Enabled: true, Delete: WriteDelete{Enabled: true}, Rename: WriteRename{Enabled: true}}
	ts := writeTestServer(t, dir, cfg, nil)
	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", renameBody(t, "IMG_0001.jpg", "IMG_0002.jpg"), nil)
	require.Len(t, renamedTo(t, a), 2)
	a = postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", deleteBody(t, "2024-05-01_18-45-10.jpg"), nil)
	require.Len(t, deleteResults(t, a), 1)

	// The name the trashed photo had is free again, and the new photo
	// of the same second takes it: the day is not alone, so it keeps
	// the time.
	writeFile(t, filepath.Join(dir, "IMG_0003.jpg"), string(photo))
	a = postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", renameBody(t, "IMG_0003.jpg"), nil)
	assert.Equal(t, []string{"2024-05-01_18-45-10.jpg"}, renamedTo(t, a))
}

func TestRenameVideoSidecars(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "night-walk.mp4"), string(gowstesting.MustMediaFile(t, "night-walk.mp4")))
	writeFile(t, filepath.Join(dir, "night-walk.chapters.vtt"), "WEBVTT")
	writeFile(t, filepath.Join(dir, "night-walk.en.vtt"), "WEBVTT")
	writeFile(t, filepath.Join(dir, "notes.txt"), "hello")
	ts := writeTestServer(t, dir, renameOn, nil)
	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", renameBody(t, "night-walk.mp4"), nil)
	// 640x360 is no standard frame, so its size is spelled out.
	assert.Equal(t, []string{"2024-10-12 640x360.mp4"}, renamedTo(t, a))
	assert.Equal(t, []string{
		"2024-10-12 640x360.chapters.vtt", "2024-10-12 640x360.en.vtt",
		"2024-10-12 640x360.mp4", "notes.txt",
	}, folderNames(t, dir))
}

func TestRenameZone(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "night-walk.mp4"), string(gowstesting.MustMediaFile(t, "night-walk.mp4")))
	cfg := Write{Enabled: true, Rename: WriteRename{Enabled: true, Zone: "Pacific/Kiritimati"}}
	ts := writeTestServer(t, dir, cfg, nil)
	// The video's time is stored as UTC only, so the zone decides its
	// date: fourteen hours on, it is the next day.
	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", renameBody(t, "night-walk.mp4"), nil)
	assert.Equal(t, []string{"2024-10-13 640x360.mp4"}, renamedTo(t, a))
}

func TestRenameCustomRule(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "track3.mp3"), string(testMP3()))
	cfg := Write{Enabled: true, Rename: WriteRename{
		Enabled: true,
		Rules:   []RenameRule{{File: RenameFiles{"audio"}, Pattern: "$track $artist - $album - $title"}},
	}}
	ts := writeTestServer(t, dir, cfg, nil)
	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", renameBody(t, "track3.mp3"), nil)
	assert.Equal(t, []string{"03 The Example Band - Test Tones - Harbor Lights.mp3"}, renamedTo(t, a))
}

func TestRenameNoRule(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "notes.txt"), "hello")
	require.NoError(t, os.Mkdir(filepath.Join(dir, "sub"), 0o0750))
	ts := writeTestServer(t, dir, renameOn, nil)
	// The built-in rules cover pictures, videos and songs: a text file
	// and a folder stay where they are.
	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", renameBody(t, "notes.txt", "sub"), nil)
	for _, r := range deleteResults(t, a) {
		assert.Equal(t, "no-metadata", r.Error, r.Path)
		assert.False(t, r.OK)
		assert.Empty(t, r.To)
	}
	assert.Equal(t, []string{"notes.txt"}, folderNames(t, dir))
}

func TestRenameExtensionRuleAndModTime(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "notes.txt"), "hello")
	when := time.Date(2021, 3, 4, 5, 6, 7, 0, time.UTC)
	require.NoError(t, os.Chtimes(filepath.Join(dir, "notes.txt"), when, when))
	cfg := Write{Enabled: true, Rename: WriteRename{
		Enabled: true,
		Rules:   []RenameRule{{File: RenameFiles{".txt"}, Pattern: "YYYY-MM-DD $original"}},
	}}
	ts := writeTestServer(t, dir, cfg, nil)
	// No metadata to read: the date it was last changed, kept in the
	// server's zone.
	loc := time.Local
	want := when.In(loc).Format("2006-01-02") + " notes.txt"
	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", renameBody(t, "notes.txt"), nil)
	assert.Equal(t, []string{want}, renamedTo(t, a))

	a = postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", renameBody(t, want), nil)
	assert.Equal(t, []string{want}, renamedTo(t, a), "$original reads what the name already holds")
}

// TestRenameManual checks the typed name (the info panel's Name): it
// needs no rule, keeps the file's own suffix when the typed name has
// none, and a name the folder has is refused instead of moved aside.
func TestRenameManual(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "notes.txt"), "hello")
	writeFile(t, filepath.Join(dir, "keep.txt"), "keep")
	ts := writeTestServer(t, dir, renameOn, nil)
	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", renameToBody(t, "notes.txt", "a memo"), nil)
	assert.Equal(t, []string{"a memo.txt"}, renamedTo(t, a))
	a = postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", renameToBody(t, "a memo.txt", "keep"), nil)
	res := deleteResults(t, a)
	require.Len(t, res, 1)
	assert.Equal(t, "exists", res[0].Error, a.body)
	a = postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", renameToBody(t, "a memo.txt", "memo.md"), nil)
	assert.Equal(t, []string{"memo.md"}, renamedTo(t, a))
	assert.Equal(t, []string{"keep.txt", "memo.md"}, folderNames(t, dir))
}

// TestRenameManualVideo moves a video's sidecars with the typed name,
// as a rule's rename moves them with its own.
func TestRenameManualVideo(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "night-walk.mp4"), string(gowstesting.MustMediaFile(t, "night-walk.mp4")))
	writeFile(t, filepath.Join(dir, "night-walk.en.vtt"), "WEBVTT")
	ts := writeTestServer(t, dir, renameOn, nil)
	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", renameToBody(t, "night-walk.mp4", "moon walk"), nil)
	assert.Equal(t, []string{"moon walk.mp4"}, renamedTo(t, a))
	assert.Equal(t, []string{"moon walk.en.vtt", "moon walk.mp4"}, folderNames(t, dir))
}

// TestRenameManualSaysNo checks a typed name takes exactly one item,
// and says nothing a name couldn't be.
func TestRenameManualSaysNo(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "a.txt"), "a")
	require.NoError(t, os.Mkdir(filepath.Join(dir, "sub"), 0o0750))
	cfg := renameOn
	cfg.Delete = WriteDelete{Enabled: true}
	ts := writeTestServer(t, dir, cfg, nil)
	// A typed name is one file's: a batch of them is refused whole.
	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json",
		requestBody(t, writeRequest{Op: "rename", Paths: []string{"a.txt", "sub"}, To: "x"}), nil)
	res := deleteResults(t, a)
	require.Len(t, res, 2)
	for _, r := range res {
		assert.Equal(t, "invalid", r.Error, r.Path)
	}
	for name, body := range map[string]string{
		"empty": renameToBody(t, "a.txt", " .. "),
	} {
		a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", body, nil)
		res := deleteResults(t, a)
		require.Len(t, res, 1, name)
		assert.Equal(t, "invalid", res[0].Error, name)
	}
	// A delete has no typed name: the request is refused whole.
	a = postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json",
		requestBody(t, writeRequest{Op: "delete", Paths: []string{"a.txt"}, To: "x"}), nil)
	assert.Equal(t, http.StatusBadRequest, a.status)
	assert.Equal(t, "invalid", writeError(t, a)["error"])
	assert.Equal(t, []string{"a.txt"}, folderNames(t, dir))
}

// TestRenameManualFolder renames a folder by a typed name: the name is
// taken as it comes, a name the folder has is refused, and what's in
// the folder comes along.
func TestRenameManualFolder(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "keep.txt"), "keep")
	sub := filepath.Join(dir, "sub")
	require.NoError(t, os.Mkdir(sub, 0o0750))
	writeFile(t, filepath.Join(sub, "deep.jpg"), "x")
	ts := writeTestServer(t, dir, renameOn, nil)
	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", renameToBody(t, "sub", "my trip"), nil)
	assert.Equal(t, []string{"my trip"}, renamedTo(t, a))
	_, err := os.Stat(filepath.Join(dir, "my trip", "deep.jpg"))
	assert.NoError(t, err, "what's in the folder comes along")
	a = postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", renameToBody(t, "my trip", "keep.txt"), nil)
	res := deleteResults(t, a)
	require.Len(t, res, 1)
	assert.Equal(t, "exists", res[0].Error, a.body)
	a = postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", renameToBody(t, "my trip", "trip.2024"), nil)
	res = deleteResults(t, a)
	require.Len(t, res, 1)
	require.NotNil(t, res[0].Entry)
	assert.Contains(t, string(res[0].Entry), `"trip.2024"`)
	_, err = os.Stat(filepath.Join(dir, "trip.2024", "deep.jpg"))
	assert.NoError(t, err)
}

func TestRenameRefusesBadNames(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "a.txt"), "a")
	ts := writeTestServer(t, dir, renameOn, nil)
	for _, path := range []string{"../a.txt", "sub/b.txt"} {
		a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", renameBody(t, path), nil)
		assert.Equal(t, http.StatusOK, a.status)
		res := deleteResults(t, a)
		require.Len(t, res, 1)
		assert.Equal(t, "invalid", res[0].Error)
	}
}

func TestRenameValidate(t *testing.T) {
	for name, r := range map[string]WriteRename{
		"zone":     {Enabled: true, Zone: "Mars/Valles"},
		"kind":     {Enabled: true, Rules: []RenameRule{{File: RenameFiles{"pictures"}, Pattern: "YYYY"}}},
		"unknown":  {Enabled: true, Rules: []RenameRule{{File: RenameFiles{"images"}, Pattern: "$size"}}},
		"empty":    {Enabled: true, Rules: []RenameRule{{File: RenameFiles{"images"}, Pattern: ""}}},
		"slash":    {Enabled: true, Rules: []RenameRule{{File: RenameFiles{"images"}, Pattern: "YYYY/MM"}}},
		"trailing": {Enabled: true, Rules: []RenameRule{{File: RenameFiles{"images"}, Pattern: "YYYY \\"}}},
	} {
		assert.Error(t, validateRename(r), name)
	}
	assert.NoError(t, validateRename(WriteRename{Enabled: true, Zone: "Europe/Paris", Rules: []RenameRule{
		{File: RenameFiles{"images"}, Pattern: `YYYY-MM-DD \$original ($camera)`},
	}}))
}

func TestRenameTokens(t *testing.T) {
	assert.Nil(t, Write{}.RenameTokens())
	assert.Equal(t, []string{"images", "videos", "audio"}, renameOn.RenameTokens())
	cfg := Write{Enabled: true, Rename: WriteRename{Enabled: true, Rules: []RenameRule{
		{File: RenameFiles{".xlsx", ".docx"}, Pattern: "$original"},
		{File: RenameFiles{"images"}, Pattern: "YYYY"},
		{File: RenameFiles{".xlsx"}, Pattern: "MM"},
	}}}
	assert.Equal(t, []string{".xlsx", ".docx", "images"}, cfg.RenameTokens())
}

// TestListingRenameOn checks what the page is told about the rules: the
// words that say where a Rename would do something, and renameOn that a
// name may be typed at all. With rename off the page gets neither, so it
// offers no Rename.
func TestListingRenameOn(t *testing.T) {
	ws := &writeSetup{cfg: renameOn, mounts: map[string]string{"": ""}}
	body := writeListing(t, t.TempDir(), "/", ws)
	assert.Contains(t, body, `write: {"ops":{"delete":false,"rename":["images","videos","audio"],"renameOn":true},"undo":0,"pending":[],"readOnly":false}`)

	ws = &writeSetup{cfg: deleteOn, mounts: map[string]string{"": ""}}
	body = writeListing(t, t.TempDir(), "/", ws)
	assert.Contains(t, body, `write: {"ops":{"delete":true},"undo":0,"pending":[],"readOnly":false}`)
}

func TestRenamePatternParse(t *testing.T) {
	tokens, err := parseRenamePattern(`YYYY-MM-DD $original \$res`)
	require.NoError(t, err)
	assert.Equal(t, []renameToken{
		{kind: 'y'},
		{kind: 'l', name: "-"},
		{kind: 'm'},
		{kind: 'l', name: "-"},
		{kind: 'd'},
		{kind: 'l', name: " "},
		{kind: 'v', name: "original"},
		{kind: 'l', name: " $res"},
	}, tokens)
}

func TestRenamePatternValues(t *testing.T) {
	tokens, err := parseRenamePattern("YYYY-MM-DD $camera $res")
	require.NoError(t, err)
	name, timeAt := renderRename(tokens, renameValues{year: "2024", month: "05", day: "01", camera: "Pixel 8"})
	assert.Equal(t, "2024-05-01 Pixel 8", name)
	assert.Equal(t, len("2024-05-01"), timeAt)

	// Nothing the pattern asks for is left without its separator, and
	// a pattern with no value at all is the date alone.
	tokens, err = parseRenamePattern("$artist - $title")
	require.NoError(t, err)
	name, _ = renderRename(tokens, renameValues{artist: "The Band"})
	assert.Equal(t, "The Band", name)
	name, timeAt = renderRename(tokens, renameValues{})
	assert.Equal(t, "", name)
	assert.Equal(t, -1, timeAt)

	// A date is a name the file can be given; a name can't be empty.
	tokens, err = parseRenamePattern("$artist - $title")
	require.NoError(t, err)
	name, _ = renderRename(tokens, renameValues{year: "2024", month: "05", day: "01"})
	assert.Equal(t, "2024-05-01", name)
}

// TestRenamePatternValueSanitized checks a value the file said is
// cleaned before it goes into the name, so where renderRename says a
// date ends is still a place in the name that gets stored.
func TestRenamePatternValueSanitized(t *testing.T) {
	tokens, err := parseRenamePattern("$original YYYY-MM-DD")
	require.NoError(t, err)
	// NEL: two bytes in UTF-8, a control character, and one thing a
	// file name can't hold; it becomes the "-" of the name.
	name, timeAt := renderRename(tokens, renameValues{original: "a\u0085b", year: "2024", month: "05", day: "01"})
	assert.Equal(t, "a-b 2024-05-01", name)

	// The offset is used to slice the stored base, so a name cleaned
	// after rendering would put it past the end.
	plan := renamePlan{base: renameSanitized(name), ext: ".txt", timeAt: timeAt}
	assert.True(t, renameHasTimed(map[string]bool{"a-b 2024-05-01_18-45-10.txt": true}, nil, plan))
}

func TestRenameOriginal(t *testing.T) {
	tokens, err := parseRenamePattern("YYYY-MM-DD $original")
	require.NoError(t, err)
	for stem, want := range map[string]string{
		"IMG_0001":                  "IMG_0001", // never named by this pattern
		"2024-05-01 IMG_0001":       "IMG_0001",
		"2024-05-01_18-45-10 IMG":   "IMG",
		"2024-05-01_18-45-10_1 IMG": "IMG",
	} {
		assert.Equal(t, want, renameOriginal(tokens, stem), stem)
	}
	// A name with nothing left for $original keeps it whole.
	assert.Equal(t, "2024-05-01_18-45-10", renameOriginal(tokens, "2024-05-01_18-45-10"))
}

func TestRenameTaken(t *testing.T) {
	dir := t.TempDir()
	mod := time.Date(2000, 1, 2, 3, 4, 5, 0, time.UTC)
	writeFile(t, filepath.Join(dir, "f"), "f")
	require.NoError(t, os.Chtimes(filepath.Join(dir, "f"), mod, mod))
	info, err := os.Stat(filepath.Join(dir, "f"))
	require.NoError(t, err)
	paris, err := time.LoadLocation("Europe/Paris")
	require.NoError(t, err)

	y, m, d, clock := renameTaken("2024-05-01T18:45:10+02:00", info, paris)
	assert.Equal(t, []string{"2024", "05", "01", "18-45-10"}, []string{y, m, d, clock})

	// UTC only: the name's zone decides; a wall clock keeps its own.
	y, _, d, clock = renameTaken("2024-10-12T21:04:00Z", info, paris)
	assert.Equal(t, []string{"2024", "12", "23-04-00"}, []string{y, d, clock})
	y, _, d, clock = renameTaken("2024-10-12T21:04:00+09:00", info, paris)
	assert.Equal(t, []string{"2024", "12", "21-04-00"}, []string{y, d, clock})

	// A song's year, and a file that says nothing.
	y, m, d, clock = renameTaken("2019", info, paris)
	assert.Equal(t, []string{"2019", "", "", ""}, []string{y, m, d, clock})
	y, m, d, clock = renameTaken("2019-04", info, paris)
	assert.Equal(t, []string{"2019", "04", "", ""}, []string{y, m, d, clock})
	y, m, d, clock = renameTaken("", info, paris)
	assert.Equal(t, []string{"2000", "01", "02", "04-04-05"}, []string{y, m, d, clock})
}

func TestRenameNameParts(t *testing.T) {
	assert.Equal(t, "", renameDurationName(0))
	assert.Equal(t, "45s", renameDurationName(44.6))
	assert.Equal(t, "3m12s", renameDurationName(192))
	assert.Equal(t, "1h02m03s", renameDurationName(3723))

	assert.Equal(t, "03", renameTrack("3 of 12"))
	assert.Equal(t, "07", renameTrack("7/12"))
	assert.Equal(t, "Hidden", renameTrack("Hidden"))
	assert.Equal(t, "", renameTrack(""))

	assert.Equal(t, "", renameFrame(0, 0))
	assert.Equal(t, "1080p", renameFrame(1920, 1080))
	assert.Equal(t, "4K", renameFrame(3840, 2160))
	assert.Equal(t, "640x360", renameFrame(640, 360))

	assert.Equal(t, "a-b-", renameSanitized(`a/b:.. `))
}

func TestRenameRulesFor(t *testing.T) {
	rules := renameOn.RenameRules()
	assert.Equal(t, "YYYY-MM-DD", renameRuleFor(rules, "a.jpg").Pattern)
	assert.Equal(t, "YYYY-MM-DD $res", renameRuleFor(rules, "a.MP4").Pattern)
	assert.Equal(t, "$artist - $title", renameRuleFor(rules, "a.mp3").Pattern)
	assert.Nil(t, renameRuleFor(rules, "a.txt"))
	assert.Nil(t, renameRuleFor(rules, "no-ext"))
}
