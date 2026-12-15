#!/usr/bin/env bash
set -euo pipefail
if [[ "${P0_ALLOW_REAL_CORE:-}" != "1" ]]; then
  printf '%s\n' 'Separate real-core authorization required: set P0_ALLOW_REAL_CORE=1 for this isolated probe.' >&2
  exit 2
fi
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd -- "$script_dir/../../.." && pwd)"
source_dir="$repo_root/.cache/upstream-d4ac6cbf"
go_bin="$repo_root/.cache/go/pkg/mod/golang.org/toolchain@v0.0.1-go1.26.8.darwin-arm64/bin/go"
test -x "$go_bin"
test -x "$repo_root/.tools/bun-1.4.2/bun"
export P0_REPO="$repo_root" P0_REAL_DIR="$script_dir" P0_SOURCE="$source_dir"
export GOPATH="$repo_root/.cache/go" GOCACHE="$repo_root/.cache/go-build"
export GOTMPDIR="$repo_root/runtime/go-tmp" GOTOOLCHAIN=local CGO_ENABLED=0 GOWORK=off
export GOPROXY=off GOSUMDB=off MAGPIE_NO_KEYCHAIN=1
export PATH="$repo_root/.tools/bun-1.4.2:$PATH"
mkdir -p "$script_dir/evidence" "$GOTMPDIR"
python3 "$script_dir/snapshot.py" before
set +e
(cd -- "$source_dir" && "$go_bin" test -mod=readonly -tags nogui \
  -overlay "$script_dir/evidence/overlay.json" ./internal/plugin \
  -run '^TestP0RealCoreLifecycle$' -count=1 -v -timeout=3m)
result=$?
set -e
python3 "$script_dir/snapshot.py" after
exit "$result"
