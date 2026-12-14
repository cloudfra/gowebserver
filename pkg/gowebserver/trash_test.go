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
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"testing"
	"testing/fstest"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel/metric"
	"go.opentelemetry.io/otel/metric/noop"
	"go.opentelemetry.io/otel/trace"
)

// linuxTrash skips a test that looks in the freedesktop trash.
func linuxTrash(t *testing.T) {
	t.Helper()
	if runtime.GOOS != "linux" {
		t.Skip("the trash location is checked for Linux")
	}
}

func postDelete(t *testing.T, ts *httptest.Server, folder string, paths ...string) []writeResult {
	t.Helper()
	return deleteResults(t, postWrite(t, http.MethodPost, ts.URL+folder+"?write", "application/json", deleteBody(t, paths...), nil))
}

func ok(paths ...string) []writeResult {
	r := make([]writeResult, len(paths))
	for i, p := range paths {
		r[i] = writeResult{Path: p, OK: true}
	}
	return r
}

func failed(path, code string) writeResult {
	return writeResult{Path: path, Error: code, Message: writeMessages[code]}
}

func TestDeleteFileAndFolder(t *testing.T) {
	linuxTrash(t)
	dir, data := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "a.txt"), "a")
	writeFile(t, filepath.Join(dir, "d", "b.txt"), "b")
	writeFile(t, filepath.Join(dir, "d", "e", "c.txt"), "c")
	ts := writeTestServer(t, dir, deleteOn, nil)

	assert.Equal(t, ok("a.txt", "d"), postDelete(t, ts, "/", "a.txt", "d"))
	assert.NoFileExists(t, filepath.Join(dir, "a.txt"))
	assert.NoDirExists(t, filepath.Join(dir, "d"))
	assert.FileExists(t, filepath.Join(data, "Trash", "files", "a.txt"))
	assert.FileExists(t, filepath.Join(data, "Trash", "files", "d", "e", "c.txt"))
}

func TestDeleteInSubfolder(t *testing.T) {
	linuxTrash(t)
	dir, data := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "My Folder", "a.txt"), "a")
	ts := writeTestServer(t, dir, deleteOn, nil)

	assert.Equal(t, ok("a.txt"), postDelete(t, ts, "/My%20Folder/", "a.txt"))
	assert.NoFileExists(t, filepath.Join(dir, "My Folder", "a.txt"))
	assert.FileExists(t, filepath.Join(data, "Trash", "files", "a.txt"))
}

func TestDeleteEscapingName(t *testing.T) {
	linuxTrash(t)
	dir, data := writeTestDir(t)
	const name = "a #1 %20 ü.txt"
	writeFile(t, filepath.Join(dir, name), "a")
	ts := writeTestServer(t, dir, deleteOn, nil)

	assert.Equal(t, ok(name), postDelete(t, ts, "/", name))
	assert.NoFileExists(t, filepath.Join(dir, name))
	assert.FileExists(t, filepath.Join(data, "Trash", "files", name))
}

func TestDeleteBadPaths(t *testing.T) {
	linuxTrash(t)
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "a.txt"), "a")
	writeFile(t, filepath.Join(dir, "x", "y"), "y")
	ts := writeTestServer(t, dir, deleteOn, nil)

	paths := []string{"", ".", "..", "x/y", `x\y`, "a\x00", "../a.txt", "a.txt"}
	bad := paths[:len(paths)-1]
	got := postDelete(t, ts, "/", paths...)
	want := make([]writeResult, 0, len(bad)+1)
	for _, p := range bad {
		want = append(want, failed(p, "invalid"))
	}
	assert.Equal(t, append(want, ok("a.txt")...), got)
	assert.NoFileExists(t, filepath.Join(dir, "a.txt"))
	assert.FileExists(t, filepath.Join(dir, "x", "y"))
}

