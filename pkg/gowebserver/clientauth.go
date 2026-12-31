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
	"errors"
	"fmt"
	"net/http"
	"os"
)

// The values of [ClientAuth]'s Scope.
const (
	clientAuthAll        = "all"
	clientAuthMonitoring = "monitoring"
)

// clientAuthority is who a client certificate has to come from, and what
// needs one. A nil one asks for none.
type clientAuthority struct {
	pool  *x509.CertPool
	scope string
}

// newClientAuthority is c's authority, nil when c is off, or an error when it
// can't be enforced: the server must not start open instead.
func newClientAuthority(c HTTPS) (*clientAuthority, error) {
	if c.ClientAuth == (ClientAuth{}) {
		return nil, nil
	}
	if c.ClientAuth.CAPath == "" {
		return nil, errors.New("https.clientAuth.caPath is missing: https.clientAuth.scope needs it")
	}
	if c.Certificate.CertificateFilePath == "" {
		return nil, errors.New("https.certificate.path is missing: https.clientAuth needs HTTPS")
	}
	a := &clientAuthority{pool: x509.NewCertPool(), scope: c.ClientAuth.Scope}
	switch a.scope {
	case "":
		a.scope = clientAuthAll
	case clientAuthAll, clientAuthMonitoring:
	default:
		return nil, fmt.Errorf("https.clientAuth.scope is %q, but has to be %q or %q", a.scope, clientAuthAll, clientAuthMonitoring)
	}
	pem, err := os.ReadFile(c.ClientAuth.CAPath)
	if err != nil {
		return nil, fmt.Errorf("https.clientAuth.caPath: %w", err)
	}
	if !a.pool.AppendCertsFromPEM(pem) {
		return nil, fmt.Errorf("https.clientAuth.caPath: %s has no PEM certificate", c.ClientAuth.CAPath)
	}
	return a, nil
}

// configure makes conf ask clients for their certificate.
func (a *clientAuthority) configure(conf *tls.Config) {
	if a == nil {
		return
	}
	conf.ClientCAs = a.pool
	conf.ClientAuth = tls.VerifyClientCertIfGiven
	if a.scope == clientAuthAll {
		conf.ClientAuth = tls.RequireAndVerifyClientCert
	}
}

// guardAll is the handler of the whole server, next, behind the client
// certificate when everything needs one. The TLS handshake has asked for it
// already; this is what keeps the plain HTTP port from being the way around.
func (a *clientAuthority) guardAll(next http.Handler) http.Handler {
	if a == nil || a.scope != clientAuthAll {
		return next
	}
	return requireClientCertificate(next)
}

// guardMonitoring is a metrics or debug handler, next, behind the client
// certificate. It wraps the handler itself, so no spelling of a path gets
// around it.
func (a *clientAuthority) guardMonitoring(next http.Handler) http.Handler {
	if a == nil {
		return next
	}
	return requireClientCertificate(next)
}

// requireClientCertificate answers 403 to a request that didn't come with a
// verified client certificate.
func requireClientCertificate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.TLS == nil || len(r.TLS.VerifiedChains) == 0 {
			http.Error(w, "client certificate required", http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, r)
	})
}
