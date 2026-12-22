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
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestHideSecrets_ShortNames asks for a secret by the short name Windows
// gives a file beside its own, over HTTP and over WebDAV.
func TestHideSecrets_ShortNames(t *testing.T) {
	dir, conf := secretTree(t)
	writeFile(t, filepath.Join(dir, "id_ed25519"), secretBody)
	if _, err := os.Stat(filepath.Join(dir, "ID_ED2~1")); err != nil {
		t.Skipf("this volume makes no short names: %s", err)
	}
	conf.WebDAV = WebDAV{Enabled: true}
	baseURL, closer := serveAsync(t, conf)
	defer closer()
	for _, target := range []string{"/ID_ED2~1", "/webdav/ID_ED2~1"} {
		if status, body := rawGet(t, baseURL, target); status == http.StatusOK || strings.Contains(body, secretBody) {
			t.Errorf("GET %s = %d %q", target, status, body)
		}
	}
}