func TestDeleteMissing(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "d", "a.txt"), "a")
	ts := writeTestServer(t, dir, deleteOn, nil)
	assert.Equal(t, []writeResult{failed("gone", "not-found"), failed("gone-dir", "not-found")},
		postDelete(t, ts, "/", "gone", "gone-dir"))
	// In a folder that isn't there either.
	assert.Equal(t, []writeResult{failed("a.txt", "not-found")}, postDelete(t, ts, "/nowhere/", "a.txt"))
}

func TestDeleteVideoTakesSidecars(t *testing.T) {
	linuxTrash(t)
	dir, data := writeTestDir(t)
	for _, n := range []string{"v.mp4", "v.en.vtt", "v.chapters.vtt", "w.vtt", "w.mp4"} {
		writeFile(t, filepath.Join(dir, n), n)
	}
	ts := writeTestServer(t, dir, deleteOn, nil)

	assert.Equal(t, ok("v.mp4"), postDelete(t, ts, "/", "v.mp4"))
	for _, n := range []string{"v.mp4", "v.en.vtt", "v.chapters.vtt"} {
		assert.NoFileExists(t, filepath.Join(dir, n))
		assert.FileExists(t, filepath.Join(data, "Trash", "files", n))
	}
	assert.FileExists(t, filepath.Join(dir, "w.vtt"))
	assert.FileExists(t, filepath.Join(dir, "w.mp4"))
}

// A sidecar that can't be trashed is logged, and the video still counts
// as trashed.
func TestDeleteVideoSidecarFails(t *testing.T) {
	fsys := &removeFS{MapFS: fstest.MapFS{
		"v.mp4":    {Data: []byte("v")},
		"v.en.vtt": {Data: []byte("s")},
	}, fail: map[string]error{"v.en.vtt": fs.ErrPermission}}
	h := newWriteHandler(http.NotFoundHandler(), fsys, &writeSetup{cfg: deleteOn, mounts: map[string]string{"": ""}}, nil, nil)
	ts := httptest.NewServer(h)
	t.Cleanup(ts.Close)
	assert.Equal(t, ok("v.mp4"), postDelete(t, ts, "/", "v.mp4"))
	assert.Equal(t, []string{"v.mp4"}, fsys.removed)
}

func TestDeleteArchiveFolder(t *testing.T) {
	dir, _ := writeTestDir(t)
	makeZip(t, filepath.Join(dir, "x.zip"), map[string]string{"f.txt": "f"})
	ts := writeTestServer(t, dir, deleteOn, nil)
	assert.Equal(t, []writeResult{failed("x.zip.d", "read-only")}, postDelete(t, ts, "/", "x.zip.d"))
	assert.FileExists(t, filepath.Join(dir, "x.zip"))
}

// removeFS is a filesystem whose Remove and RemoveAll record the names
// given and fail as fail says.
type removeFS struct {
	fstest.MapFS
	fail    map[string]error
	removed []string
}

func (f *removeFS) Remove(name string) error {
	if err := f.fail[name]; err != nil {
		return err
	}
	f.removed = append(f.removed, name)
	return nil
}

func (f *removeFS) RemoveAll(name string) error {
	return f.Remove(name)
}

func (f *removeFS) Close() error {
	return nil
}

func TestDeleteNoTrash(t *testing.T) {
	const abs = "/home/someone/Photos/a.txt"
	fsys := &removeFS{
		MapFS: fstest.MapFS{"a.txt": {Data: []byte("a")}},
		fail:  map[string]error{"a.txt": &fs.PathError{Op: "remove", Path: abs, Err: fmt.Errorf("no trash can: %w", errors.ErrUnsupported)}},
	}
	h := newWriteHandler(http.NotFoundHandler(), fsys, &writeSetup{cfg: deleteOn, mounts: map[string]string{"": ""}}, nil, nil)
	ts := httptest.NewServer(h)
	t.Cleanup(ts.Close)
	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", deleteBody(t, "a.txt"), nil)
	assert.Equal(t, []writeResult{failed("a.txt", "no-trash")}, deleteResults(t, a))
	assert.NotContains(t, a.body, "/home")
	assert.NotContains(t, a.body, "someone")
	assert.Empty(t, fsys.removed)
}

