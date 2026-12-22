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
	"archive/zip"
	"bytes"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/cloudfra/ufs"
)

// secretBody is in every file of a secretTree that must not be served.
const secretBody = "SECRET-BODY"

const (
	secretKeyPEM  = "-----BEGIN EC PRIVATE KEY-----\n" + secretBody + "\n-----END EC PRIVATE KEY-----\n" // #nosec G101 -- not a key
	secretOwnKey  = "not PEM " + secretBody
	secretOwnConf = "verbose: false # " + secretBody
)

// secretTree is a served folder that holds secrets under plain and secret
// names, the server's own among them.
func secretTree(t *testing.T) (dir string, conf *Config) {
	t.Helper()
	dir = mustTempDir(t)
	for name, content := range map[string]string{
		"plain.txt":          "plain body",
		"server.key":         secretKeyPEM,
		"ID_RSA":             secretBody,
		"sub/.env":           "TOKEN=" + secretBody,
		".ssh/config":        secretBody,
		"notes.txt":          "a key:\n" + secretKeyPEM,
		"own-private":        secretOwnKey,
		"own-root-private":   secretOwnKey,
		"settings.txt":       secretOwnConf,
		"sub/keys.txt/a.txt": "plain body",
	} {
		writeFile(t, filepath.Join(dir, filepath.FromSlash(name)), content)
	}
	writeSecretZip(t, filepath.Join(dir, "backup.zip"))
	return dir, &Config{
		Serve:             []Serve{{Source: dir, Endpoint: "/"}},
		ConfigurationFile: filepath.Join(dir, "settings.txt"),
		HTTPS: HTTPS{Certificate: Certificate{
			PrivateKeyFilePath:     filepath.Join(dir, "own-private"),
			RootPrivateKeyFilePath: filepath.Join(dir, "own-root-private"),
		}},
		Security: Security{HideSecrets: true},
	}
}

func writeSecretZip(t *testing.T, name string) {
	t.Helper()
	b := &bytes.Buffer{}
	w := zip.NewWriter(b)
	for name, content := range map[string]string{"readme.txt": "plain body", "server.key": secretKeyPEM, "notes.txt": secretKeyPEM} {
		f, err := w.Create(name)
		mustNoError(t, err)
		_, err = io.WriteString(f, content)
		mustNoError(t, err)
	}
	mustNoError(t, w.Close())
	writeFile(t, name, b.String())
}

// rawGet requests target as it is, where an [http.Client] would clean it.
func rawGet(t *testing.T, baseURL, target string) (int, string) {
	t.Helper()
	host := strings.TrimPrefix(baseURL, "http://")
	resp := rawExchange(t, host, "GET "+target+" HTTP/1.1\r\nHost: "+host+"\r\nConnection: close\r\n\r\n")
	defer closeLogged(t, resp.Body)
	body, err := io.ReadAll(resp.Body)
	mustNoError(t, err)
	return resp.StatusCode, string(body)
}

func TestHideSecrets_Requests(t *testing.T) {
	_, conf := secretTree(t)
	baseURL, closer := serveAsync(t, conf)
	defer closer()

	for _, target := range []string{
		"/server.key",
		"//server.key",
		"/sub/../server.key",
		"/sub/%2e%2e/server.key",
		"/./server.key",
		"/server%2ekey",
		"/server.key/",
		"/ID_RSA",
		"/sub/.env",
		"/sub%2f.env",
		"/sub%5c.env",
		"/.ssh/config",
		"/notes.txt",
		"/own-private",
		"/own-root-private",
		"/settings.txt",
		"/backup.zip.d/server.key",
		"/backup.zip.d/notes.txt",
		"/backup.zip.d//server.key",
		// What Windows takes for server.key.
		"/server.key.",
		"/server.key%20",
		"/server.key::$DATA",
		"/SERVER.KEY",
	} {
		for _, query := range []string{"", "?view=rich", "?info", "?meta", "?width=10", "?vtt", "?preview", "?folders"} {
			status, body := rawGet(t, baseURL, target+query)
			if status == http.StatusOK {
				t.Errorf("GET %s%s answered 200", target, query)
			}
			if strings.Contains(body, secretBody) {
				t.Errorf("GET %s%s served the secret", target, query)
			}
		}
	}

	for _, target := range []string{"/plain.txt", "/sub/keys.txt/a.txt", "/backup.zip.d/readme.txt"} {
		if status, body := rawGet(t, baseURL, target); status != http.StatusOK || body != "plain body" {
			t.Errorf("GET %s = %d %q, want it served", target, status, body)
		}
	}
}

