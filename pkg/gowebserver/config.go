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
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

var (
	// Serving Flags
	pathFlag       = flag.String("path", "", "Path to serve (local filesystem, git, zip, tarball files).")
	servePathFlag  = flag.String("servepath", "/", "The HTTP/HTTPS serving root path for the hosted path.")
	configFileFlag = flag.String("configfile", "", "YAML formatted configuration file. (overrides flag values) Empty uses "+defaultConfigFile+" in the working directory or beside the program, if there is one.")
	dataDirFlag    = flag.String("datadir", "", "Folder for what the server writes itself: the generated certificate and its key, thumbnails and uploads. Empty keeps each at its own default place.")
	verboseFlag    = flag.Bool("verbose", false, "Print out extra information.")
	qrCodeFlag     = flag.Bool("qrcode", false, "Print a QR code of the LAN address on startup, for a phone to scan.")

	// HTTP Flags
	httpPortFlag *int

	// HTTPS Flags
	httpsPortFlag *int

	// HTTPS Certificate Flags
	rootPrivateKeyFilePathFlag  = flag.String("https.certificate.rootprivatekey", "", "(optional) Root private key file path for generating derived certificates. Made with the root certificate when neither exists.")
	rootCertificateFilePathFlag = flag.String("https.certificate.rootpath", "", "(optional) Root public certificate for derived certificates. An existing root is used as it is.")
	privateKeyFilePathFlag      = flag.String("https.certificate.privatekey", "web.key", "Private key for HTTPS serving.")
	certificateFilePathFlag     = flag.String("https.certificate.path", "web.cert", "Certificate to host HTTPS with.")
	certHostsFlag               = flag.String("https.certificate.hosts", "", "Comma-separated hostnames and IPs to generate a certificate for.")
	validDurationFlag           = flag.Duration("https.certificate.duration", time.Hour*43800, "Validity period of the generated certificate; the default 43800h is approximately 5 years.")
	forceOverwriteCertFlag      = flag.Bool("https.certificate.forceoverwrite", false, "Force overwrite existing certificates if they already exist.")

	// Monitoring Flags
	monitoringTraceURIFlag = flag.String("monitoring.trace.uri", "", "OTLP HTTP endpoint URL for tracing (e.g. http://host:4318).")
	monitoringMetricsPath  = flag.String("monitoring.metrics.path", "/metrics", "The URL path for exporting server metrics for Prometheus monitoring. Empty turns them off.")

	// Debug Flags
	debugEndpointFlag    = flag.String("debug.endpoint", "", "URL path prefix for the pprof and OpenTelemetry tracez debug endpoints. Empty turns them off.")
	debugShutdownFlag    = flag.Bool("debug.shutdown", false, "Expose the /diediedie endpoint, which shuts the server down; for testing.")
	debugDiagnosticsFlag = flag.String("debug.diagnostics", "", "Write anonymized diagnostics of browsing (thumbnails, ffmpeg, what the file browser loads and shows) to this file, one event a line. Names are replaced by tokens. Empty turns them off.")

	// FFmpeg Flags
	ffmpegAcceptLicenseFlag   = flag.Bool("ffmpeg.acceptlicense", false, "Accept ffmpeg's license (downloadable builds are GPL). Required before ffmpeg is downloaded.")
	ffmpegPathFlag            = flag.String("ffmpeg.path", "", "ffmpeg program to use, or the folder it's in (also searched: its bin folder). Empty uses the installed ffmpeg, if any. When set, the server won't start unless ffmpeg is there and runs.")
	ffmpegInstallOnDemandFlag = flag.Bool("ffmpeg.installondemand", false, "Download ffmpeg the first time it's needed when none is installed. Requires -ffmpeg.acceptlicense.")
	ffmpegSourceURLFlag       = flag.String("ffmpeg.sourceurl", "", "ffmpeg build to download (.tar.xz, .tar.gz or .zip); append #sha256=<hex> to verify it. Empty downloads the latest release for this platform.")

	// Thumbnail Flags
	thumbnailsEnabledFlag   = flag.Bool("thumbnails.enabled", true, "Serve resized images and video frames when a file is requested with width or height query parameters.")
	thumbnailsCachePathFlag = flag.String("thumbnails.cachepath", "", "BoltDB file that caches thumbnails across restarts. Empty uses <user cache dir>/gowebserver/thumbnails.db; \"memory:\" keeps them in memory only.")

	// Auth Flags
	authUsernameFlag = flag.String("auth.username", "", "Username for HTTP Basic Auth. Needs -auth.password. Empty turns Basic Auth off.")
	authPasswordFlag = flag.String("auth.password", "", "Password for HTTP Basic Auth. Needs -auth.username. Empty turns Basic Auth off.")
	authAPIKeyFlag   = flag.String("auth.apikey", "", "Static key a client must send in the X-API-Key header to be let in. Empty turns it off.")

	// Security Flags
	hideSecretsFlag = flag.Bool("security.hidesecrets", false, "Never serve files that hold secrets: private keys, credential files, and the server's own key and configuration file.")

	// WebDAV Flags
	webDAVEnabledFlag  = flag.Bool("webdav.enabled", false, "Serve the first local served folder over WebDAV, so it can be mounted as a network drive.")
	webDAVPathFlag     = flag.String("webdav.path", "/webdav/", "The URL path for the WebDAV endpoint. Needs -webdav.enabled.")
	webDAVReadOnlyFlag = flag.Bool("webdav.readonly", false, "Serve WebDAV read-only: PUT, DELETE, MKCOL, PROPPATCH, MOVE and COPY answer 403. Needs -webdav.enabled.")

	// Write Flags
	writeEnabledFlag        = flag.Bool("write.enabled", false, "Allow changes to served folders (the master switch for -write.delete.enabled). Without -auth.username/-auth.password or -auth.apikey there is no login: put the server behind a proxy that controls access.")
	writeAllowedOriginsFlag = flag.String("write.allowedorigins", "", "Comma-separated origins (scheme://host[:port]) besides the server's own that may make write requests.")
	writeDeleteEnabledFlag  = flag.Bool("write.delete.enabled", false, "Allow moving files and folders to the trash. Requires -write.enabled.")
	writeDeleteUndoFlag     = flag.Duration("write.delete.undo", defaultDeleteUndo, "How long a delete waits, undoable, before it goes to the trash; 0: at once.")
	writeUploadEnabledFlag  = flag.Bool("write.upload.enabled", false, "Allow dropping files on a folder's page to add them to it. Requires -write.enabled.")
	writeUploadMaxBytesFlag = flag.Int64("write.upload.maxbytes", 0, "Largest single file a drop may upload, in bytes; 0: no limit.")
	writeRenameEnabledFlag  = flag.Bool("write.rename.enabled", false, "Allow renaming files to a name taken from their metadata. Requires -write.enabled.")
	writeRenameZoneFlag     = flag.String("write.rename.zone", "", "Time zone (an IANA name, Europe/Paris) for the dates files store as UTC only; empty: the server's zone.")
	writeMkdirEnabledFlag   = flag.Bool("write.mkdir.enabled", false, "Allow making a new folder from a selection and moving the selection into it. Requires -write.enabled.")
)

