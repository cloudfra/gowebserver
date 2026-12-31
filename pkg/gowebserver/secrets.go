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
	"context"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"net/http"
	"slices"

	"github.com/cloudfra/ufs"
	"github.com/cloudfra/ufs/drivers/types"
	"github.com/cloudfra/ufs/drivers/wrappers/restrictfs"
)

// secretOptions is what security.hideSecrets keeps from being served: what the
// policy of [restrictfs] marks, and the server's own private keys and
// configuration file, whatever they are called. It's nil when conf leaves
// secrets served.
func secretOptions(conf *Config) *restrictfs.Options {
	if !conf.Security.HideSecrets {
		return nil
	}
	own := []string{
		conf.HTTPS.Certificate.PrivateKeyFilePath,
		conf.HTTPS.Certificate.RootPrivateKeyFilePath,
		conf.ConfigurationFile,
	}
	return &restrictfs.Options{
		Files: slices.DeleteFunc(own, func(name string) bool { return name == "" }),
	}
}

// withMounts is secrets for a tree with these mounts, whose own names don't
// count: someone asked for them to be served.
func withMounts(secrets *restrictfs.Options, mounts map[string]string) *restrictfs.Options {
	if secrets == nil {
		return nil
	}
	opts := *secrets
	opts.MountPoints = slices.Collect(maps.Keys(mounts))
	return &opts
}

// openServed opens the file system at fsSpec as it is served: without a way to
// what secrets restricts, or whole when secrets is nil.
func openServed(ctx context.Context, fsSpec string, secrets *restrictfs.Options) (types.SimpleFS, error) {
	opened, err := ufs.New(ctx, fsSpec)
	if err != nil || secrets == nil {
		return opened, err
	}
	inner, ok := opened.(types.FS)
	if !ok {
		return nil, errors.Join(fmt.Errorf("security.hideSecrets can't guard a %T", opened), opened.Close())
	}
	guarded, err := restrictfs.New(inner, *secrets)
	if err != nil {
		return nil, errors.Join(fmt.Errorf("security.hideSecrets: %w", err), opened.Close())
	}
	return guarded, nil
}

// openErrorStatus is the HTTP status for a served file or folder that can't be
// opened.
func openErrorStatus(err error) int {
	if errors.Is(err, fs.ErrPermission) {
		return http.StatusForbidden
	}
	return http.StatusInternalServerError
}
