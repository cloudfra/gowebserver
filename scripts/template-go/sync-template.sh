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

# Re-sync the "template-managed" files of a project back to the matching
# upstream template-go versions, so a repo created from this template can pick
# up template changes (new lint config, CI workflows, Makefile targets, ...)
# without hand-merging.
#
# In the target project it overwrites:
#   * every Makefile_*.mk the template ships  (Makefile and
#     Makefile_testassets.mk are preserved)
#   * every root dotfile config the template ships (e.g. .golangci.yml,
#     .yamllint.yml), plus codecov.yml, the one root tool config that is
#     not a dotfile
#   * .github/, copied over the project's own (.github/workflows/deploy-*.yaml
#     are preserved)
#   * the whole scripts/template-go/ directory (the standard scripts, this one
#     included)
#   * .opencode/, copied over the project's own (the template's agent skills
#     reach consumer repos and stay current, and a project's own skill under
#     it survives)
# with the upstream equivalents, and adds files it newly ships. Anything the
# template does not ship belongs to the project and survives the sync: a
# project's own Makefile_*.mk fragment (Makefile_web.mk and friends - see
# https://github.com/cloudfra/template-go/issues/187), an extra workflow, a
# skill of its own, a dotfile. The template takes such a file back only by
# retiring it by name in RETIRED below.
#
# Nothing else is deleted in those directories: a project customizes what
# lives in there, so a file the template retires is removed by name in
# RETIRED below instead: when the template retires a workflow, a skill or a
# Makefile fragment, its path gets listed here so every consumer drops it and
# the sync says which file went away.
#
# That includes .github/workflows/create-release.yaml, the tag-triggered
# release pipeline. Its release files are globs (build/release/*-linux_amd64
# and so on) that match every app in ALL_APPS, so it needs no per-project
# edits after the sync.
#
# Every other file directly under scripts/ (e.g. the CI hooks prepare-ci.sh
# and Initialize-CI.ps1), plus AGENTS.md, a few root dotfiles
# (.codespellignore and .gitignore) and the boilerplate docs (CODE_OF_CONDUCT,
# CONTRIBUTING and SECURITY), is the exception: it is copied in only when the
# target does not already have one and is never overwritten, because the whole
# point of those is to be customized - init-project.sh rewrites CONTRIBUTING
# and SECURITY for the new project, so overwriting them would undo that. A
# project can edit them freely and re-running the sync keeps its version. The
# one file under scripts/ the sync does remove is an unchanged leftover copy of
# a script that has since moved into scripts/template-go/ - a project that
# edited its copy, or that wrote its own script of the same name, keeps it.
#
# This is a HARD replace of everything the template ships: local edits to a
# shipped file are discarded and a project-specific version of it (e.g. a
# customized .golangci.yml) is clobbered. Prefer running it on a branch/PR,
# or with --dry-run first, so the change is reviewable.
#
# Nothing runs it for you: the template ships no workflow that syncs on a
# schedule, because reviewing a hard replace needs a pull request and a
# scheduled job can only open one with a long-lived token handed to a
# third-party action. Run it from a branch and open the pull request yourself.
#
# Usage: scripts/template-go/sync-template.sh [options]
#
# Safe to re-run: it converges on the source tree every time.

set -euo pipefail

# Defaults live here (not just in usage) so --help and the actual behavior
# always agree.
SCRIPT_SOURCE_REPO="git@github.com:cloudfra/template-go.git"
SCRIPT_SOURCE_REF="main"

# The standard scripts: always replaced wholesale by the sync.
STANDARD_DIR="scripts/template-go"
# Everything directly under here (outside STANDARD_DIR) is customizable.
SEED_DIR="scripts"
# Root files that are seeded like SEED_DIR rather than replaced like the
# other managed files: a project is expected to customize them, so the sync
# only copies them in when missing.
SEED_ROOT_FILES=(".codespellignore" ".gitignore" "AGENTS.md" "CODE_OF_CONDUCT.md" "CONTRIBUTING.md" "SECURITY.md")
# Root tool configs that the managed dotfile rule does not catch because
# they are not dotfiles, replaced wholesale like the dotfiles are: they hold
# no per-project values (the codecov token lives in the README badge, which
# init-project.sh clears).
MANAGED_ROOT_FILES=("codecov.yml")

