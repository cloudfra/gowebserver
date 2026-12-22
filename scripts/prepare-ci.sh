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
# Whether a runner is prepared is told by the commands the build runs: a
# runner that has them all is left alone, any other gets the whole
# installation for its distribution. It expects a Debian or Ubuntu
# runner; on another distribution it says so without failing.
#
# scripts/template-go/sync-template.sh copies this file into a project only
# when the project does not already have one and never overwrites an
# existing copy, so anything added below survives a template re-sync. A
# non-zero exit status fails the job, which is the intended way to make a
# prerequisite failure visible.

set -euo pipefail

# What the build needs from the distribution, in the same order: the
# commands it runs, and the package that gives each one on Ubuntu and on
# Debian. p7zip-full is 7z, which the release after Ubuntu 24.04 calls
# 7zip instead, so whether a runner is ready is told by the commands, not
# the package names. Add a prerequisite to all three lists at once.
COMMANDS=(7z lz4 rar unrar)
UBUNTU_PACKAGES=(p7zip-full lz4 rar unrar)
DEBIAN_PACKAGES=(p7zip-full lz4 rar unrar)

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

# Whether the runner has what the build needs: every command of COMMANDS
# to be found. Any command missing, or a check that can't answer, means
# it isn't ready, and the whole installation runs instead.
all_present() {
  local cmd
  for cmd in "${COMMANDS[@]}"; do
    command -v "$cmd" >/dev/null 2>&1 || return 1
  done
}

# The whole installation on Ubuntu: rar comes from multiverse, so the
# sources come first and apt reads them again after.
prepare_ubuntu() {
  as_root apt-get update
  as_root apt-get -y -q install software-properties-common
  as_root add-apt-repository -y universe
  as_root add-apt-repository -y multiverse
  as_root apt-get update
  as_root apt-get -y -q install "$@"
}

# The whole installation on Debian: rar comes from contrib and non-free,
# which the runner's image is expected to have in its sources already.
prepare_debian() {
  as_root apt-get update
  as_root apt-get -y -q install "$@"
}

main() {
  if all_present; then
    echo "prepare-ci.sh: the build's prerequisites are already there"
    return
  fi
  local ids
  ids=$(distro_ids) || ids=""
  case $ids in
    *ubuntu*)
      echo "prepare-ci.sh: installing ${UBUNTU_PACKAGES[*]}"
      prepare_ubuntu "${UBUNTU_PACKAGES[@]}"
      ;;
    *debian*)
      echo "prepare-ci.sh: installing ${DEBIAN_PACKAGES[*]}"
      prepare_debian "${DEBIAN_PACKAGES[@]}"
      ;;
    *)
      # No apt to run here: a runner this doesn't know is left as it is.
      echo "prepare-ci.sh: not a Debian or Ubuntu runner, nothing to do"
      ;;
  esac
}

main "$@"
