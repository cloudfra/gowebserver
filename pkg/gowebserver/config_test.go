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
	_ "embed"
	"errors"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	gowsTesting "github.com/cloudfra/gowebserver/internal/gowebserver/testing"
	"github.com/google/go-cmp/cmp"
)

var (
	//go:embed testdata/empty.yaml
	emptyConfigYaml string
	//go:embed testdata/populated.yaml
	populatedConfigYaml string
	//go:embed testdata/nodefaults.yaml
	noDefaultsConfigFile string
)

func TestEmptyConfig(t *testing.T) {
	conf := &Config{}

	if diff := cmp.Diff(emptyConfigYaml, conf.String(), gowsTesting.IgnoreCarriageReturns()); diff != "" {
		t.Errorf("config.String() mismatch (-want +got):\n%s", diff)
	}
}

func TestPopulatedConfig(t *testing.T) {
	conf := &Config{
		Verbose: true,
		QRCode:  true,
		Serve: []Serve{{
			Source:   "/home/folder",
			Endpoint: "/serving",
		}},
		HTTP: HTTP{
			Port: 1000,
		},
		HTTPS: HTTPS{
			Port: 2000,
			Certificate: Certificate{
				RootPrivateKeyFilePath:   "root-private-key.pem",
				RootCertificateFilePath:  "root-public-certificate.pem",
				PrivateKeyFilePath:       "private-key.pem",
				CertificateFilePath:      "public-certificate.pem",
				CertificateHosts:         "gowebserver.com",
				CertificateValidDuration: time.Hour * 24,
				ForceOverwrite:           true,
			},
			ClientAuth: ClientAuth{CAPath: "clients-ca.pem", Scope: "monitoring"},
		},
		Monitoring: Monitoring{
			Metrics: Metrics{
				Enabled: true,
				Path:    "/prometheus",
			},
			Trace: Trace{
				Enabled: true,
				URI:     "remotehost",
			},
		},
		Upload: Serve{
			Source:   "/home/upload",
			Endpoint: "/postage",
		},
		FFmpeg: FFmpeg{
			AcceptLicense:   true,
			Path:            "/usr/bin/ffmpeg",
			InstallOnDemand: true,
			SourceURL:       "https://example.com/ffmpeg.tar.xz",
		},
		Thumbnails: Thumbnails{
			CachePath: "/var/cache/gowebserver/thumbnails.db",
		},
		Debug: Debug{Endpoint: "/debugging", Shutdown: true, Diagnostics: "/var/log/gowebserver-diagnostics.log"},
		Write: Write{
			Enabled:        true,
			AllowedOrigins: []string{"https://files.example.com"},
			Delete:         WriteDelete{Enabled: true},
			Rename: WriteRename{
				Enabled: true,
				Zone:    "Europe/Paris",
				Rules: []RenameRule{
					{File: RenameFiles{"images"}, Pattern: "YYYY-MM-DD $original"},
					{File: RenameFiles{".xlsx", ".docx"}, Pattern: "$original"},
				},
			},
			Mkdir: WriteMkdir{Enabled: true},
		},
		WebDAV: WebDAV{
			Enabled:  true,
			Path:     "/webdav",
			ReadOnly: true,
		},
		Security: Security{HideSecrets: true},
	}

	if diff := cmp.Diff(populatedConfigYaml, conf.String(), gowsTesting.IgnoreCarriageReturns()); diff != "" {
		t.Errorf("config.String() mismatch (-want +got):\n%s", diff)
		t.Log(populatedConfigYaml)
		t.Log(conf.String())
	}
}

func TestNoDefaultConfig(t *testing.T) {
	dir := t.TempDir()
	filename := filepath.Join(dir, "config.yaml")
	gowsTesting.MustFile(t, filename, []byte(noDefaultsConfigFile))

	got := &Config{}

	if err := loadWithConfigFile(filename, got); err != nil {
		t.Fatal(err)
	}

	want := &Config{
		Verbose: true,
		Serve: []Serve{
			{
				Source:   "/home/example",
				Endpoint: "/serving",
			},
		},
		ConfigurationFile: "",
		Debug:             Debug{Endpoint: "/zdebug", Shutdown: true, Diagnostics: "diag.log"},
		HTTP: HTTP{
			Port: 1,
		},
		HTTPS: HTTPS{
			Port: 2,
			Certificate: Certificate{
				RootPrivateKeyFilePath:   "root-private.pem",
				RootCertificateFilePath:  "root-public.pem",
				PrivateKeyFilePath:       "private.pem",
				CertificateFilePath:      "public.pem",
				CertificateHosts:         "hosts",
				CertificateValidDuration: time.Minute,
				ForceOverwrite:           false,
			},
		},
		Monitoring: Monitoring{
			Metrics: Metrics{
				Enabled: false,
				Path:    "/metrics",
			},
			Trace: Trace{
				Enabled: true,
				URI:     "somewhere",
			},
		},
		Upload: Serve{
			Source:   "dropsite",
			Endpoint: "/upload.jspx",
		},
	}

	if diff := cmp.Diff(want, got, gowsTesting.IgnoreCarriageReturns()); diff != "" {
		t.Errorf("config mismatch (-want +got):\n%s", diff)
	}
}