// HTTP holds the configuration for HTTP serving.
type HTTP struct {
	Port int `yaml:"port"`
}

// HTTPS holds the configuration for HTTPS serving.
type HTTPS struct {
	Port        int         `yaml:"port"`
	Certificate Certificate `yaml:"certificate"`
}

// Certificate holds the certificate/private key configuration for HTTPS.
type Certificate struct {
	RootPrivateKeyFilePath   string        `yaml:"rootPrivateKey"`
	RootCertificateFilePath  string        `yaml:"rootPath"`
	PrivateKeyFilePath       string        `yaml:"privateKey"`
	CertificateFilePath      string        `yaml:"path"`
	CertificateHosts         string        `yaml:"hosts"`
	CertificateValidDuration time.Duration `yaml:"duration"`
	ForceOverwrite           bool          `yaml:"-"`
}

// Monitoring holds the monitoring configuration.
type Monitoring struct {
	Metrics Metrics `yaml:"metrics"`
	Trace   Trace   `yaml:"trace"`
}

// Debug holds what's only for debugging and diagnosing the server; all of
// it is off unless set.
type Debug struct {
	// Endpoint is the URL path prefix for the pprof and OpenTelemetry
	// tracez endpoints. Empty turns them off.
	Endpoint string `yaml:"endpoint"`
	// Shutdown exposes /diediedie, which shuts the server down, for tests. It ends
	// the process once Serve has cleaned up, or after 5 seconds.
	Shutdown bool `yaml:"shutdown"`
	// Diagnostics is a file to write anonymized diagnostics of browsing to
	// (see diagnostics.go). Empty turns them off.
	Diagnostics string `yaml:"diagnostics"`
}

