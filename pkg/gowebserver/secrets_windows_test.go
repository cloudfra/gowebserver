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
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// expectSecretsRefused asks a running server for targets that lead to secrets,
// over HTTP and over WebDAV, and for a file that is none.
func expectSecretsRefused(t *testing.T, conf *Config, targets ...string) {
	t.Helper()
	conf.WebDAV = WebDAV{Enabled: true}
	baseURL, closer := serveAsync(t, conf)
	defer closer()
	for _, target := range targets {
		for _, prefix := range []string{"/", "/webdav/"} {
			if status, body := rawGet(t, baseURL, prefix+target); status == http.StatusOK || strings.Contains(body, secretBody) {
				t.Errorf("GET %s%s = %d %q", prefix, target, status, body)
			}
		}
	}
	for _, target := range []string{"/plain.txt", "/webdav/plain.txt"} {
		if status, body := rawGet(t, baseURL, target); status != http.StatusOK || body != "plain body" {
			t.Errorf("GET %s = %d %q, want it served", target, status, body)
		}
	}
}

// TestHideSecrets_ShortNames asks for secrets by the short name Windows gives a
// file or folder beside its own.
func TestHideSecrets_ShortNames(t *testing.T) {
	dir, conf := secretTree(t)
	writeFile(t, filepath.Join(dir, "id_ed25519"), secretBody)
	writeFile(t, filepath.Join(dir, ".git-credentials"), secretBody)
	writeFile(t, filepath.Join(dir, "own-private-key-of-the-server"), secretBody)
	conf.HTTPS.Certificate.PrivateKeyFilePath = filepath.Join(dir, "own-private-key-of-the-server")
	var short []string
	for _, name := range []string{"ID_ED2~1", "GIT-CR~1", "OWN-PR~1", "OWN-PR~2"} {
		if _, err := os.Stat(filepath.Join(dir, name)); err == nil {
			short = append(short, name)
		}
	}
	if len(short) == 0 {
		t.Skip("the volume of the temporary folder makes no short names (see fsutil 8dot3name query)")
	}
	t.Logf("short names here: %q", short)
	expectSecretsRefused(t, conf, short...)
}

// TestHideSecrets_Junctions reaches secrets through junctions, the links to
// folders that anyone can make.
func TestHideSecrets_Junctions(t *testing.T) {
	dir, conf := secretTree(t)
	outside := filepath.Join(mustTempDir(t), "secrets")
	writeFile(t, filepath.Join(outside, "a.txt"), secretBody)
	for link, target := range map[string]string{
		"inside":  filepath.Join(dir, ".ssh"),
		"parent":  dir,
		"outside": outside,
	} {
		out, err := exec.CommandContext(t.Context(), "cmd", "/c", "mklink", "/J", filepath.Join(dir, link), target).CombinedOutput() // #nosec G204 -- paths of this test
		if err != nil {
			t.Fatalf("mklink /J %s: %s: %s", link, err, out)
		}
	}
	expectSecretsRefused(t, conf, "inside/config", "parent/server.key", "parent/.ssh/config", "parent/own-private", "outside/a.txt")
}