func TestPopulatedYamlConfig(t *testing.T) {
	dir := t.TempDir()
	filename := filepath.Join(dir, "config.yaml")
	gowsTesting.MustFile(t, filename, []byte(populatedConfigYaml))

	got := &Config{}

	if err := loadWithConfigFile(filename, got); err != nil {
		t.Fatal(err)
	}

	want := &Config{
		Verbose: true,
		QRCode:  true,
		Serve: []Serve{
			{
				Source:   "/home/folder",
				Endpoint: "/serving",
			},
		},
		ConfigurationFile: "",
		HTTP: HTTP{
			Port: 1000,
		},
		HTTPS: HTTPS{
			Port: 2000,
			Certificate: Certificate{
				RootPrivateKeyFilePath:   "root-private-key.pem",
				RootCertificateFilePath:  "root-public-certificate.pem",
				PrivateKeyFilePath:       "private-key.pem",
				CertificateFilePath:      "public-certificate.pem",
				CertificateHosts:         "gowebserver.com",
				CertificateValidDuration: time.Hour * 24,
				ForceOverwrite:           false,
			},
			ClientAuth: ClientAuth{CAPath: "clients-ca.pem", Scope: "monitoring"},
		},
		Monitoring: Monitoring{
			Metrics: Metrics{
				Enabled: true,
				Path:    "/prometheus",
			},
			Trace: Trace{
				Enabled: true,
				URI:     "remotehost",
			},
		},

		Upload: Serve{
			Source:   "/home/upload",
			Endpoint: "/postage",
		},
		FFmpeg: FFmpeg{
			AcceptLicense:   true,
			Path:            "/usr/bin/ffmpeg",
			InstallOnDemand: true,
			SourceURL:       "https://example.com/ffmpeg.tar.xz",
		},
		Thumbnails: Thumbnails{
			CachePath: "/var/cache/gowebserver/thumbnails.db",
		},
		Debug: Debug{Endpoint: "/debugging", Shutdown: true, Diagnostics: "/var/log/gowebserver-diagnostics.log"},
		Write: Write{
			Enabled:        true,
			AllowedOrigins: []string{"https://files.example.com"},
			Delete:         WriteDelete{Enabled: true},
			Rename: WriteRename{
				Enabled: true,
				Zone:    "Europe/Paris",
				Rules: []RenameRule{
					{File: RenameFiles{"images"}, Pattern: "YYYY-MM-DD $original"},
					{File: RenameFiles{".xlsx", ".docx"}, Pattern: "$original"},
				},
			},
			Mkdir: WriteMkdir{Enabled: true},
		},
		WebDAV: WebDAV{
			Enabled:  true,
			Path:     "/webdav",
			ReadOnly: true,
		},
		Security: Security{HideSecrets: true},
	}

	if diff := cmp.Diff(want, got, gowsTesting.IgnoreCarriageReturns()); diff != "" {
		t.Errorf("config mismatch (-want +got):\n%s", diff)
	}
}

func TestDefaultConfiguration(t *testing.T) {
	got, err := loadFromFlags()
	if err != nil {
		t.Fatal(err)
	}
	if got == nil {
		t.Fatal("got is nil")
	}

	want := &Config{
		Verbose: false,
		Serve: []Serve{
			{
				Source:   "",
				Endpoint: "/",
			},
		},
		ConfigurationFile: "",
		HTTP: HTTP{
			Port: *httpPortFlag,
		},
		HTTPS: HTTPS{
			Port: *httpsPortFlag,
			Certificate: Certificate{
				RootPrivateKeyFilePath:   "",
				RootCertificateFilePath:  "",
				PrivateKeyFilePath:       "web.key",
				CertificateFilePath:      "web.cert",
				CertificateHosts:         "",
				CertificateValidDuration: 43800 * time.Hour,
				ForceOverwrite:           false,
			},
		},
		Monitoring: Monitoring{
			Metrics: Metrics{
				Enabled: true,
				Path:    "/metrics",
			},
			Trace: Trace{
				Enabled: false,
				URI:     "",
			},
		},
		Upload: Serve{
			Source:   "uploaded-files",
			Endpoint: "/upload.asp",
		},
		Thumbnails: Thumbnails{
			Enabled: true,
		},
		Write:  Write{Delete: WriteDelete{Undo: 15 * time.Second}},
		WebDAV: WebDAV{Path: webDAVDefaultPath},
	}

	if diff := cmp.Diff(want, got, gowsTesting.IgnoreCarriageReturns()); diff != "" {
		t.Errorf("config mismatch (-want +got):\n%s", diff)
	}
}