func TestHideSecrets_Listings(t *testing.T) {
	_, conf := secretTree(t)
	baseURL, closer := serveAsync(t, conf)
	defer closer()

	for _, tc := range []struct {
		target    string
		has       []string
		hasNoneOf []string
	}{
		{target: "/", has: []string{"plain.txt", "sub", "backup.zip"}, hasNoneOf: []string{"server.key", "ID_RSA", ".ssh", "own-private", "own-root-private", "settings.txt"}},
		{target: "/?folders", has: []string{"sub"}, hasNoneOf: []string{".ssh"}},
		{target: "/sub/", has: []string{"keys.txt"}, hasNoneOf: []string{".env"}},
		{target: "/backup.zip.d/", has: []string{"readme.txt"}, hasNoneOf: []string{"server.key"}},
	} {
		status, body := rawGet(t, baseURL, tc.target)
		expectEqual(t, http.StatusOK, status, tc.target)
		for _, name := range tc.has {
			if !strings.Contains(body, `"`+name+`"`) {
				t.Errorf("GET %s lacks %s", tc.target, name)
			}
		}
		for _, name := range tc.hasNoneOf {
			if strings.Contains(body, `"`+name+`"`) {
				t.Errorf("GET %s lists %s", tc.target, name)
			}
		}
	}
}

// TestHideSecrets_Links reaches secrets by the names of links to them.
func TestHideSecrets_Links(t *testing.T) {
	dir, conf := secretTree(t)
	for link, target := range map[string]string{
		"link.txt":     "ID_RSA",
		"own-link.txt": "own-private",
		"ssh-link":     ".ssh",
	} {
		if err := os.Symlink(target, filepath.Join(dir, link)); err != nil {
			t.Skipf("cannot make symbolic links here: %s", err)
		}
	}
	mustNoError(t, os.Link(filepath.Join(dir, "own-private"), filepath.Join(dir, "hard.txt")))
	baseURL, closer := serveAsync(t, conf)
	defer closer()

	for _, target := range []string{"/link.txt", "/own-link.txt", "/ssh-link/config", "/hard.txt"} {
		if status, body := rawGet(t, baseURL, target); status == http.StatusOK || strings.Contains(body, secretBody) {
			t.Errorf("GET %s = %d %q", target, status, body)
		}
	}
	_, listing := rawGet(t, baseURL, "/")
	for _, name := range []string{"link.txt", "own-link.txt", "ssh-link", "hard.txt"} {
		if strings.Contains(listing, `"`+name+`"`) {
			t.Errorf("the listing has %s", name)
		}
	}
}

// TestHideSecrets_RenewedKey replaces the server's key with a new file: it's
// the path that is the server's, not the file that was there at the start.
func TestHideSecrets_RenewedKey(t *testing.T) {
	dir, conf := secretTree(t)
	baseURL, closer := serveAsync(t, conf)
	defer closer()

	writeFile(t, filepath.Join(dir, "new.tmp"), secretOwnKey)
	mustNoError(t, os.Rename(filepath.Join(dir, "new.tmp"), filepath.Join(dir, "own-private")))
	if status, body := rawGet(t, baseURL, "/own-private"); status == http.StatusOK || strings.Contains(body, secretBody) {
		t.Errorf("GET /own-private = %d %q", status, body)
	}
}

// TestHideSecrets_Mounts serves folders whose own names are those of
// secrets, which someone asked for, beside each other and under a root.
func TestHideSecrets_Mounts(t *testing.T) {
	for _, root := range []bool{false, true} {
		dir, conf := secretTree(t)
		secrets := filepath.Join(mustTempDir(t), "secrets")
		writeFile(t, filepath.Join(secrets, "plain.txt"), "plain body")
		writeFile(t, filepath.Join(secrets, "id_rsa"), secretBody)
		conf.Serve = []Serve{{Source: secrets, Endpoint: "/secrets"}, {Source: dir, Endpoint: "/docs"}}
		if root {
			conf.Serve = append(conf.Serve, Serve{Source: mustTempDir(t), Endpoint: "/"})
		}
		baseURL, closer := serveAsync(t, conf)

		if status, body := rawGet(t, baseURL, "/secrets/plain.txt"); status != http.StatusOK || body != "plain body" {
			t.Errorf("root %v: GET /secrets/plain.txt = %d %q, want it served", root, status, body)
		}
		if _, body := rawGet(t, baseURL, "/"); !strings.Contains(body, `"secrets"`) {
			t.Errorf("root %v: the listing lacks the folder served at /secrets", root)
		}
		for _, target := range []string{"/secrets/id_rsa", "/docs/server.key", "/docs/own-private", "/docs/backup.zip.d/server.key"} {
			if status, body := rawGet(t, baseURL, target); status == http.StatusOK || strings.Contains(body, secretBody) {
				t.Errorf("root %v: GET %s = %d %q", root, target, status, body)
			}
		}
		closer()
	}
}

