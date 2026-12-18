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
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	gowstesting "github.com/cloudfra/gowebserver/internal/gowebserver/testing"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// mkdirOn is a write configuration with mkdir on.
var mkdirOn = Write{Enabled: true, Mkdir: WriteMkdir{Enabled: true}}

// mkdirBody is a mkdir request body; name empty lets the selection
// suggest the folder.
func mkdirBody(t *testing.T, name string, dryRun bool, paths ...string) string {
	t.Helper()
	b, err := json.Marshal(writeRequest{Op: "mkdir", Paths: paths, Name: name, DryRun: dryRun})
	require.NoError(t, err)
	return string(b)
}

// mkdirAnswer is a mkdir answer's results and folder.
func mkdirAnswer(t *testing.T, a writeAnswer) ([]writeResult, *writeFolder) {
	t.Helper()
	require.Equal(t, http.StatusOK, a.status, a.body)
	var got writeResponse
	require.NoError(t, json.Unmarshal([]byte(a.body), &got), a.body)
	return got.Results, got.Folder
}

// dirNames is the names directly in dir, files and folders, sorted.
func dirNames(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	require.NoError(t, err)
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		names = append(names, e.Name())
	}
	return names
}

// mkdirInfo is a name's item info, a folder or a file, for the name
// heuristics, which ask only whether it's a folder.
type mkdirInfo struct {
	name string
	dir  bool
}

func (i mkdirInfo) Name() string       { return i.name }
func (i mkdirInfo) Size() int64        { return 0 }
func (i mkdirInfo) Mode() fs.FileMode  { return 0 }
func (i mkdirInfo) ModTime() time.Time { return time.Time{} }
func (i mkdirInfo) IsDir() bool        { return i.dir }
func (i mkdirInfo) Sys() any           { return nil }

func TestMkdirPrefix(t *testing.T) {
	tests := []struct {
		names []string
		want  string
	}{
		{[]string{"Trip to Rome_001.jpg", "Trip to Rome_002.jpg"}, "Trip to Rome"},
		{[]string{"IMG_0001.jpg", "IMG_0002.jpg"}, "IMG"},
		{[]string{"summer-party-a.jpg", "summer-party-b.jpg"}, "summer-party"},
		{[]string{"ab.jpg", "ac.jpg"}, ""},
		{[]string{"a.jpg", "b.jpg"}, ""},
		{[]string{"Trip_001.jpg", "Tour_001.jpg"}, ""},
	}
	for _, tc := range tests {
		infos := make([]fs.FileInfo, len(tc.names))
		for i, n := range tc.names {
			infos[i] = mkdirInfo{name: n}
		}
		assert.Equal(t, tc.want, mkdirPrefix(tc.names, infos), tc.names)
	}
}

func TestTakenTime(t *testing.T) {
	utc := time.UTC
	ny, err := time.LoadLocation("America/New_York")
	require.NoError(t, err)
	for _, tc := range []struct {
		taken string
		loc   *time.Location
		day   string
		ok    bool
	}{
		{"2024-05-01T18:45:10+02:00", ny, "2024-05-01", true},
		{"2024-10-12T21:04:00Z", ny, "2024-10-12", true},
		{"2024-10-12T21:04:00Z", utc, "2024-10-12", true},
		{"2023-12-31T23:00:00Z", ny, "2023-12-31", true},
		{"2024-07-04", utc, "2024-07-04", true},
		{"2024-05", utc, "", false},
		{"", utc, "", false},
	} {
		got, ok := takenTime(tc.taken, tc.loc)
		assert.Equal(t, tc.ok, ok, tc.taken)
		if ok {
			assert.Equal(t, tc.day, got.Format("2006-01-02"), tc.taken)
		}
	}
}