// Trace holds the trace configuration.
type Trace struct {
	Enabled bool   `yaml:"enabled"`
	URI     string `yaml:"uri"`
}

// Metrics holds the metrics configuration.
type Metrics struct {
	Enabled bool   `yaml:"enabled"`
	Path    string `yaml:"path"`
}

// Config is the root of the server configuration.
type Config struct {
	Verbose           bool    `yaml:"verbose"`
	QRCode            bool    `yaml:"qrcode"`
	Serve             []Serve `yaml:"serve"`
	ConfigurationFile string  `yaml:"-"`
	// DataDir is the folder for what the server writes itself: the
	// generated certificate and its key, thumbnails and uploads. It's where
	// Load puts those that have no path of their own; [New] doesn't read it.
	// Relative in the configuration file, it's beside that file.
	DataDir string `yaml:"dataDir"`

	HTTP       HTTP       `yaml:"http"`
	HTTPS      HTTPS      `yaml:"https"`
	Monitoring Monitoring `yaml:"monitoring"`
	FFmpeg     FFmpeg     `yaml:"ffmpeg"`
	Thumbnails Thumbnails `yaml:"thumbnails"`
	Debug      Debug      `yaml:"debug"`
	Write      Write      `yaml:"write"`
	Auth       Auth       `yaml:"auth"`
	WebDAV     WebDAV     `yaml:"webdav"`
	Security   Security   `yaml:"security"`
}

// Security configures what is kept from everyone, whoever may reach the
// server.
type Security struct {
	// HideSecrets keeps the files that hold secrets from being served; see
	// secretOptions for which those are.
	HideSecrets bool `yaml:"hideSecrets"`
}

// WebDAV configures serving the first local served folder over WebDAV, so
// it can be mounted as a network drive from Windows, macOS or Linux. It's
// off unless enabled, and its requests pass through [Auth] like every
// other endpoint.
type WebDAV struct {
	// Enabled turns the WebDAV endpoint on.
	Enabled bool `yaml:"enabled"`
	// Path is the URL path prefix served; empty uses /webdav/.
	Path string `yaml:"path"`
	// ReadOnly answers the methods that change files — PUT, DELETE,
	// MKCOL, PROPPATCH, MOVE, COPY — with 403.
	ReadOnly bool `yaml:"readOnly"`
}

// Auth configures who may reach the server: HTTP Basic Auth, a static API
// key, both, or neither. It covers every endpoint but the metrics path, so
// Prometheus can still scrape; see auth.go.
type Auth struct {
	// Username and Password are the HTTP Basic Auth credentials. Both are
	// needed for Basic Auth, and each is a plain value: it shows in the
	// command line and the configuration file.
	Username string `yaml:"username"`
	Password string `yaml:"password"`
	// APIKey is the static key a client sends in the X-API-Key header.
	APIKey string `yaml:"apiKey"`
}

// On is whether any access control is set.
func (a Auth) On() bool {
	return a.BasicOn() || a.APIKeyOn()
}

// BasicOn is whether HTTP Basic Auth is checked: both halves of the
// credential are set.
func (a Auth) BasicOn() bool {
	return a.Username != "" && a.Password != ""
}

