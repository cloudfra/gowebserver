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
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/cloudfra/gowebserver/pkg/ffmpeg"
	"github.com/cloudfra/ufs"
	"github.com/rs/cors"
	"go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp"

	_ "github.com/cloudfra/ufs/drivers/all" // Import all supported ufs drivers for use in gowebserver.
)

// WebServer is a convenience wrapper for Go's HTTP/HTTPS Web serving API.
type WebServer interface {
	// Serve starts serving the HTTP/HTTPS server synchronously.
	Serve(func()) error
}

type webServerImpl struct {
	httpAddr            string
	httpsAddr           string
	metricsEnabled      bool
	fileSystemServePath []servePath
	metricsServePath    string
	certificateFilePath string
	privateKeyFilePath  string
	verbose             bool
	uploadPath          string
	uploadHTTPPath      string
	enableDebugMethods  bool
	diagnosticsPath     string
	thumbnails          Thumbnails
	monitoringCtx       *monitoringContext
	requestMetrics      *requestMetrics
	ffmpeg              *ffmpeg.FFmpeg // nil when ffmpeg is unavailable
	write               Write
	auth                Auth
	webdav              WebDAV
	qrCode              bool
	certificateHosts    string
	// exitFunc ends the process when /diediedie fires. It is os.Exit in the
	// server; a test that wants to watch Serve unwind swaps in a panic,
	// because a test cannot end the process it is running in.
	exitFunc func(int)

	httpListenPort  int
	httpsListenPort int

	sync.RWMutex
}

type servePath struct {
	localPath string
	httpPath  string
}

func expandPath(dir string) (string, error) {
	if len(dir) == 0 {
		cwd, err := os.Getwd()
		if err != nil {
			return "", err
		}
		return cwd, nil
	}
	return dir, nil
}

// addHandler serves servePath with handler, whose requests are measured
// as kind's (see the handler constants) unless it says otherwise.
func (ws *webServerImpl) addHandler(serverMux *http.ServeMux, servePath string, handler http.Handler, kind string) {
	if ws.metricsEnabled {
		serverMux.Handle(servePath, otelhttp.NewHandler(ws.requestMetrics.wrap(handler, kind), servePath, otelhttp.WithTracerProvider(ws.monitoringCtx.getTraceProvider()), otelhttp.WithMeterProvider(ws.monitoringCtx.getMeterProvider()), otelhttp.WithPropagators(tracePropagator)))
	} else {
		serverMux.Handle(servePath, handler)
	}
}

func getPort(lis net.Listener) (int, error) {
	addr, ok := lis.Addr().(*net.TCPAddr)
	if ok {
		return addr.Port, nil
	}
	return 0, fmt.Errorf("cannot get port from '%s'", lis)
}

func (ws *webServerImpl) setPorts(httpPort int, httpsPort int) {
	ws.Lock()
	ws.httpListenPort = httpPort
	ws.httpsListenPort = httpsPort
	ws.Unlock()
}

func (ws *webServerImpl) getPorts() (int, int) {
	ws.RLock()
	httpPort := ws.httpListenPort
	httpsPort := ws.httpsListenPort
	ws.RUnlock()
	return httpPort, httpsPort
}

// killHTTPServerHandler is the /diediedie endpoint: it stops
// [webServerImpl.Serve] and then ends the process, which is what asking a
// server for its shutdown endpoint means.
type killHTTPServerHandler struct {
	// killFunc closes the listener sockets and releases Serve's wait.
	killFunc func()
	// exitFunc ends the process: os.Exit in the server, a panic in the test
	// that watches Serve unwind.
	exitFunc func(int)
}

func (k *killHTTPServerHandler) ServeHTTP(http.ResponseWriter, *http.Request) {
	k.killFunc()
	// Nothing is written: the process goes away under the request.
	k.exitFunc(0)
}

// closeListenerSocket closes a listener socket and reports the failure unless
// the socket was already closed, which is what happens when /diediedie got
// there before Serve returned.
func closeListenerSocket(socket net.Listener, addr string) {
	if err := socket.Close(); err != nil && !errors.Is(err, net.ErrClosed) {
		slog.Error("failed to close listener socket", "addr", addr, "error", err)
	}
}