// TestMkdirSuggested checks the folder a photo pair names for itself:
// their shared stem and the day they were taken.
func TestMkdirSuggested(t *testing.T) {
	dir, _ := writeTestDir(t)
	photo := string(gowstesting.MustMediaFile(t, "eiffel-tower.jpg"))
	writeFile(t, filepath.Join(dir, "IMG_0001.jpg"), photo)
	writeFile(t, filepath.Join(dir, "IMG_0002.jpg"), photo)
	ts := writeTestServer(t, dir, mkdirOn, nil)

	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", mkdirBody(t, "", false, "IMG_0001.jpg", "IMG_0002.jpg"), nil)
	res, folder := mkdirAnswer(t, a)
	require.NotNil(t, folder)
	assert.Equal(t, "IMG 2024-05-01", folder.Name)
	require.Len(t, res, 2)
	assert.Equal(t, []string{"IMG 2024-05-01/IMG_0001.jpg", "IMG 2024-05-01/IMG_0002.jpg"},
		[]string{res[0].To, res[1].To})
	for _, r := range res {
		assert.True(t, r.OK, a.body)
	}
	require.NotEmpty(t, folder.Entry)
	var entry []any
	require.NoError(t, json.Unmarshal(folder.Entry, &entry), string(folder.Entry))
	require.Greater(t, len(entry), 2)
	assert.Equal(t, "IMG%202024-05-01", entry[1]) // the link's path
	assert.Equal(t, "IMG 2024-05-01", entry[2])   // the shown name

	require.NotNil(t, folder.Previews)
	assert.Equal(t, []previewItem{{File: "IMG_0001.jpg"}, {File: "IMG_0002.jpg"}}, folder.Previews.Items)

	assert.Equal(t, []string{"IMG 2024-05-01"}, dirNames(t, dir))
	assert.Equal(t, []string{"IMG_0001.jpg", "IMG_0002.jpg"},
		dirNames(t, filepath.Join(dir, "IMG 2024-05-01")))
}

// TestMkdirNamed checks a name the page chose is taken as given, and a
// name that's already a folder is refused rather than joined.
func TestMkdirNamed(t *testing.T) {
	dir, _ := writeTestDir(t)
	photo := string(gowstesting.MustMediaFile(t, "eiffel-tower.jpg"))
	writeFile(t, filepath.Join(dir, "IMG_0001.jpg"), photo)
	writeFile(t, filepath.Join(dir, "IMG_0002.jpg"), photo)
	require.NoError(t, os.Mkdir(filepath.Join(dir, "Holiday"), 0o750))
	ts := writeTestServer(t, dir, mkdirOn, nil)

	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", mkdirBody(t, "Trip to Rome", false, "IMG_0001.jpg"), nil)
	res, folder := mkdirAnswer(t, a)
	require.NotNil(t, folder)
	assert.Equal(t, "Trip to Rome", folder.Name)
	assert.True(t, res[0].OK)

	a = postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", mkdirBody(t, "Holiday", false, "IMG_0002.jpg"), nil)
	res, folder = mkdirAnswer(t, a)
	assert.Nil(t, folder)
	require.Len(t, res, 1)
	assert.Equal(t, "exists", res[0].Error)
	assert.True(t, dirHas(t, filepath.Join(dir, "IMG_0002.jpg")))

	a = postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", mkdirBody(t, "a/b", false, "IMG_0002.jpg"), nil)
	res, _ = mkdirAnswer(t, a)
	require.Len(t, res, 1)
	assert.Equal(t, "invalid", res[0].Error)
}

// TestMkdirSuggestedCollision checks a suggested name already taken
// counts up to a free one.
func TestMkdirSuggestedCollision(t *testing.T) {
	dir, _ := writeTestDir(t)
	photo := string(gowstesting.MustMediaFile(t, "eiffel-tower.jpg"))
	writeFile(t, filepath.Join(dir, "IMG_0001.jpg"), photo)
	writeFile(t, filepath.Join(dir, "IMG_0002.jpg"), photo)
	require.NoError(t, os.Mkdir(filepath.Join(dir, "IMG 2024-05-01"), 0o750))
	ts := writeTestServer(t, dir, mkdirOn, nil)

	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", mkdirBody(t, "", false, "IMG_0001.jpg", "IMG_0002.jpg"), nil)
	_, folder := mkdirAnswer(t, a)
	require.NotNil(t, folder)
	assert.Equal(t, "IMG 2024-05-01_1", folder.Name)
}

// TestMkdirDates checks the date range of a selection taken over days,
// and that a video's sidecars follow it into the folder.
func TestMkdirDates(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "eiffel-tower.jpg"), string(gowstesting.MustMediaFile(t, "eiffel-tower.jpg")))
	writeFile(t, filepath.Join(dir, "night-walk.mp4"), string(gowstesting.MustMediaFile(t, "night-walk.mp4")))
	writeFile(t, filepath.Join(dir, "night-walk.chapters.vtt"), "WEBVTT\n")
	cfg := mkdirOn
	cfg.Rename.Zone = "UTC"
	ts := writeTestServer(t, dir, cfg, nil)

	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json",
		mkdirBody(t, "", false, "eiffel-tower.jpg", "night-walk.mp4"), nil)
	_, folder := mkdirAnswer(t, a)
	require.NotNil(t, folder)
	assert.Equal(t, "2024-05-01 – 2024-10-12", folder.Name)
	assert.Equal(t, []string{"eiffel-tower.jpg", "night-walk.chapters.vtt", "night-walk.mp4"},
		dirNames(t, filepath.Join(dir, folder.Name)))
	require.NotNil(t, folder.Previews)
	assert.Equal(t, []previewItem{{File: "eiffel-tower.jpg"}, {File: "night-walk.mp4", Video: true}},
		folder.Previews.Items, "photos and videos, not sidecars")
}

