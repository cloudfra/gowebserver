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
	"bytes"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/cloudfra/certtool/pkg/certtool"
	gomainTesting "github.com/cloudfra/gomain/testing"
	"github.com/google/go-cmp/cmp"
)

func TestBuildCertificateHostnames(t *testing.T) {
	localHostname, err := os.Hostname()
	if err != nil {
		t.Fatalf("cannot get hostname, %s", err)
	}

	tests := []struct {
		name        string
		hosts       string
		mustHave    []string
		mustNotHave []string
	}{
		{
			name:     "empty hosts includes machine hostname and local IPs",
			hosts:    "",
			mustHave: []string{localHostname},
		},
		{
			name:     "explicit hosts are included",
			hosts:    "myserver,10.0.0.1",
			mustHave: []string{"myserver", "10.0.0.1", localHostname},
		},
		{
			name:        "loopback excluded from auto-detection",
			hosts:       "",
			mustNotHave: []string{"::1"},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			conf := &Config{
				HTTPS: HTTPS{
					Certificate: Certificate{
						CertificateHosts: tc.hosts,
					},
				},
			}
			got := buildCertificateHostnames(conf)
			gotSet := map[string]bool{}
			for _, h := range got {
				gotSet[h] = true
			}

			for _, want := range tc.mustHave {
				if !gotSet[want] {
					t.Errorf("expected %q in hostnames %v", want, got)
				}
			}
			for _, unwanted := range tc.mustNotHave {
				if gotSet[unwanted] {
					t.Errorf("did not expect %q in hostnames %v", unwanted, got)
				}
			}

			// No duplicates
			seen := map[string]bool{}
			for _, h := range got {
				if seen[h] {
					t.Errorf("duplicate hostname %q in %v", h, got)
				}
				seen[h] = true
			}
		})
	}

	// Verify the result is usable for cert generation: all non-loopback local IPs
	// should appear so the cert is valid for any local-network address.
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		t.Skip("cannot get interface addresses:", err)
	}
	conf := &Config{HTTPS: HTTPS{Certificate: Certificate{}}}
	got := buildCertificateHostnames(conf)
	gotSet := map[string]bool{}
	for _, h := range got {
		gotSet[h] = true
	}
	for _, addr := range addrs {
		var ip net.IP
		switch v := addr.(type) {
		case *net.IPNet:
			ip = v.IP
		case *net.IPAddr:
			ip = v.IP
		}
		if ip == nil || ip.IsLoopback() {
			continue
		}
		if !gotSet[ip.String()] {
			t.Errorf("local IP %s missing from cert hostnames %v", ip, got)
		}
	}
}

func TestConfigLogger(t *testing.T) {
	for _, verbose := range []bool{false, true} {
		closer := configLogger(verbose)
		if err := closer(); err != nil && !isBenignSyncError(err) {
			t.Fatalf("closer() failed: %s", err)
		}
	}
}

func TestRunApplication(t *testing.T) {
	httpPortFlag = new(int)
	httpsPortFlag = new(int)
	closer := gomainTesting.Main(runApplication)

	ch := make(chan error)
	go func() {
		time.Sleep(time.Second)
		ch <- closer()
	}()
	err := <-ch
	if err != nil {
		if !strings.Contains(err.Error(), "closed network connection") {
			t.Error(err)
		}
	}
}

func TestCreateCertificate(t *testing.T) {
	dir := mustTempDir(t)
	cfg := &Config{
		Verbose:           false,
		Serve:             []Serve{},
		ConfigurationFile: "",
		HTTP:              HTTP{},
		HTTPS: HTTPS{
			Port: 0,
			Certificate: Certificate{
				RootPrivateKeyFilePath:   filepath.Join(dir, "root-private.key"),
				RootCertificateFilePath:  filepath.Join(dir, "root-public.cert"),
				PrivateKeyFilePath:       filepath.Join(dir, "private.key"),
				CertificateFilePath:      filepath.Join(dir, "public.cert"),
				CertificateHosts:         "localhost",
				CertificateValidDuration: time.Hour,
				ForceOverwrite:           true,
			},
		},
		Monitoring: Monitoring{
			Metrics: Metrics{},
		},
		Upload: Serve{},
	}
	if err := createCertificate(cfg); err != nil {
		t.Error(err)
	}

	rootPub, _, err := certtool.ReadKeyPair(mustFile(t, filepath.Join(dir, "root-public.cert")), mustFile(t, filepath.Join(dir, "root-private.key")))
	if err != nil {
		t.Error(err)
	}

	pub, _, err := certtool.ReadKeyPair(mustFile(t, filepath.Join(dir, "public.cert")), mustFile(t, filepath.Join(dir, "private.key")))
	if err != nil {
		t.Error(err)
	}
	if err := pub.CheckSignatureFrom(rootPub); err != nil {
		t.Error(err)
	}
}