// A filesystem that can't remove anything (an archive's) is never asked
// to.
func TestDeleteNotRemovable(t *testing.T) {
	fsys := fstest.MapFS{"a.txt": {Data: []byte("a")}}
	h := newWriteHandler(http.NotFoundHandler(), fsys, &writeSetup{cfg: deleteOn, mounts: map[string]string{"": ""}}, nil, nil)
	ts := httptest.NewServer(h)
	t.Cleanup(ts.Close)
	assert.Equal(t, []writeResult{failed("a.txt", "no-trash")}, postDelete(t, ts, "/", "a.txt"))
}

func TestErrCode(t *testing.T) {
	wrap := func(err error) error { return &fs.PathError{Op: "remove", Path: "x", Err: err} }
	cases := map[error]string{
		wrap(fs.ErrNotExist):              "not-found",
		wrap(syscall.ENOENT):              "not-found",
		wrap(errors.ErrUnsupported):       "no-trash",
		wrap(fs.ErrPermission):            "permission",
		wrap(syscall.EACCES):              "permission",
		wrap(fs.ErrExist):                 "exists",
		wrap(fs.ErrInvalid):               "invalid",
		wrap(errors.New("disk on fire")):  "io",
		wrap(syscall.EIO):                 "io",
		fmt.Errorf("x: %w", fs.ErrClosed): "io",
	}
	if runtime.GOOS == "windows" {
		cases[wrap(syscall.Errno(32))] = "locked" // ERROR_SHARING_VIOLATION
		cases[wrap(syscall.Errno(33))] = "locked" // ERROR_LOCK_VIOLATION
	} else {
		cases[wrap(syscall.Errno(32))] = "io" // EPIPE
	}
	for err, want := range cases {
		assert.Equal(t, want, errCode(err), err.Error())
	}
}

func TestWriteMetrics(t *testing.T) {
	linuxTrash(t)
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "a.txt"), "a")
	mc, reader, spans := testMonitoring()
	ts := writeTestServer(t, dir, deleteOn, mc)
	postDelete(t, ts, "/", "a.txt", "missing")
	a := postWrite(t, http.MethodPost, ts.URL+"/?write", "text/plain", "", nil)
	require.Equal(t, http.StatusUnsupportedMediaType, a.status)

	got := collected(t, reader)
	assert.Equal(t, map[string]int64{"op=delete,result=ok": 1, "op=delete,result=not-found": 1}, got["write_items_total"])
	assert.Equal(t, map[string]int64{"op=delete,result=partial": 1, "op=unknown,result=rejected": 1}, got["write_operations_total"])
	assert.Equal(t, map[string]int64{"op=delete": 1, "op=unknown": 1}, got["write_operation_duration_seconds"])
	names := spanNames(spans)
	assert.Equal(t, 2, names["write"], names)
	assert.Equal(t, 2, names["write.item"], names)
	// Each item's span is a child of its request's.
	writeSpans := map[trace.SpanID]bool{}
	for _, s := range spans.Ended() {
		if s.Name() == "write" {
			writeSpans[s.SpanContext().SpanID()] = true
		}
	}
	for _, s := range spans.Ended() {
		if s.Name() == "write.item" {
			assert.True(t, writeSpans[s.Parent().SpanID()], "write.item's parent isn't a write span")
		}
	}
	for _, s := range spans.Ended() {
		for _, kv := range s.Attributes() {
			assert.False(t, strings.Contains(kv.Value.String(), "a.txt"), "a span names a file: %v", kv)
		}
	}
}

