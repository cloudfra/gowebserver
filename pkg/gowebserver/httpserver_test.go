// Copyright 2022 Cloudfra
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
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	gomainTesting "github.com/cloudfra/gomain/testing"
	gowsTesting "github.com/cloudfra/gowebserver/internal/gowebserver/testing"
	"github.com/google/go-cmp/cmp"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

var (
	wantSiteJs     = []byte("site.js")
	wantAssets1Txt = []byte("assets/1.txt")
)

func TestServeAndDie(t *testing.T) {
	baseURL, closer := serveAsync(t, &Config{Debug: Debug{Shutdown: true}})
	defer closer()

	if resp, err := getURL(t.Context(), http.DefaultClient, baseURL+"/diediedie"); err == nil || resp != nil {
		t.Errorf("got response when server should be dead., Response: %v, Err: %s", resp, err)
		if resp != nil {
			if err := resp.Body.Close(); err != nil {
				t.Errorf("failed to close response body, %s", err)
			}
		}
	}

	if resp, err := getURL(t.Context(), http.DefaultClient, baseURL); err == nil || resp != nil {
		t.Errorf("got response when server should be dead., Response: %v, Err: %s", resp, err)
		if resp != nil {
			if err := resp.Body.Close(); err != nil {
				t.Errorf("failed to close response body, %s", err)
			}
		}
	}
}

