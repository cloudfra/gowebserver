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
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	sdktrace "go.opentelemetry.io/otel/sdk/trace"
)

// newConnection is a client that dials for each request, so an answer means
// that the port is open and not that an old connection is.
func newConnection() *http.Client {
	return &http.Client{Transport: &http.Transport{DisableKeepAlives: true}}
}

// wantDead fails the test if url answers hc.
func wantDead(t *testing.T, hc *http.Client, url string) {
	t.Helper()
	resp, err := getURL(t.Context(), hc, url)
	if err == nil {
		t.Errorf("got response when server should be dead, Response: %v", resp)
		if err := resp.Body.Close(); err != nil {
			t.Errorf("failed to close response body, %s", err)
		}
	}
}

// wantDying asks url, a /diediedie, to stop the server and wants its answer.
func wantDying(t *testing.T, url string) {
	t.Helper()
	resp, err := getURL(t.Context(), newConnection(), url)
	if err != nil {
		t.Errorf("no answer from %s, %s", url, err)
		return
	}
	defer closeLogged(t, resp.Body)
	body, err := io.ReadAll(resp.Body)
	if err != nil || resp.StatusCode != http.StatusOK || string(body) != shutdownAnswer {
		t.Errorf("got %d %q, %v, want 200 %q", resp.StatusCode, body, err, shutdownAnswer)
	}
}

// leaveConnection asks for url and leaves hc its connection, kept alive.
func leaveConnection(t *testing.T, hc *http.Client, url string) {
	t.Helper()
	resp, err := getURL(t.Context(), hc, url)
	if err != nil {
		t.Fatal(err)
	}
	defer closeLogged(t, resp.Body)
	if _, err := io.Copy(io.Discard, resp.Body); err != nil {
		t.Error(err)
	}
}

func TestServeAndDie(t *testing.T) {
	baseURL, closer := serveAsync(t, &Config{Debug: Debug{Shutdown: true}})
	defer closer()

	wantDying(t, baseURL+"/diediedie")
	wantDead(t, newConnection(), baseURL)
}

// slowCleanup is a trace exporter that takes a moment to shut down, as
// one of Serve's cleanups.
type slowCleanup struct {
	done atomic.Bool
}

// ExportSpans drops them.
func (s *slowCleanup) ExportSpans(context.Context, []sdktrace.ReadOnlySpan) error {
	return nil
}

// Shutdown takes long enough that an exit that doesn't wait comes first.
func (s *slowCleanup) Shutdown(context.Context) error {
	time.Sleep(200 * time.Millisecond)
	s.done.Store(true)
	return nil
}

// TestServeAndDieCleansUpBeforeExit stops a Serve whose wait is never
// released, and checks at the exit that its cleanups have run.
func TestServeAndDieCleansUpBeforeExit(t *testing.T) {
	ws, err := New(&Config{Debug: Debug{Shutdown: true}})
	if err != nil {
		t.Fatal(err)
	}
	wsi, ok := ws.(*webServerImpl)
	if !ok {
		t.Fatalf("WebServer is not of type *webServerImpl, %+v", ws)
	}

	cleanup := &slowCleanup{}
	wsi.monitoringCtx.tp = sdktrace.NewTracerProvider(sdktrace.WithSyncer(cleanup))
	exited := make(chan bool, 1)
	wsi.exitFunc = func(code int) {
		if code != 0 {
			t.Errorf("exit code %d, want 0", code)
		}
		exited <- cleanup.done.Load()
	}
	serveErr := make(chan error, 1)
	go func() {
		serveErr <- wsi.Serve(func() { select {} })
	}()
	baseURL, err := waitPort(t, wsi)
	if err != nil {
		t.Fatal(err)
	}

	kept := &http.Client{Transport: &http.Transport{}}
	leaveConnection(t, kept, baseURL)

	wantDying(t, baseURL+"/diediedie")
	select {
	case cleaned := <-exited:
		if !cleaned {
			t.Error("the process ended before the cleanups had run")
		}
	case <-time.After(shutdownCleanupLimit + 5*time.Second):
		t.Fatal("the process was not ended")
	}
	if err := <-serveErr; err != nil {
		t.Errorf("Serve returned %v, want nil after /diediedie", err)
	}
	wantDead(t, kept, baseURL)
}

// newTestShutdown is a shutdown whose exits are counted by the channel.
func newTestShutdown(limit time.Duration) (*shutdownHandler, chan int) {
	exits := make(chan int, 2)
	return &shutdownHandler{
		stopListening: func() {},
		release:       func() {},
		cleanedUp:     make(chan struct{}),
		limit:         limit,
		exitFunc:      func(code int) { exits <- code },
	}, exits
}

func TestShutdownWaitsForCleanup(t *testing.T) {
	h, exits := newTestShutdown(time.Hour)
	cleanedUp := make(chan struct{})
	h.cleanedUp = cleanedUp
	released := make(chan struct{})
	h.release = func() { close(released) }
	go h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/diediedie", nil))

	<-released
	select {
	case <-exits:
		t.Fatal("exited before the cleanups had run")
	case <-time.After(50 * time.Millisecond):
	}
	close(cleanedUp)
	if code := <-exits; code != 0 {
		t.Errorf("exit code %d, want 0", code)
	}
}

func TestShutdownDoesNotWaitForAHungCleanup(t *testing.T) {
	h, exits := newTestShutdown(20 * time.Millisecond)
	// The caller going away doesn't stop the shutdown either.
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequestWithContext(ctx, http.MethodGet, "/diediedie", nil))
	select {
	case code := <-exits:
		if code != 0 {
			t.Errorf("exit code %d, want 0", code)
		}
	default:
		t.Error("a cleanup that hangs held up the exit")
	}
}

// TestShutdownTwice asks a second time while the first is waiting, over a
// connection that is still open.
func TestShutdownTwice(t *testing.T) {
	ws, err := New(&Config{Debug: Debug{Shutdown: true}})
	if err != nil {
		t.Fatal(err)
	}
	wsi, ok := ws.(*webServerImpl)
	if !ok {
		t.Fatalf("WebServer is not of type *webServerImpl, %+v", ws)
	}
	exits := make(chan int, 2)
	wsi.exitFunc = func(code int) { exits <- code }
	mux := http.NewServeMux()
	cleanedUp := make(chan struct{})
	stop := wsi.addShutdown(mux, func() {}, cleanedUp)
	server := httptest.NewServer(mux)
	defer server.Close()

	wantDying(t, server.URL+"/diediedie")
	select {
	case <-stop:
	case <-time.After(10 * time.Second):
		t.Fatal("Serve was not released")
	}
	wantDying(t, server.URL+"/diediedie")
	close(cleanedUp)
	for range 2 {
		if code := <-exits; code != 0 {
			t.Errorf("exit code %d, want 0", code)
		}
	}
}