func (ws *webServerImpl) Serve(wait func()) error {
	allCleanups := []func() error{}

	displayPath := ""
	for i, paths := range ws.fileSystemServePath {
		if i > 0 {
			displayPath += ","
		}
		displayPath += paths.localPath
	}
	serverMux := http.NewServeMux()
	if ws.monitoringCtx != nil {
		for endpoint, h := range ws.monitoringCtx.handlers {
			slog.Info("Endpoint", "http", endpoint)
			serverMux.Handle(endpoint, h)
		}
		allCleanups = append(allCleanups, func() error {
			ws.monitoringCtx.shutdown()
			return nil
		})
	}

	// One thumbnailer (and store) is shared by every served filesystem.
	thumbs, err := newThumbnailer(ws.thumbnails, ws.ffmpeg, ws.monitoringCtx)
	if err != nil {
		return err
	}
	allCleanups = append(allCleanups, thumbs.close)

	setup, mountSetups := writeSetups(ws.write, ws.fileSystemServePath)
	// With delete on, a writable local directory is opened in ufs's trash
	// mode, so that whatever removes from it moves to the trash.
	open := func(localPath string) string {
		if ws.write.DeleteOn() {
			if uri, ok := trashURI(localPath); ok {
				return uri
			}
		}
		return localPath
	}

	mounts := map[string]string{}
	rootPath := ""
	for _, paths := range ws.fileSystemServePath {
		slog.Info("Endpoint", "localPath", paths.localPath, "http", paths.httpPath)
		key := strings.Trim(paths.httpPath, "/")
		if paths.httpPath == "" || paths.httpPath == "/" {
			rootPath = open(paths.localPath)
		} else {
			mounts[key] = open(paths.localPath)
		}
	}

	if rootPath == "" && len(mounts) > 0 {
		// No root endpoint configured but non-root mounts exist: generate a root
		// index listing and register each mount with its own handler.
		servePaths := make([]string, 0, len(ws.fileSystemServePath))
		for _, paths := range ws.fileSystemServePath {
			servePaths = append(servePaths, paths.httpPath)
		}
		indexHandler, err := newIndexHTTPHandler(servePaths)
		if err != nil {
			return err
		}
		ws.addHandler(serverMux, "/", indexHandler, handlerIndex)

		for _, paths := range ws.fileSystemServePath {
			fsHandler, cleanup, err := newHandlerFromFS(open(paths.localPath), ws.monitoringCtx, thumbs, ws.ffmpeg, mountSetups[paths.httpPath])
			if err != nil {
				return err
			}
			allCleanups = append(allCleanups, cleanup)
			httpPath := paths.httpPath
			strippedPrefix := strings.TrimRight(httpPath, "/")
			ws.addHandler(serverMux, httpPath, http.StripPrefix(strippedPrefix, fsHandler), handlerFile)
		}
	} else {
		if rootPath == "" {
			rootPath = "null://"
		}
		fsSpec, err := ufs.CreateURI(rootPath, mounts)
		if err != nil {
			return err
		}
		fsHandler, cleanup, err := newHandlerFromFS(fsSpec, ws.monitoringCtx, thumbs, ws.ffmpeg, setup)
		if err != nil {
			return err
		}
		allCleanups = append(allCleanups, cleanup)
		ws.addHandler(serverMux, "/", fsHandler, handlerFile)
	}

	defer func() {
		for _, cleanup := range allCleanups {
			if err := cleanup(); err != nil {
				slog.Error("cleanup error", "error", err)
			}
		}
	}()

	if len(ws.uploadHTTPPath) > 0 {
		uploadHandler, err := newUploadHandler(ws.monitoringCtx, ws.uploadHTTPPath, ws.uploadPath)
		if err != nil {
			return err
		}
		ws.addHandler(serverMux, ws.uploadHTTPPath, uploadHandler, handlerUpload)
	}

	if ws.webdav.Enabled {
		if local, ok := webDAVSource(ws.fileSystemServePath); ok {
			davPath := normalizeHTTPPath(ws.webdav.Path)
			if davPath == "/" {
				davPath = webDAVDefaultPath
			}
			davHandler, err := newWebDAVHandler(local, ws.webdav.ReadOnly)
			if err != nil {
				return err
			}
			slog.Info("Endpoint", "webdav", davPath, "localPath", local)
			ws.addHandler(serverMux, davPath, http.StripPrefix(strings.TrimRight(davPath, "/"), davHandler), handlerWebDAV)
		} else {
			slog.Warn("WebDAV is on, but no served path is a local directory to mount")
		}
	}

	if ws.diagnosticsPath != "" {
		diagHandler, closeDiag, err := startDiagnostics(ws.diagnosticsPath)
		if err != nil {
			return fmt.Errorf("diagnostics: %w", err)
		}
		allCleanups = append(allCleanups, closeDiag)
		serverMux.Handle("/"+diagEndpoint, diagHandler)
	}

	// Serve's public API takes no context of its own, so the sockets are
	// opened with a listen that has nothing to cancel against.
	listenCtx := context.Background()
	var listenConfig net.ListenConfig

	// stopCh releases the wait at the bottom of Serve, which is how
	// /diediedie stops the server from a request goroutine.
	stopCh := make(chan struct{})
	releaseWait := sync.OnceFunc(func() { close(stopCh) })

	httpSocket, err := listenConfig.Listen(listenCtx, "tcp", ws.httpAddr)
	if err != nil {
		return err
	}

	// Each socket is closed once, whether /diediedie got there first or
	// Serve is returning on its own.
	closeHTTPSocket := sync.OnceFunc(func() { closeListenerSocket(httpSocket, ws.httpAddr) })

	defer closeHTTPSocket()

	httpsSocket, err := listenConfig.Listen(listenCtx, "tcp", ws.httpsAddr)
	if err != nil {
		return err
	}

	closeHTTPSSocket := sync.OnceFunc(func() { closeListenerSocket(httpsSocket, ws.httpsAddr) })

	if ws.enableDebugMethods {
		killFunc := func() {
			closeHTTPSSocket()
			closeHTTPSocket()
			releaseWait()
		}

		slog.Info("Endpoint", "http", "/diediedie")
		ws.addHandler(serverMux, "/diediedie", &killHTTPServerHandler{killFunc: killFunc, exitFunc: ws.exitFunc}, handlerDebug)
	}

	defer closeHTTPSSocket()

	// Auth is inside CORS: a preflight OPTIONS carries no credentials, and
	// cors answers it without calling the wrapped handler, so cross-origin
	// writes still start. See authHandler.
	httpHandler := cors.Default().Handler(authHandler(ws.auth, ws.metricsServePath, gzipHandler(serverMux)))

	httpPort, err := getPort(httpSocket)
	if err != nil {
		slog.Error("cannot get port from HTTP listener", "error", err)
	}
	httpsPort, err := getPort(httpsSocket)
	if err != nil {
		slog.Error("cannot get port from HTTPS listener", "error", err)
	}

	slog.Info("Serving", "HTTP", fmt.Sprintf("http://localhost:%d/", httpPort), "HTTPS", fmt.Sprintf("https://localhost:%d/", httpsPort))

	ws.setPorts(httpPort, httpsPort)

	if ws.qrCode {
		if err := printStartupQRCode(os.Stderr, httpPort, ws.certificateHosts); err != nil {
			slog.Error("cannot print the startup QR code", "error", err)
		}
	}

	// Closing the servers on the way out is what keeps an accepted
	// connection from outliving Serve.
	servers := []*http.Server{}
	defer func() {
		for _, server := range servers {
			if err := server.Close(); err != nil && !errors.Is(err, net.ErrClosed) {
				slog.Error("failed to close HTTP server", "error", err)
			}
		}
	}()

	if ws.certificateFilePath != "" {
		// A plain HTTP request to the HTTPS port is redirected to https://.
		httpsListener, err := newHTTPSRedirectListener(httpsSocket, ws.monitoringCtx, httpsFirstByteTimeout, httpsRedirectTimeout)
		if err != nil {
			return err
		}
		httpsServer := newHTTPServer(httpHandler)
		servers = append(servers, httpsServer)
		httpsServer.TLSConfig = &tls.Config{
			GetCertificate: newCertificateReloader(ws.certificateFilePath, ws.privateKeyFilePath, certificateReloadInterval).getCertificate,
			MinVersion:     tls.VersionTLS12,
		}
		go func() {
			checkError(httpsServer.ServeTLS(httpsListener, "", ""))
		}()
	}
	httpServer := newHTTPServer(httpHandler)
	servers = append(servers, httpServer)
	go func() {
		checkError(httpServer.Serve(httpSocket))
	}()

	// The wait returns when the caller stops the server; stopCh closes when
	// /diediedie does. Either way Serve returns and runs its cleanups. The
	// wait goroutine is left blocked when /diediedie wins, since nothing
	// outside gomain can release its wait, and the process ends next.
	waitDone := make(chan struct{})
	go func() {
		defer close(waitDone)
		wait()
	}()
	select {
	case <-waitDone:
	case <-stopCh:
	}
	// What's queued is committed now, while the filesystems it trashes
	// through are still open: the cleanups close them.
	if setup != nil {
		setup.queue.Close()
	}
	return nil
}