# Files the template has retired, deleted from the target by name. This is
# how a managed file goes away: the sync keeps everything the template does
# not ship, because a project customizes what lives in .github/,
# scripts/template-go/ and .opencode/ and owns any Makefile_*.mk the template
# never shipped. Add the paths of a workflow, a skill (and any file that
# existed only for it), a root config or a Makefile fragment when the template
# stops shipping it.
RETIRED=(
  ".github/dependency-update-pr-body.md"
  ".github/template-sync-pr-body.md"
  ".github/workflows/dependency-update.yaml"
  ".github/workflows/template-sync.yaml"
  "scripts/template-go/existing-pathspecs.sh"
)

# --- argument parsing -------------------------------------------------------

usage() {
  cat >&2 <<EOF
Usage: $0 [options]

Sync template-managed files (Makefile_*.mk, root tool configs like
.golangci.yml and codecov.yml, .github/, scripts/template-go/ and
.opencode/) from upstream template-go into the target project. Files the
template ships are hard-replaced and files it newly ships are added; this
is safe to re-run. Files the template does not ship belong to the project
and survive: its own Makefile_*.mk fragments, extra workflows (all
.github/workflows/deploy-*.yaml are preserved regardless), its own skills
and dotfiles. A file the template retires - a workflow or skill it stops
shipping, for example - is deleted and reported by name. The files directly
under scripts/ (e.g. scripts/prepare-ci.sh, scripts/Initialize-CI.ps1),
AGENTS.md, .codespellignore, .gitignore and the boilerplate docs
(CODE_OF_CONDUCT, CONTRIBUTING and SECURITY) are added only when missing
and never overwritten.

Options:
  -s, --source DIR   Read upstream files from local DIR instead of cloning
  -r, --repo URL     Clone URL to use (default: $SCRIPT_SOURCE_REPO)
      --ref REF      Branch/tag to clone (default: $SCRIPT_SOURCE_REF)
  -t, --target DIR   Target project root (default: the project this script
                     sits in, i.e. two levels above scripts/template-go/)
  -n, --dry-run      Print the changes without touching anything
  -h, --help         Show this help

Environment overrides: TEMPLATE_GO_DIR, TEMPLATE_GO_REPO, TEMPLATE_GO_REF.
Requires git (only when not using --source).
EOF
}

TEMPLATE_GO_DIR="${TEMPLATE_GO_DIR:-}"
TEMPLATE_GO_REPO="${TEMPLATE_GO_REPO:-$SCRIPT_SOURCE_REPO}"
TEMPLATE_GO_REF="${TEMPLATE_GO_REF:-$SCRIPT_SOURCE_REF}"
TARGET=""
DRY_RUN=false

while [[ $# -gt 0 ]]; do
  case "$1" in
    -s | --source)
      TEMPLATE_GO_DIR="${2:?value required for $1}"
      shift 2
      ;;
    -r | --repo)
      TEMPLATE_GO_REPO="${2:?value required for $1}"
      shift 2
      ;;
    --ref)
      TEMPLATE_GO_REF="${2:?value required for $1}"
      shift 2
      ;;
    -t | --target)
      TARGET="${2:?value required for $1}"
      shift 2
      ;;
    -n | --dry-run)
      DRY_RUN=true
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage
      exit 1
      ;;
  esac
done

# --- resolve target ---------------------------------------------------------

if [[ -z "$TARGET" ]]; then
  # This script is expected to live in <project>/scripts/template-go/, so the
  # target is two levels above the directory that holds it.
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  TARGET="$(dirname "$(dirname "$SCRIPT_DIR")")"
fi
if [[ ! -d "$TARGET" ]]; then
  echo "Target project root not found: $TARGET" >&2
  exit 1
fi
TARGET="$(cd "$TARGET" && pwd)"
TARGET="${TARGET%/}"

# --- resolve source ---------------------------------------------------------