// TestHideSecrets_Writes checks that a write can neither give a secret a
// name that is served nor replace a file it can't see.
func TestHideSecrets_Writes(t *testing.T) {
	dir, conf := secretTree(t)
	conf.Write = Write{Enabled: true, Rename: WriteRename{Enabled: true}}
	guard := newSecretGuard(conf, map[string]string{"": dir})
	nFS, err := ufs.New(t.Context(), dir)
	mustNoError(t, err)
	fsys, err := guard.wrap(nFS)
	mustNoError(t, err)
	defer closeLogged(t, fsys)

	for _, move := range [][2]string{{"server.key", "public.txt"}, {"plain.txt", "settings.txt"}, {"plain.txt", "server.key"}, {".ssh", "public"}} {
		if err := fsys.Rename(move[0], move[1]); err == nil {
			t.Errorf("renamed %s to %s", move[0], move[1])
		}
	}
	if err := fsys.Remove("own-private"); err == nil {
		t.Error("removed the server's key")
	}
	if err := fsys.RemoveAll(".ssh"); err == nil {
		t.Error("removed .ssh")
	}
	if err := fsys.Mkdir(".aws", 0o750); err == nil {
		t.Error("made .aws")
	}
	mustNoError(t, fsys.Rename("plain.txt", "renamed.txt"))
	expectEqual(t, secretOwnConf, string(readInRoot(t, dir, "settings.txt")), "the configuration file")
}

func TestHideSecrets_WebDAV(t *testing.T) {
	dir, conf := secretTree(t)
	h, err := newWebDAVHandler(dir, false, newSecretGuard(conf, map[string]string{"": dir}))
	mustNoError(t, err)

	propfind := webDAVDo(t, h, "PROPFIND", "/", webDAVPropFindBody, nil)
	expectEqual(t, http.StatusMultiStatus, propfind.Code, "PROPFIND status")
	for _, name := range []string{"server.key", "ID_RSA", ".ssh", "own-private", "settings.txt"} {
		if strings.Contains(propfind.Body.String(), name) {
			t.Errorf("PROPFIND lists %s", name)
		}
	}
	if !strings.Contains(propfind.Body.String(), "plain.txt") {
		t.Error("PROPFIND lacks plain.txt")
	}

	for _, target := range []string{"/server.key", "/notes.txt", "/own-private", "/sub/.env", "/.ssh/config"} {
		if rec := webDAVDo(t, h, http.MethodGet, target, "", nil); rec.Code == http.StatusOK || strings.Contains(rec.Body.String(), secretBody) {
			t.Errorf("GET %s = %d", target, rec.Code)
		}
		for _, method := range []string{"COPY", "MOVE"} {
			if target == "/notes.txt" && method == "MOVE" {
				continue // it stays a file that holds a key
			}
			webDAVDo(t, h, method, target, "", map[string]string{"Destination": "/public.txt"})
			if data, err := readErrAt(filepath.Join(dir, "public.txt")); err == nil && strings.Contains(string(data), secretBody) {
				t.Errorf("%s %s made a copy that is served", method, target)
			}
		}
	}
	webDAVDo(t, h, http.MethodPut, "/settings.txt", "replaced", nil)
	expectEqual(t, secretOwnConf, string(readInRoot(t, dir, "settings.txt")), "the configuration file after PUT")
	expectEqual(t, http.StatusOK, webDAVDo(t, h, http.MethodGet, "/plain.txt", "", nil).Code, "GET /plain.txt")
}

func TestHideSecrets_OffByDefault(t *testing.T) {
	_, conf := secretTree(t)
	conf.Security = Security{}
	baseURL, closer := serveAsync(t, conf)
	defer closer()
	status, body := rawGet(t, baseURL, "/server.key")
	expectEqual(t, http.StatusOK, status, "status")
	expectEqual(t, secretKeyPEM, body, "body")
}
