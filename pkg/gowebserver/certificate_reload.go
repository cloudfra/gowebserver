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
	"bytes"
	"crypto/tls"
	"fmt"
	"log/slog"
	"os"
	"sync"
	"time"
)

// certificateReloadInterval is how old the served certificate's last look at
// its files may be before a new connection looks again.
const certificateReloadInterval = 10 * time.Second

// certificateReloader serves the certificate in a pair of files, and the one
// that replaces it there, so that renewing a certificate needs no restart.
type certificateReloader struct {
	certPath string
	keyPath  string
	interval time.Duration

	mu      sync.Mutex
	checked time.Time
	// certPEM and keyPEM are what the files last held, good or not: a broken
	// pair is reported once, not on every look.
	certPEM []byte
	keyPEM  []byte
	served  *tls.Certificate
	err     error
}

// newCertificateReloader loads the certificate at certPath and its key at
// keyPath. A pair that can't be loaded is logged, and picked up once it can.
func newCertificateReloader(certPath, keyPath string, interval time.Duration) *certificateReloader {
	r := &certificateReloader{certPath: certPath, keyPath: keyPath, interval: interval}
	r.reload()
	return r
}

// getCertificate is a [tls.Config]'s GetCertificate.
func (r *certificateReloader) getCertificate(*tls.ClientHelloInfo) (*tls.Certificate, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if time.Since(r.checked) >= r.interval {
		r.reload()
	}
	if r.served == nil {
		return nil, fmt.Errorf("cannot load the HTTPS certificate, %w", r.err)
	}
	return r.served, nil
}

// reload takes on what the files hold when that is a new and usable pair.
// The contents are compared, not the times: a file moved into place keeps
// its own, which can be older than the file it replaced.
func (r *certificateReloader) reload() {
	r.checked = time.Now()
	certPEM, keyPEM, err := r.read()
	if err != nil {
		r.fail(err)
		return
	}
	if r.certPEM != nil && bytes.Equal(certPEM, r.certPEM) && bytes.Equal(keyPEM, r.keyPEM) {
		return
	}
	r.certPEM, r.keyPEM = certPEM, keyPEM
	cert, err := tls.X509KeyPair(certPEM, keyPEM)
	if err != nil {
		r.fail(err)
		return
	}
	r.served, r.err = &cert, nil
	slog.Info("serving certificate", "path", r.certPath, "subject", cert.Leaf.Subject, "expires", cert.Leaf.NotAfter)
}

func (r *certificateReloader) read() (certPEM, keyPEM []byte, err error) {
	if certPEM, err = os.ReadFile(r.certPath); err != nil { // #nosec G304 -- the configured certificate
		return nil, nil, err
	}
	if keyPEM, err = os.ReadFile(r.keyPath); err != nil { // #nosec G304 -- the configured key
		return nil, nil, err
	}
	return certPEM, keyPEM, nil
}

func (r *certificateReloader) fail(err error) {
	if r.err == nil || r.err.Error() != err.Error() {
		slog.Error("cannot load the HTTPS certificate", "path", r.certPath, "keyPath", r.keyPath, "error", err, "servingPrevious", r.served != nil)
	}
	r.err = err
}