// APIKeyOn is whether the X-API-Key header is checked.
func (a Auth) APIKeyOn() bool {
	return a.APIKey != ""
}

// validate is an error for auth settings that can't be used: one half of
// the Basic Auth credential without the other, which reads as Basic Auth
// being on while it is off.
func (a Auth) validate() error {
	if (a.Username == "") == (a.Password == "") {
		return nil
	}
	missing := "auth.password"
	if a.Username == "" {
		missing = "auth.username"
	}
	return fmt.Errorf("%s is missing: Basic Auth needs both a username and a password, and turns off with neither", missing)
}

// Write configures changes to served folders. All of it is off unless set,
// and without [Auth] there is no login: it belongs behind a proxy that
// controls access, or behind -auth.username/-auth.password or
// -auth.apikey.
type Write struct {
	// Enabled is the master switch; each operation also needs its own.
	Enabled bool `yaml:"enabled"`
	// AllowedOrigins are the origins (scheme://host[:port]), besides the
	// server's own, that may make write requests.
	AllowedOrigins []string `yaml:"allowedOrigins"`
	// Delete configures moving files and folders to the trash.
	Delete WriteDelete `yaml:"delete"`
	// Upload configures dropping files on a folder's page to add them
	// to it.
	Upload WriteUpload `yaml:"upload"`
	// Rename configures renaming files to a name taken from their
	// metadata.
	Rename WriteRename `yaml:"rename"`
	// Mkdir configures making a new folder from a selection.
	Mkdir WriteMkdir `yaml:"mkdir"`
}

// WriteMkdir configures making a new folder from a selection.
type WriteMkdir struct {
	Enabled bool `yaml:"enabled"`
}

// WriteRename configures renaming files to a name taken from their
// metadata.
type WriteRename struct {
	Enabled bool `yaml:"enabled"`
	// Zone is an IANA time zone name (Europe/Paris) used for the dates
	// files store as UTC only; empty is the server's zone.
	Zone string `yaml:"zone"`
	// Rules give each kind of file its name pattern, first match wins;
	// empty is the built-in rules. YAML only: a list doesn't fit a flag.
	Rules []RenameRule `yaml:"rules"`
}

// RenameRule is the name pattern for a kind of file or a list of
// extensions.
type RenameRule struct {
	// File is "images", "videos" or "audio", or extensions (".xlsx",
	// case-insensitive); in YAML one string or a list.
	File RenameFiles `yaml:"file"`
	// Pattern is the new name without its extension: literal text,
	// the date tokens YYYY, MM and DD, and the $ names of a rename.
	Pattern string `yaml:"pattern"`
}

// RenameFiles is what a rule covers: a kind or extension, or a list of
// them, as YAML allows either.
type RenameFiles []string

// UnmarshalYAML reads a rule's file as one string or a list.
func (f *RenameFiles) UnmarshalYAML(node *yaml.Node) error {
	var one string
	if err := node.Decode(&one); err == nil {
		*f = RenameFiles{one}
		return nil
	}
	var list []string
	if err := node.Decode(&list); err != nil {
		return err
	}
	*f = list
	return nil
}

// WriteDelete configures deleting to the trash.
type WriteDelete struct {
	Enabled bool `yaml:"enabled"`
	// Undo is how long a delete waits, undoable, before it goes to the
	// trash. 0 trashes at once; negative is an error.
	Undo time.Duration `yaml:"undo"`
}

// defaultDeleteUndo is WriteDelete.Undo when none is set.
const defaultDeleteUndo = 15 * time.Second

// WriteUpload configures dropping files on a folder's page to add them
// to it.
type WriteUpload struct {
	Enabled bool `yaml:"enabled"`
	// MaxBytes is the largest single file a drop may upload; 0 is no
	// limit; negative is an error.
	MaxBytes int64 `yaml:"maxBytes"`
}

