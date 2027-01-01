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

// Package gowebserver is a simple, convenient, reliable, well tested HTTP/HTTPS web server to host static files.
package gowebserver

import (
	"fmt"
	"log/slog"
	"net"
	"os"
	"strings"

	"github.com/cloudfra/certtool/pkg/certtool"
	"github.com/cloudfra/gomain"
	"go.uber.org/zap"
	"go.uber.org/zap/exp/zapslog"
	"go.uber.org/zap/zapcore"
)

// Run is the entry point for running gowebserver as a console or Windows Service.
func Run() {
	syncFunc := configLogger(true)
	defer func() {
		if err := syncFunc(); err != nil && !isBenignSyncError(err) {
			slog.Error("failed to sync logger on shutdown", "error", err)
		}
	}()

	gomain.Run(runInteractive, gomain.Config{
		ServiceName:        "gowebserver",
		ServiceDescription: "A simple, convenient, reliable, well tested HTTP/HTTPS web server to host static files.",
		Command:            "",
	})
}

func configLogger(verbose bool) func() error {
	zapConfig := zap.NewDevelopmentConfig()
	zapConfig.EncoderConfig.EncodeLevel = zapcore.CapitalColorLevelEncoder
	zapConfig.Encoding = "console"
	if verbose {
		zapConfig.Level = zap.NewAtomicLevelAt(zap.DebugLevel)
	} else {
		zapConfig.Level = zap.NewAtomicLevelAt(zap.InfoLevel)
	}

	logger, err := zapConfig.Build()
	if err == nil {
		zap.ReplaceGlobals(logger)
	}
	if logger == nil {
		return func() error { return nil }
	}
	zap.RedirectStdLog(logger)

	slog.SetDefault(slog.New(zapslog.NewHandler(logger.Core(),
		zapslog.WithCaller(true),
		zapslog.AddStacktraceAt(slog.LevelError),
	)))

	return logger.Sync
}

func runInteractive(wait func()) error {
	return runApplication(wait)
}

func runApplication(wait func()) error {
	conf, err := Load()
	if err != nil {
		return err
	}
	syncFunc := configLogger(conf.Verbose)
	defer func() {
		if syncErr := syncFunc(); syncErr != nil && !isBenignSyncError(syncErr) {
			slog.Error("failed to sync logger after running application", "error", syncErr)
		}
	}()

	slog.Debug("config", "config", conf)

	if err := createDataDir(conf); err != nil {
		return err
	}
	checkError(createCertificate(conf))

	httpServer, err := New(conf)
	if err != nil {
		return err
	}

	return httpServer.Serve(wait)
}

// buildCertificateHostnames returns the list of hostnames and IPs to include in the TLS
// certificate SAN. It merges user-specified hosts with the machine's hostname and all
// non-loopback local IPs so that the auto-generated cert is valid for any local-network
// address the server may be reached at (e.g. "server2", "192.168.1.10").
func buildCertificateHostnames(conf *Config) []string {
	seen := map[string]bool{}
	var hostnames []string

	add := func(h string) {
		h = strings.TrimSpace(h)
		if h != "" && !seen[h] {
			seen[h] = true
			hostnames = append(hostnames, h)
		}
	}

	for _, h := range strings.Split(conf.HTTPS.Certificate.CertificateHosts, ",") {
		add(h)
	}

	if hostname, err := os.Hostname(); err == nil {
		add(hostname)
	}

	for _, ip := range localAddresses() {
		add(ip.String())
	}

	return hostnames
}

// localAddresses returns the machine's IP addresses that are not loopback, in
// the order its interfaces report them.
func localAddresses() []net.IP {
	var ips []net.IP
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		return nil
	}
	for _, addr := range addrs {
		var ip net.IP
		switch v := addr.(type) {
		case *net.IPNet:
			ip = v.IP
		case *net.IPAddr:
			ip = v.IP
		}
		if ip != nil && !ip.IsLoopback() {
			ips = append(ips, ip)
		}
	}
	return ips
}

func createCertificate(conf *Config) error {
	dir, err := os.Getwd()
	slog.Debug("createCertificate", "certificate", conf.HTTPS.Certificate, "directory", dir, "error", err)
	_, certErr := os.Stat(conf.HTTPS.Certificate.CertificateFilePath)
	_, privateKeyErr := os.Stat(conf.HTTPS.Certificate.PrivateKeyFilePath)
	if conf.HTTPS.Certificate.ForceOverwrite || (os.IsNotExist(certErr) && os.IsNotExist(privateKeyErr)) {
		var parentKP *certtool.KeyPair

		if conf.HTTPS.Certificate.RootCertificateFilePath != "" {
			kp, err := rootKeyPair(conf.HTTPS.Certificate)
			if err != nil {
				return err
			}
			parentKP = kp
		}

		_, err := certtool.GenerateAndWriteKeyPair(&certtool.Args{
			KeyType: &certtool.KeyType{
				Algorithm: "RSA",
				KeyLength: 2048,
			},
			Validity:      conf.HTTPS.Certificate.CertificateValidDuration,
			CA:            false,
			Hostnames:     buildCertificateHostnames(conf),
			ParentKeyPair: parentKP,
		},
			conf.HTTPS.Certificate.CertificateFilePath,
			conf.HTTPS.Certificate.PrivateKeyFilePath)
		slog.Debug("GenerateAndWriteKeyPair", "error", err, "certificateFile", conf.HTTPS.Certificate.CertificateFilePath, "privateKeyFile", conf.HTTPS.Certificate.PrivateKeyFilePath)
		if err != nil {
			return fmt.Errorf("cannot write public certificate, %w", err)
		}
	}
	return nil
}

// rootKeyPair is the root that signs the generated certificate: the one in
// c's root files, or a new one written there when neither file exists.
func rootKeyPair(c Certificate) (*certtool.KeyPair, error) {
	certPath, keyPath := c.RootCertificateFilePath, c.RootPrivateKeyFilePath
	_, certErr := os.Stat(certPath)
	_, keyErr := os.Stat(keyPath)
	if !c.ForceOverwrite && (!os.IsNotExist(certErr) || !os.IsNotExist(keyErr)) {
		kp, err := certtool.ReadKeyPairFromFile(certPath, keyPath)
		if err != nil {
			return nil, fmt.Errorf("cannot read the root certificate, %w", err)
		}
		return kp, nil
	}

	kp, err := certtool.GenerateAndWriteKeyPair(&certtool.Args{
		KeyType: &certtool.KeyType{
			Algorithm: "RSA",
			KeyLength: 2048,
		},
		Validity: c.CertificateValidDuration,
		CA:       true,
	},
		certPath,
		keyPath)
	slog.Debug("GenerateAndWriteKeyPair", "error", err, "certificateFile", certPath, "privateKeyFile", keyPath)
	if err != nil {
		return nil, fmt.Errorf("cannot write public certificate, %w", err)
	}
	return kp, nil
}
