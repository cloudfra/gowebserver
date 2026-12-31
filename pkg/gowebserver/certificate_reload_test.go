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
	"crypto/tls"
	"crypto/x509"
	"path/filepath"
	"testing"
	"time"

	"github.com/cloudfra/certtool/pkg/certtool"
	gomainTesting "github.com/cloudfra/gomain/testing"
)

// mustKeyPair generates a key pair for localhost, signed by parent (itself
// when nil).
func mustKeyPair(t *testing.T, commonName string, ca bool, parent *certtool.KeyPair) *certtool.KeyPair {
	t.Helper()
	kp, err := certtool.GenerateKeyPair(&certtool.Args{
		CommonName:    commonName,
		KeyType:       &certtool.KeyType{Algorithm: "ECDSA", KeyLength: 256},
		Validity:      time.Hour,
		CA:            ca,
		Hostnames:     []string{"localhost"},
		ParentKeyPair: parent,
	})
	mustNoError(t, err)
	return kp
}

// certFiles are the certificate and key files of one test.
type certFiles struct {
	cert, key string
}

func newCertFiles(t *testing.T) certFiles {
	t.Helper()
	dir := mustTempDir(t)
	return certFiles{cert: filepath.Join(dir, "server.pem"), key: filepath.Join(dir, "server.key")}
}

func (f certFiles) write(t *testing.T, kp *certtool.KeyPair) {
	t.Helper()
	writeAt(t, f.cert, kp.PublicCertificate, 0o600)
	writeAt(t, f.key, kp.PrivateKey, 0o600)
}

// servedName is the common name of the certificate r answers a handshake
// with.
func servedName(t *testing.T, r *certificateReloader) string {
	t.Helper()
	cert, err := r.getCertificate(nil)
	mustNoError(t, err)
	return cert.Leaf.Subject.CommonName
}

func TestCertificateReloader_PicksUpRenewal(t *testing.T) {
	files := newCertFiles(t)
	files.write(t, mustKeyPair(t, "first", false, nil))
	r := newCertificateReloader(files.cert, files.key, 0)
	expectEqual(t, "first", servedName(t, r), "certificate at startup")

	files.write(t, mustKeyPair(t, "second", false, nil))
	expectEqual(t, "second", servedName(t, r), "certificate after the renewal")
}

func TestCertificateReloader_KeepsTheOldPairWhileTheNewIsBroken(t *testing.T) {
	first := mustKeyPair(t, "first", false, nil)
	second := mustKeyPair(t, "second", false, nil)
	testCases := []struct {
		name      string
		cert, key []byte
	}{
		{name: "only the certificate has arrived", cert: second.PublicCertificate, key: first.PrivateKey},
		{name: "only the key has arrived", cert: first.PublicCertificate, key: second.PrivateKey},
		{name: "half a certificate", cert: second.PublicCertificate[:100], key: second.PrivateKey},
		{name: "empty files"},
	}
	for _, tc := range testCases {
		t.Run(tc.name, func(t *testing.T) {
			files := newCertFiles(t)
			files.write(t, first)
			r := newCertificateReloader(files.cert, files.key, 0)

			writeAt(t, files.cert, tc.cert, 0o600)
			writeAt(t, files.key, tc.key, 0o600)
			expectEqual(t, "first", servedName(t, r), "certificate while the new pair is broken")

			files.write(t, second)
			expectEqual(t, "second", servedName(t, r), "certificate once the new pair is whole")
		})
	}
}

func TestCertificateReloader_KeepsTheOldPairWhenTheFilesAreGone(t *testing.T) {
	files := newCertFiles(t)
	files.write(t, mustKeyPair(t, "first", false, nil))
	r := newCertificateReloader(files.cert, files.key, 0)
	r.certPath = filepath.Join(filepath.Dir(files.cert), "missing.pem")
	expectEqual(t, "first", servedName(t, r), "certificate without its files")
}

func TestCertificateReloader_CertificateArrivesAfterStart(t *testing.T) {
	files := newCertFiles(t)
	r := newCertificateReloader(files.cert, files.key, 0)
	if _, err := r.getCertificate(nil); err == nil {
		t.Error("got a certificate without any files")
	}
	files.write(t, mustKeyPair(t, "late", false, nil))
	expectEqual(t, "late", servedName(t, r), "certificate that arrived late")
}

func TestCertificateReloader_WaitsBetweenReads(t *testing.T) {
	files := newCertFiles(t)
	files.write(t, mustKeyPair(t, "first", false, nil))
	r := newCertificateReloader(files.cert, files.key, time.Hour)
	files.write(t, mustKeyPair(t, "second", false, nil))
	expectEqual(t, "first", servedName(t, r), "certificate within the interval")
}

// servePorts serves cfg and returns the addresses of its HTTP and HTTPS
// ports.
func servePorts(t *testing.T, cfg *Config) (httpAddr, httpsAddr string) {
	t.Helper()
	ws, err := New(cfg)
	mustNoError(t, err)
	wsi := ws.(*webServerImpl)
	closer := gomainTesting.Main(wsi.Serve)
	t.Cleanup(func() { mustNoError(t, closer()) })
	for range 100 {
		if httpPort, httpsPort := wsi.getPorts(); httpsPort != 0 {
			return "localhost" + toAddr(httpPort), "localhost" + toAddr(httpsPort)
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("the server did not start")
	return "", ""
}

// TestServe_CertificateChain serves a certificate from an intermediate CA
// to a client that knows only the root.
func TestServe_CertificateChain(t *testing.T) {
	root := mustKeyPair(t, "root", true, nil)
	intermediate := mustKeyPair(t, "intermediate", true, root)
	leaf := mustKeyPair(t, "leaf", false, intermediate)
	files := newCertFiles(t)
	files.write(t, &certtool.KeyPair{
		PublicCertificate: append(append([]byte{}, leaf.PublicCertificate...), intermediate.PublicCertificate...),
		PrivateKey:        leaf.PrivateKey,
	})
	_, addr := servePorts(t, &Config{HTTPS: HTTPS{Certificate: Certificate{
		CertificateFilePath: files.cert,
		PrivateKeyFilePath:  files.key,
	}}})

	roots := x509.NewCertPool()
	roots.AppendCertsFromPEM(root.PublicCertificate)
	conn, err := (&tls.Dialer{Config: &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}}).DialContext(t.Context(), "tcp", addr)
	mustNoError(t, err)
	closeLogged(t, conn)

	if conn, err := (&tls.Dialer{Config: &tls.Config{
		InsecureSkipVerify: true,             // #nosec G402 -- only the protocol version is under test
		MaxVersion:         tls.VersionTLS11, // #nosec G402 -- the server has to refuse it
	}}).DialContext(t.Context(), "tcp", addr); err == nil {
		t.Error("the server accepted TLS 1.1")
		closeLogged(t, conn)
	}
}