// A queued delete: the commit is counted when it's done, with a span of
// its own linked to its request's; an undo is an operation.
func TestWriteMetricsQueued(t *testing.T) {
	linuxTrash(t)
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "a.txt"), "a")
	writeFile(t, filepath.Join(dir, "b.txt"), "b")
	mc, reader, spans := testMonitoring()
	ts, _, clock := queuedTestServer(t, dir, 15*time.Second, mc)
	got := postDelete(t, ts, "/", "a.txt", "b.txt")
	assert.Equal(t, []pendingStatus{{ID: got[1].ID, Name: "b.txt", State: "canceled"}}, undoWrite(t, ts, "/", got[1].ID))
	m := collected(t, reader)
	assert.Empty(t, m["write_items_total"])
	assert.Equal(t, map[string]int64{"op=delete,result=ok": 1, "op=undo,result=ok": 1}, m["write_operations_total"])

	clock.Advance(15 * time.Second)
	m = collected(t, reader)
	assert.Equal(t, map[string]int64{"op=delete,result=ok": 1}, m["write_items_total"])
	names := spanNames(spans)
	assert.Equal(t, 1, names["write.commit"], names)
	var deleteSpan trace.SpanContext
	for _, s := range spans.Ended() {
		if s.Name() == "write" {
			for _, kv := range s.Attributes() {
				if kv.Key == "op" && kv.Value.AsString() == "delete" {
					deleteSpan = s.SpanContext()
				}
			}
		}
	}
	for _, s := range spans.Ended() {
		if s.Name() == "write.commit" {
			assert.False(t, s.Parent().IsValid(), "write.commit isn't a root span")
			require.Len(t, s.Links(), 1)
			assert.Equal(t, deleteSpan.SpanID(), s.Links()[0].SpanContext.SpanID())
		}
	}
}

func TestWriteDiagnostics(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "secret-name.txt"), "a")
	log := filepath.Join(t.TempDir(), "diag.log")
	_, closeDiag, err := startDiagnostics(log)
	require.NoError(t, err)
	closed := false
	t.Cleanup(func() {
		if !closed {
			assert.NoError(t, closeDiag())
		}
	})
	ts := writeTestServer(t, dir, deleteOn, nil)
	postDelete(t, ts, "/", "secret-name.txt", "other-secret")
	closed = true
	require.NoError(t, closeDiag())

	b, err := os.ReadFile(log) // #nosec G304 -- a path the test itself chose
	require.NoError(t, err)
	text := string(b)
	assert.Contains(t, text, "server write ")
	assert.Contains(t, text, "server write-item ")
	assert.Contains(t, text, "result=not-found")
	assert.NotContains(t, text, "secret")
}

// A symlink out of the served folder: nothing through it can be trashed,
// and trashing the link moves the link alone.
func TestDeleteSymlinkOut(t *testing.T) {
	linuxTrash(t)
	dir, data := writeTestDir(t)
	outside := t.TempDir()
	writeFile(t, filepath.Join(outside, "x.txt"), "x")
	require.NoError(t, os.Symlink(outside, filepath.Join(dir, "link")))
	ts := writeTestServer(t, dir, deleteOn, nil)

	// ufs won't go through a link out of its folder.
	got := postDelete(t, ts, "/link/", "x.txt")
	require.Len(t, got, 1)
	assert.False(t, got[0].OK)
	assert.NotEmpty(t, got[0].Error)
	assert.FileExists(t, filepath.Join(outside, "x.txt"))
	assert.NoFileExists(t, filepath.Join(data, "Trash", "files", "x.txt"))

	assert.Equal(t, ok("link"), postDelete(t, ts, "/", "link"))
	assert.NoFileExists(t, filepath.Join(dir, "link"))
	assertSymlink(t, filepath.Join(data, "Trash", "files", "link"), outside)
	assert.FileExists(t, filepath.Join(outside, "x.txt"))
}

// A symlink to a folder inside the served one: trashing the link moves
// the link alone.
func TestDeleteSymlinkIn(t *testing.T) {
	linuxTrash(t)
	dir, data := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "real", "x.txt"), "x")
	require.NoError(t, os.Symlink("real", filepath.Join(dir, "link")))
	ts := writeTestServer(t, dir, deleteOn, nil)

	assert.Equal(t, ok("link"), postDelete(t, ts, "/", "link"))
	_, err := os.Lstat(filepath.Join(dir, "link"))
	assert.ErrorIs(t, err, fs.ErrNotExist)
	assertSymlink(t, filepath.Join(data, "Trash", "files", "link"), "real")
	assert.FileExists(t, filepath.Join(dir, "real", "x.txt"))
}

