#!/usr/bin/env bash
# THROWAWAY actual WKWebView chain; build only from the now-approved cache.
set -euo pipefail
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd -- "$script_dir/../../.." && pwd)"
source_dir="$repo/.cache/upstream-d4ac6cbf"
go_bin="$repo/.cache/go/pkg/mod/golang.org/toolchain@v0.0.1-go1.26.8.darwin-arm64/bin/go"
count="${1:-1}"
case "$count" in 1|2) ;; *) printf '%s\n' 'Usage: native.sh [1|2]' >&2; exit 2 ;; esac
before="$(shasum -a 256 "$source_dir/go.mod" "$source_dir/go.sum")"
verify_modules() {
  local result=$?
  test "$before" = "$(shasum -a 256 "$source_dir/go.mod" "$source_dir/go.sum")" || exit 3
  printf '%s\n' 'Stock go.mod/go.sum SHA256 unchanged.'
  exit "$result"
}
trap verify_modules EXIT
mkdir -p "$script_dir/.run-home" "$repo/runtime/go-tmp"
export P0_REPO="$repo" P0_SOURCE="$source_dir"
export GOPATH="$repo/.cache/go" GOCACHE="$repo/.cache/go-build"
export GOMODCACHE="$GOPATH/pkg/mod" GOTMPDIR="$repo/runtime/go-tmp"
export GOTOOLCHAIN=local GOWORK=off CGO_ENABLED=1 GOPROXY=off GOFLAGS=
export HOME="$script_dir/.run-home" USERPROFILE="$script_dir/.run-home"
export CODEX_HOME="$HOME/.codex" CLAUDE_CONFIG_DIR="$HOME/.claude"
export CFFIXED_USER_HOME="$HOME" XDG_CONFIG_HOME="$HOME/.config" XDG_CACHE_HOME="$HOME/.cache"
export MAGPIE_NO_KEYCHAIN=1
export PATH="$repo/.tools/bun-1.4.2:/usr/bin:/bin:/usr/sbin:/sbin"
python3 - <<'PY'
import json, os
from pathlib import Path
repo=Path(os.environ['P0_REPO']); source=Path(os.environ['P0_SOURCE'])
target=source/'internal/gui/p0_native_bootstrap_test.go'
assert not target.exists(), 'Refuse to overlay an existing stock file'
(repo/'spikes/p0/native-bootstrap/.run-home/overlay.json').write_text(json.dumps({'Replace': {
    str(target): str(repo/'spikes/p0/native-bootstrap/p0_native_bootstrap_test.go')}}))
PY
cd -- "$source_dir"
/usr/bin/time -p "$go_bin" test -mod=readonly -overlay "$script_dir/.run-home/overlay.json" \
  ./internal/gui -run '^TestP0NativeBootstrap$' -count="$count" -v -timeout=3m