# Scratch space for the upstream clone and for the files preserved across the
# .github/ replacement.
SYNC_TMP="$(mktemp -d)"
cleanup() {
  if [[ -n "${SYNC_TMP:-}" && -d "${SYNC_TMP:-}" ]]; then
    rm -rf -- "$SYNC_TMP"
  fi
  return 0
}
trap cleanup EXIT INT TERM

CLONED=false
SOURCE="$TEMPLATE_GO_DIR"
if [[ -n "$SOURCE" ]]; then
  if [[ ! -d "$SOURCE" ]]; then
    echo "Source directory not found: $SOURCE" >&2
    exit 1
  fi
else
  if ! command -v git >/dev/null 2>&1; then
    echo "git is required to clone the upstream template (or pass --source DIR)." >&2
    exit 1
  fi
  SRC_CLONE="$SYNC_TMP/template-go"
  echo "Fetching upstream template: $TEMPLATE_GO_REPO @ $TEMPLATE_GO_REF"
  git clone --quiet --depth 1 --branch "$TEMPLATE_GO_REF" "$TEMPLATE_GO_REPO" "$SRC_CLONE"
  SOURCE="$SRC_CLONE"
  CLONED=true
fi
SOURCE="$(cd "$SOURCE" && pwd)"
SOURCE="${SOURCE%/}"

# The source must actually look like a template-go tree before we delete
# anything in the target.
if [[ ! -f "$SOURCE/Makefile" ]]; then
  echo "Source doesn't look like a template-go tree (no Makefile in $SOURCE)." >&2
  exit 1
fi

# Guard against deleting the target's managed files and then reading the very
# same ones back from the same tree.
if [[ "$SOURCE" == "$TARGET" ]]; then
  echo "Source and target are the same directory: $TARGET" >&2
  echo "Refusing to clobber itself. Pass a different --source." >&2
  exit 1
fi

echo "Target : $TARGET"
echo "Source : $SOURCE"
if [[ "$DRY_RUN" == true ]]; then
  echo "(dry run - no changes will be made)"
fi
echo

# --- discover the managed file sets ----------------------------------------

# list_managed_files ROOT prints the managed regular files directly under ROOT
# as bare relative paths (no leading ./), one per line:
#   Makefile_*.mk   (excluding Makefile_testassets.mk)
#   root tool configs (the dotfiles, e.g. .golangci.yml, plus the explicitly
#                     listed MANAGED_ROOT_FILES, e.g. codecov.yml)
# .git and .github are excluded (.github is synced as a directory instead),
# as are SEED_ROOT_FILES (seeded instead).
list_managed_files() {
  local root="$1" f
  local includes=(-name 'Makefile_*.mk' -o -name '.*')
  local excludes=()
  for f in "${SEED_ROOT_FILES[@]}"; do
    excludes+=(! -name "$f")
  done
  for f in "${MANAGED_ROOT_FILES[@]}"; do
    includes+=(-o -name "$f")
  done
  ( cd "$root" && find . -maxdepth 1 -type f \( "${includes[@]}" \) ! -name 'Makefile_testassets.mk' ! -name '.git' ! -name '.github' "${excludes[@]}" )
}

# list_seed_files ROOT prints the SEED_ROOT_FILES present in ROOT and the
# regular files directly under ROOT/SEED_DIR (so not the standard scripts in
# STANDARD_DIR) as paths relative to ROOT.
list_seed_files() {
  local root="$1" f
  for f in "${SEED_ROOT_FILES[@]}"; do
    if [[ -f "$root/$f" ]]; then
      echo "$f"
    fi
  done
  if [[ -d "$root/$SEED_DIR" ]]; then
    ( cd "$root" && find "$SEED_DIR" -maxdepth 1 -type f | LC_ALL=C sort )
  fi
}

# list_preserved_files ROOT prints the project-owned workflows that survive
# the .github/ replacement, as paths relative to ROOT.
list_preserved_files() {
  local root="$1"
  if [[ -d "$root/.github/workflows" ]]; then
    ( cd "$root" && find .github/workflows -maxdepth 1 -type f -name 'deploy-*.yaml' | LC_ALL=C sort )
  fi
}

declare -A T_SET=() S_SET=()
TARGET_FILES=()
SOURCE_FILES=()

