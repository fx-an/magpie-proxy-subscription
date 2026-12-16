#!/usr/bin/env bash
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
source_dir="$root/.cache/upstream-d4ac6cbf"
go_bin="$root/.cache/go/pkg/mod/golang.org/toolchain@v0.0.1-go1.26.8.darwin-arm64/bin/go"
test -x "$go_bin"
test -x "$root/.tools/bun-1.4.2/bun"
test -f "$source_dir/third_party/yaml.v3/go.mod"
export PRODUCT_REPO="$root"
export PRODUCT_CORE_ARCHIVE="$root/runtime/platform-cores/darwin-arm64/mihomo-darwin-arm64-v1.19.35.gz"
test -f "$PRODUCT_CORE_ARCHIVE"
export GOPATH="$root/.cache/go" GOCACHE="$root/.cache/go-build"
export GOTMPDIR="$root/runtime/go-tmp" GOTOOLCHAIN=local CGO_ENABLED=0 GOWORK=off GOENV=off GOPROXY=off
export MAGPIE_NO_KEYCHAIN=1
export HTTP_PROXY= HTTPS_PROXY= ALL_PROXY= http_proxy= https_proxy= all_proxy=
export NO_PROXY=127.0.0.1,localhost,::1 no_proxy=127.0.0.1,localhost,::1
export PATH="$root/.tools/bun-1.4.2:$PATH"
mkdir -p "$GOTMPDIR"
work="$(mktemp -d "$root/runtime/host-lifecycle-XXXXXXXX")"
trap 'rm -rf -- "$work"' EXIT
python3 - "$source_dir" "$root/test/host-lifecycle_test.go" "$work" <<'PY'
import hashlib, json, pathlib, sys
source, test, work = map(pathlib.Path, sys.argv[1:])
target = source/'internal/plugin/product_host_lifecycle_test.go'
if target.exists() or target.is_symlink():
    raise SystemExit('Refusing to replace existing upstream source')
paths = [p for name in ('internal/plugin', 'internal/proc') for p in (source/name).rglob('*') if p.is_file()]
paths += [source/'go.mod', source/'go.sum']
(work/'before.json').write_text(json.dumps({str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in paths}))
(work/'overlay.json').write_text(json.dumps({'Replace':{str(target):str(test)}}))
PY
cd -- "$source_dir"
"$go_bin" test -mod=readonly -tags nogui -overlay "$work/overlay.json" ./internal/plugin \
  -run '^TestProductHost(Entry|Lifecycle)$' -count=1 -v -timeout=3m
"$go_bin" test -mod=readonly -tags nogui -overlay "$work/overlay.json" ./internal/plugin \
  -run '^TestProductHostEndHosts$' -count=1 -v -timeout=2m
python3 - "$work/before.json" <<'PY'
import hashlib, json, pathlib, sys
before = json.loads(pathlib.Path(sys.argv[1]).read_text())
if any(hashlib.sha256(pathlib.Path(p).read_bytes()).hexdigest() != expected for p,expected in before.items()):
    raise SystemExit('Stock source or module files changed')
print(f'Stock host/proc/module source unchanged: {len(before)} files')
PY
