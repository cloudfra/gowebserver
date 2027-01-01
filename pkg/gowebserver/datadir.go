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
	"flag"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"

	"gopkg.in/yaml.v3"
)

// defaultConfigFile is the configuration file used when -configfile names
// none and there is one.
const defaultConfigFile = "gowebserver.config.yaml"

// programFolder is the folder the program is in, "" when it can't be told. A
// variable for the tests, whose program is somewhere else.
var programFolder = func() string {
	program, err := os.Executable()
	if err != nil {
		return ""
	}
	// Of a link to the program, it's the program's own folder that has its
	// configuration.
	if target, err := filepath.EvalSymlinks(program); err == nil {
		program = target
	}
	return filepath.Dir(program)
}

// explicitFlags are the names of the flags given on the command line. A
// variable for the tests, which don't have one.
var explicitFlags = func() map[string]bool {
	set := map[string]bool{}
	flag.Visit(func(f *flag.Flag) { set[f.Name] = true })
	return set
}

// findConfigFile is the defaultConfigFile in the working directory or else
// beside the program, or "" without either.
func findConfigFile() string {
	dirs := []string{programFolder()}
	if cwd, err := os.Getwd(); err == nil {
		dirs = []string{cwd, programFolder()}
	}
	for _, dir := range dirs {
		if dir == "" {
			continue
		}
		file := filepath.Join(dir, defaultConfigFile)
		if info, err := os.Stat(file); err == nil && !info.IsDir() {
			return file
		}
	}
	return ""
}

// configuredDataDir is the dataDir of the configuration file at filePath, as
// an absolute path, or "" when it has none. A relative one is beside the
// file. What is wrong with the file is for loading it to say.
func configuredDataDir(filePath string) string {
	contents, err := os.ReadFile(filePath) // #nosec G304 -- the server's own configuration file
	if err != nil {
		return ""
	}
	var file struct {
		DataDir string `yaml:"dataDir"`
	}
	if err := yaml.Unmarshal(contents, &file); err != nil || file.DataDir == "" {
		return ""
	}
	if filepath.IsAbs(file.DataDir) {
		return file.DataDir
	}
	dir, err := filepath.Abs(filepath.Join(filepath.Dir(filePath), file.DataDir))
	if err != nil {
		return ""
	}
	return dir
}

// storeIn makes dir the place of what the server writes itself. That is only
// a default: a path given by a flag in explicit stays, and one in the
// configuration file is loaded over it. So does what is already stored at the
// default without dir, as long as dir doesn't have it: nothing is moved, and
// nobody finds a new empty store in place of their files.
func (c *Config) storeIn(dir string, explicit map[string]bool) {
	c.DataDir = dir
	place := func(name string, paths ...*string) {
		inDir := make([]string, len(paths))
		for i, p := range paths {
			inDir[i] = filepath.Join(dir, filepath.Base(*p))
		}
		for i, p := range paths {
			if exists(inDir[i]) {
				break
			}
			if exists(*p) {
				slog.Info("not in the data folder: still used where it is", "what", name, "path", *p, "dataDir", dir)
				return
			}
		}
		for i, p := range paths {
			*p = inDir[i]
		}
	}

	cert := &c.HTTPS.Certificate
	if !explicit["https.certificate.path"] && !explicit["https.certificate.privatekey"] {
		place("certificate", &cert.CertificateFilePath, &cert.PrivateKeyFilePath)
	}
	if !explicit["upload.path"] {
		place("uploads", &c.Upload.Source)
	}
	if !explicit["thumbnails.cachepath"] {
		cache := defaultThumbnailCachePath()
		if cache == "" {
			cache = "thumbnails.db"
		}
		place("thumbnails", &cache)
		c.Thumbnails.CachePath = cache
	}
}

// createDataDir makes conf's data folder, if it has one. It holds a private
// key, so only the user running the server gets in.
func createDataDir(conf *Config) error {
	if conf.DataDir == "" {
		return nil
	}
	if err := os.MkdirAll(conf.DataDir, 0o700); err != nil {
		return fmt.Errorf("cannot make the data folder, %w", err)
	}
	return nil
}
