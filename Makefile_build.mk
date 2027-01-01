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

include Makefile_core.mk
include Makefile_proto.mk
include Makefile_toolchain.mk
include Makefile_testassets.mk

DOCKER_PUSH = --push

GO_WITH_PROXY = go
GO = GOPROXY=off go
GO_RACE=-race

DOCKER = docker
TAR = tar

GO_TEST_COUNT = 25

ifeq ($(PRODUCTION), 1)
	IGNORE_LINT_CHECK =
else
	IGNORE_LINT_CHECK = -
endif

ifeq ($(origin LINUX_PLATFORMS),undefined)
LINUX_PLATFORMS = linux/386 linux/amd64 linux/arm/v5 linux/arm/v6 linux/arm/v7 linux/arm64 linux/loong64 linux/s390x linux/ppc64 linux/ppc64le linux/riscv64 linux/mips64le linux/mips linux/mipsle linux/mips64
endif
ifeq ($(origin ANDROID_PLATFORMS),undefined)
# android/386, android/amd64 and android/arm require cgo external linking with
# the Android NDK (see ANDROID_NDK in Makefile_toolchain.mk), which is only
# wired up for linux/amd64 hosts. The NDK targets ARMv7 and newer
# (armeabi-v7a), so android/arm/v5 and v6 can't be built.
ifeq ($(ENABLE_MOBILE_BUILDS), 1)
ifeq ($(HOST_PLATFORM),linux_amd64)
ANDROID_PLATFORMS = android/arm64 android/386 android/amd64 android/arm/v7
else
ANDROID_PLATFORMS = android/arm64
endif
endif
endif
ifeq ($(origin WINDOWS_PLATFORMS),undefined)
WINDOWS_PLATFORMS = windows/386 windows/amd64 windows/arm64
endif
ifeq ($(origin IOS_PLATFORMS),undefined)
# ios/amd64 (the simulator) links without cgo as a non-PIE executable (see
# GO_BUILD_FLAGS below). ios/arm64 requires cgo with Xcode's clang and the
# iOS SDK, so it needs a macOS host and isn't built.
IOS_PLATFORMS = ios/amd64
endif
ifeq ($(origin DARWIN_PLATFORMS),undefined)
DARWIN_PLATFORMS = darwin/amd64 darwin/arm64
endif
ifeq ($(origin DRAGONFLY_PLATFORMS),undefined)
DRAGONFLY_PLATFORMS = dragonfly/amd64
endif
ifeq ($(origin FREEBSD_PLATFORMS),undefined)
FREEBSD_PLATFORMS = freebsd/386 freebsd/amd64 freebsd/arm/v5 freebsd/arm/v6 freebsd/arm/v7 freebsd/arm64
endif
ifeq ($(origin NETBSD_PLATFORMS),undefined)
NETBSD_PLATFORMS = netbsd/amd64 netbsd/arm64 netbsd/386 netbsd/arm/v5 netbsd/arm/v6 netbsd/arm/v7
endif
ifeq ($(origin OPENBSD_PLATFORMS),undefined)
OPENBSD_PLATFORMS = openbsd/386 openbsd/amd64 openbsd/arm/v5 openbsd/arm/v6 openbsd/arm/v7 openbsd/arm64 openbsd/ppc64 openbsd/riscv64
endif
ifeq ($(origin PLAN9_PLATFORMS),undefined)
PLAN9_PLATFORMS = plan9/386 plan9/amd64 plan9/arm/v5 plan9/arm/v6 plan9/arm/v7
endif
ifeq ($(origin SOLARIS_PLATFORMS),undefined)
SOLARIS_PLATFORMS = solaris/amd64
endif
ifeq ($(origin JS_PLATFORMS),undefined)
JS_PLATFORMS = js/wasm
endif
ifeq ($(origin WASIP1_PLATFORMS),undefined)
WASIP1_PLATFORMS = wasip1/wasm
endif
ifeq ($(origin ILLUMOS_PLATFORMS),undefined)
ILLUMOS_PLATFORMS = illumos/amd64
endif
ifeq ($(origin AIX_PLATFORMS),undefined)
AIX_PLATFORMS = aix/ppc64
endif
MAIN_PLATFORMS = windows/amd64 linux/amd64 linux/arm64
ifeq ($(origin RELEASE_PLATFORMS),undefined)
RELEASE_PLATFORMS = linux/amd64 linux/arm64 windows/amd64 windows/arm64 darwin/arm64
endif
NICHE_PLATFORMS = $(JS_PLATFORMS) $(WASIP1_PLATFORMS) $(ILLUMOS_PLATFORMS) $(AIX_PLATFORMS) $(ANDROID_PLATFORMS) $(DARWIN_PLATFORMS) $(IOS_PLATFORMS) $(DRAGONFLY_PLATFORMS) $(FREEBSD_PLATFORMS) $(NETBSD_PLATFORMS) $(OPENBSD_PLATFORMS) $(PLAN9_PLATFORMS) $(SOLARIS_PLATFORMS)
ALL_PLATFORMS = $(LINUX_PLATFORMS) $(WINDOWS_PLATFORMS) $(NICHE_PLATFORMS)