// A configuration file with a setting where it used to be is an error that
// says where it is now, rather than a server started without it.
func TestMovedSettings(t *testing.T) {
	for name, tc := range map[string]struct {
		yaml string
		want []string
	}{
		"debug: true": {
			yaml: "debug: true\n",
			want: []string{`"debug: true" is now "debug:" with "shutdown: true" under it`},
		},
		"monitoring.debugEndpoint": {
			yaml: "monitoring:\n  debugEndpoint: /debug\n  metrics:\n    enabled: true\n",
			want: []string{`"monitoring: debugEndpoint:" is now "debug:" with "endpoint: /debug" under it`},
		},
		"both": {
			yaml: "debug: false\nmonitoring:\n  debugEndpoint: /x\n",
			want: []string{`"debug: false"`, `"endpoint: /x"`},
		},
	} {
		t.Run(name, func(t *testing.T) {
			filename := filepath.Join(t.TempDir(), "config.yaml")
			gowsTesting.MustFile(t, filename, []byte(tc.yaml))
			err := loadWithConfigFile(filename, &Config{})
			if !errors.Is(err, errSettingMoved) {
				t.Fatalf("loading %q: %v, want errSettingMoved", tc.yaml, err)
			}
			for _, w := range tc.want {
				if !strings.Contains(err.Error(), w) {
					t.Errorf("error %q: missing %q", err, w)
				}
			}
		})
	}

	// The new block, and a file without either, load.
	for _, ok := range []string{"debug:\n  endpoint: /debug\n  shutdown: true\n", "verbose: true\n", ""} {
		filename := filepath.Join(t.TempDir(), "config.yaml")
		gowsTesting.MustFile(t, filename, []byte(ok))
		if err := loadWithConfigFile(filename, &Config{}); err != nil {
			t.Errorf("loading %q: %v", ok, err)
		}
	}
}

func TestWriteConfigDefaultsOff(t *testing.T) {
	got, err := loadFromFlags()
	if err != nil {
		t.Fatal(err)
	}
	if diff := cmp.Diff(Write{Delete: WriteDelete{Undo: 15 * time.Second}}, got.Write); diff != "" {
		t.Errorf("default Write mismatch (-want +got):\n%s", diff)
	}
	if got.Write.DeleteOn() {
		t.Error("DeleteOn() = true by default")
	}
}

func writeConfigFromYAML(t *testing.T, contents string) *Config {
	t.Helper()
	filename := filepath.Join(t.TempDir(), "config.yaml")
	gowsTesting.MustFile(t, filename, []byte(contents))
	got := &Config{}
	if err := loadWithConfigFile(filename, got); err != nil {
		t.Fatal(err)
	}
	return got
}

func TestWriteConfigYAML(t *testing.T) {
	got := writeConfigFromYAML(t, `
write:
  enabled: true
  allowedOrigins: [https://a.example]
  delete:
    enabled: true
`)
	want := Write{
		Enabled:        true,
		AllowedOrigins: []string{"https://a.example"},
		Delete:         WriteDelete{Enabled: true},
	}
	if diff := cmp.Diff(want, got.Write); diff != "" {
		t.Errorf("Write mismatch (-want +got):\n%s", diff)
	}
	if !got.Write.DeleteOn() {
		t.Error("DeleteOn() = false, want true")
	}
}

func TestWriteDeleteNeedsMaster(t *testing.T) {
	got := writeConfigFromYAML(t, `
write:
  enabled: false
  delete:
    enabled: true
`)
	if got.Write.DeleteOn() {
		t.Error("DeleteOn() = true with write.enabled false")
	}
}

func TestWriteConfigString(t *testing.T) {
	s := (&Config{}).String()
	for _, want := range []string{"write:", "delete:", "allowedOrigins:"} {
		if !strings.Contains(s, want) {
			t.Errorf("String() lacks %q:\n%s", want, s)
		}
	}
}