// rootCertificateConfig asks for a certificate signed by the root in dir.
func rootCertificateConfig(dir string) *Config {
	return &Config{HTTPS: HTTPS{Certificate: Certificate{
		RootPrivateKeyFilePath:   filepath.Join(dir, "root-private.key"),
		RootCertificateFilePath:  filepath.Join(dir, "root-public.cert"),
		PrivateKeyFilePath:       filepath.Join(dir, "private.key"),
		CertificateFilePath:      filepath.Join(dir, "public.cert"),
		CertificateHosts:         "localhost",
		CertificateValidDuration: time.Hour,
	}}}
}

func TestCreateCertificate_SignsWithAnExistingRoot(t *testing.T) {
	dir := mustTempDir(t)
	cfg := rootCertificateConfig(dir)
	root, err := certtool.GenerateAndWriteKeyPair(&certtool.Args{CommonName: "existing root", CA: true, Validity: time.Hour},
		cfg.HTTPS.Certificate.RootCertificateFilePath, cfg.HTTPS.Certificate.RootPrivateKeyFilePath)
	if err != nil {
		t.Fatal(err)
	}

	if err := createCertificate(cfg); err != nil {
		t.Fatal(err)
	}

	if diff := cmp.Diff(string(root.PublicCertificate), string(readInRoot(t, dir, "root-public.cert"))); diff != "" {
		t.Errorf("the root certificate was replaced (-want +got):\n%s", diff)
	}
	if !bytes.Equal(root.PrivateKey, readInRoot(t, dir, "root-private.key")) {
		t.Error("the root key was replaced")
	}
	rootCert, _, err := certtool.ReadKeyPair(root.PublicCertificate, root.PrivateKey)
	if err != nil {
		t.Fatal(err)
	}
	cert, _, err := certtool.ReadKeyPair(readInRoot(t, dir, "public.cert"), readInRoot(t, dir, "private.key"))
	if err != nil {
		t.Fatal(err)
	}
	if err := cert.CheckSignatureFrom(rootCert); err != nil {
		t.Error(err)
	}
}

func TestCreateCertificate_KeepsHalfARoot(t *testing.T) {
	for _, name := range []string{"root-public.cert", "root-private.key"} {
		t.Run(name, func(t *testing.T) {
			dir := mustTempDir(t)
			writeInRoot(t, dir, name, []byte("not gowebserver's"), 0o600)
			if err := createCertificate(rootCertificateConfig(dir)); err == nil {
				t.Error("got no error for a root with one of its two files")
			}
			if got := string(readInRoot(t, dir, name)); got != "not gowebserver's" {
				t.Errorf("%s was replaced", name)
			}
			if exists(filepath.Join(dir, "public.cert")) {
				t.Error("a certificate was made without the root")
			}
		})
	}
}

func ExampleWebServer_Serve() {
	conf := &Config{
		Verbose: false,
		HTTP: HTTP{
			Port: 0,
		},
		HTTPS: HTTPS{
			Port: 0,
		},
	}

	syncFunc := configLogger(conf.Verbose)

	httpServer, err := New(conf)
	if err != nil {
		panic(err)
	}

	termCh := make(chan error)
	go func() {
		time.Sleep(time.Second)
		termCh <- nil
	}()

	closer := gomainTesting.Main(httpServer.Serve)
	closeErr := closer()

	if err := syncFunc(); err != nil && !isBenignSyncError(err) {
		slog.Error("failed to sync logger in ExampleWebServer_Serve", "error", err)
	}

	if closeErr != nil {
		slog.Error("failed to close web server in ExampleWebServer_Serve", "error", closeErr)
		os.Exit(1)
	}
	// Output:
}

func TestWebServerFull(t *testing.T) {
	cwd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	backback := filepath.Dir(filepath.Dir(cwd))
	conf := &Config{
		Verbose: true,
		Serve: []Serve{
			{Source: cwd, Endpoint: "/cwd"},
			{Source: backback, Endpoint: "/root"},
		},
		HTTP:  HTTP{Port: 8082},
		HTTPS: HTTPS{Port: 0},
		Monitoring: Monitoring{
			Metrics: Metrics{
				Enabled: true,
				Path:    "/metrics",
			},
			Trace: Trace{
				Enabled: true,
				URI:     "http://jaeger:4318/v1/traces",
			},
		},
		Upload: Serve{
			Source:   "/tmp/upload",
			Endpoint: "/upload",
		},
		Debug: Debug{Endpoint: "/debug", Shutdown: true},
	}

	syncFunc := configLogger(conf.Verbose)
	defer func() {
		if err := syncFunc(); err != nil && !isBenignSyncError(err) {
			t.Fatalf("syncFunc() failed: %s", err)
		}
	}()

	httpServer, err := New(conf)
	if err != nil {
		t.Fatal(err)
	}

	closer := gomainTesting.Main(httpServer.Serve)
	time.Sleep(time.Second)
	if err := closer(); err != nil {
		t.Fatalf("closer() failed: %s", err)
	}
	// Output:
}
