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
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// loadFrom runs Load in the folder cwd, with the program in the folder program
// and the flags given (without their dash).
func loadFrom(t *testing.T, cwd, program string, flags map[string]string) (*Config, error) {
	t.Helper()
	t.Chdir(cwd)
	old := programFolder
	t.Cleanup(func() { programFolder = old })
	programFolder = func() string { return program }
	setFlags(t, flags)
	return Load()
}

// setFlags sets flags on the command line for the rest of the test.
func setFlags(t *testing.T, flags map[string]string) {
	t.Helper()
	old := explicitFlags
	t.Cleanup(func() { explicitFlags = old })
	explicitFlags = func() map[string]bool {
		set := map[string]bool{}
		for name := range flags {
			set[name] = true
		}
		return set
	}
	for name, value := range flags {
		target := map[string]*string{
			"configfile":             configFileFlag,
			"datadir":                dataDirFlag,
			"https.certificate.path": certificateFilePathFlag,
			"upload.path":            uploadPathFlag,
		}[name]
		oldValue := *target
		t.Cleanup(func() { *target = oldValue })
		*target = value
	}
}

// storage is where conf keeps what the server writes itself.
type storage struct {
	cert, key, thumbnails, uploads string
}

func storageOf(conf *Config) storage {
	return storage{
		cert:       conf.HTTPS.Certificate.CertificateFilePath,
		key:        conf.HTTPS.Certificate.PrivateKeyFilePath,
		thumbnails: conf.Thumbnails.CachePath,
		uploads:    conf.Upload.Source,
	}
}

func storageIn(dir string) storage {
	return storage{
		cert:       filepath.Join(dir, "web.cert"),
		key:        filepath.Join(dir, "web.key"),
		thumbnails: filepath.Join(dir, "thumbnails.db"),
		uploads:    filepath.Join(dir, "uploaded-files"),
	}
}

// todaysStorage is where all of it goes without a data folder.
var todaysStorage = storage{cert: "web.cert", key: "web.key", uploads: "uploaded-files"}

// emptyUserCache gives the test a user cache folder with nothing in it.
func emptyUserCache(t *testing.T) string {
	t.Helper()
	dir := mustTempDir(t)
	for _, name := range []string{"XDG_CACHE_HOME", "LocalAppData", "HOME"} {
		t.Setenv(name, dir)
	}
	return dir
}

func TestLoad_FindsTheConfigurationFile(t *testing.T) {
	cwd, program := mustTempDir(t), mustTempDir(t)

	conf, err := loadFrom(t, cwd, program, nil)
	mustNoError(t, err)
	expectEqual(t, "", conf.ConfigurationFile, "configuration file when there is none")
	expectEqual(t, todaysStorage, storageOf(conf), "storage without a configuration file")

	beside := filepath.Join(program, "gowebserver.config.yaml")
	writeFile(t, beside, "http:\n  port: 1111\n")
	conf, err = loadFrom(t, cwd, program, nil)
	mustNoError(t, err)
	expectEqual(t, beside, conf.ConfigurationFile, "configuration file beside the program")
	expectEqual(t, 1111, conf.HTTP.Port, "port beside the program")
	expectEqual(t, todaysStorage, storageOf(conf), "storage with a configuration file that has no dataDir")

	writeFile(t, filepath.Join(cwd, "gowebserver.config.yaml"), "http:\n  port: 2222\n")
	conf, err = loadFrom(t, cwd, program, nil)
	mustNoError(t, err)
	expectEqual(t, 2222, conf.HTTP.Port, "port in the working directory, which comes first")

	named := filepath.Join(mustTempDir(t), "other.yaml")
	writeFile(t, named, "http:\n  port: 3333\n")
	conf, err = loadFrom(t, cwd, program, map[string]string{"configfile": named})
	mustNoError(t, err)
	expectEqual(t, 3333, conf.HTTP.Port, "port in the file -configfile names")
	expectEqual(t, named, conf.ConfigurationFile, "the file -configfile names")
}

// TestLoad_FoundConfigurationFileIsBroken checks that the server doesn't
// start with the defaults instead of the file it found.
func TestLoad_FoundConfigurationFileIsBroken(t *testing.T) {
	cwd := mustTempDir(t)
	writeFile(t, filepath.Join(cwd, "gowebserver.config.yaml"), "http: [")
	if _, err := loadFrom(t, cwd, cwd, nil); err == nil || !strings.Contains(err.Error(), "gowebserver.config.yaml") {
		t.Errorf("got error %v, want one naming the file", err)
	}
}

