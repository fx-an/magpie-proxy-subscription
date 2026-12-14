#!/usr/bin/env bash
set -euo pipefail
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd -- "$script_dir/../../.." && pwd)"
source_dir="${P0_MAGPIE_SOURCE:-$repo_root/.cache/upstream-d4ac6cbf}"
test -x "$repo_root/.tools/bun-1.4.2/bun"
test -f "$source_dir/third_party/yaml.v3/go.mod"
mkdir -p "$repo_root/runtime/go-tmp"
export P0_REPO="$repo_root"
export P0_SOURCE="$source_dir"
export GOPATH="$repo_root/.cache/go" GOCACHE="$repo_root/.cache/go-build"
export GOTMPDIR="$repo_root/runtime/go-tmp" GOTOOLCHAIN=go1.26.8 CGO_ENABLED=0 GOWORK=off
export PATH="$repo_root/.tools/bun-1.4.2:$PATH"
python3 - <<'PY'
import json,os
from pathlib import Path
repo=Path(os.environ['P0_REPO']); source=Path(os.environ['P0_SOURCE'])
target=source/'internal/gui/p0_page_bootstrap_test.go'
assert not target.exists(), 'Refuse to overlay an existing upstream file'
(repo/'runtime/p0-page-overlay.json').write_text(json.dumps({'Replace': {str(target):str(repo/'spikes/p0/page-bootstrap/p0_page_bootstrap_test.go')}}))
PY
cd -- "$source_dir"
exec go test -mod=readonly -tags nogui -overlay "$repo_root/runtime/p0-page-overlay.json" \
  ./internal/gui -run '^TestP0PageBootstrapLiveBrowser$' -count=1 -v -timeout=6m