// TestServeAndDieStopsServe asks /diediedie to stop a Serve whose wait is
// never released, and checks Serve returns on its own: the request gets no
// response, the sockets stop answering, and the cleanups run.
func TestServeAndDieStopsServe(t *testing.T) {
	ws, err := New(&Config{Debug: Debug{Shutdown: true}})
	if err != nil {
		t.Fatal(err)
	}

	wsi, ok := ws.(*webServerImpl)
	if !ok {
		t.Fatalf("WebServer is not of type *webServerImpl, %+v", ws)
	}

	// A test cannot end the process it runs in, so it hooks a panic in the
	// place of os.Exit, which is what net/http recovers in the handler.
	var exitCode int
	wsi.exitFunc = func(code int) {
		exitCode = code
		panic("diediedie")
	}

	serveErr := make(chan error, 1)
	go func() {
		serveErr <- wsi.Serve(func() { <-make(chan struct{}) })
	}()

	baseURL, err := waitPort(t, wsi)
	if err != nil {
		t.Fatal(err)
	}

	if resp, err := getURL(t.Context(), http.DefaultClient, baseURL+"/diediedie"); err == nil || resp != nil {
		t.Errorf("got response when the endpoint answers nothing, Response: %v, Err: %s", resp, err)
		if resp != nil {
			if err := resp.Body.Close(); err != nil {
				t.Errorf("failed to close response body, %s", err)
			}
		}
	}

	select {
	case err := <-serveErr:
		if err != nil {
			t.Errorf("Serve returned %v, want nil after /diediedie", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("Serve did not return after /diediedie")
	}

	if exitCode != 0 {
		t.Errorf("the exit hook ran with %d, want 0", exitCode)
	}

	// The listener sockets are closed on the way out, so nothing is left
	// answering on the port Serve was using.
	if resp, err := getURL(t.Context(), http.DefaultClient, baseURL); err == nil || resp != nil {
		t.Errorf("got response from a stopped server, Response: %v, Err: %s", resp, err)
		if resp != nil {
			if err := resp.Body.Close(); err != nil {
				t.Errorf("failed to close response body, %s", err)
			}
		}
	}
}

func TestDieDieDieDisabled(t *testing.T) {
	baseURL, closer := serveAsync(t, &Config{})
	defer closer()

	resp, err := getURL(t.Context(), http.DefaultClient, baseURL+"/diediedie")
	if resp.StatusCode != http.StatusOK || err != nil {
		t.Errorf("got error response, Response: %v, Err: %s", resp, err)
	}
	defer closeLogged(t, resp.Body)

	resp, err = getURL(t.Context(), http.DefaultClient, baseURL)
	if resp.StatusCode != http.StatusOK || err != nil {
		t.Errorf("server should still be alive, Response: %v, Err: %s", resp, err)
	}
	defer closeLogged(t, resp.Body)
}

func TestServe(t *testing.T) {
	ch := make(chan error)

	httpServer, err := New(&Config{})
	if err != nil {
		t.Fatal(err)
	}

	closer := gomainTesting.Main(httpServer.Serve)
	go func() {
		time.Sleep(time.Second)
		ch <- closer()
	}()

	if err := <-ch; err != nil {
		if !strings.Contains(err.Error(), "closed network connection") {
			t.Error(err)
		}
	}
}

func TestWebServer_Serve_Multi(t *testing.T) {
	// Three archives, each decoded by its own reader and served under its own
	// endpoint, times GO_TEST_COUNT: it is the same three mounts
	// TestWebServer_Serve and Serve_SpecialCharFiles have already left the
	// deflake pass for, and a runner still needs a quarter of a minute per
	// count with those two gone. Several endpoints are served in the short
	// pass by TestWebServerFull and TestServeWriteNoRoot.
	if testing.Short() {
		t.Skip("over the deflake pass's ten minute budget")
	}

	zipPath := gowsTesting.MustZipFilePath(t)
	rarPath := gowsTesting.MustRarFilePath(t)
	tarXzPath := gowsTesting.MustTarXzFilePath(t)

	cfg := &Config{
		Serve: []Serve{
			{
				Source:   zipPath,
				Endpoint: "/zip",
			},
			{
				Source:   rarPath,
				Endpoint: "/rar",
			},
			{
				Source:   tarXzPath,
				Endpoint: "/tar.gz",
			},
		},
	}

	baseURL, closer := serveAsync(t, cfg)
	defer closer()

	testCases := []struct {
		url  string
		want []byte
	}{
		{url: baseURL + "/zip/site.js", want: wantSiteJs},
		{url: baseURL + "/zip/assets/1.txt", want: wantAssets1Txt},
		{url: baseURL + "/rar/site.js", want: wantSiteJs},
		{url: baseURL + "/rar/assets/1.txt", want: wantAssets1Txt},
		{url: baseURL + "/tar.gz/site.js", want: wantSiteJs},
		{url: baseURL + "/tar.gz/assets/1.txt", want: wantAssets1Txt},
	}

	for _, tc := range testCases {
		tc := tc
		t.Run(tc.url, func(t *testing.T) {
			resp, err := getURL(t.Context(), http.DefaultClient, tc.url)
			if err != nil {
				t.Error(err)
			} else {
				defer closeLogged(t, resp.Body)
				got, err := io.ReadAll(resp.Body)
				if err != nil {
					t.Error(err)
				}
				if diff := cmp.Diff(tc.want, got); diff != "" {
					t.Errorf("body mismatch (-want +got):\n%s", diff)
				}
			}
		})
	}

	// The index and every folder is the file browser's page, which names the
	// entries it lists in its script payload.
	listCases := []struct {
		url   string
		names []string
	}{
		{url: baseURL, names: []string{"zip", "rar", "tar.gz"}},
		{url: baseURL + "/zip", names: []string{"assets", "index.html", "site.js"}},
		{url: baseURL + "/zip/", names: []string{"assets", "index.html", "site.js"}},
		{url: baseURL + "/rar", names: []string{"assets", "index.html", "site.js"}},
		{url: baseURL + "/rar/", names: []string{"assets", "index.html", "site.js"}},
		{url: baseURL + "/tar.gz", names: []string{"assets", "index.html", "site.js"}},
		{url: baseURL + "/tar.gz/", names: []string{"assets", "index.html", "site.js"}},
	}

	for _, tc := range listCases {
		tc := tc
		t.Run(tc.url, func(t *testing.T) {
			resp, err := getURL(t.Context(), http.DefaultClient, tc.url)
			if err != nil {
				t.Error(err)
				return
			}
			defer closeLogged(t, resp.Body)
			got, err := io.ReadAll(resp.Body)
			if err != nil {
				t.Error(err)
				return
			}
			page := string(got)
			if !strings.Contains(page, "window.GOWS") {
				t.Errorf("GET %s is not the file browser's page", tc.url)
			}
			for _, name := range tc.names {
				if !strings.Contains(page, `"`+name+`",`) {
					t.Errorf("GET %s does not list %q", tc.url, name)
				}
			}
		})
	}
}

func TestWebServer_Serve(t *testing.T) {
	// Ten mounts, each with a server and its own archive decoding of its own,
	// times GO_TEST_COUNT: this one test is most of what puts a deflake pass
	// over go test's ten minute deadline, so it is not a short test. The steps
	// that run the suite without -test.short, make test and make coverage.txt,
	// still serve all ten mounts.
	if testing.Short() {
		t.Skip("over the deflake pass's ten minute budget")
	}

	archivePaths := []string{"/.", "/", "/index.html", "/site.js", "/assets/", "/assets/fivesix", "/assets/fivesix/", "/assets/fivesix/5.txt", "/assets/more/3.txt", "/assets/1.txt"}
	testCases := []struct {
		name string
		// source names what to mount; mount makes the source instead, inside
		// the subtest so a fixture this machine cannot build skips only its own
		// case.
		source string
		mount  func(*testing.T) string
		paths  []string
	}{
		{
			name:   "zip",
			source: gowsTesting.MustZipFilePath(t),
			paths:  archivePaths,
		},
		{
			name:   "rar",
			source: gowsTesting.MustRarFilePath(t),
			paths:  archivePaths,
		},
		{
			name:   "7z",
			source: gowsTesting.MustSevenZipFilePath(t),
			paths:  archivePaths,
		},
		{
			name:   "tar",
			source: gowsTesting.MustTarFilePath(t),
			paths:  archivePaths,
		},
		{
			name:   "tar.gz",
			source: gowsTesting.MustTarGzFilePath(t),
			paths:  archivePaths,
		},
		{
			name:   "tar.bz2",
			source: gowsTesting.MustTarBzip2FilePath(t),
			paths:  archivePaths,
		},
		{
			name:   "tar.xz",
			source: gowsTesting.MustTarXzFilePath(t),
			paths:  archivePaths,
		},
		{
			name:   "tar.lz4",
			source: gowsTesting.MustTarLz4FilePath(t),
			paths:  archivePaths,
		},
		// The http:// and .git mounts are served from fixtures built here
		// rather than from the public internet. The deflake gate runs this
		// package GO_TEST_COUNT times, and cloning the repository once per run
		// is the most expensive thing in it on top of failing whenever the
		// network does.
		{
			name:  "http",
			mount: httpMountSource,
			paths: []string{"/"},
		},
		{
			name:  "git",
			mount: gitMountSource,
			paths: []string{"/", "/README.md"},
		},
		/*
			TODO: This breaks because of https://github.com/go-git/go-git/issues/143.
			{
				name:   "git over ssh",
				source: "git@github.com:cloudfra/gowebserver.git",
				paths:  []string{"/", "/README.md"},
			},
		*/
	}

	for _, tc := range testCases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()

			source := tc.source
			if tc.mount != nil {
				source = tc.mount(t)
			}

			cfg := &Config{
				Serve: []Serve{
					{
						Source:   source,
						Endpoint: "/",
					},
				},
			}

			baseURL, closer := serveAsync(t, cfg)
			defer closer()

			for _, path := range tc.paths {
				resp, err := getURL(t.Context(), http.DefaultClient, baseURL+path)
				if err != nil {
					t.Error(err)
					continue
				}
				if resp.StatusCode != http.StatusOK {
					t.Errorf("status for '%s' got: %d, want 200", path, resp.StatusCode)
				}
				// An unread body leaves the keep-alive connection, and its
				// goroutines, behind for the rest of the test binary's run.
				if err := resp.Body.Close(); err != nil {
					t.Errorf("failed to close response body, %s", err)
				}
			}
		})
	}
}

