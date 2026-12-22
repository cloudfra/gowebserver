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
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"github.com/cloudfra/certtool/pkg/certtool"
)

// clientAuthServer is a server whose certificate and whose clients' are
// issued by ca.
type clientAuthServer struct {
	ca                *certtool.KeyPair
	httpURL, httpsURL string
}

func serveClientAuth(t *testing.T, scope string) *clientAuthServer {
	t.Helper()
	ca := mustKeyPair(t, "test CA", true, nil)
	files := newCertFiles(t)
	files.write(t, mustKeyPair(t, "server", false, ca))
	caPath := filepath.Join(mustTempDir(t), "ca.pem")
	writeAt(t, caPath, ca.PublicCertificate, 0o600)

	httpAddr, httpsAddr := servePorts(t, &Config{
		Serve: []Serve{{Source: t.TempDir(), Endpoint: "/"}},
		HTTPS: HTTPS{
			Certificate: Certificate{CertificateFilePath: files.cert, PrivateKeyFilePath: files.key},
			ClientAuth:  ClientAuth{CAPath: caPath, Scope: scope},
		},
		Monitoring: Monitoring{Metrics: Metrics{Enabled: true, Path: "/metrics"}},
		Debug:      Debug{Endpoint: "/debug"},
	})
	return &clientAuthServer{ca: ca, httpURL: "http://" + httpAddr, httpsURL: "https://" + httpsAddr}
}

// client trusts the server, and presents certificate when it isn't nil.
func (s *clientAuthServer) client(t *testing.T, certificate *certtool.KeyPair) *http.Client {
	t.Helper()
	conf := &tls.Config{RootCAs: x509.NewCertPool(), MinVersion: tls.VersionTLS12}
	conf.RootCAs.AppendCertsFromPEM(s.ca.PublicCertificate)
	if certificate != nil {
		cert, err := tls.X509KeyPair(certificate.PublicCertificate, certificate.PrivateKey)
		mustNoError(t, err)
		// Presented whatever CAs the server names: one from another CA has
		// to be refused by the server, not held back by the client.
		conf.GetClientCertificate = func(*tls.CertificateRequestInfo) (*tls.Certificate, error) { return &cert, nil }
	}
	transport := &http.Transport{TLSClientConfig: conf, ForceAttemptHTTP2: true}
	t.Cleanup(transport.CloseIdleConnections)
	return &http.Client{Transport: transport}
}

// status is the status url answers c with, or 0 when the connection was
// refused.
func status(t *testing.T, c *http.Client, url string) int {
	t.Helper()
	resp, err := getURL(t.Context(), c, url)
	if err != nil {
		return 0
	}
	defer closeLogged(t, resp.Body)
	return resp.StatusCode
}

func TestClientAuth(t *testing.T) {
	const refused = 0
	testCases := []struct {
		scope string
		path  string
		// The status with no certificate, with one from another CA, with one
		// from the server's CA, and over plain HTTP.
		none, other, issued, plain int
	}{
		{scope: clientAuthMonitoring, path: "/", none: 200, other: refused, issued: 200, plain: 200},
		{scope: clientAuthMonitoring, path: "/metrics", none: 403, other: refused, issued: 200, plain: 403},
		{scope: clientAuthMonitoring, path: "/x/..//metrics", none: 403, other: refused, issued: 200, plain: 403},
		{scope: clientAuthMonitoring, path: "/debug/pprof/cmdline", none: 403, other: refused, issued: 200, plain: 403},
		{scope: clientAuthAll, path: "/", none: refused, other: refused, issued: 200, plain: 403},
		{scope: clientAuthAll, path: "/metrics", none: refused, other: refused, issued: 200, plain: 403},
		{scope: "", path: "/", none: refused, other: refused, issued: 200, plain: 403},
	}
	servers := map[string]*clientAuthServer{}
	for _, scope := range []string{"", clientAuthMonitoring, clientAuthAll} {
		servers[scope] = serveClientAuth(t, scope)
	}
	for _, tc := range testCases {
		t.Run(tc.scope+" "+tc.path, func(t *testing.T) {
			s := servers[tc.scope]
			expectEqual(t, tc.none, status(t, s.client(t, nil), s.httpsURL+tc.path), "without a certificate")
			otherCA := mustKeyPair(t, "other CA", true, nil)
			expectEqual(t, tc.other, status(t, s.client(t, mustKeyPair(t, "stranger", false, otherCA)), s.httpsURL+tc.path), "certificate from another CA")
			expectEqual(t, tc.issued, status(t, s.client(t, mustKeyPair(t, "scraper", false, s.ca)), s.httpsURL+tc.path), "certificate from the CA")
			expectEqual(t, tc.plain, status(t, s.client(t, nil), s.httpURL+tc.path), "plain HTTP")
		})
	}
}

// TestClientAuth_UnusableConfig checks that a client CA that can't be used
// stops the server, rather than leaving it open.
func TestClientAuth_UnusableConfig(t *testing.T) {
	ca := filepath.Join(mustTempDir(t), "ca.pem")
	writeAt(t, ca, mustKeyPair(t, "test CA", true, nil).PublicCertificate, 0o600)
	empty := filepath.Join(filepath.Dir(ca), "empty.pem")
	writeAt(t, empty, nil, 0o600)
	certificate := Certificate{CertificateFilePath: "server.pem", PrivateKeyFilePath: "server.key"}
	testCases := []struct {
		name  string
		https HTTPS
		want  string
	}{
		{name: "missing CA", https: HTTPS{Certificate: certificate, ClientAuth: ClientAuth{CAPath: ca + ".missing"}}, want: "https.clientAuth.caPath"},
		{name: "no certificate in the CA file", https: HTTPS{Certificate: certificate, ClientAuth: ClientAuth{CAPath: empty}}, want: "https.clientAuth.caPath"},
		{name: "unknown scope", https: HTTPS{Certificate: certificate, ClientAuth: ClientAuth{CAPath: ca, Scope: "metric"}}, want: "https.clientAuth.scope"},
		{name: "scope without a CA", https: HTTPS{Certificate: certificate, ClientAuth: ClientAuth{Scope: clientAuthAll}}, want: "https.clientAuth.caPath"},
		{name: "no HTTPS", https: HTTPS{ClientAuth: ClientAuth{CAPath: ca}}, want: "https.certificate.path"},
	}
	for _, tc := range testCases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := New(&Config{HTTPS: tc.https}); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Errorf("got error %v, want one naming %s", err, tc.want)
			}
		})
	}
}