func TestLoad_DataDir(t *testing.T) {
	emptyUserCache(t)
	home := mustTempDir(t)
	config := filepath.Join(home, "gowebserver.config.yaml")
	data := storageIn(filepath.Join(home, "data"))

	t.Run("beside the configuration file", func(t *testing.T) {
		writeFile(t, config, "dataDir: data\n")
		conf, err := loadFrom(t, mustTempDir(t), home, nil)
		mustNoError(t, err)
		expectEqual(t, filepath.Join(home, "data"), conf.DataDir, "data folder")
		expectEqual(t, data, storageOf(conf), "storage")
	})
	t.Run("a flag names a path", func(t *testing.T) {
		writeFile(t, config, "dataDir: data\n")
		conf, err := loadFrom(t, mustTempDir(t), home, map[string]string{"upload.path": "drop"})
		mustNoError(t, err)
		want := data
		want.uploads = "drop"
		expectEqual(t, want, storageOf(conf), "storage")
	})
	t.Run("the configuration file names paths", func(t *testing.T) {
		writeFile(t, config, "dataDir: data\nhttps:\n  certificate:\n    path: web.cert\n    privateKey: web.key\nthumbnails:\n  cachePath: \"memory:\"\n")
		conf, err := loadFrom(t, mustTempDir(t), home, nil)
		mustNoError(t, err)
		want := data
		want.cert, want.key, want.thumbnails = "web.cert", "web.key", "memory:"
		expectEqual(t, want, storageOf(conf), "storage")
	})
	t.Run("-datadir", func(t *testing.T) {
		empty := mustTempDir(t)
		conf, err := loadFrom(t, empty, empty, map[string]string{"datadir": "store"})
		mustNoError(t, err)
		expectEqual(t, storageIn(filepath.Join(mustGetwd(t), "store")), storageOf(conf), "storage")
	})
}

func mustGetwd(t *testing.T) string {
	t.Helper()
	dir, err := os.Getwd()
	mustNoError(t, err)
	return dir
}

// TestLoad_DataDirLeavesWhatThereIs turns the data folder on where the server
// has already run: what it stored goes on being used where it is.
func TestLoad_DataDirLeavesWhatThereIs(t *testing.T) {
	cache := emptyUserCache(t)
	home := mustTempDir(t)
	writeFile(t, filepath.Join(home, "gowebserver.config.yaml"), "dataDir: data\n")
	writeFile(t, filepath.Join(home, "web.cert"), "certificate")
	writeFile(t, filepath.Join(home, "web.key"), "key")
	writeFile(t, filepath.Join(home, "uploaded-files", "a.txt"), "upload")
	oldThumbnails := defaultThumbnailCachePath()
	if !strings.HasPrefix(oldThumbnails, cache) {
		t.Fatalf("the user cache is %s, not the test's", oldThumbnails)
	}
	writeFile(t, oldThumbnails, "thumbnails")

	conf, err := loadFrom(t, home, home, nil)
	mustNoError(t, err)
	expectEqual(t, storage{cert: "web.cert", key: "web.key", thumbnails: oldThumbnails, uploads: "uploaded-files"}, storageOf(conf), "storage where the files are")

	// Once they are moved, the data folder is what counts.
	data := storageIn(filepath.Join(home, "data"))
	mustNoError(t, os.Mkdir(filepath.Join(home, "data"), 0o750))
	mustNoError(t, os.Rename("web.cert", data.cert))
	mustNoError(t, os.Rename("web.key", data.key))
	mustNoError(t, os.Rename("uploaded-files", data.uploads))
	mustNoError(t, os.Rename(oldThumbnails, data.thumbnails))
	conf, err = loadFrom(t, home, home, nil)
	mustNoError(t, err)
	expectEqual(t, data, storageOf(conf), "storage after the move")
}

// TestCreateCertificate_InDataDir generates the certificate in a data folder
// that isn't there yet.
func TestCreateCertificate_InDataDir(t *testing.T) {
	emptyUserCache(t)
	home := mustTempDir(t)
	writeFile(t, filepath.Join(home, "gowebserver.config.yaml"), "dataDir: data\n")
	conf, err := loadFrom(t, home, home, nil)
	mustNoError(t, err)
	mustNoError(t, createDataDir(conf))
	mustNoError(t, createCertificate(conf))
	for _, name := range []string{"web.cert", "web.key"} {
		if !exists(filepath.Join(home, "data", name)) {
			t.Errorf("%s is not in the data folder", name)
		}
		if exists(filepath.Join(home, name)) {
			t.Errorf("%s is in the working directory", name)
		}
	}
}