// assertSymlink checks that name is a symlink to target.
func assertSymlink(t *testing.T, name, target string) {
	t.Helper()
	got, err := os.Readlink(name)
	require.NoError(t, err)
	assert.Equal(t, target, got)
}

// failingMeterProvider's instruments can't be made: each returns an
// error and no instrument.
type failingMeterProvider struct{ noop.MeterProvider }

func (failingMeterProvider) Meter(string, ...metric.MeterOption) metric.Meter {
	return failingMeter{}
}

type failingMeter struct{ noop.Meter }

var errNoInstrument = errors.New("no instrument")

func (failingMeter) Int64Counter(string, ...metric.Int64CounterOption) (metric.Int64Counter, error) {
	return nil, errNoInstrument
}

func (failingMeter) Float64Histogram(string, ...metric.Float64HistogramOption) (metric.Float64Histogram, error) {
	return nil, errNoInstrument
}

// Without its metrics, a write still works.
func TestWriteMetricsFail(t *testing.T) {
	wm, err := newWriteMetrics(&monitoringContext{promProvider: failingMeterProvider{}})
	require.ErrorIs(t, err, errNoInstrument)
	require.NotNil(t, wm)

	fsys := &removeFS{MapFS: fstest.MapFS{"a.txt": {Data: []byte("a")}}}
	h := newWriteHandler(http.NotFoundHandler(), fsys, &writeSetup{cfg: deleteOn, mounts: map[string]string{"": ""}}, nil, &monitoringContext{promProvider: failingMeterProvider{}})
	ts := httptest.NewServer(h)
	t.Cleanup(ts.Close)
	assert.Equal(t, ok("a.txt"), postDelete(t, ts, "/", "a.txt"))
	assert.Equal(t, []string{"a.txt"}, fsys.removed)
}

// queuedTestServer serves dir with delete on, each delete waiting undo
// on a queue of its own whose clock is the one returned.
func queuedTestServer(t *testing.T, dir string, undo time.Duration, mc *monitoringContext) (*httptest.Server, *writeSetup, *fakeClock) {
	t.Helper()
	clock := newFakeClock()
	cfg := deleteOn
	cfg.Delete.Undo = undo
	ws := &writeSetup{cfg: cfg, mounts: map[string]string{"": mountReason(dir)}, queue: newWriteQueue(clock)}
	return writeTestServerSpec(t, dir, ws, mc), ws, clock
}

// writeStatus asks the state of ids with GET FOLDER/?write&ids=.
func writeStatus(t *testing.T, ts *httptest.Server, folder string, ids ...string) []pendingStatus {
	t.Helper()
	return pendingResults(t, postWrite(t, http.MethodGet, ts.URL+folder+"?write&ids="+strings.Join(ids, ","), "", "", nil))
}

// undoWrite undoes ids with POST FOLDER/?write {"op":"undo"}.
func undoWrite(t *testing.T, ts *httptest.Server, folder string, ids ...string) []pendingStatus {
	t.Helper()
	b, err := json.Marshal(writeRequest{Op: "undo", IDs: ids})
	require.NoError(t, err)
	return pendingResults(t, postWrite(t, http.MethodPost, ts.URL+folder+"?write", "application/json", string(b), nil))
}

func pendingResults(t *testing.T, a writeAnswer) []pendingStatus {
	t.Helper()
	require.Equal(t, http.StatusOK, a.status, a.body)
	assert.Equal(t, "application/json", a.contentType)
	var got struct {
		Results []pendingStatus `json:"results"`
	}
	require.NoError(t, json.Unmarshal([]byte(a.body), &got), a.body)
	return got.Results
}

