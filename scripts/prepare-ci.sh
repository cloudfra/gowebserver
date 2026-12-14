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

# Per-project CI preparation hook for Linux and macOS jobs.
#
# The CI workflow runs this immediately before "make system-info" in the
# build-linux job (see .github/workflows/deploy.yaml) and the build-release
# job (see .github/workflows/create-release.yaml), so it is the place to
# install or configure whatever a specific project needs on its runners:
# distribution packages, extra toolchain, runner-local fixes.
#
# It is idempotent: it checks what the runner already has before touching
# apt, so a second run on a prepared runner changes nothing. It expects a
# Debian or Ubuntu runner; on another distribution it says so without
# failing.
#
# scripts/template-go/sync-template.sh copies this file into a project only
# when the project does not already have one and never overwrites an
# existing copy, so anything added below survives a template re-sync. A
# non-zero exit status fails the job, which is the intended way to make a
# prerequisite failure visible.

set -euo pipefail

# The commands the build runs, and the packages they come from on each
# distribution, in the same order as COMMANDS: a package is needed when
# its command is not on PATH. Add a prerequisite to all three lists at
# once.
COMMANDS=(7z lz4 rar unrar)
UBUNTU_PACKAGES=(p7zip-full lz4 rar unrar)
DEBIAN_PACKAGES=(p7zip-full lz4 rar unrar)

# The apt components Ubuntu keeps these in: rar comes from multiverse,
# the rest from universe or the default ones.
UBUNTU_COMPONENTS=(universe multiverse)

# Run a command as root, going through sudo only when we are not root.
as_root() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  else
    sudo "$@"
  fi
}

# Print the ID and ID_LIKE fields of /etc/os-release, with the quotes
# taken out.
distro_ids() {
  grep -hE '^(ID|ID_LIKE)=' /etc/os-release 2>/dev/null | tr -d '"'
}

# Print the packages from "$@" that are needed: those whose own command,
# at the same position in COMMANDS, is not on PATH.
missing_packages() {
  local -a packages=("$@")
  local i
  for i in "${!COMMANDS[@]}"; do
    if ! command -v "${COMMANDS[i]}" >/dev/null 2>&1; then
      printf '%s\n' "${packages[i]}"
    fi
  done
}

# apt-get update and install the packages from "$@" that are still
# missing. Says so and does nothing when they are all there.
install_missing() {
  local -a missing=()
  mapfile -t missing < <(missing_packages "$@")
  if [ "${#missing[@]}" -eq 0 ]; then
    echo "prepare-ci.sh: every prerequisite is already available"
    return
  fi
  echo "prepare-ci.sh: installing ${missing[*]}"
  as_root apt-get update
  as_root apt-get -y -q install "${missing[@]}"
}

# Enable the Ubuntu apt components that are not in the sources yet,
# getting add-apt-repository from software-properties-common only when
# it isn't there already.
enable_ubuntu_components() {
  local component
  local -a need=()
  for component in "${UBUNTU_COMPONENTS[@]}"; do
    if ! grep -qs "$component" /etc/apt/sources.list /etc/apt/sources.list.d/*; then
      need+=("$component")
    fi
  done
  if [ "${#need[@]}" -eq 0 ]; then
    return
  fi
  if ! command -v add-apt-repository >/dev/null 2>&1; then
    as_root apt-get -y -q install software-properties-common
  fi
  for component in "${need[@]}"; do
    as_root add-apt-repository -y "$component"
  done
}

prepare_ubuntu() {
  enable_ubuntu_components
  install_missing "${UBUNTU_PACKAGES[@]}"
}

# Debian keeps rar in contrib/non-free, but rewriting a runner's sources
# is left to the runner image; the install below fails loudly when a
# package really is unavailable.
prepare_debian() {
  install_missing "${DEBIAN_PACKAGES[@]}"
}

main() {
  local ids
  ids=$(distro_ids)
  case $ids in
    *ubuntu*) prepare_ubuntu ;;
    *debian*) prepare_debian ;;
    *)
      echo "prepare-ci.sh: not a Debian or Ubuntu runner, nothing to do"
      ;;
  esac
}

main "$@"