func TestWriteAllowedOriginsFlag(t *testing.T) {
	old := *writeAllowedOriginsFlag
	t.Cleanup(func() { *writeAllowedOriginsFlag = old })
	*writeAllowedOriginsFlag = "https://a.example,, https://b.example ,"
	got, err := loadFromFlags()
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"https://a.example", "https://b.example"}
	if diff := cmp.Diff(want, got.Write.AllowedOrigins); diff != "" {
		t.Errorf("AllowedOrigins mismatch (-want +got):\n%s", diff)
	}
}

func TestWriteDeleteUndoDefault(t *testing.T) {
	got, err := loadFromFlags()
	if err != nil {
		t.Fatal(err)
	}
	if want := 15 * time.Second; got.Write.Delete.Undo != want {
		t.Errorf("default Undo = %v, want %v", got.Write.Delete.Undo, want)
	}
}

func TestWriteDeleteUndoYAML(t *testing.T) {
	for yamlValue, want := range map[string]time.Duration{"3s": 3 * time.Second, "0s": 0} {
		got := writeConfigFromYAML(t, "write:\n  delete:\n    undo: "+yamlValue+"\n")
		if got.Write.Delete.Undo != want {
			t.Errorf("undo: %s gave %v, want %v", yamlValue, got.Write.Delete.Undo, want)
		}
	}
}

func TestWriteDeleteUndoFlag(t *testing.T) {
	old := *writeDeleteUndoFlag
	t.Cleanup(func() { *writeDeleteUndoFlag = old })
	*writeDeleteUndoFlag = 2 * time.Second
	got, err := loadFromFlags()
	if err != nil {
		t.Fatal(err)
	}
	if want := 2 * time.Second; got.Write.Delete.Undo != want {
		t.Errorf("Undo = %v, want %v", got.Write.Delete.Undo, want)
	}
}

func TestWriteDeleteUndoNegative(t *testing.T) {
	t.Run("flag", func(t *testing.T) {
		old := *writeDeleteUndoFlag
		t.Cleanup(func() { *writeDeleteUndoFlag = old })
		*writeDeleteUndoFlag = -time.Second
		_, err := loadFromFlags()
		if err == nil || !strings.Contains(err.Error(), "write.delete.undo") {
			t.Errorf("negative flag: err = %v, want one naming write.delete.undo", err)
		}
	})
	t.Run("yaml", func(t *testing.T) {
		oldFile := *configFileFlag
		t.Cleanup(func() { *configFileFlag = oldFile })
		filename := filepath.Join(t.TempDir(), "config.yaml")
		gowsTesting.MustFile(t, filename, []byte("write:\n  delete:\n    undo: -1s\n"))
		*configFileFlag = filename
		_, err := Load()
		if err == nil || !strings.Contains(err.Error(), "write.delete.undo") {
			t.Errorf("negative YAML: err = %v, want one naming write.delete.undo", err)
		}
	})
}

func TestAuthConfigDefaultsOff(t *testing.T) {
	got, err := loadFromFlags()
	if err != nil {
		t.Fatal(err)
	}
	if diff := cmp.Diff(Auth{}, got.Auth); diff != "" {
		t.Errorf("default Auth mismatch (-want +got):\n%s", diff)
	}
	if got.Auth.On() {
		t.Error("On() = true by default")
	}
}

func TestAuthConfigYAML(t *testing.T) {
	got := writeConfigFromYAML(t, `
auth:
  username: files
  password: hunter2
  apiKey: share-key
`)
	want := Auth{Username: "files", Password: "hunter2", APIKey: "share-key"}
	if diff := cmp.Diff(want, got.Auth); diff != "" {
		t.Errorf("Auth mismatch (-want +got):\n%s", diff)
	}
	if !got.Auth.BasicOn() || !got.Auth.APIKeyOn() || !got.Auth.On() {
		t.Errorf("BasicOn() = %v, APIKeyOn() = %v, On() = %v, want all true", got.Auth.BasicOn(), got.Auth.APIKeyOn(), got.Auth.On())
	}
}

func TestAuthFlags(t *testing.T) {
	oldUser, oldPass, oldKey := *authUsernameFlag, *authPasswordFlag, *authAPIKeyFlag
	t.Cleanup(func() {
		*authUsernameFlag, *authPasswordFlag, *authAPIKeyFlag = oldUser, oldPass, oldKey
	})
	*authUsernameFlag = "files"
	*authPasswordFlag = "hunter2"
	*authAPIKeyFlag = "share-key"

	got, err := loadFromFlags()
	if err != nil {
		t.Fatal(err)
	}
	want := Auth{Username: "files", Password: "hunter2", APIKey: "share-key"}
	if diff := cmp.Diff(want, got.Auth); diff != "" {
		t.Errorf("Auth mismatch (-want +got):\n%s", diff)
	}
}

