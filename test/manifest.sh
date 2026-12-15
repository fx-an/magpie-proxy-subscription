#!/usr/bin/env bash
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
source_dir="$root/.cache/upstream-d4ac6cbf"
export P1_PLUGIN_DIR="$root/plugin" GOPROXY=off GOENV=off GOWORK=off CGO_ENABLED=0
export GOPATH="$root/.cache/go" GOCACHE="$root/.cache/go-build" GOTOOLCHAIN=go1.26.8
export GOTMPDIR="$root/runtime/go-tmp"
mkdir -p "$GOTMPDIR"
overlay="$(mktemp "$GOTMPDIR/p1-manifest-XXXXXXXX")"
trap 'rm -f -- "$overlay"' EXIT
python3 - "$source_dir/internal/plugin/p1_manifest_test.go" "$root/test/manifest_test.go" "$overlay" <<'PY'
import json, pathlib, sys
target, test, output = sys.argv[1:]
if pathlib.Path(target).exists():
    sys.exit('Refusing to overlay existing source')
pathlib.Path(output).write_text(json.dumps({'Replace':{target:test}}))
PY
cd -- "$source_dir"
go test -mod=readonly -tags nogui -overlay "$overlay" ./internal/plugin -run '^TestP1Manifest$' -count=1 -v -timeout=1m