// validate is an error for a setting that can't be used.
func (c *Config) validate() error {
	if c.Write.Delete.Undo < 0 {
		return fmt.Errorf("write.delete.undo is %v, but can't be negative", c.Write.Delete.Undo)
	}
	if c.Write.Upload.MaxBytes < 0 {
		return fmt.Errorf("write.upload.maxbytes is %d, but can't be negative", c.Write.Upload.MaxBytes)
	}
	if err := validateRename(c.Write.Rename); err != nil {
		return err
	}
	if err := c.Auth.validate(); err != nil {
		return err
	}
	return nil
}

// DeleteOn is whether deleting is allowed: Enabled and Delete.Enabled.
func (w Write) DeleteOn() bool {
	return w.Enabled && w.Delete.Enabled
}

// RenameOn is whether renaming is allowed: Enabled and Rename.Enabled.
func (w Write) RenameOn() bool {
	return w.Enabled && w.Rename.Enabled
}

// MkdirOn is whether a selection can get a new folder: Enabled and
// Mkdir.Enabled.
func (w Write) MkdirOn() bool {
	return w.Enabled && w.Mkdir.Enabled
}

// UploadOn is whether files can be dropped on a folder: Enabled and
// Upload.Enabled.
func (w Write) UploadOn() bool {
	return w.Enabled && w.Upload.Enabled
}

// AnyOn is whether any operation is allowed: what the select mode, and so
// FOLDER/?details, is for.
func (w Write) AnyOn() bool {
	return w.DeleteOn() || w.RenameOn() || w.MkdirOn()
}

// FFmpeg configures the ffmpeg binary used for video features.
type FFmpeg struct {
	// AcceptLicense accepts ffmpeg's license; the downloadable builds are
	// GPL. ffmpeg is never downloaded without it.
	AcceptLicense bool `yaml:"acceptLicense"`
	// Path is the ffmpeg program to use, or the folder it's in (it's
	// looked for there and in the folder's bin folder). Empty uses the
	// installed ffmpeg, if there is one. When set, the server won't start
	// unless it finds ffmpeg there and it runs.
	Path string `yaml:"path"`
	// InstallOnDemand downloads ffmpeg the first time it's needed when
	// none is installed. Requires AcceptLicense.
	InstallOnDemand bool `yaml:"installOnDemand"`
	// SourceURL is the ffmpeg build to download (.tar.xz, .tar.gz or
	// .zip). Append #sha256=<hex> to verify it. Empty downloads the latest
	// release for this platform.
	SourceURL string `yaml:"sourceUrl"`
}

// Thumbnails configures resized images and video frames, served when a
// file is requested with width or height query parameters.
type Thumbnails struct {
	// Enabled turns thumbnails on. Video thumbnails also need ffmpeg; see
	// FFmpeg.
	Enabled bool `yaml:"enabled"`
	// CachePath is the BoltDB file that caches thumbnails across restarts.
	// Empty uses <user cache dir>/gowebserver/thumbnails.db; "memory:"
	// keeps them in memory only, for the life of the server.
	CachePath string `yaml:"cachePath"`
}

// Serve maps the source to endpoint serving of content.
type Serve struct {
	// Source location to serve.
	Source string `yaml:"source"`
	// Endpoint on the HTTP server to serve the content.
	Endpoint string `yaml:"endpoint"`
}

// redactedSecret stands in for a secret in the rendered config, so that
// logging the config with -verbose doesn't print it.
const redactedSecret = "[redacted]"

// String returns a string representation of the config, with the auth
// secrets replaced so they don't end up in the log.
func (c *Config) String() string {
	hidden := *c
	if hidden.Auth.Password != "" {
		hidden.Auth.Password = redactedSecret
	}
	if hidden.Auth.APIKey != "" {
		hidden.Auth.APIKey = redactedSecret
	}
	b := &bytes.Buffer{}
	e := yaml.NewEncoder(b)
	e.SetIndent(2)
	if err := e.Encode(&hidden); err != nil {
		return err.Error()
	}
	if err := e.Close(); err != nil {
		slog.Error("failed to close YAML encoder while rendering config string", "error", err)
	}
	return b.String()
}

