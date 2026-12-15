#!/usr/bin/env bash
set -euo pipefail
here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
root="$(cd -- "$here/../../.." && pwd -P)"
export P0_LOCK_DIR="$here" P0_LOCK_BUN="$root/.tools/bun-1.4.2/bun"
export GOPROXY=off GOENV=off MAGPIE_NO_KEYCHAIN=1
[[ "$(uname -sm)" = 'Darwin arm64' && -x "$P0_LOCK_BUN" && "$("$P0_LOCK_BUN" --version)" = '1.4.2' ]] || { echo 'Requires Darwin arm64 and cached Bun 1.4.2' >&2; exit 2; }
exec bash "$here/../admin-api/run.sh" -run '^TestP0ProxyWriteLock' "$@"