while IFS= read -r f; do
  f="${f#./}"
  [[ -n "$f" ]] || continue
  TARGET_FILES+=("$f")
  T_SET["$f"]=1
done < <(list_managed_files "$TARGET")

while IFS= read -r f; do
  f="${f#./}"
  [[ -n "$f" ]] || continue
  SOURCE_FILES+=("$f")
  S_SET["$f"]=1
done < <(list_managed_files "$SOURCE")

T_HAS_GITHUB=0
S_HAS_GITHUB=0
[[ -d "$TARGET/.github" ]] && T_HAS_GITHUB=1
[[ -d "$SOURCE/.github" ]] && S_HAS_GITHUB=1

T_HAS_STANDARD=0
S_HAS_STANDARD=0
[[ -d "$TARGET/$STANDARD_DIR" ]] && T_HAS_STANDARD=1
[[ -d "$SOURCE/$STANDARD_DIR" ]] && S_HAS_STANDARD=1

T_HAS_OPENCODE=0
S_HAS_OPENCODE=0
[[ -d "$TARGET/.opencode" ]] && T_HAS_OPENCODE=1
[[ -d "$SOURCE/.opencode" ]] && S_HAS_OPENCODE=1

# --- compute the plan -------------------------------------------------------

ADD=()
UPDATE=()
SEED=()
KEEP=()
PRESERVE=()
LEGACY=()

# Seed files are per-project customization points, so they are treated
# differently from everything above: copied in only when the target has no
# copy of its own, and never overwritten once it does.
while IFS= read -r f; do
  [[ -n "$f" ]] || continue
  if [[ -e "$TARGET/$f" ]]; then
    KEEP+=("$f")
  else
    SEED+=("$f")
  fi
done < <(list_seed_files "$SOURCE")

# Projects synced before the standard scripts moved into STANDARD_DIR still
# have stale copies directly under SEED_DIR. The workflows only call the
# STANDARD_DIR copies now, so the old ones are removed rather than left to
# drift - but only while they are still the file that moved. Sharing a name
# with a standard script is not evidence of a stale copy: node-service's
# scripts/publish-release.sh copies its VM image to its own bucket, its
# workflows call that path, and it never was the template's script of that
# name. Only an unchanged copy is stale, so that is what is compared.
if (( S_HAS_STANDARD )); then
  while IFS= read -r f; do
    [[ -n "$f" ]] || continue
    legacy="$SEED_DIR/$(basename "$f")"
    if [[ -f "$TARGET/$legacy" && ! -f "$SOURCE/$legacy" ]]; then
      if cmp -s "$TARGET/$legacy" "$SOURCE/$f"; then
        LEGACY+=("$legacy")
      else
        KEEP+=("$legacy")
      fi
    fi
  done < <(cd "$SOURCE" && find "$STANDARD_DIR" -maxdepth 1 -type f | LC_ALL=C sort)
fi

if (( T_HAS_GITHUB )); then
  while IFS= read -r f; do
    [[ -n "$f" ]] || continue
    PRESERVE+=("$f")
  done < <(list_preserved_files "$TARGET")
fi

# A target file the source does not ship is the project's own - a Makefile
# fragment, an extra dotfile - so it is kept, not deleted: RETIRED is the
# only way the template takes a file back.
for f in "${TARGET_FILES[@]}"; do
  if [[ -n "${S_SET["$f"]:-}" ]]; then
    UPDATE+=("$f")
  else
    KEEP+=("$f")
  fi
done
for f in "${SOURCE_FILES[@]}"; do
  if [[ -z "${T_SET["$f"]:-}" ]]; then
    ADD+=("$f")
  fi
done

# --- apply (or dry-run) -----------------------------------------------------