// Load loads the configuration for the server.
func Load() (*Config, error) {
	flag.Parse()
	conf, err := loadFromFlags()
	if err != nil {
		return nil, err
	}
	configFile := *configFileFlag
	if configFile == "" {
		configFile = findConfigFile()
	}
	dataDir := conf.DataDir
	if dir := configuredDataDir(configFile); dir != "" {
		dataDir = dir
	}
	if dataDir != "" {
		conf.storeIn(dataDir, explicitFlags())
	}
	if configFile != "" {
		err := loadWithConfigFile(configFile, conf)
		if errors.Is(err, errSettingMoved) || (err != nil && *configFileFlag == "") {
			// The rest of the file would load, or none of a file that isn't
			// known to be in use, and the server start without what was
			// asked for.
			return nil, fmt.Errorf("configuration file %s: %w", configFile, err)
		}
		if err != nil {
			slog.Warn("Error Loading File", "error", err, "configFile", configFile)
		}
		slog.Info("configuration file", "path", configFile)
		conf.ConfigurationFile = configFile
		conf.DataDir = dataDir
	}
	// The path is what serves the metrics, and what is let past Auth.
	if !conf.Monitoring.Metrics.Enabled {
		conf.Monitoring.Metrics.Path = ""
	}
	if err := conf.validate(); err != nil {
		return nil, err
	}
	return conf, nil
}

func loadWithConfigFile(filePath string, conf *Config) error {
	contents, err := os.ReadFile(filePath) // #nosec G304 -- the configuration file named on the command line
	if err != nil {
		return err
	}
	if err := movedSettings(contents); err != nil {
		return err
	}
	err = yaml.Unmarshal(contents, &conf)
	// Config file should always be the flag value.
	conf.ConfigurationFile = *configFileFlag
	if err != nil {
		return err
	}
	return nil
}

// errSettingMoved is a configuration file that uses a setting where it
// used to be.
var errSettingMoved = errors.New("a setting has moved")

// movedSettings is an error naming each setting in the configuration file
// contents that has moved, and where to, or nil.
func movedSettings(contents []byte) error {
	var old struct {
		Debug      yaml.Node `yaml:"debug"`
		Monitoring struct {
			DebugEndpoint *string `yaml:"debugEndpoint"`
		} `yaml:"monitoring"`
		Upload yaml.Node `yaml:"upload"`
	}
	if err := yaml.Unmarshal(contents, &old); err != nil {
		return nil // loading the file says what's wrong with it
	}
	var errs []error
	if old.Debug.Kind == yaml.ScalarNode {
		errs = append(errs, fmt.Errorf("%w: \"debug: %s\" is now \"debug:\" with \"shutdown: %s\" under it", errSettingMoved, old.Debug.Value, old.Debug.Value))
	}
	if old.Monitoring.DebugEndpoint != nil {
		errs = append(errs, fmt.Errorf("%w: \"monitoring: debugEndpoint:\" is now \"debug:\" with \"endpoint: %s\" under it", errSettingMoved, *old.Monitoring.DebugEndpoint))
	}
	if old.Upload.Kind != 0 {
		errs = append(errs, fmt.Errorf("%w: the upload page is gone; \"upload:\" is now \"write:\" with \"upload:\" under it, and files are dropped on the folder's own page", errSettingMoved))
	}
	return errors.Join(errs...)
}

func init() {
	defaultPortInt := 8080
	defaultSecurePortInt := 8443
	currentUser, err := user.Current()
	if err == nil {
		if currentUser.Uid == "0" {
			defaultPortInt = 80
			defaultSecurePortInt = 443
		}
	}

	defaultPort := os.Getenv("PORT")
	if defaultPort != "" {
		port, err := strconv.Atoi(defaultPort)
		if err == nil {
			defaultPortInt = port
		}
	}

	httpPortFlag = flag.Int("http.port", defaultPortInt, "Port to run HTTP server.")
	httpsPortFlag = flag.Int("https.port", defaultSecurePortInt, "Port to run HTTPS server.")
}