MAIN_BINARIES = $(foreach app,$(ALL_APPS),$(foreach platform,$(MAIN_PLATFORMS),build/bin/$(platform)/$(app)$(if $(findstring windows,$(platform)),.exe,)))
WINDOWS_BINARIES = $(foreach app,$(ALL_APPS),$(foreach platform,$(WINDOWS_PLATFORMS),build/bin/$(platform)/$(app)$(if $(findstring windows,$(platform)),.exe,)))
WASM_ASSETS = $(if $(filter js/wasm,$(ALL_PLATFORMS)),$(foreach app,$(ALL_APPS),build/bin/js/wasm/$(app).html))
ALL_BINARIES = $(foreach app,$(ALL_APPS),$(foreach platform,$(ALL_PLATFORMS),build/bin/$(platform)/$(app)$(if $(findstring windows,$(platform)),.exe,))) $(WASM_ASSETS)

CODESIGN_CERT ?= build/certs/codesign.crt
CODESIGN_KEY ?= build/certs/codesign.key

RELEASE_BINARIES = $(foreach app,$(ALL_APPS),$(foreach platform,$(RELEASE_PLATFORMS),build/release/$(app)-$(subst /,_,$(platform))$(if $(findstring windows,$(platform)),.exe,)))

WINDOWS_VERSIONS = 1709 1803 1809 1903 1909 2004 20H2 ltsc2022 ltsc2025
BUILDX_BUILDER = buildx-builder
# --provenance/--sbom=false: buildx defaults to emitting an image index (manifest
# list) wrapping a single-platform build to carry attestations. `docker manifest
# create`/`annotate` can't reference into a nested index, which breaks the
# per-platform tags merged by the `images` target below.
DOCKER_EXTRA_FLAGS = --builder $(BUILDX_BUILDER) --provenance=false --sbom=false
# Both Dockerfiles declare BUILD_DATE/VCS_REF/BUILD_VERSION build-args for
# their OCI/label-schema LABELs; without these, every image ships with empty
# version/created/vcs-ref labels.
DOCKER_LABEL_ARGS = --build-arg BUILD_DATE=$(BUILD_DATE) --build-arg VCS_REF=$(SHORT_SHA) --build-arg BUILD_VERSION=$(VERSION)

TOOLCHAIN = $(COMMON_TOOLCHAIN) $(PROTOC_TOOLCHAIN)
tools: $(TOOLCHAIN)

all: no-sudo $(ALL_BINARIES)
assets: $(ASSETS)
testassets: $(TEST_ASSETS)
protos: $(PROTOS)
windows-binaries: $(WINDOWS_BINARIES)

