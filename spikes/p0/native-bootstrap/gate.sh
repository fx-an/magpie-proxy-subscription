#!/usr/bin/env bash
# THROWAWAY offline capability gate; never launches an installed Magpie app.
set -euo pipefail
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd -- "$script_dir/../../.." && pwd)"
source_dir="$repo/.cache/upstream-d4ac6cbf"
test -f "$source_dir/internal/gui/pluginpage_webkit_darwin_test.go"
test -f "$source_dir/third_party/yaml.v3/go.mod"
mkdir -p "$script_dir/.run-home" "$repo/runtime/go-tmp"
export GOPATH="$repo/.cache/go" GOCACHE="$repo/.cache/go-build"
export GOMODCACHE="$GOPATH/pkg/mod" GOTMPDIR="$repo/runtime/go-tmp"
export GOTOOLCHAIN=go1.26.8 GOWORK=off CGO_ENABLED=1 GOPROXY=off
export HOME="$script_dir/.run-home" USERPROFILE="$script_dir/.run-home"
export CODEX_HOME="$HOME/.codex" CLAUDE_CONFIG_DIR="$HOME/.claude"
export CFFIXED_USER_HOME="$HOME" XDG_CONFIG_HOME="$HOME/.config" XDG_CACHE_HOME="$HOME/.cache"
export MAGPIE_NO_KEYCHAIN=1
export PATH="$repo/.tools/bun-1.4.2:/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/go/bin"
printf '%s\n' 'Pinned archive source, not an independent Git checkout: d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf'
xcode-select -p
go version
go env CGO_ENABLED CC GOOS GOARCH GOPATH GOMODCACHE GOCACHE GOTOOLCHAIN GOPROXY
clang --version
cd -- "$source_dir"
# Existing stock test uses runAppKit: uniquely named child + CFFIXED_USER_HOME,
# ActivationPolicyProhibited. No gui.Run/startBackend/installed .app involved.
exec /usr/bin/time -p go test -mod=readonly ./internal/gui \
  -run '^TestPluginPageLoadsItsFilesInTheWindow$' -count=1 -v -timeout=3m
