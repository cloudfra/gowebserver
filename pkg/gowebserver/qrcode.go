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
	"fmt"
	"io"
	"net"
	"strconv"

	"github.com/mdp/qrterminal/v3"
)

// localhostHost is what the QR code falls back to when the machine has no
// address of its own to be reached at.
const localhostHost = "localhost"

// printStartupQRCode writes to w the QR code a device on the same network
// scans to open the server, with the URL under it for a terminal that can't
// draw it. httpPort is the HTTP port as finally bound, which is not
// necessarily the configured one, and certHosts is the comma-separated
// -https.certificate.hosts list whose first entry is preferred. Only HTTP is
// offered: HTTPS is served too, but with a self-signed certificate a phone's
// browser complains about.
func printStartupQRCode(w io.Writer, httpPort int, certHosts string) error {
	url := startupURL(startupHost(certHosts), httpPort)
	qrterminal.Generate(url, qrterminal.L, w)
	if _, err := fmt.Fprintf(w, "%s\n\n", url); err != nil {
		return fmt.Errorf("cannot print the startup QR code for %s: %w", url, err)
	}
	return nil
}

// startupURL is the server's plain HTTP URL on host and port, as a phone's
// browser wants it.
func startupURL(host string, port int) string {
	return "http://" + net.JoinHostPort(host, strconv.Itoa(port)) + "/"
}

// startupHost is the address to encode: the first of certHosts, because that
// is the name the operator said the server is known by, and otherwise the
// machine's own preferred local address.
func startupHost(certHosts string) string {
	if hosts := splitList(certHosts); len(hosts) > 0 {
		return hosts[0]
	}
	if host := preferredLocalHost(localAddresses()); host != "" {
		return host
	}
	return localhostHost
}

// preferredLocalHost returns the address in addrs a device on the same network
// has the best chance of reaching: a private IPv4 first, then another IPv4,
// then anything else, each group in the order addrs lists them. It returns ""
// for no addresses.
func preferredLocalHost(addrs []net.IP) string {
	private := func(ip net.IP) bool { return ip.To4() != nil && ip.IsPrivate() }
	v4 := func(ip net.IP) bool { return ip.To4() != nil }
	for _, matches := range []func(net.IP) bool{private, v4} {
		for _, ip := range addrs {
			if matches(ip) {
				return ip.String()
			}
		}
	}
	if len(addrs) > 0 {
		return addrs[0].String()
	}
	return ""
}