build/packages/%-binaries.zip: $(ALL_BINARIES)
	mkdir -p "$(dir $@)"
	(cd "$(REPOSITORY_ROOT)/build/bin/$*/"; zip -qr9 "$(REPOSITORY_ROOT)/$@" *)
	touch "$(REPOSITORY_ROOT)/$@"

release-binaries: $(RELEASE_BINARIES)

build/packages/release.tar.gz: $(RELEASE_BINARIES)
	mkdir -p "$(dir $@)"
	cd "$(REPOSITORY_ROOT)/build/release/"; tar -cvf - * | gzip -9 - > "$(REPOSITORY_ROOT)/$@"
	touch "$(REPOSITORY_ROOT)/$@"

# Release binaries are downloaded over a network, so the release attaches a
# checksum list naming them. Build it after the tarball above: that recipe
# packs every file in build/release/, so a SHA256SUMS written first would
# end up inside the archive that does not list it.
build/release/SHA256SUMS: $(RELEASE_BINARIES)
	cd "$(REPOSITORY_ROOT)/build/release/"; sha256sum $(notdir $(RELEASE_BINARIES)) > SHA256SUMS

build/packages/all-binaries.tar.gz: $(ALL_BINARIES)
	mkdir -p "$(dir $@)"
	cd "$(REPOSITORY_ROOT)/build/bin/"; tar -cvf - * | gzip -9 - > "$(REPOSITORY_ROOT)/$@"
	touch "$(REPOSITORY_ROOT)/$@"

ifeq ($(CODESIGN_CERT)|$(CODESIGN_KEY),build/certs/codesign.crt|build/certs/codesign.key)
build/certs/codesign.crt build/certs/codesign.key &: $(CERTTOOL)
	mkdir -p "$(dir $(CODESIGN_CERT))"
	"$(CERTTOOL)" --code-sign --target=linux --public-certificate="$(CODESIGN_CERT)" --private-key="$(CODESIGN_KEY)"
endif

# Binaries are built without cgo unless a platform needs it. GO_BUILD_ENV and
# GO_BUILD_FLAGS are overridden per platform below.
GO_BUILD_ENV = CGO_ENABLED=0
GO_BUILD_FLAGS =

# The path `go build` leaves the executable it has linked at: the path of the
# target, or /dev/null when CHECK_ALL=1 says the build only has to prove that
# every platform still compiles and links. That is all the build job of
# deploy.yaml wants: it has no reader for these executables, since it neither
# publishes them nor puts them in a container, and the next run of the job
# deletes them with the `git clean -ffdx` of `actions/checkout` - yet plain
# `make all` writes all of them to build/bin/, which is 3.9 GB of gowebserver
# across the 45 platforms of ALL_PLATFORMS today. Linked to /dev/null, every
# platform is still compiled and linked and none of it is written.
BIN_OUT = $(REPOSITORY_ROOT)/$@
# An executable left somewhere other than its target is no target to mark up
# to date, so that recipe ends in nothing instead of the touch.
BIN_OUT_DONE = touch "$(REPOSITORY_ROOT)/$@"
ifeq ($(CHECK_ALL),1)
BIN_OUT = /dev/null
BIN_OUT_DONE = @:
# The WebAssembly executables are the one platform of the matrix that has to
# stay where its target says, because the page
# build/bin/js/wasm/<app>.html below is built from the executable beside it.
# A pattern-specific variable is what keeps them there while the rest of the
# matrix goes to /dev/null, and it is deferred rather than immediate so that
# $@ is the executable being linked.
build/bin/js/wasm/%: BIN_OUT = $(REPOSITORY_ROOT)/$@
build/bin/js/wasm/%: BIN_OUT_DONE = touch "$(REPOSITORY_ROOT)/$@"
endif

