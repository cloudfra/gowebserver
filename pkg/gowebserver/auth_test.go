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
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// authTestMetricsPath is the metrics path authHandler is built with in
// these tests.
const authTestMetricsPath = "/metrics"

// servedHandler answers that it was reached, so a test can tell a request
// that got through from one that was stopped at the door.
func servedHandler(tb testing.TB) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if _, err := w.Write([]byte("served")); err != nil {
			tb.Errorf("w.Write() failed: %s", err)
		}
	})
}

func TestAuthHandler(t *testing.T) {
	basic := Auth{Username: "files", Password: "hunter2"}
	apiKey := Auth{APIKey: "share-key"}
	both := Auth{Username: "files", Password: "hunter2", APIKey: "share-key"}

	for name, tc := range map[string]struct {
		auth       Auth
		target     string
		user       string
		pass       string
		key        string
		wantStatus int
		wantAskFor bool
		wantServed bool
	}{
		"nothing configured":         {wantStatus: http.StatusOK, wantServed: true},
		"basic correct":              {auth: basic, user: "files", pass: "hunter2", wantStatus: http.StatusOK, wantServed: true},
		"basic wrong password":       {auth: basic, user: "files", pass: "hunter3", wantStatus: http.StatusUnauthorized, wantAskFor: true},
		"basic wrong username":       {auth: basic, user: "other", pass: "hunter2", wantStatus: http.StatusUnauthorized, wantAskFor: true},
		"basic missing":              {auth: basic, wantStatus: http.StatusUnauthorized, wantAskFor: true},
		"api key correct":            {auth: apiKey, key: "share-key", wantStatus: http.StatusOK, wantServed: true},
		"api key wrong":              {auth: apiKey, key: "share-kep", wantStatus: http.StatusUnauthorized},
		"api key missing":            {auth: apiKey, wantStatus: http.StatusUnauthorized},
		"basic with the wrong key":   {auth: both, key: "share-kep", wantStatus: http.StatusUnauthorized, wantAskFor: true},
		"both, basic lets it in":     {auth: both, user: "files", pass: "hunter2", wantStatus: http.StatusOK, wantServed: true},
		"both, key lets it in":       {auth: both, key: "share-key", wantStatus: http.StatusOK, wantServed: true},
		"both, neither":              {auth: both, wantStatus: http.StatusUnauthorized, wantAskFor: true},
		"metrics without credential": {auth: both, target: authTestMetricsPath, wantStatus: http.StatusOK, wantServed: true},
		"metrics with wrong key":     {auth: both, target: authTestMetricsPath, key: "share-kep", wantStatus: http.StatusOK, wantServed: true},
		"beside the metrics path":    {auth: basic, target: authTestMetricsPath + ".txt", wantStatus: http.StatusUnauthorized, wantAskFor: true},
	} {
		t.Run(name, func(t *testing.T) {
			h := authHandler(tc.auth, authTestMetricsPath, servedHandler(t))
			target := tc.target
			if target == "" {
				target = "/"
			}
			req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, target, nil)
			if tc.key != "" {
				req.Header.Set(apiKeyHeader, tc.key)
			}
			if tc.user != "" {
				req.SetBasicAuth(tc.user, tc.pass)
			}
			rec := httptest.NewRecorder()

			h.ServeHTTP(rec, req)

			if rec.Code != tc.wantStatus {
				t.Errorf("status = %d, want %d", rec.Code, tc.wantStatus)
			}
			if askedFor := rec.Header().Get("WWW-Authenticate") != ""; askedFor != tc.wantAskFor {
				t.Errorf("WWW-Authenticate present = %v, want %v (%q)", askedFor, tc.wantAskFor, rec.Header().Get("WWW-Authenticate"))
			}
			if served := rec.Body.String() == "served"; served != tc.wantServed {
				t.Errorf("reached the handler = %v, want %v (body %q)", served, tc.wantServed, rec.Body.String())
			}
		})
	}
}

// A Config can reach New without Load, so a half-set credential is
// refused here too rather than serving the folder open.
func TestNewNeedsBothCredentialHalves(t *testing.T) {
	if _, err := New(&Config{Auth: Auth{Username: "files"}}); err == nil {
		t.Error("New() took a username with no password")
	}
	if _, err := New(&Config{Auth: Auth{Password: "hunter2"}}); err == nil {
		t.Error("New() took a password with no username")
	}
	if _, err := New(&Config{Auth: Auth{Username: "files", Password: "hunter2"}}); err != nil {
		t.Errorf("New() refused a whole credential: %v", err)
	}
}

// The browser sends no credentials with a CORS preflight, so auth is
// inside the CORS handler: the preflight is answered and the real request
// behind it is the one that has to carry the credential.
func TestServePreflightAheadOfAuth(t *testing.T) {
	baseURL, closer := serveAsync(t, &Config{
		Auth:       Auth{Username: "files", Password: "hunter2"},
		Monitoring: Monitoring{Metrics: Metrics{Enabled: true, Path: authTestMetricsPath}},
	})
	defer closer()

	pre, err := http.NewRequestWithContext(t.Context(), http.MethodOptions, baseURL+"/", nil)
	if err != nil {
		t.Fatal(err)
	}
	pre.Header.Set("Origin", "https://files.example.com")
	pre.Header.Set("Access-Control-Request-Method", http.MethodDelete)
	resp, err := http.DefaultClient.Do(pre)
	if err != nil {
		t.Fatal(err)
	}
	if err := resp.Body.Close(); err != nil {
		t.Error(err)
	}
	if resp.StatusCode != http.StatusNoContent {
		t.Errorf("preflight = %d, want %d", resp.StatusCode, http.StatusNoContent)
	}
	if ask := resp.Header.Get("WWW-Authenticate"); ask != "" {
		t.Errorf("auth answered the preflight with %q", ask)
	}
	// The preflight's answer comes from the CORS handler. It sends no
	// Access-Control-Allow-Origin here because cors.Default() allows only
	// GET, POST and HEAD, which is how it is with auth off too; what auth
	// must not do is answer the preflight at all, and the Vary the CORS
	// handler sets on every preflight says who did.
	if vary := resp.Header.Get("Vary"); !strings.Contains(vary, "Access-Control-Request-Method") {
		t.Errorf("preflight answered without CORS: Vary %q", vary)
	}

	// The request the preflight was standing in for still needs a
	// credential, and the metrics path does not.
	for _, tc := range []struct {
		target string
		cred   bool
		want   int
	}{
		{target: "/", want: http.StatusUnauthorized},
		{target: "/", cred: true, want: http.StatusOK},
		{target: authTestMetricsPath, want: http.StatusOK},
	} {
		req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, baseURL+tc.target, nil)
		if err != nil {
			t.Fatal(err)
		}
		if tc.cred {
			req.SetBasicAuth("files", "hunter2")
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		if err := resp.Body.Close(); err != nil {
			t.Error(err)
		}
		if resp.StatusCode != tc.want {
			t.Errorf("%s credential = %v: status %d, want %d", tc.target, tc.cred, resp.StatusCode, tc.want)
		}
	}
}
