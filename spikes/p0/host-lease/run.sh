#!/usr/bin/env bash
set -euo pipefail
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd -- "$script_dir/../../.." && pwd)"
source_dir="$repo_root/.cache/upstream-d4ac6cbf"
case "${1:-mkdir}" in
  mkdir) test_pattern='^TestP0HostLease' ;;
  kernel-fd) test_pattern='^TestP0HostKernelFd' ;;
  *) printf 'Only mkdir or kernel-fd isolated suites are supported.\n' >&2; exit 2 ;;
esac
test -x "$repo_root/.tools/bun-1.4.2/bun"
test -f "$source_dir/third_party/yaml.v3/go.mod"
go_bin="$repo_root/.cache/go/pkg/mod/golang.org/toolchain@v0.0.1-go1.26.8.darwin-arm64/bin/go"
test -x "$go_bin"
export P0_REPO="$repo_root" P0_SOURCE="$source_dir" P0_HOST_LEASE_DIR="$script_dir"
export GOPATH="$repo_root/.cache/go" GOCACHE="$repo_root/.cache/go-build"
export GOTMPDIR="$repo_root/runtime/go-tmp" GOTOOLCHAIN=local CGO_ENABLED=0 GOWORK=off
export GOPROXY=off GOSUMDB=off MAGPIE_NO_KEYCHAIN=1
export HTTP_PROXY= HTTPS_PROXY= ALL_PROXY= http_proxy= https_proxy= all_proxy=
export NO_PROXY=127.0.0.1,localhost,::1 no_proxy=127.0.0.1,localhost,::1
export PATH="$repo_root/.tools/bun-1.4.2:$PATH"
mkdir -p "$GOTMPDIR" "$script_dir/evidence"
python3 - <<'PY'
import json, os
from pathlib import Path
repo = Path(os.environ['P0_REPO']); source = Path(os.environ['P0_SOURCE'])
directory = Path(os.environ['P0_HOST_LEASE_DIR'])
replacements = {}
for name in ('p0_host_lease_test.go', 'p0_host_kernel_fd_test.go'):
    target = source / 'internal/plugin' / name
    assert not target.exists(), 'Refuse to overlay existing upstream file'
    replacements[str(target)] = str(directory / name)
(directory / 'evidence/overlay.json').write_text(json.dumps({'Replace': replacements}))
PY
cd -- "$source_dir"
exec "$go_bin" test -mod=readonly -tags nogui -overlay "$script_dir/evidence/overlay.json" \
  ./internal/plugin -run "$test_pattern" -count=1 -v -timeout=3m