const (
	// serverReadHeaderTimeout bounds a client's TLS handshake (http.Server
	// gives the handshake the shortest of its read, write and read header
	// timeouts) and the head of each request. A request's body and its
	// response have no deadline, so a large upload or download takes as
	// long as it needs.
	serverReadHeaderTimeout = 20 * time.Second
	// serverIdleTimeout closes a keep-alive connection (or an HTTP/2 one
	// with no streams) left unused this long.
	serverIdleTimeout = 2 * time.Minute
)

// newHTTPServer serves h on either port, so neither a client that stalls
// in its TLS handshake or request head nor an idle keep-alive connection
// holds a connection for good.
func newHTTPServer(h http.Handler) *http.Server {
	return &http.Server{
		Handler:           h,
		ReadHeaderTimeout: serverReadHeaderTimeout,
		IdleTimeout:       serverIdleTimeout,
	}
}

// New creates a new [WebServer] with the specified [Config].
func New(conf *Config) (WebServer, error) {
	if conf == nil {
		conf = &Config{}
	}
	// A Config can reach here without Load, so the check that turns a
	// half-set credential into a startup error runs here too.
	if err := conf.Auth.validate(); err != nil {
		return nil, err
	}
	sp := []servePath{}
	for _, paths := range conf.Serve {
		p, err := expandPath(paths.Source)
		if err != nil {
			return nil, fmt.Errorf("cannot expand path '%s', %w", paths.Source, err)
		}
		sp = append(sp, servePath{
			localPath: p,
			httpPath:  normalizeHTTPPath(paths.Endpoint),
		})
	}

	uploadPath := ""
	if conf.Upload.Source != "" {
		dir, err := expandPath(conf.Upload.Source)
		if err != nil {
			return nil, fmt.Errorf("cannot expand path '%s', %w", conf.Upload.Source, err)
		}
		uploadPath = dir
	}

	monitoringCtx, err := setupMonitoring(conf.Monitoring, conf.Debug.Endpoint)
	if err != nil {
		return nil, fmt.Errorf("cannot setup monitoring '%+v', %w", conf.Monitoring, err)
	}
	ff, err := newFFmpeg(conf.FFmpeg)
	if err != nil {
		return nil, err
	}
	requestMetrics, err := newRequestMetrics(monitoringCtx)
	if err != nil {
		return nil, fmt.Errorf("cannot setup request metrics, %w", err)
	}
	ws := &webServerImpl{
		requestMetrics:      requestMetrics,
		httpAddr:            toAddr(conf.HTTP.Port),
		httpsAddr:           toAddr(conf.HTTPS.Port),
		monitoringCtx:       monitoringCtx,
		metricsEnabled:      conf.Monitoring.Metrics.Enabled,
		fileSystemServePath: sp,
		metricsServePath:    conf.Monitoring.Metrics.Path,
		certificateFilePath: conf.HTTPS.Certificate.CertificateFilePath,
		privateKeyFilePath:  conf.HTTPS.Certificate.PrivateKeyFilePath,
		enableDebugMethods:  conf.Debug.Shutdown,
		exitFunc:            os.Exit,
		diagnosticsPath:     conf.Debug.Diagnostics,
		thumbnails:          conf.Thumbnails,
		uploadPath:          uploadPath,
		uploadHTTPPath:      conf.Upload.Endpoint,
		verbose:             conf.Verbose,
		ffmpeg:              ff,
		write:               conf.Write,
		auth:                conf.Auth,
		webdav:              conf.WebDAV,
		qrCode:              conf.QRCode,
		certificateHosts:    conf.HTTPS.Certificate.CertificateHosts,
	}

	return ws, nil
}

func toAddr(port int) string {
	return fmt.Sprintf(":%d", port)
}

func normalizeHTTPPath(path string) string {
	return strings.ReplaceAll("/"+strings.Trim(path, "/")+"/", "//", "/")
}