// httpMountSource serves a page for a gowebserver http:// mount to read.
func httpMountSource(t *testing.T) string {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if _, err := io.WriteString(w, "An HTTP mount fixture"); err != nil {
			t.Error(err)
		}
	}))
	t.Cleanup(srv.Close)
	return srv.URL
}

// gitMountSource makes a repository with a README.md for a gowebserver .git
// mount to clone. The clone target ends in ".git", which is what selects the
// ufs git driver.
func gitMountSource(t *testing.T) string {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git is not installed, to make the repository")
	}

	dir := t.TempDir()
	work := filepath.Join(dir, "work")
	if err := os.Mkdir(work, 0o0750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(work, "README.md"), []byte("# Fixture\n"), 0o0600); err != nil {
		t.Fatal(err)
	}

	git := func(dir string, args ...string) {
		// An identity of its own rather than whatever the machine running the
		// test has configured.
		cmd := exec.CommandContext(t.Context(), "git", append([]string{"-c", "user.name=gowebserver test", "-c", "user.email=gowebserver@example.com"}, args...)...) // #nosec G204 -- a command the test itself builds
		cmd.Dir = dir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %s: %s\n%s", strings.Join(args, " "), err, out)
		}
	}
	git(work, "init", "--quiet", "--initial-branch", "main")
	git(work, "add", ".")
	git(work, "commit", "--quiet", "-m", "Fixture")

	repository := filepath.Join(dir, "fixture.git")
	git(dir, "clone", "--quiet", "--bare", work, repository)
	return repository
}