# These Android ports require external linking, so they build with cgo and
# the NDK's clang for the target (CC), and depend on the NDK download.
build/bin/android/386/%: GO_BUILD_ENV = CGO_ENABLED=1 CC="$(ANDROID_NDK_BIN)/i686-linux-android$(ANDROID_API)-clang"
build/bin/android/amd64/%: GO_BUILD_ENV = CGO_ENABLED=1 CC="$(ANDROID_NDK_BIN)/x86_64-linux-android$(ANDROID_API)-clang"
build/bin/android/arm/%: GO_BUILD_ENV = CGO_ENABLED=1 CC="$(ANDROID_NDK_BIN)/armv7a-linux-androideabi$(ANDROID_API)-clang"
$(foreach app,$(ALL_APPS),build/bin/android/386/$(app) build/bin/android/amd64/$(app) build/bin/android/arm/v7/$(app)): $(ANDROID_NDK_CLANG)

# Go defaults to a PIE binary on iOS, which needs cgo external linking; a
# plain executable links internally.
build/bin/ios/amd64/%: GO_BUILD_FLAGS = -buildmode=exe

build/bin/%: $(ASSETS)
	GOOS=$(word 3, $(subst /, ,$(dir $@))) GOARCH=$(word 4, $(subst /, ,$(dir $@))) GOARM=$(subst v,,$(word 5, $(subst /, ,$(dir $@)))) $(GO_BUILD_ENV) $(GO) build $(GO_BUILD_FLAGS) -ldflags="-X '$(GO_PACKAGE)/internal.version=$(VERSION)' -X '$(GO_PACKAGE)/internal.buildstamp=$(BUILD_DATE)'" -o "$(BIN_OUT)" cmd/$(basename $(notdir $@))/$(basename $(notdir $@)).go
	$(BIN_OUT_DONE)

# Go's downloadable toolchains omit misc/wasm/wasm_exec.html, so the template ships it.
build/bin/js/wasm/%.html: build/bin/js/wasm/% build/bin/js/wasm/wasm_exec.js
	mkdir -p "$(dir $@)"
	cp -f "$(REPOSITORY_ROOT)/scripts/template-go/wasm_exec.html" "$(REPOSITORY_ROOT)/$@"
	sed -i 's/..\/..\/lib\/wasm\///g' "$(REPOSITORY_ROOT)/$@"
	sed -i 's/test\.wasm/$*/g' "$(REPOSITORY_ROOT)/$@"

build/bin/js/wasm/wasm_exec.js:
	mkdir -p "$(dir $@)"
	cp -f "$(shell go env GOROOT)/lib/wasm/wasm_exec.js" "$(REPOSITORY_ROOT)/$@"

wasm-binaries: $(WASM_BINARIES)

lint: lint-go lint-terraform lint-docker lint-yaml lint-shell lint-markdown lint-vuln

ifneq ($(wildcard install/terraform),)
lint-terraform: $(TERRAFORM) $(TFLINT) $(TRIVY)
	$(IGNORE_LINT_CHECK)(cd "$(REPOSITORY_ROOT)/install/terraform"; "$(TERRAFORM)" fmt .)
	$(IGNORE_LINT_CHECK)"$(TFLINT)" --init --chdir install/terraform
	$(IGNORE_LINT_CHECK)"$(TFLINT)" --chdir install/terraform
	# tflint covers style/correctness, not security misconfigurations (overly
	# permissive IAM, public storage buckets, missing encryption, etc.) -
	# trivy config (successor to the now-maintenance-mode tfsec, folded into
	# trivy) covers that instead, reusing the same tool already pinned for
	# image scanning rather than adding a second, redundant IaC scanner.
	$(IGNORE_LINT_CHECK)"$(TRIVY)" config --severity HIGH,CRITICAL --exit-code 1 "$(REPOSITORY_ROOT)/install/terraform"
else
lint-terraform:
endif

