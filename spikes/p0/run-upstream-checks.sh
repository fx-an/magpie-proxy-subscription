#!/usr/bin/env bash
set -euo pipefail

# Selected upstream tests only. No installation or live Magpie profile involved.
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd -- "$script_dir/../.." && pwd)"
source_dir="${P0_MAGPIE_SOURCE:-$repo_root/.cache/upstream-d4ac6cbf}"
if [[ ! -f "$source_dir/third_party/yaml.v3/go.mod" ]]; then
  printf 'Prepare the complete pinned source fixture first.\n' >&2
  exit 2
fi
if [[ ! -x "$repo_root/.tools/bun-1.4.2/bun" ]]; then
  printf 'Prepare isolated Bun 1.4.2 first; do not silently skip host tests.\n' >&2
  exit 2
fi
mkdir -p "$repo_root/runtime/go-tmp"
export GOPATH="$repo_root/.cache/go"
export GOCACHE="$repo_root/.cache/go-build"
export GOTMPDIR="$repo_root/runtime/go-tmp"
export GOTOOLCHAIN=go1.26.8
export CGO_ENABLED=0
export GOWORK=off
export PATH="$repo_root/.tools/bun-1.4.2:$PATH"
cd -- "$source_dir"
exec go test -mod=readonly -tags nogui -count=1 -v -timeout=4m \
  ./internal/plugin ./internal/gateway ./internal/gui \
  -run '^(TestHostServingNoPagesLeavesHeldPort|TestHostOptionsMoveOnlyTheService|TestHostEndedEndsWhatItsPluginStarted|TestStaysOffTheNetwork|TestAdminAPIGuards|TestAdminAPILibraryScope|TestPluginPageServedShutIn|TestPluginPageReadsWhatItDeclared|TestPluginPageStartsItsHost|TestPluginPageNoAPI|TestPluginPageWebGuard|TestPluginPageServiceProxied|TestPluginPageServiceListedToBrowserOnly)$'