func serveAsync(tb testing.TB, cfg *Config) (string, func()) {
	ws, err := New(cfg)
	if err != nil {
		tb.Fatal(err)
	}

	wsi, ok := ws.(*webServerImpl)
	if !ok {
		tb.Fatalf("WebServer is not of type *webServerImpl, %+v", ws)
	}

	closer := gomainTesting.Main(wsi.Serve)

	baseURL, err := waitPort(tb, wsi)
	if err != nil {
		tb.Fatal(err)
	}
	if err := waitAvailable(tb.Context(), baseURL); err != nil {
		tb.Error(err)
	}

	return baseURL, func() {
		if err := closer(); err != nil {
			tb.Errorf("closer() failed: %s", err)
		}
	}
}

// waitPort waits for Serve to report the port it listens on and returns the
// base URL of the HTTP server on that port.
func waitPort(tb testing.TB, wsi *webServerImpl) (string, error) {
	for i := range 600 {
		httpPort, _ := wsi.getPorts()
		if httpPort != 0 {
			return fmt.Sprintf("http://localhost:%d", httpPort), nil
		}
		if i%10 == 0 && i != 0 {
			tb.Logf("waited %dms for the HTTP port", i*100)
		}
		time.Sleep(time.Millisecond * 100)
	}
	return "", fmt.Errorf("no HTTP port after %s", 60*time.Second)
}

func waitAvailable(ctx context.Context, url string) error {
	for range 10 {
		resp, err := getURL(ctx, http.DefaultClient, url)
		if err != nil {
			time.Sleep(time.Millisecond * 100)
			continue
		}
		// A discarded body leaves the keep-alive connection and its goroutines
		// behind for the rest of the test binary's run, and every test that
		// serves a server pays it.
		if err := resp.Body.Close(); err != nil {
			return fmt.Errorf("closing the probe response from '%s': %w", url, err)
		}
		return nil
	}
	return fmt.Errorf("exhausted retries while waiting for '%s'", url)
}