# LINT_GOOS lists the GOOS values lint-go analyzes ./... under, one pass each.
# golangci-lint and revive resolve build constraints through the host's build
# context, so on Linux they never parse the source named for another platform.
# This template has no platform-suffixed Go files yet, so the extra pass only
# rechecks the files the first pass already saw. It is here because the Windows
# job no longer runs a linter: a consumer that adds _windows.go source gets it
# checked by the Linux job instead of never being checked at all. Listing every
# platform CI builds on lets one job lint the whole tree. GOARCH is left at the
# host's because build constraints are matched on GOOS alone, and a Windows host
# lists windows once.
#
# The formatters ahead of the loop need no pass per GOOS because they never
# resolve a build context: go fmt hands gofmt pkg.InternalAllGoFiles(), which
# includes the files that build constraints exclude, and gofumpt and
# golangci-lint fmt walk files. Planting a misindented _windows.go on a Linux
# host shows all three rewriting it.
LINT_GOOS ?= $(sort $(HOST_OS) windows)

lint-go: $(GOLANGCI_LINT) $(GOFUMPT) $(REVIVE)
	$(IGNORE_LINT_CHECK)$(GO) fmt ./...
	$(IGNORE_LINT_CHECK)$(GO) mod verify
	$(IGNORE_LINT_CHECK)"$(GOFUMPT)" -l -w .
	$(IGNORE_LINT_CHECK)"$(GOLANGCI_LINT)" fmt ./...
	$(IGNORE_LINT_CHECK)for goos in $(LINT_GOOS); do \
		GOOS=$$goos "$(GOLANGCI_LINT)" run ./... || exit 1; \
		GOOS=$$goos "$(REVIVE)" -set_exit_status -exclude=build/... ./... || exit 1; \
	done

lint-docker: $(HADOLINT)
	$(IGNORE_LINT_CHECK)$(FIND) cmd -iname 'Dockerfile*' -exec "$(HADOLINT)" --ignore=DL3066 {} +

lint-yaml: $(ACTIONLINT) $(SHELLCHECK)
	$(IGNORE_LINT_CHECK)"$(ACTIONLINT)" -shellcheck="$(SHELLCHECK)" -config-file "$(REPOSITORY_ROOT)/.github/actionlint.yaml"

lint-shell: $(SHELLCHECK)
	$(IGNORE_LINT_CHECK)@scripts="$$($(FIND) . -name '*.sh' -not -path './third_party/*' -not -path './build/*' -not -path '*/testassets/*')"; \
	shellcheck_exclude=""; \
	if [ "$(OS)" = "Windows_NT" ]; then shellcheck_exclude="--exclude=SC1009,SC1017,SC1044,SC1072,SC1073"; fi; \
	if [ -n "$$scripts" ]; then "$(SHELLCHECK)" $$shellcheck_exclude $$scripts; fi