# act ACTION LABEL prints the label under --dry-run; otherwise performs it.
act() {
  local action="$1" label="$2"
  if [[ "$DRY_RUN" == true ]]; then
    printf '  %-7s %s\n' "$action" "$label"
    return 0
  fi
  case "$action" in
    add | update)
      cp -a -- "$SOURCE/$label" "$TARGET/$label"
      ;;
    seed)
      # A fresh project may not have a scripts/ directory yet.
      mkdir -p -- "$(dirname "$TARGET/$label")"
      cp -a -- "$SOURCE/$label" "$TARGET/$label"
      ;;
    keep | preserve)
      # Printed in both modes: it tells the caller that a file they are
      # expected to customize survived the sync untouched.
      printf '  %-7s %s\n' "$action" "$label"
      ;;
    delete)
      rm -rf -- "${TARGET:?}/$label"
      ;;
    replace)
      # Whole-directory replacement (used for scripts/template-go/).
      # Removing before copying gives every file a new inode, which is what
      # lets this script replace its own running copy: bash keeps reading
      # the old, now unlinked, file.
      rm -rf -- "${TARGET:?}/$label"
      mkdir -p -- "$(dirname "$TARGET/$label")"
      cp -a -- "$SOURCE/$label" "$TARGET/$label"
      ;;
    merge)
      # Whole-directory copy onto the target's (used for .github/ and
      # .opencode/): the files the template ships are overwritten with the
      # upstream ones, and the files only the project has - an extra
      # workflow, a skill of its own - are kept. The template removes one
      # of its files only through RETIRED.
      mkdir -p -- "$TARGET/$label"
      cp -a -- "$SOURCE/$label"/. "$TARGET/$label"/
      ;;
  esac
}

# delete_retired_files removes the RETIRED paths from the target, by name and
# before the wholesale replacements. Under --dry-run act prints them; in a
# real run this prints them, so a project always sees which file the template
# took away instead of finding it in a diff afterwards.
delete_retired_files() {
  local f
  for f in "${RETIRED[@]}"; do
    if [[ -e "$TARGET/$f" ]]; then
      [[ "$DRY_RUN" == true ]] || printf '  %-7s %s\n' delete "$f"
      act delete "$f"
    fi
  done
}

# stash_preserved / restore_preserved carry PRESERVE across the .github/
# merge, so a deploy-*.yaml survives even if the template someday ships a
# file of that name. Under --dry-run there is nothing to carry.
stash_preserved() {
  local f
  [[ "$DRY_RUN" == true ]] && return 0
  for f in ${PRESERVE[@]+"${PRESERVE[@]}"}; do
    mkdir -p -- "$(dirname "$SYNC_TMP/preserve/$f")"
    cp -a -- "$TARGET/$f" "$SYNC_TMP/preserve/$f"
  done
}
restore_preserved() {
  local f
  for f in ${PRESERVE[@]+"${PRESERVE[@]}"}; do
    act preserve "$f"
    [[ "$DRY_RUN" == true ]] && continue
    mkdir -p -- "$(dirname "$TARGET/$f")"
    cp -a -- "$SYNC_TMP/preserve/$f" "$TARGET/$f"
  done
}

echo "Plan:"
for f in ${ADD[@]+"${ADD[@]}"}; do
  act add "$f"
done
for f in ${UPDATE[@]+"${UPDATE[@]}"}; do
  act update "$f"
done
for f in ${LEGACY[@]+"${LEGACY[@]}"}; do
  act delete "$f"
done
for f in ${SEED[@]+"${SEED[@]}"}; do
  act seed "$f"
done
for f in ${KEEP[@]+"${KEEP[@]}"}; do
  act keep "$f"
done
delete_retired_files
if (( S_HAS_STANDARD )); then
  act replace "$STANDARD_DIR"
elif (( T_HAS_STANDARD )); then
  act delete "$STANDARD_DIR"
fi
stash_preserved
if (( S_HAS_GITHUB )); then
  act merge ".github"
elif (( T_HAS_GITHUB )); then
  act delete ".github"
fi
restore_preserved
if (( S_HAS_OPENCODE )); then
  act merge ".opencode"
elif (( T_HAS_OPENCODE )); then
  act delete ".opencode"
fi
echo

echo "Done."
if [[ "$DRY_RUN" != true ]]; then
  echo "Review the changes (e.g. 'git status' / 'git diff') and commit if they look right."
fi
if [[ "$CLONED" == true ]]; then
  echo "(cleaned up temporary clone)"
fi