func TestNew(t *testing.T) {
	testCases := []struct {
		config *Config
		want   string
	}{
		{config: nil, want: "/"},
		{config: &Config{}, want: "/"},
	}

	for _, tc := range testCases {
		tc := tc
		t.Run(fmt.Sprintf("%+v", tc.config), func(t *testing.T) {
			// t.Parallel()
			got, err := New(tc.config)
			if err != nil {
				t.Fatal(err)
			}

			if got == nil {
				t.Error("WebServer is nil")
			}
		})
	}
}

func TestNormalizeHTTPPath(t *testing.T) {
	testCases := []struct {
		input string
		want  string
	}{
		{input: "", want: "/"},
		{input: "/", want: "/"},
		{input: "//", want: "/"},
		{input: "///", want: "/"},
		{input: "gowebserver/", want: "/gowebserver/"},
		{input: "/gowebserver/", want: "/gowebserver/"},
		{input: "/gowebserver", want: "/gowebserver/"},
		{input: "/goweb/server", want: "/goweb/server/"},
		{input: "goweb/server", want: "/goweb/server/"},
		{input: "goweb/server/", want: "/goweb/server/"},
	}

	for _, tc := range testCases {
		t.Run(tc.input, func(t *testing.T) {
			t.Parallel()
			got := normalizeHTTPPath(tc.input)
			if tc.want != got {
				t.Errorf("expected: %v, got: %v", tc.want, got)
			}
		})
	}
}

// With no root to serve, each serve path has its handler, and each its
// own write setup: a local folder is opened in trash mode, an archive is
// read-only, and the generated root index answers no write.
func TestServeWriteNoRoot(t *testing.T) {
	dir, data := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "x.txt"), "x")
	baseURL, closer := serveAsync(t, &Config{
		Serve: []Serve{
			{Source: dir, Endpoint: "/a"},
			{Source: gowsTesting.MustZipFilePath(t), Endpoint: "/e"},
		},
		Write: deleteOn,
	})
	defer closer()

	assert.Equal(t, ok("x.txt"), deleteResults(t, postWrite(t, http.MethodPost, baseURL+"/a/?write", "application/json", deleteBody(t, "x.txt"), nil)))
	assert.NoFileExists(t, filepath.Join(dir, "x.txt"))
	if runtime.GOOS == "linux" {
		assert.FileExists(t, filepath.Join(data, "Trash", "files", "x.txt"))
	}

	a := postWrite(t, http.MethodPost, baseURL+"/e/?write", "application/json", deleteBody(t, "site.js"), nil)
	assert.Equal(t, http.StatusForbidden, a.status, a.body)
	assert.Equal(t, map[string]string{"error": "read-only", "reason": "archive"}, writeError(t, a))
	resp, err := getURL(t.Context(), http.DefaultClient, baseURL+"/e/site.js")
	require.NoError(t, err)
	require.NoError(t, resp.Body.Close())
	assert.Equal(t, http.StatusOK, resp.StatusCode)

	a = postWrite(t, http.MethodPost, baseURL+"/?write", "application/json", deleteBody(t, "a"), nil)
	assert.NotContains(t, a.contentType, "application/json")
	assert.DirExists(t, dir)
}

// A server stopping commits what's queued before it returns.
func TestServeCommitsOnStop(t *testing.T) {
	linuxTrash(t)
	dir, data := writeTestDir(t)
	writeFile(t, filepath.Join(dir, "x.txt"), "x")
	cfg := deleteOn
	cfg.Delete.Undo = time.Hour
	baseURL, closer := serveAsync(t, &Config{
		Serve: []Serve{{Source: dir, Endpoint: "/"}},
		Write: cfg,
	})
	got := deleteResults(t, postWrite(t, http.MethodPost, baseURL+"/?write", "application/json", deleteBody(t, "x.txt"), nil))
	require.Len(t, got, 1)
	assert.NotEmpty(t, got[0].ID)
	assert.FileExists(t, filepath.Join(dir, "x.txt"))
	closer()
	assert.NoFileExists(t, filepath.Join(dir, "x.txt"))
	assert.FileExists(t, filepath.Join(data, "Trash", "files", "x.txt"))
}