# RUMDL_IGNORE is an optional comma-separated list of extra globs to exclude.
RUMDL_EXCLUDE = third_party/**,build/**$(if $(RUMDL_IGNORE),$(COMMA)$(RUMDL_IGNORE))

# --fix rewrites what rumdl can fix mechanically (e.g. table alignment), like
# lint-go does with gofumpt, and still fails on anything it can't fix.
lint-markdown: $(RUMDL)
	$(IGNORE_LINT_CHECK)"$(RUMDL)" check --fix --exclude "$(RUMDL_EXCLUDE)" .

lint-vuln: $(GOVULNCHECK)
	$(IGNORE_LINT_CHECK)"$(GOVULNCHECK)" ./...

bench: $(TEST_ASSETS)
	$(GO) test -bench=. -benchmem -tags testing ${SOURCE_DIRS}

benchmark.html: $(TEST_ASSETS) $(VIZB)
	$(GO) test -json -bench=. -benchmem -tags testing ${SOURCE_DIRS} | "$(VIZB)" -o benchmark.html

test: test-go test-tf

test-go: $(TEST_ASSETS)
	$(GO) test -shuffle=on -tags testing ${SOURCE_DIRS}

test-deflake: $(TEST_ASSETS)
	CGO_ENABLED=1 $(GO) test -shuffle=on -tags testing $(GO_RACE) ${SOURCE_DIRS} -cover -count $(GO_TEST_COUNT) -test.short

ifneq ($(wildcard install/terraform),)
test-tf: $(TERRAFORM) $(TEST_ASSETS)
	# -backend=false: main.tftest.hcl mocks the providers and never touches
	# real state, so there's no need to configure the (real, per-environment)
	# GCS backend just to run tests.
	(cd "$(REPOSITORY_ROOT)/install/terraform/"; "$(TERRAFORM)" init -backend=false)
	(cd "$(REPOSITORY_ROOT)/install/terraform/"; "$(TERRAFORM)" test)
else
test-tf:
endif

# One go test for every package rather than one per package: cross-package
# coverage is off, so each per-package profile only ever held its own package,
# which is exactly what a batched run writes. Going serial paid for a separate
# race-instrumented build, link and test-binary startup for every package.
coverage.txt: $(ASSETS) testassets
	$(GO) test -tags testing $(GO_RACE) ${SOURCE_DIRS} -cover -covermode=atomic -count=1 -coverprofile=$@

# Only the modules go.mod already pins: a build - CI above all - has to get the
# dependency set the code was written against, never a newer one.
deps:
	$(GO_WITH_PROXY) mod download

# Moves every module to its newest release. Separate from deps because an
# upgrade is a deliberate act of its own, not something a build should do on
# the side.
upgrade-deps: $(ASSETS)
	$(GO_WITH_PROXY) get -u ./...
	$(GO_WITH_PROXY) mod tidy
	$(GO_WITH_PROXY) mod download

clean:
	rm -f coverage.txt
	-@if [ -n build/ ]; then chmod -R +w build/; rm -rf build/; fi
	@if [ -n output/ ]; then rm -rf output/; fi
	@if [ -n "$(strip $(ASSETS))" ]; then rm -rf $(ASSETS); fi
	@if [ -n "$(strip $(TEST_ASSETS))" ]; then rm -rf $(TEST_ASSETS); fi

# Empties the toolchain cache, which `clean` leaves alone when TOOLCHAIN_CACHE
# points outside build/. The next `make tools` installs every pinned release
# again; use it to reclaim space from superseded versions.
clean-cache:
	-@if [ -n "$(strip $(TOOLCHAIN_CACHE))" ]; then chmod -R +w "$(TOOLCHAIN_CACHE)"; rm -rf "$(TOOLCHAIN_CACHE)"; fi

presubmit: no-sudo tools assets testassets lint all test-deflake release-binaries

ensure-builder:
	-$(DOCKER) buildx create --name $(BUILDX_BUILDER)

ALL_DOCKER_IMAGES = $(foreach app,$(ALL_APPS),docker-image-$(app))
docker-images: no-sudo $(ALL_DOCKER_IMAGES)
docker-image-%: build/bin/linux/amd64/% ensure-builder
	$(DOCKER) buildx build $(DOCKER_EXTRA_FLAGS) --platform linux/amd64 --build-arg BINARY_PATH=$< $(DOCKER_LABEL_ARGS) --build-arg BINARY_NAME=$* -f cmd/$*/Dockerfile -t $(REGISTRY)/$*:$(TAG) . $(DOCKER_PUSH)

ALL_SCAN_IMAGES = $(foreach app,$(ALL_APPS),scan-image-$(app))
scan-images: $(ALL_SCAN_IMAGES)