func loadFromFlags() (*Config, error) {
	sl, err := serveList(*pathFlag, *servePathFlag)
	if err != nil {
		return nil, err
	}
	dataDir := *dataDirFlag
	if dataDir != "" {
		if dataDir, err = filepath.Abs(dataDir); err != nil {
			return nil, err
		}
	}
	conf := &Config{
		Verbose:           *verboseFlag,
		QRCode:            *qrCodeFlag,
		Serve:             sl,
		ConfigurationFile: *configFileFlag,
		DataDir:           dataDir,
		HTTP: HTTP{
			Port: *httpPortFlag,
		},
		HTTPS: HTTPS{
			Port: *httpsPortFlag,
			Certificate: Certificate{
				PrivateKeyFilePath:       *privateKeyFilePathFlag,
				CertificateFilePath:      *certificateFilePathFlag,
				RootPrivateKeyFilePath:   *rootPrivateKeyFilePathFlag,
				RootCertificateFilePath:  *rootCertificateFilePathFlag,
				CertificateHosts:         *certHostsFlag,
				CertificateValidDuration: *validDurationFlag,
				ForceOverwrite:           *forceOverwriteCertFlag,
			},
		},
		Debug: Debug{
			Endpoint:    *debugEndpointFlag,
			Shutdown:    *debugShutdownFlag,
			Diagnostics: *debugDiagnosticsFlag,
		},
		Monitoring: Monitoring{
			Metrics: Metrics{
				Enabled: *monitoringMetricsPath != "",
				Path:    *monitoringMetricsPath,
			},
			Trace: Trace{
				Enabled: *monitoringTraceURIFlag != "",
				URI:     *monitoringTraceURIFlag,
			},
		},
		FFmpeg: FFmpeg{
			AcceptLicense:   *ffmpegAcceptLicenseFlag,
			Path:            *ffmpegPathFlag,
			InstallOnDemand: *ffmpegInstallOnDemandFlag,
			SourceURL:       *ffmpegSourceURLFlag,
		},
		Thumbnails: Thumbnails{
			Enabled:   *thumbnailsEnabledFlag,
			CachePath: *thumbnailsCachePathFlag,
		},
		Write: Write{
			Enabled:        *writeEnabledFlag,
			AllowedOrigins: splitList(*writeAllowedOriginsFlag),
			Delete:         WriteDelete{Enabled: *writeDeleteEnabledFlag, Undo: *writeDeleteUndoFlag},
			Upload:         WriteUpload{Enabled: *writeUploadEnabledFlag, MaxBytes: *writeUploadMaxBytesFlag},
			Rename:         WriteRename{Enabled: *writeRenameEnabledFlag, Zone: *writeRenameZoneFlag},
			Mkdir:          WriteMkdir{Enabled: *writeMkdirEnabledFlag},
		},
		Auth: Auth{
			Username: *authUsernameFlag,
			Password: *authPasswordFlag,
			APIKey:   *authAPIKeyFlag,
		},
		WebDAV: WebDAV{
			Enabled:  *webDAVEnabledFlag,
			Path:     *webDAVPathFlag,
			ReadOnly: *webDAVReadOnlyFlag,
		},
		Security: Security{
			HideSecrets: *hideSecretsFlag,
		},
	}
	if err := conf.validate(); err != nil {
		return nil, err
	}
	return conf, nil
}

func serveList(paths string, servePaths string) ([]Serve, error) {
	pl := strings.Split(paths, ",")
	spl := strings.Split(servePaths, ",")

	if len(pl) != len(spl) {
		return []Serve{}, fmt.Errorf("-path and -servepath are different lengths")
	}

	sl := []Serve{}
	for i, p := range pl {
		sl = append(sl, Serve{
			Source:   p,
			Endpoint: spl[i],
		})
	}

	return sl, nil
}

// splitList splits a comma-separated list, trimming each item and dropping
// the empty ones. It returns nil for no items.
func splitList(s string) []string {
	var items []string
	for _, item := range strings.Split(s, ",") {
		if item = strings.TrimSpace(item); item != "" {
			items = append(items, item)
		}
	}
	return items
}
