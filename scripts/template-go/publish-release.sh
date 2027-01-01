#!/usr/bin/env bash
#
# Copyright 2026 Cloudfra
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

# Copies a release to a Google Cloud Storage bucket, under
# releases/<repository name>/<tag>/. It never replaces a file, so SHA256SUMS on
# the GitHub release can be compared with a copy that did not change since.
#
# create-release.yaml runs it with gcloud signed in. The account needs to create
# objects, and to read them when the job runs again.
#
# Usage: RELEASE_BUCKET=<bucket> scripts/template-go/publish-release.sh

set -euo pipefail

readonly DIRECTORY="gs://${RELEASE_BUCKET}/releases/${GITHUB_REPOSITORY#*/}/${GITHUB_REF_NAME}"
# Uploading in parts needs the right to delete them.
export CLOUDSDK_STORAGE_PARALLEL_COMPOSITE_UPLOAD_ENABLED=False

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
for file in build/packages/release.tar.gz build/release/SHA256SUMS; do
  url="${DIRECTORY}/$(basename "${file}")"
  if gcloud storage cp --if-generation-match=0 "${file}" "${url}"; then
    continue
  fi
  # When the job runs again, the same file can be there already.
  if ! gcloud storage cat "${url}" | cmp - "${file}"; then
    echo "Error: could not publish ${url}, or it holds another file." >&2
    exit 1
  fi
done
