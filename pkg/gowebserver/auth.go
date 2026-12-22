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
	"crypto/subtle"
	"net/http"
)

// apiKeyHeader is the header a client sends [Auth]'s APIKey in.
const apiKeyHeader = "X-API-Key" // #nosec G101 -- the name of a header, not a key

// authRealm names the server in the Basic Auth challenge, which a browser
// shows above the username and password box.
const authRealm = "gowebserver"

// authHandler passes on only a request carrying one of the configured
// credentials: the API key in apiKeyHeader, checked first because a client
// that has one sends it on every request, or the Basic Auth username and
// password. With neither configured it is the identity. metricsPath is
// served without credentials so Prometheus can still scrape; empty excludes
// nothing. A request without a usable credential gets a 401, plus the Basic
// Auth challenge when Basic Auth is configured, which is what makes a
// browser ask for the username and password.
//
// It goes inside the CORS handler rather than outside it: a preflight
// OPTIONS carries no credentials, and cors answers it without calling next,
// so a cross-origin write is still allowed to start.
func authHandler(auth Auth, metricsPath string, next http.Handler) http.Handler {
	if !auth.On() {
		return next
	}
	username := []byte(auth.Username)
	password := []byte(auth.Password)
	apiKey := []byte(auth.APIKey)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if metricsPath != "" && r.URL.Path == metricsPath {
			next.ServeHTTP(w, r)
			return
		}
		if auth.APIKeyOn() && subtle.ConstantTimeCompare([]byte(r.Header.Get(apiKeyHeader)), apiKey) == 1 {
			next.ServeHTTP(w, r)
			return
		}
		if auth.BasicOn() {
			if name, pass, ok := r.BasicAuth(); ok &&
				subtle.ConstantTimeCompare([]byte(name), username) == 1 &&
				subtle.ConstantTimeCompare([]byte(pass), password) == 1 {
				next.ServeHTTP(w, r)
				return
			}
		}
		if auth.BasicOn() {
			w.Header().Set("WWW-Authenticate", `Basic realm="`+authRealm+`"`)
		}
		http.Error(w, "authorization required", http.StatusUnauthorized)
	})
}
