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
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"

	gowstesting "github.com/cloudfra/gowebserver/internal/gowebserver/testing"
	"github.com/cloudfra/gowebserver/pkg/ffmpeg"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type detailsItem struct {
	Name     string  `json:"name"`
	Size     *int64  `json:"size"`
	W        int     `json:"w"`
	H        int     `json:"h"`
	Duration float64 `json:"duration"`
	Bitrate  int64   `json:"bitrate"`
	Taken    string  `json:"taken"`
	Error    string  `json:"error"`
}

// postDetails asks for the details of names in folder (like "/sub/").
func postDetails(t *testing.T, ts *httptest.Server, folder string, names ...string) (int, []detailsItem) {
	t.Helper()
	body, err := json.Marshal(map[string]any{"names": names})
	require.NoError(t, err)
	a := postWrite(t, http.MethodPost, ts.URL+folder+"?details", "application/json", string(body), nil)
	var doc struct {
		Results []detailsItem `json:"results"`
	}
	if a.status == http.StatusOK {
		require.NoError(t, json.Unmarshal([]byte(a.body), &doc))
		assert.Equal(t, "application/json", a.contentType)
	}
	return a.status, doc.Results
}

func detailsServer(t *testing.T) (*httptest.Server, string) {
	t.Helper()
	dir, _ := writeTestDir(t)
	return writeTestServer(t, dir, deleteOn, nil), dir
}

func TestDetailsPhoto(t *testing.T) {
	ts, dir := detailsServer(t)
	data := gowstesting.MustMediaFile(t, "eiffel-tower.jpg")
	require.NoError(t, os.WriteFile(filepath.Join(dir, "p.jpg"), data, 0o0600))
	status, res := postDetails(t, ts, "/", "p.jpg")
	require.Equal(t, http.StatusOK, status)
	require.Len(t, res, 1)
	assert.Equal(t, "p.jpg", res[0].Name)
	require.NotNil(t, res[0].Size)
	assert.Equal(t, int64(len(data)), *res[0].Size)
	assert.Equal(t, 1200, res[0].W)
	assert.Equal(t, 800, res[0].H)
	assert.Equal(t, "2024-05-01T18:45:10+02:00", res[0].Taken)
	assert.Zero(t, res[0].Duration)
	assert.Zero(t, res[0].Bitrate)
}

func TestDetailsVideo(t *testing.T) {
	ts, dir := detailsServer(t)
	data := gowstesting.MustMediaFile(t, "night-walk.mp4")
	require.NoError(t, os.WriteFile(filepath.Join(dir, "v.mp4"), data, 0o0600))
	_, res := postDetails(t, ts, "/", "v.mp4")
	require.Len(t, res, 1)
	assert.Equal(t, 640, res[0].W)
	assert.Equal(t, 360, res[0].H)
	assert.InDelta(t, 4, res[0].Duration, 0.5)
	assert.InDelta(t, float64(len(data))*8/res[0].Duration, float64(res[0].Bitrate), 1)
	assert.Equal(t, "2024-10-12T21:04:00Z", res[0].Taken)
}

func TestDetailsPlainFile(t *testing.T) {
	ts, dir := detailsServer(t)
	writeFile(t, filepath.Join(dir, "a.txt"), "hello")
	require.NoError(t, os.Mkdir(filepath.Join(dir, "sub"), 0o0750))
	_, res := postDetails(t, ts, "/", "a.txt", "sub")
	require.Len(t, res, 2)
	require.NotNil(t, res[0].Size)
	assert.Equal(t, int64(5), *res[0].Size)
	assert.Zero(t, res[0].W+res[0].H)
	assert.Empty(t, res[0].Error)
	assert.Equal(t, detailsItem{Name: "sub"}, res[1], "a folder has no facts")
}

func TestDetailsNames(t *testing.T) {
	ts, dir := detailsServer(t)
	writeFile(t, filepath.Join(dir, "Trip #1"), "1")
	odd := "a&b \"c\".txt"
	if runtime.GOOS == "windows" {
		odd = "a&b 'c'.txt" // Windows names can't hold a double quote
	}
	writeFile(t, filepath.Join(dir, odd), "22")
	status, res := postDetails(t, ts, "/", odd, "../x", "gone.txt", "Trip #1", "a/b", "a\\b", "..", "nul\x00")
	require.Equal(t, http.StatusOK, status)
	got := make([]string, 0, len(res))
	for _, r := range res {
		got = append(got, r.Name+"|"+r.Error)
	}
	assert.Equal(t, []string{odd + "|", "../x|invalid", "gone.txt|not-found", "Trip #1|", "a/b|invalid", "a\\b|invalid", "..|invalid", "nul\x00|invalid"}, got)
	assert.Equal(t, int64(2), *res[0].Size)
	assert.Equal(t, int64(1), *res[3].Size)
}

