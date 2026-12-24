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
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"sync"
	"time"
)

// shutdownCleanupLimit is how long /diediedie waits for Serve to clean up
// before it ends the process anyway. Closing the stores and committing the
// queued deletes takes milliseconds, a slow disk or network mount a second
// or two; and `docker stop` kills after 10 seconds, so this ends before a
// supervisor would step in.
const shutdownCleanupLimit = 5 * time.Second

// shutdownAnswer is what /diediedie tells its caller.
const shutdownAnswer = "shutting down\n"

// shutdownHandler is the /diediedie endpoint: it answers, stops
// [webServerImpl.Serve], gives it a limited time to clean up, and then
// ends the process, whether the cleanup finished or not.
type shutdownHandler struct {
	// stopListening closes the ports, so nothing new connects.
	stopListening func()
	// release lets Serve return.
	release func()
	// cleanedUp is closed once Serve's cleanups have run.
	cleanedUp <-chan struct{}
	limit     time.Duration
	// exitFunc ends the process: os.Exit in the server.
	exitFunc func(int)
}

func (h *shutdownHandler) ServeHTTP(w http.ResponseWriter, _ *http.Request) {
	h.stopListening()
	h.answer(w)
	h.release()
	select {
	case <-h.cleanedUp:
	case <-time.After(h.limit):
		slog.Warn("shutting down without waiting any longer for the cleanup", "limit", h.limit)
	}
	h.exitFunc(0)
}

// answer sends the whole response now: Serve closes the connection as it
// cleans up, without waiting for this handler.
func (h *shutdownHandler) answer(w http.ResponseWriter) {
	w.Header().Set("Connection", "close")
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Content-Length", strconv.Itoa(len(shutdownAnswer)))
	_, err := io.WriteString(w, shutdownAnswer)
	if err == nil {
		err = http.NewResponseController(w).Flush()
	}
	if err != nil {
		slog.Warn("cannot answer a shutdown request", "error", err)
	}
}

// addShutdown serves /diediedie on serverMux and returns the channel that
// is closed when Serve is to return.
func (ws *webServerImpl) addShutdown(serverMux *http.ServeMux, stopListening func(), cleanedUp <-chan struct{}) <-chan struct{} {
	stop := make(chan struct{})
	slog.Info("Endpoint", "http", "/diediedie")
	ws.addHandler(serverMux, "/diediedie", &shutdownHandler{
		stopListening: stopListening,
		release:       sync.OnceFunc(func() { close(stop) }),
		cleanedUp:     cleanedUp,
		limit:         shutdownCleanupLimit,
		exitFunc:      ws.exitFunc,
	}, handlerDebug)
	return stop
}