# docker-image-%/linux-images/windows-images use plain `buildx build`, which
# never loads the result into the local Docker daemon for ordinary (non-tag)
# runs - so there's nothing there for trivy to scan. This target does its own
# single-arch --load build purely so trivy has a local image to scan,
# independent of the release push pipeline.
scan-image-%: build/bin/linux/amd64/% $(TRIVY) ensure-builder
	$(DOCKER) buildx build $(DOCKER_EXTRA_FLAGS) --platform linux/amd64 --build-arg BINARY_PATH=$< $(DOCKER_LABEL_ARGS) --build-arg BINARY_NAME=$* -f cmd/$*/Dockerfile -t $(REGISTRY)/$*:$(TAG)-scan --load .
	"$(TRIVY)" image --severity HIGH,CRITICAL --exit-code 1 $(REGISTRY)/$*:$(TAG)-scan

ALL_IMAGES = $(foreach app,$(ALL_APPS),$(REGISTRY)/$(app))
# https://github.com/docker-library/official-images#architectures-other-than-amd64
images: no-sudo linux-images windows-images
	for image in $(ALL_IMAGES) ; do \
		$(DOCKER) manifest rm $$image:$(TAG) 2>/dev/null || true ; \
		$(DOCKER) manifest create $$image:$(TAG) $(foreach winver,$(WINDOWS_VERSIONS),$${image}:$(TAG)-windows_amd64-$(winver)) $(foreach platform,$(LINUX_PLATFORMS),$${image}:$(TAG)-$(subst /,_,$(platform))) ; \
		for winver in $(WINDOWS_VERSIONS) ; do \
			windows_version=`$(DOCKER) manifest inspect mcr.microsoft.com/windows/nanoserver:$${winver} | jq -r '.manifests[0].platform["os.version"]'`; \
			$(DOCKER) manifest annotate --os-version $${windows_version} $${image}:$(TAG) $${image}:$(TAG)-windows_amd64-$${winver} ; \
		done ; \
		$(DOCKER) manifest push $$image:$(TAG) ; \
	done

.SECONDEXPANSION:

ALL_LINUX_IMAGES = $(foreach app,$(ALL_APPS),$(foreach platform,$(LINUX_PLATFORMS),linux-image-$(app)-$(subst /,_,$(platform))))
linux-images: $(ALL_LINUX_IMAGES)

# Stems here are "<app>-<platform>" with platform underscore-joined (e.g.
# "example-linux_arm_v7"): GNU Make strips everything before the last "/"
# when matching a slash-free pattern, so a literal "/" in the platform
# portion would never match this rule. $(call platform,...)/$(call appname,...)
# (defined near the bottom of this file) split the stem back apart.
linux-image-%: build/bin/$$(subst _,/,$$(call platform,$$*))/$$(call appname,$$*) ensure-builder
	$(DOCKER) buildx build $(DOCKER_EXTRA_FLAGS) --platform $(subst _,/,$(call platform,$*)) --build-arg BINARY_PATH=$< $(DOCKER_LABEL_ARGS) --build-arg BINARY_NAME=$(call appname,$*) -f cmd/$(call appname,$*)/Dockerfile -t $(REGISTRY)/$(call appname,$*):$(TAG)-$(call platform,$*) . $(DOCKER_PUSH)

ALL_WINDOWS_IMAGES = $(foreach app,$(ALL_APPS),$(foreach winver,$(WINDOWS_VERSIONS),windows-image-$(app)-$(winver)))
windows-images: $(ALL_WINDOWS_IMAGES)

# Stems here are "<app>-<winver>" (e.g. "example-ltsc2022"); reuse the same
# platform/appname split even though the trailing token is a Windows version,
# not an OS/arch pair.
windows-image-%: build/bin/windows/amd64/$$(call appname,$$*).exe ensure-builder
	$(DOCKER) buildx build $(DOCKER_EXTRA_FLAGS) --platform windows/amd64 --build-arg BINARY_PATH=$< $(DOCKER_LABEL_ARGS) --build-arg BINARY_NAME=$(call appname,$*) -f cmd/$(call appname,$*)/Dockerfile.windows --build-arg WINDOWS_VERSION=$(call platform,$*) -t $(REGISTRY)/$(call appname,$*):$(TAG)-windows_amd64-$(call platform,$*) . $(DOCKER_PUSH)

