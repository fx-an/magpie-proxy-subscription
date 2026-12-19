#!/usr/bin/env bash
# Fixed cached stock source, real Wails/WKWebView and isolated product copy.
set -euo pipefail
repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
source_dir="$repo/.cache/upstream-d4ac6cbf"
go_bin="$repo/.cache/go/pkg/mod/golang.org/toolchain@v0.0.1-go1.26.8.darwin-arm64/bin/go"
test -x "$go_bin"
mkdir -p "$repo/runtime/go-tmp"
work="$(mktemp -d "$repo/runtime/native-pairing-XXXXXXXX")"
before="$(shasum -a 256 "$source_dir/go.mod" "$source_dir/go.sum")"
trap 'result=$?; test "$before" = "$(shasum -a 256 "$source_dir/go.mod" "$source_dir/go.sum")" || exit 3; exit "$result"' EXIT
export MPS_REPO="$repo" MPS_NATIVE_FIXTURE="$work/plugin" MPS_NATIVE_WORK="$work"
export GOPATH="$repo/.cache/go" GOCACHE="$repo/.cache/go-build" GOMODCACHE="$repo/.cache/go/pkg/mod"
export GOTMPDIR="$repo/runtime/go-tmp" GOTOOLCHAIN=local GOWORK=off CGO_ENABLED=1 GOPROXY=off GOFLAGS=
export HOME="$work/home" USERPROFILE="$work/home" CFFIXED_USER_HOME="$work/home"
export CODEX_HOME="$HOME/.codex" CLAUDE_CONFIG_DIR="$HOME/.claude"
export XDG_CONFIG_HOME="$HOME/.config" XDG_CACHE_HOME="$HOME/.cache"
export MAGPIE_NO_ACCOUNTS=1 MAGPIE_NO_KEYCHAIN=1
export MAGPIE_BUN="$repo/.tools/bun-1.4.2/bun"
export PATH="$repo/.tools/bun-1.4.2:/usr/bin:/bin:/usr/sbin:/sbin"
mkdir -p "$HOME"
python3 - "$repo" "$source_dir" "$work" <<'PY'
import json, pathlib, shutil, sys
repo, source, work = map(pathlib.Path, sys.argv[1:])
fixture = work / 'plugin'
shutil.copytree(repo / 'plugin', fixture, ignore=shutil.ignore_patterns('node_modules'))
(fixture / 'node_modules').symlink_to(repo / 'plugin/node_modules', target_is_directory=True)
app = fixture / 'service/app.js'
app.write_text(app.read_text() + '\n' + (repo / 'test/native/page-driver.js').read_text())
boot = fixture / 'page/bootstrap.js'
boot.write_text(boot.read_text() + """
magpie.ready.then(() => parent.postMessage({
  protocol: 'mps-native-ui', phase: 'bootstrap', nativeServiceEmpty: magpie.service === '',
  documentHost: location.host
}, '*'));
new MutationObserver(() => parent.postMessage({
  protocol: 'mps-native-ui', phase: 'bootstrap-status',
  message: document.getElementById('message').textContent
}, '*')).observe(document.getElementById('message'), {childList:true,subtree:true,characterData:true});
""")
# Independent backend observation of actual WKWebView HTTP requests. No values
# of Authorization, pairing codes, sessions or issuer credentials are logged.
entry = fixture / 'index.mjs'
entry.write_text("""
import http from 'node:http';
import { appendFileSync } from 'node:fs';
const emit = http.Server.prototype.emit;
http.Server.prototype.emit = function(event, ...args) {
  if (event === 'request') {
    const [req, res] = args;
    res.once('finish', () => appendFileSync('native-audit.jsonl', JSON.stringify({
      path: req.url, method: req.method, origin: req.headers.origin ?? null,
      authorizationPresent: Boolean(req.headers.authorization), status: res.statusCode
    }) + '\\n', { mode: 0o600 }));
  }
  return emit.call(this, event, ...args);
};
""" + entry.read_text())
target = source / 'internal/gui/mps_page_pairing_test.go'
assert not target.exists(), 'Refuse to replace a stock file'
(work / 'overlay.json').write_text(json.dumps({'Replace': {
    str(target): str(repo / 'test/native/page_pairing_test.go')
}}))
PY
printf 'Native experiment work %s\n' "$work"
cd -- "$source_dir"
"$go_bin" test -mod=readonly -overlay "$work/overlay.json" ./internal/gui \
  -run '^TestMPSNativePairing$' -count=1 -v -timeout=3m