func TestDeleteQueued(t *testing.T) {
	linuxTrash(t)
	dir, data := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "a.txt"), "a")
	ts, _, clock := queuedTestServer(t, dir, 15*time.Second, nil)

	got := postDelete(t, ts, "/", "a.txt")
	require.Len(t, got, 1)
	assert.True(t, got[0].OK)
	assert.Equal(t, "a.txt", got[0].Path)
	assert.NotEmpty(t, got[0].ID)
	assert.Equal(t, int64(15000), got[0].Remaining)
	assert.FileExists(t, filepath.Join(dir, "a.txt"))
	assert.NoFileExists(t, filepath.Join(data, "Trash", "files", "a.txt"))
	assert.Equal(t, []pendingStatus{{ID: got[0].ID, Name: "a.txt", State: "pending", Remaining: 15000}}, writeStatus(t, ts, "/", got[0].ID))

	clock.Advance(15 * time.Second)
	assert.NoFileExists(t, filepath.Join(dir, "a.txt"))
	assert.FileExists(t, filepath.Join(data, "Trash", "files", "a.txt"))
	assert.Equal(t, []pendingStatus{{ID: got[0].ID, Name: "a.txt", State: "committed"}}, writeStatus(t, ts, "/", got[0].ID))
}

func TestDeleteUndo(t *testing.T) {
	dir, data := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "a.txt"), "a")
	ts, _, clock := queuedTestServer(t, dir, 15*time.Second, nil)

	id := postDelete(t, ts, "/", "a.txt")[0].ID
	clock.Advance(5 * time.Second)
	assert.Equal(t, []pendingStatus{{ID: id, Name: "a.txt", State: "canceled"}}, undoWrite(t, ts, "/", id))
	clock.Advance(20 * time.Second)
	assert.FileExists(t, filepath.Join(dir, "a.txt"))
	assert.NoDirExists(t, filepath.Join(data, "Trash"))
	assert.Equal(t, "canceled", writeStatus(t, ts, "/", id)[0].State)
}

func TestDeleteUndoLate(t *testing.T) {
	linuxTrash(t)
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "a.txt"), "a")
	ts, _, clock := queuedTestServer(t, dir, 15*time.Second, nil)

	id := postDelete(t, ts, "/", "a.txt")[0].ID
	clock.Advance(15 * time.Second)
	assert.Equal(t, []pendingStatus{{ID: id, Name: "a.txt", State: "committed"}}, undoWrite(t, ts, "/", id))
	assert.NoFileExists(t, filepath.Join(dir, "a.txt"))
}

// What changed in the folder during the window is seen when the delete
// is committed.
func TestDeleteQueuedGone(t *testing.T) {
	dir, data := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "a.txt"), "a")
	ts, _, clock := queuedTestServer(t, dir, 15*time.Second, nil)

	id := postDelete(t, ts, "/", "a.txt")[0].ID
	require.NoError(t, os.Remove(filepath.Join(dir, "a.txt")))
	clock.Advance(15 * time.Second)
	assert.Equal(t, []pendingStatus{{ID: id, Name: "a.txt", State: "failed", Error: "not-found", Message: writeMessages["not-found"]}}, writeStatus(t, ts, "/", id))
	assert.NoDirExists(t, filepath.Join(data, "Trash"))
}

func TestDeleteTwice(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "a.txt"), "a")
	ts, _, clock := queuedTestServer(t, dir, 15*time.Second, nil)

	first := postDelete(t, ts, "/", "a.txt")[0]
	clock.Advance(4 * time.Second)
	second := postDelete(t, ts, "/", "a.txt")[0]
	assert.Equal(t, writeResult{Path: "a.txt", OK: true, ID: first.ID, Remaining: 11000}, second)
}

