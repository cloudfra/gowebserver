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
	"errors"
	"net"
	"strings"
	"testing"
)

// ipList parses each address, failing the test on one that isn't one.
func ipList(t *testing.T, addrs ...string) []net.IP {
	t.Helper()
	ips := make([]net.IP, 0, len(addrs))
	for _, s := range addrs {
		ip := net.ParseIP(s)
		if ip == nil {
			t.Fatalf("cannot parse address %q", s)
		}
		ips = append(ips, ip)
	}
	return ips
}

func TestPreferredLocalHost(t *testing.T) {
	for name, tc := range map[string]struct {
		addrs []net.IP
		want  string
	}{
		"none":                         {addrs: nil, want: ""},
		"private first":                {addrs: ipList(t, "8.8.8.8", "192.168.1.10", "10.0.0.5"), want: "192.168.1.10"},
		"first private wins":           {addrs: ipList(t, "172.20.3.4", "192.168.1.10"), want: "172.20.3.4"},
		"172.16.0.0/12 is private":     {addrs: ipList(t, "172.31.0.1", "8.8.8.8"), want: "172.31.0.1"},
		"172.32.0.0 is not private":    {addrs: ipList(t, "172.32.0.1", "192.168.0.2"), want: "192.168.0.2"},
		"IPv4 before IPv6":             {addrs: ipList(t, "fe80::1", "fd00::5", "192.168.1.10"), want: "192.168.1.10"},
		"public IPv4 before IPv6":      {addrs: ipList(t, "2001:db8::1", "1.2.3.4"), want: "1.2.3.4"},
		"IPv6 when it is all there is": {addrs: ipList(t, "fe80::1", "fd00::5"), want: "fe80::1"},
	} {
		t.Run(name, func(t *testing.T) {
			if got := preferredLocalHost(tc.addrs); got != tc.want {
				t.Errorf("preferredLocalHost(%v) = %q, want %q", tc.addrs, got, tc.want)
			}
		})
	}
}

// The QR code is only as good as the address in it, so the name the operator
// configured comes before anything guessed from the interfaces.
func TestStartupHostPrefersCertificateHosts(t *testing.T) {
	for name, tc := range map[string]struct {
		hosts string
		want  string
	}{
		"first of several":  {hosts: "files.example.com,192.168.1.10", want: "files.example.com"},
		"spaces and blanks": {hosts: " , laptop , other ", want: "laptop"},
		"empty":             {hosts: "", want: ""},
		"only blanks":       {hosts: ",,", want: ""},
	} {
		t.Run(name, func(t *testing.T) {
			host := startupHost(tc.hosts)
			if tc.want != "" {
				if host != tc.want {
					t.Errorf("startupHost(%q) = %q, want %q", tc.hosts, host, tc.want)
				}
				return
			}
			// With nothing configured the address comes from the machine, or
			// the localhost fallback: either way there is something to encode.
			if host == "" {
				t.Errorf("startupHost(%q) = %q, want an address or %q", tc.hosts, host, localhostHost)
			}
			if host != localhostHost && net.ParseIP(host) == nil {
				t.Errorf("startupHost(%q) = %q, want an address or %q", tc.hosts, host, localhostHost)
			}
		})
	}
}

func TestStartupURL(t *testing.T) {
	for name, tc := range map[string]struct {
		host string
		port int
		want string
	}{
		"LAN address":    {host: "192.168.1.10", port: 8080, want: "http://192.168.1.10:8080/"},
		"hostname":       {host: "laptop", port: 80, want: "http://laptop:80/"},
		"IPv6 bracketed": {host: "fd00::5", port: 8443, want: "http://[fd00::5]:8443/"},
		"localhost":      {host: "localhost", port: 8080, want: "http://localhost:8080/"},
	} {
		t.Run(name, func(t *testing.T) {
			if got := startupURL(tc.host, tc.port); got != tc.want {
				t.Errorf("startupURL(%q, %d) = %q, want %q", tc.host, tc.port, got, tc.want)
			}
		})
	}
}

func TestPrintStartupQRCode(t *testing.T) {
	for name, tc := range map[string]struct {
		httpPort int
		hosts    string
		want     string
	}{
		"configured host":  {httpPort: 8080, hosts: "files.example.com,10.0.0.1", want: "http://files.example.com:8080/"},
		"detected address": {httpPort: 9000, hosts: "", want: ":9000/"},
	} {
		t.Run(name, func(t *testing.T) {
			b := &bytes.Buffer{}
			if err := printStartupQRCode(b, tc.httpPort, tc.hosts); err != nil {
				t.Fatal(err)
			}
			out := b.String()
			if !strings.Contains(out, tc.want) {
				t.Errorf("output does not mention %q:\n%s", tc.want, out)
			}
			lines := strings.Split(strings.TrimSpace(out), "\n")
			if last := lines[len(lines)-1]; last != startupURL(startupHost(tc.hosts), tc.httpPort) {
				t.Errorf("last line = %q, want the URL", last)
			}
			if strings.Count(out, "\n") < 10 {
				t.Errorf("output is %d lines, too short to be a QR code:\n%s", strings.Count(out, "\n"), out)
			}
		})
	}
}

// errWriter fails every write, which is what the QR code's error is for.
type errWriter struct{}

// Write always fails.
func (errWriter) Write([]byte) (int, error) {
	return 0, errors.New("cannot write")
}

func TestPrintStartupQRCodeWriteError(t *testing.T) {
	err := printStartupQRCode(errWriter{}, 8080, "files.example.com")
	if err == nil {
		t.Error("want an error from a writer that fails, got nil")
	}
}

func TestQRCodeFlagOffByDefault(t *testing.T) {
	got, err := loadFromFlags()
	if err != nil {
		t.Fatal(err)
	}
	if got.QRCode {
		t.Error("QRCode = true by default, want false")
	}
}

func TestQRCodeFlag(t *testing.T) {
	old := *qrCodeFlag
	t.Cleanup(func() { *qrCodeFlag = old })
	*qrCodeFlag = true

	got, err := loadFromFlags()
	if err != nil {
		t.Fatal(err)
	}
	if !got.QRCode {
		t.Error("QRCode = false, want the flag to set it")
	}
}

func TestQRCodeYAML(t *testing.T) {
	got := writeConfigFromYAML(t, "qrcode: true\n")
	if !got.QRCode {
		t.Error("QRCode = false, want the configuration file to set it")
	}
}