// A credential that is only half set reads as Basic Auth being on while it
// is off, so it stops the server instead.
func TestAuthHalfCredential(t *testing.T) {
	t.Run("flag", func(t *testing.T) {
		oldUser := *authUsernameFlag
		t.Cleanup(func() { *authUsernameFlag = oldUser })
		*authUsernameFlag = "files"
		_, err := loadFromFlags()
		if err == nil || !strings.Contains(err.Error(), "auth.password") {
			t.Errorf("username without a password: err = %v, want one naming auth.password", err)
		}
	})
	t.Run("yaml", func(t *testing.T) {
		oldFile := *configFileFlag
		t.Cleanup(func() { *configFileFlag = oldFile })
		filename := filepath.Join(t.TempDir(), "config.yaml")
		gowsTesting.MustFile(t, filename, []byte("auth:\n  password: hunter2\n"))
		*configFileFlag = filename
		_, err := Load()
		if err == nil || !strings.Contains(err.Error(), "auth.username") {
			t.Errorf("password without a username: err = %v, want one naming auth.username", err)
		}
	})
}

// The config is logged with -verbose, so the secrets must not be in how it
// renders; the values they stand for stay as they were loaded.
func TestAuthSecretsOutOfConfigString(t *testing.T) {
	conf := &Config{Auth: Auth{Username: "files", Password: "hunter2", APIKey: "share-key"}}
	s := conf.String()
	for _, secret := range []string{"hunter2", "share-key"} {
		if strings.Contains(s, secret) {
			t.Errorf("String() renders the secret %q:\n%s", secret, s)
		}
	}
	if !strings.Contains(s, "username: files") || !strings.Contains(s, redactedSecret) {
		t.Errorf("String() lacks the username and %s:\n%s", redactedSecret, s)
	}
	if conf.Auth.Password != "hunter2" || conf.Auth.APIKey != "share-key" {
		t.Errorf("String() changed the config: %+v", conf.Auth)
	}
}

func TestWebDAVConfigDefaultsOff(t *testing.T) {
	got, err := loadFromFlags()
	if err != nil {
		t.Fatal(err)
	}
	if diff := cmp.Diff(WebDAV{Path: webDAVDefaultPath}, got.WebDAV); diff != "" {
		t.Errorf("default WebDAV mismatch (-want +got):\n%s", diff)
	}
}

func TestWebDAVConfigYAML(t *testing.T) {
	got := writeConfigFromYAML(t, `
webdav:
  enabled: true
  path: /dav
  readOnly: true
`)
	want := WebDAV{Enabled: true, Path: "/dav", ReadOnly: true}
	if diff := cmp.Diff(want, got.WebDAV); diff != "" {
		t.Errorf("WebDAV mismatch (-want +got):\n%s", diff)
	}
}

func TestWebDAVFlags(t *testing.T) {
	oldEnabled, oldPath, oldReadOnly := *webDAVEnabledFlag, *webDAVPathFlag, *webDAVReadOnlyFlag
	t.Cleanup(func() {
		*webDAVEnabledFlag, *webDAVPathFlag, *webDAVReadOnlyFlag = oldEnabled, oldPath, oldReadOnly
	})
	*webDAVEnabledFlag = true
	*webDAVPathFlag = "/dav"
	*webDAVReadOnlyFlag = true

	got, err := loadFromFlags()
	if err != nil {
		t.Fatal(err)
	}
	want := WebDAV{Enabled: true, Path: "/dav", ReadOnly: true}
	if diff := cmp.Diff(want, got.WebDAV); diff != "" {
		t.Errorf("WebDAV mismatch (-want +got):\n%s", diff)
	}
}

// TestMetricsTurnedOffYAML turns metrics off by their switch alone, which
// leaves the path at its default.
func TestMetricsTurnedOffYAML(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "config.yaml")
	gowsTesting.MustFile(t, filename, []byte("monitoring:\n  metrics:\n    enabled: false\nserve:\n  - source: "+t.TempDir()+"\n    endpoint: /\n"))
	old := *configFileFlag
	t.Cleanup(func() { *configFileFlag = old })
	*configFileFlag = filename
	conf, err := Load()
	mustNoError(t, err)
	conf.HTTP.Port, conf.HTTPS.Port = 0, 0

	baseURL, closer := serveAsync(t, conf)
	defer closer()
	resp, err := getURL(t.Context(), http.DefaultClient, baseURL+"/metrics")
	mustNoError(t, err)
	defer closeLogged(t, resp.Body)
	expectEqual(t, http.StatusNotFound, resp.StatusCode, "metrics status")
}