# "appname-linux_arm_v5" -> "linux_arm_v5"
platform = $(lastword $(subst -, ,$(basename $(1))))
# strip "-<platform>" to recover app name (hyphen-safe)
appname  = $(patsubst %-$(call platform,$(1)),%,$(basename $(1)))
# source path: build/bin/linux/arm/v5/appname (no extension on sources)
rel2bin  = build/bin/$(subst _,/,$(call platform,$(1)))/$(call appname,$(1))$(if $(findstring windows,$(call platform,$(1))),.exe,)

# Debian/Ubuntu's binutils package ships objcopy built with only the x86 BFD
# backends (elf64-x86-64, elf32-i386) - it cannot parse ARM/MIPS/PPC/RISC-V/
# LoongArch/s390x ELF at all, regardless of how valid those bytes are. So
# only these two Linux architectures can actually be embed-signed with it;
# every other Linux platform falls through to the plain-copy case below,
# same as darwin/bsd/other platforms with no apt-installable signing tool.
LINUX_OBJCOPY_SIGNABLE_PLATFORMS = linux_386 linux_amd64

build/release/%: $$(call rel2bin,$$*) $(CODESIGN_CERT) $(CODESIGN_KEY)
	@mkdir -p $(@D)
	cp "$<" "$@"
	touch "$(REPOSITORY_ROOT)/$@"
	$(if $(findstring windows,$(call platform,$*)),osslsigncode sign -certs $(CODESIGN_CERT) -key $(CODESIGN_KEY) -in $@ -out $@.signed && mv $@.signed $@ && chmod +x $@,)
	$(if $(filter $(LINUX_OBJCOPY_SIGNABLE_PLATFORMS),$(call platform,$*)),openssl cms -sign -binary -in $@ -signer $(CODESIGN_CERT) -inkey $(CODESIGN_KEY) -outform DER -out $@.sig && objcopy --add-section .cloudfra_signature=$@.sig --set-section-flags .cloudfra_signature=noload$(COMMA)readonly $@ && rm -f $@.sig,)

no-sudo:
ifndef ALLOW_BUILD_WITH_SUDO
ifeq ($(shell whoami),root)
	@echo "ERROR: Running Makefile as root (or sudo)"
	@echo "Please follow the instructions at https://docs.docker.com/install/linux/linux-postinstall/ if you are trying to sudo run the Makefile because of the 'Cannot connect to the Docker daemon' error."
	@echo "NOTE: sudo/root do not have the authentication token to talk to any GCP service via gcloud."
	exit 1
endif
endif

system-info:
	@echo "Number of Processors"
	@echo "$(shell nproc)"
	@echo ""
	@echo "Kernel Version"
	@uname -a
	@echo ""
	@echo "Storage Metrics"
	@# df waits forever on a mount that stopped answering, which held a CI runner
	@# for its whole 20 minutes twice, so it gets 10 s.
	@# Windows has its own timeout, which only waits, so it keeps plain df. A host
	@# with no timeout at all (macOS) keeps plain df for the same reason.
	@if [ "$(OS)" != "Windows_NT" ] && command -v timeout >/dev/null 2>&1; then \
		timeout 10 df -h || echo "df gave up after 10 s: a mount on this machine isn't answering"; \
	else \
		df -h; \
	fi

sync-upstream:
	-git fetch origin; git add -A; git commit -m"Save pending changes."; git rebase -i origin/main

.PHONY: tools all assets testassets protos windows-binaries release-binaries wasm-binaries lint lint-terraform lint-go lint-docker lint-yaml lint-shell lint-markdown lint-vuln bench test test-go test-deflake test-tf deps upgrade-deps clean clean-cache presubmit ensure-builder docker-images scan-images images linux-images windows-images no-sudo system-info sync-upstream
