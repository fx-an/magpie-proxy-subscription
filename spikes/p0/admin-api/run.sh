#!/usr/bin/env bash
set -euo pipefail

# Run with bash; no chmod or installation is needed. Never writes upstream.
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd -- "$script_dir/../../.." && pwd)"
source_dir="${P0_MAGPIE_SOURCE:-$repo_root/.cache/upstream-d4ac6cbf}"
if [[ ! -d "$source_dir/internal/gui" ]]; then
  printf 'Missing complete fixed-commit source fixture: %s\n' "$source_dir" >&2
  exit 2
fi
source_dir="$(cd -- "$source_dir" && pwd)"
for module in yaml.v3 govalidator jsonschema clipboard; do
  if [[ ! -f "$source_dir/third_party/$module/go.mod" ]]; then
    printf 'Incomplete source fixture: missing third_party/%s/go.mod\n' "$module" >&2
    exit 2
  fi
done

runtime_dir="$repo_root/runtime"
mkdir -p "$runtime_dir/go-tmp"
overlay="$runtime_dir/p0-admin-api-overlay.json"
python3 - "$source_dir" "$script_dir" "$overlay" <<'PY'
import json
import pathlib
import sys

source, tests, output = map(pathlib.Path, sys.argv[1:])
mapping = {"Replace": {
    str(source / "internal/gui" / name): str(tests / name)
    for name in ("p0_proxy_binding_test.go", "p0_proxy_dto_test.go", "p0_proxy_guard_test.go", "p0_proxy_scope_test.go", "p0_proxy_isolated_test.go")
}}
output.write_text(json.dumps(mapping, indent=2) + "\n", encoding="utf-8")
PY

export GOPATH="$repo_root/.cache/go"
export GOCACHE="$repo_root/.cache/go-build"
export GOTMPDIR="$runtime_dir/go-tmp"
export GOTOOLCHAIN=go1.26.8
export CGO_ENABLED=0
export GOWORK=off
cd -- "$source_dir"
exec go test -mod=readonly -tags nogui -overlay "$overlay" ./internal/gui \
  -run '^TestP0Proxy(Binding|DTO|Guard|Scope|Isolated)' -count=1 -v -timeout=3m "$@"