func TestDeleteUndoZero(t *testing.T) {
	linuxTrash(t)
	dir, data := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "a.txt"), "a")
	ts, ws, _ := queuedTestServer(t, dir, 0, nil)

	assert.Equal(t, ok("a.txt"), postDelete(t, ts, "/", "a.txt"))
	assert.NoFileExists(t, filepath.Join(dir, "a.txt"))
	assert.FileExists(t, filepath.Join(data, "Trash", "files", "a.txt"))
	assert.Empty(t, ws.queue.Pending(ws, ""))
}

// What can be refused at once is, never queued.
func TestDeleteRefusedNow(t *testing.T) {
	root, _ := writeTestDir(t)
	writeFile(t, filepath.Join(root, "a.txt"), "a")
	clock := newFakeClock()
	cfg := deleteOn
	cfg.Delete.Undo = 15 * time.Second
	ws := &writeSetup{cfg: cfg, mounts: map[string]string{"": "", "m": ""}, queue: newWriteQueue(clock)}
	ts := writeTestServerSpec(t, root, ws, nil)

	got := postDelete(t, ts, "/", "missing", "m", "../a.txt")
	assert.Equal(t, []writeResult{failed("missing", "not-found"), failed("m", "read-only"), failed("../a.txt", "invalid")}, got)
	assert.Empty(t, ws.queue.Pending(ws, ""))
}

func TestWriteDiagnosticsCommit(t *testing.T) {
	dir, _ := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "secret-name.txt"), "a")
	log := filepath.Join(t.TempDir(), "diag.log")
	_, closeDiag, err := startDiagnostics(log)
	require.NoError(t, err)
	closed := false
	t.Cleanup(func() {
		if !closed {
			assert.NoError(t, closeDiag())
		}
	})
	ts, _, clock := queuedTestServer(t, dir, 15*time.Second, nil)
	postDelete(t, ts, "/", "secret-name.txt")
	require.NoError(t, os.Remove(filepath.Join(dir, "secret-name.txt")))
	clock.Advance(15 * time.Second)
	closed = true
	require.NoError(t, closeDiag())

	b, err := os.ReadFile(log) // #nosec G304 -- a path the test itself chose
	require.NoError(t, err)
	text := string(b)
	assert.Contains(t, text, "server write-commit ")
	assert.Contains(t, text, "result=not-found")
	assert.NotContains(t, text, "secret")
}

// Once the server is stopping, a delete with an undo window is refused
// whole, and nothing is touched; one without a window still trashes.
func TestDeleteStopping(t *testing.T) {
	linuxTrash(t)
	dir, data := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "a.txt"), "a")
	writeFile(t, filepath.Join(dir, "b.txt"), "b")
	ts, ws, _ := queuedTestServer(t, dir, 15*time.Second, nil)
	ws.queue.Close()

	got := postWrite(t, http.MethodPost, ts.URL+"/?write", "application/json", deleteBody(t, "a.txt", "b.txt"), nil)
	assert.Equal(t, http.StatusServiceUnavailable, got.status)
	assert.Equal(t, map[string]string{"error": "stopping"}, writeError(t, got))
	assert.FileExists(t, filepath.Join(dir, "a.txt"))
	assert.FileExists(t, filepath.Join(dir, "b.txt"))
	assert.NoDirExists(t, filepath.Join(data, "Trash"))
	assert.Empty(t, ws.queue.Pending(ws, ""))

	// Undo 0 has no queue to stop.
	zero, zws, _ := queuedTestServer(t, dir, 0, nil)
	zws.queue.Close()
	assert.Equal(t, ok("a.txt"), postDelete(t, zero, "/", "a.txt"))
	assert.NoFileExists(t, filepath.Join(dir, "a.txt"))
}

// A panic is logged as its type and an error's category, never its text.
func TestPanicCategory(t *testing.T) {
	secret := "/home/someone/secret.txt"
	assert.Equal(t, "string", panicCategory(secret))
	got := panicCategory(&fs.PathError{Op: "rename", Path: secret, Err: fs.ErrPermission})
	assert.NotContains(t, got, "secret")
	assert.Contains(t, got, "*fs.PathError")
}
