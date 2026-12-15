#!/usr/bin/env bash
# THROWAWAY: separately approved locked public Go dependencies, never go get.
set -euo pipefail
if [[ "${P0_ALLOW_BUILD_DOWNLOAD:-}" != "1" ]]; then
  printf '%s\n' 'Requires separate authorization: set P0_ALLOW_BUILD_DOWNLOAD=1 to fetch pinned build dependencies.' >&2
  exit 2
fi
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd -- "$script_dir/../../.." && pwd)"
source_dir="$repo/.cache/upstream-d4ac6cbf"
go_bin="$repo/.cache/go/pkg/mod/golang.org/toolchain@v0.0.1-go1.26.8.darwin-arm64/bin/go"
test -x "$go_bin"
test -f "$source_dir/internal/gui/pluginpage_webkit_darwin_test.go"
before="$(shasum -a 256 "$source_dir/go.mod" "$source_dir/go.sum")"
verify_modules() {
  local result=$?
  local after
  after="$(shasum -a 256 "$source_dir/go.mod" "$source_dir/go.sum")"
  if test "$before" != "$after"; then
    printf '%s\n' 'FAIL: stock go.mod/go.sum changed' >&2
    exit 3
  fi
  printf '%s\n' 'Stock go.mod/go.sum SHA256 unchanged:' "$after"
  exit "$result"
}
trap verify_modules EXIT
mkdir -p "$script_dir/.run-home" "$repo/runtime/go-tmp"
export GOPATH="$repo/.cache/go" GOCACHE="$repo/.cache/go-build"
export GOMODCACHE="$GOPATH/pkg/mod" GOTMPDIR="$repo/runtime/go-tmp"
export GOTOOLCHAIN=local GOWORK=off CGO_ENABLED=1
export GOPROXY=https://proxy.golang.org GOSUMDB=sum.golang.org
export GOPRIVATE= GONOSUMDB= GONOPROXY= GOFLAGS=
export HOME="$script_dir/.run-home" USERPROFILE="$script_dir/.run-home"
export CODEX_HOME="$HOME/.codex" CLAUDE_CONFIG_DIR="$HOME/.claude"
export CFFIXED_USER_HOME="$HOME" XDG_CONFIG_HOME="$HOME/.config" XDG_CACHE_HOME="$HOME/.cache"
export MAGPIE_NO_KEYCHAIN=1
export PATH="$repo/.tools/bun-1.4.2:/usr/bin:/bin:/usr/sbin:/sbin"
printf '%s\n' 'APPROVED: exact stock go.mod/go.sum build dependencies only.'
"$go_bin" version
cd -- "$source_dir"
/usr/bin/time -p "$go_bin" test -mod=readonly ./internal/gui \
  -run '^TestPluginPageLoadsItsFilesInTheWindow$' -count=1 -v -timeout=3m