func TestDetailsSubfolder(t *testing.T) {
	ts, dir := detailsServer(t)
	writeFile(t, filepath.Join(dir, "sub", "f.txt"), "abc")
	_, res := postDetails(t, ts, "/sub/", "f.txt")
	require.Len(t, res, 1)
	assert.Equal(t, int64(3), *res[0].Size)
}

func TestDetailsLimit(t *testing.T) {
	ts, _ := detailsServer(t)
	names := make([]string, 201)
	for i := range names {
		names[i] = fmt.Sprintf("n%d", i)
	}
	status, _ := postDetails(t, ts, "/", names...)
	assert.Equal(t, http.StatusBadRequest, status)
	status, res := postDetails(t, ts, "/", names[:200]...)
	assert.Equal(t, http.StatusOK, status)
	assert.Len(t, res, 200)

	body, err := json.Marshal(map[string]any{"names": names})
	require.NoError(t, err)
	a := postWrite(t, http.MethodPost, ts.URL+"/?details", "application/json", string(body), nil)
	assert.Equal(t, map[string]string{"error": "invalid"}, writeError(t, a))
	a = postWrite(t, http.MethodPost, ts.URL+"/?details", "application/json", "{", nil)
	assert.Equal(t, http.StatusBadRequest, a.status)
}

func TestDetailsChecks(t *testing.T) {
	ts, _ := detailsServer(t)
	u := ts.URL + "/?details"
	a := postWrite(t, http.MethodGet, u, "", "", nil)
	assert.Equal(t, http.StatusMethodNotAllowed, a.status)
	assert.Equal(t, "POST", a.allow)
	a = postWrite(t, http.MethodPost, u, "text/plain", `{"names":[]}`, nil)
	assert.Equal(t, http.StatusUnsupportedMediaType, a.status)
	a = postWrite(t, http.MethodPost, u, "application/json", `{"names":[]}`, map[string]string{"Origin": "https://evil.example"})
	assert.Equal(t, http.StatusForbidden, a.status)
	assert.Equal(t, map[string]string{"error": "cross-origin"}, writeError(t, a))
	a = postWrite(t, http.MethodPost, u, "application/json", `{"names":[]}`, nil)
	assert.Equal(t, http.StatusOK, a.status)
}

func TestDetailsOff(t *testing.T) {
	dir, _ := writeTestDir(t)
	// Writes off: no handler, so the listing answers the POST as it
	// answers any other request for the folder.
	ts := writeTestServer(t, dir, Write{}, nil)
	a := postWrite(t, http.MethodPost, ts.URL+"/?details", "application/json", `{"names":[]}`, nil)
	b := postWrite(t, http.MethodPost, ts.URL+"/", "application/json", `{"names":[]}`, nil)
	assert.Equal(t, http.StatusOK, a.status)
	assert.Contains(t, a.contentType, "text/html")
	assert.Equal(t, b.status, a.status)
	assert.Equal(t, b.body, a.body)
	assert.NotContains(t, a.body, `"results"`)
}

func TestDetailsReadOnly(t *testing.T) {
	dir, _ := writeTestDir(t)
	makeZip(t, filepath.Join(dir, "archive.zip"), map[string]string{"sub/f.txt": "fff", "top.txt": "t"})
	ts := writeTestServer(t, dir, deleteOn, nil)
	// The folder is open, as the page that asks is.
	resp, err := getURL(t.Context(), http.DefaultClient, ts.URL+"/archive.zip.d/")
	require.NoError(t, err)
	require.NoError(t, resp.Body.Close())
	status, res := postDetails(t, ts, "/archive.zip.d/", "top.txt", "missing")
	require.Equal(t, http.StatusOK, status)
	require.Len(t, res, 2)
	require.NotNil(t, res[0].Size)
	assert.Equal(t, int64(1), *res[0].Size)
	assert.Equal(t, "not-found", res[1].Error)
}

// detailsFixture serves files (name to content) through the handlers as
// the server mounts them, with probe standing in for ffmpeg.
func detailsFixture(t *testing.T, files map[string][]byte, probe func(context.Context, string, fs.FileInfo) (*ffmpeg.Info, error)) (*httptest.Server, *mediaInfoHandler) {
	t.Helper()
	fsys := fstest.MapFS{}
	for n, d := range files {
		fsys[n] = &fstest.MapFile{Data: d, ModTime: time.Date(2024, 6, 1, 0, 0, 0, 0, time.UTC)}
	}
	vm := newVideoMetaHandler(http.NotFoundHandler(), fsys, "mem", nil, nil, nil)
	mi := newMediaInfoHandler(http.NotFoundHandler(), fsys, vm)
	if probe != nil {
		mi.probe = probe
	}
	h := newDetailsHandler(http.NotFoundHandler(), fsys, &writeSetup{cfg: deleteOn, mounts: map[string]string{"": ""}}, mi)
	ts := httptest.NewServer(h)
	t.Cleanup(ts.Close)
	return ts, mi
}

