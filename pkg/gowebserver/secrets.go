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
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"

	"github.com/cloudfra/ufs/drivers/wrappers/keyguardfs"
)

// secretNames are the names a secret goes by, as [path.Match] patterns in
// lower case. A file is a secret when its name, or that of a folder it is in,
// matches one.
var secretNames = append(slices.Clone(keyguardfs.DefaultPatterns),
	"*.ppk", ".gnupg", ".aws", ".kube", ".netrc", "_netrc", ".pgpass", ".git-credentials", ".htpasswd")

// privateKeyText is what a file holding a private key in text says it is: in
// PEM, or as PuTTY and age write it.
var privateKeyText = regexp.MustCompile(`-----BEGIN [A-Z0-9 ]*PRIVATE KEY|PuTTY-User-Key-File-|AGE-SECRET-KEY-`)

// privateKeyMaxSize is the largest file read to look for privateKeyText. Keys
// are far smaller; it's what a media file costs nothing for.
const privateKeyMaxSize = 64 << 10

// secretGuard says which of the served files are secrets, for the option
// security.hideSecrets. It decides by three things: the names a path goes
// through, the file the path leads to on the disk (which sees through links,
// and through Windows' other spellings of a name), and whether that file is
// one of the server's own secrets, whatever it is called.
type secretGuard struct {
	// own are the paths of the server's private keys and configuration file.
	// They are looked up on each use: a renewed key is another file.
	own []string
	// mounts maps a mount point in the served tree ("" for the root) to the
	// local folder there, or to "" when it isn't one (an archive, git).
	mounts map[string]string
}

// newSecretGuard guards a tree made of sources by mount point (as
// [Serve]'s), and is nil when conf leaves secrets served.
func newSecretGuard(conf *Config, sources map[string]string) *secretGuard {
	if !conf.Security.HideSecrets {
		return nil
	}
	g := &secretGuard{mounts: map[string]string{}}
	for _, own := range []string{
		conf.HTTPS.Certificate.PrivateKeyFilePath,
		conf.HTTPS.Certificate.RootPrivateKeyFilePath,
		conf.ConfigurationFile,
	} {
		if own != "" {
			g.own = append(g.own, own)
		}
	}
	for mount, source := range sources {
		g.mounts[strings.Trim(mount, "/")] = localFolder(source)
	}
	return g
}

// localFolder is the absolute path of source when it's a local folder, by
// path or by file: URI, and "" otherwise.
func localFolder(source string) string {
	if isSupportedGit(source) || isSupportedHTTP(source) {
		return ""
	}
	if uri, ok := strings.CutPrefix(source, "file:"); ok {
		uri, _, _ = strings.Cut(uri, "?")
		source = strings.TrimPrefix(uri, "//")
		if runtime.GOOS == "windows" {
			source = strings.TrimPrefix(source, "/") // file:///C:/...
		}
	}
	abs, err := filepath.Abs(source)
	if err != nil {
		return ""
	}
	if fi, err := os.Stat(abs); err != nil || !fi.IsDir() {
		return ""
	}
	return abs
}

// resolve splits name into the local folder mounted closest above it ("" for
// none) and the rest of the path, "." for the mount itself.
func (g *secretGuard) resolve(name string) (folder, rest string) {
	folder, rest = g.mounts[""], name
	longest := 0
	for mount, dir := range g.mounts {
		if len(mount) <= longest {
			continue
		}
		if name == mount {
			return dir, "."
		}
		if under, ok := strings.CutPrefix(name, mount+"/"); ok {
			folder, rest, longest = dir, under, len(mount)
		}
	}
	return folder, rest
}

// hides reports whether name, a path in the served tree, is a secret or in a
// folder of them.
func (g *secretGuard) hides(name string) bool {
	folder, rest := g.resolve(name)
	if rest == "." {
		return false // served because someone asked for it, whatever its name
	}
	if isSecretPath(rest) {
		return true
	}
	if folder == "" {
		return false
	}
	local := filepath.Join(folder, filepath.FromSlash(rest))
	if info, err := os.Stat(local); err == nil && sameAsAny(info, g.ownFiles()) { // #nosec G703 -- only asks which file it is, to refuse it
		return true
	}
	led := realPath(local)
	if inside, err := filepath.Rel(realPath(folder), led); err == nil && filepath.IsLocal(inside) {
		return isSecretPath(inside)
	}
	return isSecretPath(led)
}

// visible are the entries of dir, a folder that isn't hidden itself, without
// the secrets.
func (g *secretGuard) visible(dir string, entries []fs.DirEntry) []fs.DirEntry {
	own := g.ownFiles()
	return slices.DeleteFunc(slices.Clone(entries), func(e fs.DirEntry) bool {
		name := path.Join(dir, e.Name())
		folder, rest := g.resolve(name)
		if rest == "." {
			return false
		}
		if isSecretPath(e.Name()) {
			return true
		}
		if folder == "" {
			return false
		}
		info, err := os.Lstat(filepath.Join(folder, filepath.FromSlash(rest)))
		if err != nil {
			return false
		}
		if info.Mode()&fs.ModeSymlink != 0 {
			return g.hides(name)
		}
		return sameAsAny(info, own)
	})
}

// ownFiles are the server's own secrets as they are on the disk now.
func (g *secretGuard) ownFiles() []fs.FileInfo {
	var files []fs.FileInfo
	for _, own := range g.own {
		if info, err := os.Stat(own); err == nil { // #nosec G703 -- a path from the configuration
			files = append(files, info)
		}
	}
	return files
}

func sameAsAny(info fs.FileInfo, files []fs.FileInfo) bool {
	return slices.ContainsFunc(files, func(f fs.FileInfo) bool { return os.SameFile(info, f) })
}

// isSecretPath reports whether a component of p has one of secretNames.
func isSecretPath(p string) bool {
	return slices.ContainsFunc(strings.FieldsFunc(p, func(r rune) bool { return r == '/' || r == '\\' }), func(name string) bool {
		name = foldName(name)
		return slices.ContainsFunc(secretNames, func(pattern string) bool {
			ok, err := path.Match(pattern, name)
			return ok && err == nil
		})
	})
}

// foldName is the name a file system may open for name: Windows ignores dots
// and spaces at the end and what follows a colon (a stream of the file), and
// it and macOS ignore case. Going through upper case also folds the letters
// that only match in it, such as the long s.
func foldName(name string) string {
	name, _, _ = strings.Cut(name, ":")
	return strings.ToLower(strings.ToUpper(strings.TrimRight(name, ". ")))
}

// realPath is p with its links followed and, on Windows, its short names
// (ID_ED2~1) written out. What doesn't exist on the disk, such as a path
// inside an archive, is kept as it is below the part that does.
func realPath(p string) string {
	rest := ""
	for dir := p; ; dir = filepath.Dir(dir) {
		if found, err := filepath.EvalSymlinks(dir); err == nil {
			return filepath.Join(found, rest)
		}
		if archive, ok := strings.CutSuffix(dir, nestedDirSuffix); ok {
			if found, err := filepath.EvalSymlinks(archive); err == nil {
				return filepath.Join(found+nestedDirSuffix, rest)
			}
		}
		if dir == filepath.Dir(dir) {
			return p
		}
		rest = filepath.Join(filepath.Base(dir), rest)
	}
}
