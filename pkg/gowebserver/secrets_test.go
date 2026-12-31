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

	"github.com/cloudfra/ufs/drivers/types"
)

// secretBody is in every file of a secretTree that must not be served. It reads
// as base64, as a key does.
const secretBody = "SECRETBODYSECRETBODY"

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

// TestHideSecrets_Listings checks that a listing names the secrets, and tells
// neither their size nor their date.
func TestHideSecrets_Listings(t *testing.T) {
	_, conf := secretTree(t)
	baseURL, closer := serveAsync(t, conf)
	defer closer()

	for target, entries := range map[string][]string{
		"/": {
			`[1,"server.key","server.key","key",0,""]`,
			`[0,"ID_RSA","ID_RSA","unknown",0,""]`,
			`[2,".ssh",".ssh","folder",0,""]`,
			`"own-private","unknown",0,""]`,
			`"settings.txt","text",0,""]`,
		},
		"/sub/":          {`".env"`},
		"/backup.zip.d/": {`"server.key","key",0,""]`, `"readme.txt","text",10,"`},
		"/?sort=date":    {`"server.key","key",0,""]`},
	} {
		status, body := rawGet(t, baseURL, target)
		expectEqual(t, http.StatusOK, status, target)
		for _, entry := range entries {
			if !strings.Contains(body, entry) {
				t.Errorf("GET %s lacks %s", target, entry)
			}
		}
	}

	for _, target := range []string{"/server.key", "/server.key?view=rich", "/notes.txt?view=rich", "/.ssh/"} {
		status, _ := rawGet(t, baseURL, target)
		expectEqual(t, http.StatusForbidden, status, target)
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

// TestHideSecrets_Writes checks that a write can neither give a secret
// another name nor replace one.
func TestHideSecrets_Writes(t *testing.T) {
	dir, conf := secretTree(t)
	fsys, err := openServed(t.Context(), dir, secretOptions(conf))
	mustNoError(t, err)
	defer closeLogged(t, fsys)

	writable := fsys.(types.FS)
	for _, move := range [][2]string{
		{"server.key", "public.txt"}, {"plain.txt", "settings.txt"}, {"plain.txt", "server.key"}, {".ssh", "public"}, {"sub", "public"},
	} {
		if err := writable.Rename(move[0], move[1]); err == nil {
			t.Errorf("renamed %s to %s", move[0], move[1])
		}
	}
	if err := writable.Remove("own-private"); err == nil {
		t.Error("removed the server's key")
	}
	for _, folder := range []string{".ssh", "sub"} {
		if err := writable.RemoveAll(folder); err == nil {
			t.Errorf("removed %s", folder)
		}
	}
	if err := fsys.(types.MkdirFS).Mkdir(".aws", 0o750); err == nil {
		t.Error("made .aws")
	}
	mustNoError(t, writable.Rename("plain.txt", "renamed.txt"))
	expectEqual(t, secretOwnConf, string(readInRoot(t, dir, "settings.txt")), "the configuration file")
}

// serveSecretDAV serves dir over WebDAV at prefix.
func serveSecretDAV(t *testing.T, prefix, dir string, conf *Config) http.Handler {
	t.Helper()
	guarded, err := openServed(t.Context(), dir, secretOptions(conf))
	mustNoError(t, err)
	t.Cleanup(func() { closeLogged(t, guarded) })
	h, err := newWebDAVHandler(prefix, dir, false, guarded)
	mustNoError(t, err)
	return h
}

func TestHideSecrets_WebDAV(t *testing.T) {
	dir, conf := secretTree(t)
	h := serveSecretDAV(t, "", dir, conf)

	propfind := webDAVDo(t, h, "PROPFIND", "/", webDAVPropFindBody, nil)
	expectEqual(t, http.StatusMultiStatus, propfind.Code, "PROPFIND status")
	for _, name := range []string{"server.key", "ID_RSA", ".ssh", "own-private", "settings.txt", "notes.txt"} {
		if strings.Contains(propfind.Body.String(), name) {
			t.Errorf("PROPFIND lists %s", name)
		}
	}
	for _, name := range []string{"plain.txt", "sub"} {
		if !strings.Contains(propfind.Body.String(), name) {
			t.Errorf("PROPFIND lacks %s", name)
		}
	}

	for _, target := range []string{
		"/server.key", "/SERVER.KEY", "/server.key.", "/sub/../server.key", "/notes.txt", "/own-private", "/sub/.env", "/.ssh/config",
	} {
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
	for _, target := range []string{"/settings.txt", "/server.key"} {
		webDAVDo(t, h, http.MethodPut, target, "replaced", nil)
		webDAVDo(t, h, http.MethodDelete, target, "", nil)
	}
	webDAVDo(t, h, http.MethodDelete, "/sub", "", nil)
	webDAVDo(t, h, "MKCOL", "/.aws", "", nil)
	if _, err := os.Stat(filepath.Join(dir, ".aws")); err == nil {
		t.Error("MKCOL made .aws")
	}
	expectEqual(t, secretOwnConf, string(readInRoot(t, dir, "settings.txt")), "the configuration file after PUT and DELETE")
	expectEqual(t, secretKeyPEM, string(readInRoot(t, dir, "server.key")), "the key after PUT and DELETE")
	expectEqual(t, "TOKEN="+secretBody, string(readInRoot(t, dir, "sub/.env")), "the secret in a folder after DELETE")

	expectEqual(t, http.StatusOK, webDAVDo(t, h, http.MethodGet, "/plain.txt", "", nil).Code, "GET /plain.txt")
	expectEqual(t, http.StatusCreated, webDAVDo(t, h, http.MethodPut, "/notes.txt", "no key now", nil).Code, "PUT /notes.txt")
	expectEqual(t, "no key now", webDAVDo(t, h, http.MethodGet, "/notes.txt", "", nil).Body.String(), "GET /notes.txt")
}

// TestHideSecrets_WebDAVDestination moves and copies secrets over a file, which
// has to be there still when that's refused.
func TestHideSecrets_WebDAVDestination(t *testing.T) {
	for _, prefix := range []string{"", "/webdav"} {
		dir, conf := secretTree(t)
		h := serveSecretDAV(t, prefix, dir, conf)
		for _, source := range []string{"/server.key", "/.ssh", "/sub"} {
			for _, method := range []string{"MOVE", "COPY"} {
				rec := webDAVDo(t, h, method, prefix+source, "", map[string]string{"Destination": prefix + "/plain.txt", "Overwrite": "T"})
				expectEqual(t, http.StatusForbidden, rec.Code, method+" "+prefix+source)
				expectEqual(t, "plain body", string(readInRoot(t, dir, "plain.txt")), "the destination after "+method+" "+prefix+source)
			}
		}
	}
}

// TestHideSecrets_WebDAVServed asks the running server for secrets over WebDAV.
func TestHideSecrets_WebDAVServed(t *testing.T) {
	_, conf := secretTree(t)
	conf.WebDAV = WebDAV{Enabled: true}
	baseURL, closer := serveAsync(t, conf)
	defer closer()
	for _, target := range []string{"/webdav/server.key", "/webdav/own-private", "/webdav/notes.txt", "/webdav/sub/.env"} {
		if status, body := rawGet(t, baseURL, target); status == http.StatusOK || strings.Contains(body, secretBody) {
			t.Errorf("GET %s = %d %q", target, status, body)
		}
	}
	status, body := rawGet(t, baseURL, "/webdav/plain.txt")
	expectEqual(t, http.StatusOK, status, "GET /webdav/plain.txt")
	expectEqual(t, "plain body", body, "GET /webdav/plain.txt")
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