func TestDetailsCached(t *testing.T) {
	ts, mi := detailsFixture(t, map[string][]byte{"p.jpg": gowstesting.MustMediaFile(t, "eiffel-tower.jpg")}, nil)
	_, first := postDetails(t, ts, "/", "p.jpg")
	assert.EqualValues(t, 1, mi.builds.Load())
	_, second := postDetails(t, ts, "/", "p.jpg", "p.jpg")
	assert.EqualValues(t, 1, mi.builds.Load(), "the second request didn't parse the file")
	require.Len(t, second, 2)
	assert.Equal(t, first[0], second[0])
	assert.Equal(t, 1200, second[0].W)
	assert.Equal(t, "2024-05-01T18:45:10+02:00", second[0].Taken)
	mi.mu.Lock()
	assert.Empty(t, mi.docs, "?info's documents are not touched")
	mi.mu.Unlock()
}

// A video whose headers give its length and frame size is never probed.
func TestDetailsNoProbeWhenHeadersSuffice(t *testing.T) {
	var probes atomic.Int32
	ts, _ := detailsFixture(t, map[string][]byte{"v.mp4": gowstesting.MustMediaFile(t, "night-walk.mp4")},
		func(context.Context, string, fs.FileInfo) (*ffmpeg.Info, error) {
			probes.Add(1)
			return nil, nil
		})
	_, res := postDetails(t, ts, "/", "v.mp4")
	assert.Equal(t, 640, res[0].W)
	assert.Zero(t, probes.Load())
}

// One that lacks them is probed once, however many times it is asked.
func TestDetailsProbeWhenHeadersLack(t *testing.T) {
	var probes atomic.Int32
	bare := []byte("\x00\x00\x00\x10ftypisom\x00\x00\x00\x00isom")
	ts, _ := detailsFixture(t, map[string][]byte{"v.mp4": bare},
		func(context.Context, string, fs.FileInfo) (*ffmpeg.Info, error) {
			probes.Add(1)
			return &ffmpeg.Info{Width: 1920, Height: 1080, Duration: 10 * time.Second}, nil
		})
	for range 2 {
		_, res := postDetails(t, ts, "/", "v.mp4")
		assert.Equal(t, 1920, res[0].W)
		assert.Equal(t, 1080, res[0].H)
		assert.InDelta(t, 10, res[0].Duration, 0.001)
		assert.EqualValues(t, int64(len(bare))*8/10, res[0].Bitrate)
	}
	assert.EqualValues(t, 1, probes.Load())
}

// Names are read four at a time, and the answer keeps their order.
func TestDetailsConcurrency(t *testing.T) {
	var running, peak atomic.Int32
	files := map[string][]byte{}
	names := make([]string, 0, 8)
	for i := range 8 {
		n := fmt.Sprintf("v%d.mp4", i)
		files[n] = []byte("\x00\x00\x00\x10ftypisom\x00\x00\x00\x00isom" + strings.Repeat("x", i))
		names = append(names, n)
	}
	ts, _ := detailsFixture(t, files, func(context.Context, string, fs.FileInfo) (*ffmpeg.Info, error) {
		cur := running.Add(1)
		peak.Store(max(peak.Load(), cur)) // racy between probes, but they overlap for 50 ms
		time.Sleep(50 * time.Millisecond)
		running.Add(-1)
		return &ffmpeg.Info{Width: 640, Height: 360, Duration: time.Second}, nil
	})
	_, res := postDetails(t, ts, "/", names...)
	require.Len(t, res, 8)
	for i, r := range res {
		assert.Equal(t, names[i], r.Name)
		assert.EqualValues(t, 20+i, *r.Size)
	}
	assert.EqualValues(t, 4, peak.Load())
}

// A time with a known offset keeps it; a camera's wall clock has none and
// is sent without.
func TestDetailsTaken(t *testing.T) {
	wall := testJPEG(t, 64, 48, buildTIFF(nil, []tiffField{tASCII(0x9003, "2024:05:01 18:45:10")}, nil), "", nil)
	ts, _ := detailsFixture(t, map[string][]byte{
		"wall.jpg":   wall,
		"offset.jpg": testJPEG(t, 64, 48, photoExif(), "", nil),
	}, nil)
	_, res := postDetails(t, ts, "/", "wall.jpg", "offset.jpg")
	assert.Equal(t, "2024-05-01T18:45:10", res[0].Taken)
	assert.Equal(t, "2024-05-01T18:45:10+02:00", res[1].Taken)
}

// A song's bit rate is the one its headers give, not the file's size over
// its length (which counts the tags).
func TestDetailsSongBitrate(t *testing.T) {
	data := testMP3()
	ts, _ := detailsFixture(t, map[string][]byte{"s.mp3": data}, nil)
	_, res := postDetails(t, ts, "/", "s.mp3")
	require.Len(t, res, 1)
	assert.EqualValues(t, 128000, res[0].Bitrate)
	assert.Greater(t, res[0].Duration, 0.0)
	assert.NotEqual(t, int64(float64(len(data))*8/res[0].Duration), res[0].Bitrate)
}
