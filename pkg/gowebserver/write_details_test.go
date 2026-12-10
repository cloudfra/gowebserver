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
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	gowstesting "github.com/cloudfra/gowebserver/internal/gowebserver/testing"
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
	require.NoError(t, os.WriteFile(filepath.Join(dir, "p.jpg"), data, 0o644))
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
	require.NoError(t, os.WriteFile(filepath.Join(dir, "v.mp4"), data, 0o644))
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
	require.NoError(t, os.Mkdir(filepath.Join(dir, "sub"), 0o755))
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
	writeFile(t, filepath.Join(dir, "a&b \"c\".txt"), "22")
	status, res := postDetails(t, ts, "/", "a&b \"c\".txt", "../x", "gone.txt", "Trip #1", "a/b", "a\\b", "..", "nul\x00")
	require.Equal(t, http.StatusOK, status)
	got := make([]string, 0, len(res))
	for _, r := range res {
		got = append(got, r.Name+"|"+r.Error)
	}
	assert.Equal(t, []string{"a&b \"c\".txt|", "../x|invalid", "gone.txt|not-found", "Trip #1|", "a/b|invalid", "a\\b|invalid", "..|invalid", "nul\x00|invalid"}, got)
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
	for name, cfg := range map[string]Write{
		"writes off":     {},
		"no operation":   {Enabled: true},
		"delete not set": {Enabled: true, Delete: WriteDelete{}},
	} {
		ts := writeTestServer(t, dir, cfg, nil)
		a := postWrite(t, http.MethodPost, ts.URL+"/?details", "application/json", `{"names":[]}`, nil)
		assert.NotEqual(t, "application/json", a.contentType, name)
		assert.NotContains(t, a.body, `"results"`, name)
	}
}

func TestDetailsReadOnly(t *testing.T) {
	ts, dir := detailsServer(t)
	makeZip(t, filepath.Join(dir, "archive.zip"), map[string]string{"sub/f.txt": "fff", "top.txt": "t"})
	status, res := postDetails(t, ts, "/archive.zip.d/", "top.txt", "missing")
	require.Equal(t, http.StatusOK, status)
	require.Len(t, res, 2)
	assert.Equal(t, int64(1), *res[0].Size)
	assert.Equal(t, "not-found", res[1].Error)
}

func TestDetailsCached(t *testing.T) {
	data := gowstesting.MustMediaFile(t, "eiffel-tower.jpg")
	fsys := fstest.MapFS{"p.jpg": {Data: data, ModTime: time.Date(2024, 6, 1, 0, 0, 0, 0, time.UTC)}}
	vm := newVideoMetaHandler(http.NotFoundHandler(), fsys, "mem", nil, nil)
	mi := newMediaInfoHandler(http.NotFoundHandler(), fsys, vm)
	h := newDetailsHandler(http.NotFoundHandler(), fsys, &writeSetup{cfg: deleteOn, mounts: map[string]string{"": ""}}, mi)
	ts := httptest.NewServer(h)
	defer ts.Close()

	_, first := postDetails(t, ts, "/", "p.jpg")
	assert.EqualValues(t, 1, mi.builds.Load())
	_, second := postDetails(t, ts, "/", "p.jpg", "p.jpg")
	assert.EqualValues(t, 1, mi.builds.Load(), "the second request didn't parse the file")
	require.Len(t, second, 2)
	assert.Equal(t, first[0], second[0])
	assert.Equal(t, 1200, second[0].W)
	assert.True(t, strings.HasSuffix(second[0].Taken, "+02:00"))
}