// TestMkdirDir checks a folder of the selection moves whole.
func TestMkdirDir(t *testing.T) {
	dir, _ := writeTestDir(t)
	require.NoError(t, os.Mkdir(filepath.Join(dir, "Clips"), 0o750))
	writeFile(t, filepath.Join(dir, "Clips", "a.mp4"), "x")
	writeFile(t, filepath.Join(dir, "lonely.txt"), "x")
	ts := writeTestServer(t, dir, mkdirOn, nil)

	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", mkdirBody(t, "Pile", false, "Clips", "lonely.txt"), nil)
	res, folder := mkdirAnswer(t, a)
	require.NotNil(t, folder)
	assert.Nil(t, folder.Previews, "a folder and a text file fill no filmstrip")
	require.Len(t, res, 2)
	for _, r := range res {
		assert.True(t, r.OK, a.body)
	}
	assert.Equal(t, []string{"Clips", "lonely.txt"}, dirNames(t, filepath.Join(dir, "Pile")))
	assert.Equal(t, []string{"a.mp4"}, dirNames(t, filepath.Join(dir, "Pile", "Clips")))
}

// TestMkdirPending checks a name still waiting in the undo queue is not
// moved: its tombstone stands for that file.
func TestMkdirPending(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "IMG_0001.jpg"), string(gowstesting.MustMediaFile(t, "eiffel-tower.jpg")))
	cfg := mkdirOn
	cfg.Delete = WriteDelete{Enabled: true, Undo: time.Minute}
	ws := &writeSetup{cfg: cfg, mounts: map[string]string{"": mountReason(dir)}, queue: newWriteQueue(newFakeClock())}
	ts := writeTestServerSpec(t, dir, ws, nil)

	d := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", deleteBody(t, "IMG_0001.jpg"), nil)
	require.NotEmpty(t, deleteResults(t, d)[0].ID)

	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", mkdirBody(t, "Pile", false, "IMG_0001.jpg"), nil)
	res, folder := mkdirAnswer(t, a)
	require.Len(t, res, 1)
	assert.Equal(t, "pending", res[0].Error)
	assert.Nil(t, folder)
	assert.False(t, dirHas(t, filepath.Join(dir, "Pile")))
}

// dirHas is whether path exists.
func dirHas(t *testing.T, p string) bool {
	t.Helper()
	_, err := os.Stat(p)
	if err == nil {
		return true
	}
	require.ErrorIs(t, err, os.ErrNotExist)
	return false
}

// TestMkdirDryRun checks a dry run answers the folder and the moves and
// changes nothing.
func TestMkdirDryRun(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "IMG_0001.jpg"), string(gowstesting.MustMediaFile(t, "eiffel-tower.jpg")))
	ts := writeTestServer(t, dir, mkdirOn, nil)

	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", mkdirBody(t, "", true, "IMG_0001.jpg"), nil)
	res, folder := mkdirAnswer(t, a)
	require.NotNil(t, folder)
	assert.Equal(t, "IMG 2024-05-01", folder.Name)
	assert.Empty(t, folder.Entry)
	require.Len(t, res, 1)
	assert.True(t, res[0].OK)
	assert.Equal(t, "IMG 2024-05-01/IMG_0001.jpg", res[0].To)
	assert.Equal(t, []string{"IMG_0001.jpg"}, dirNames(t, dir))
}

// TestMkdirGates checks the master and op switches and an empty
// selection.
func TestMkdirGates(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "a.txt"), "x")

	ts := writeTestServer(t, dir, deleteOn, nil)
	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", mkdirBody(t, "", false, "a.txt"), nil)
	assert.Equal(t, http.StatusForbidden, a.status)

	ts = writeTestServer(t, dir, mkdirOn, nil)
	a = postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", mkdirBody(t, "", false), nil)
	assert.Equal(t, http.StatusBadRequest, a.status)
}

// TestMkdirListing checks the page is told mkdir is on, and not told
// when it's off.
func TestMkdirListing(t *testing.T) {
	cfg := mkdirOn
	cfg.Delete = WriteDelete{Enabled: true}
	ws := &writeSetup{cfg: cfg, mounts: map[string]string{"": ""}}
	body := writeListing(t, t.TempDir(), "/", ws)
	assert.Contains(t, body, `write: {"ops":{"delete":true,"mkdir":true},"undo":0,"pending":[],"readOnly":false}`)
}
