#!/usr/bin/env python3
"""Approved fixed public asset only; no installs, source builds or alternate URLs."""
import hashlib
import os
from pathlib import Path
import re
import ssl
import struct
import subprocess
import sys
import tempfile
import urllib.parse
import urllib.request

if not __debug__:
    print('Refuse optimized Python: probe validation assertions must stay enabled.', file=sys.stderr)
    raise SystemExit(2)

if os.environ.get('P0_ALLOW_REAL_CORE') != '1':
    print('Separate real-core authorization required: set P0_ALLOW_REAL_CORE=1 for this isolated probe.', file=sys.stderr)
    raise SystemExit(2)

URL = 'https://github.com/MetaCubeX/mihomo/releases/download/v1.19.35/mihomo-darwin-arm64-v1.19.35.gz'
SIZE = 20665854
SHA = '82964a173f0c8741e22cf361dd9b78da1e8840c02ec0a1af6b5aa849a684aed7'
ROOT = Path(__file__).resolve().parent
CACHE = ROOT / '.cache'
ARCHIVE = CACHE / 'mihomo-darwin-arm64-v1.19.35.gz'
BINARY = CACHE / 'mihomo-v1.19.35'
LIMIT = 128 * 1024 * 1024


def regular(path):
    assert not path.is_symlink(), 'Refuse symlink target'
    if path.exists():
        assert path.is_file(), 'Refuse non-file target'


def digest(path):
    result = hashlib.sha256()
    with path.open('rb') as source:
        for chunk in iter(lambda: source.read(65536), b''):
            result.update(chunk)
    return result.hexdigest()


class SecureRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        target = urllib.parse.urlsplit(newurl)
        assert target.scheme == 'https', 'Refuse non-HTTPS redirect'
        assert target.hostname in {'github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'}, 'Refuse unexpected download redirect host'
        return super().redirect_request(req, fp, code, msg, headers, newurl)


assert os.uname().sysname == 'Darwin' and os.uname().machine == 'arm64'
assert not CACHE.is_symlink()
CACHE.mkdir(mode=0o700, exist_ok=True)
assert CACHE.resolve() == CACHE and CACHE.is_dir()
regular(ARCHIVE)
regular(BINARY)
partial = ARCHIVE.with_suffix('.gz.partial')
regular(partial)
if not ARCHIVE.exists() and partial.exists():
    assert partial.stat().st_size == SIZE and digest(partial) == SHA, 'Existing partial invalid; do not overwrite'
    assert partial.resolve() == CACHE / 'mihomo-darwin-arm64-v1.19.35.gz.partial'
    partial.rename(ARCHIVE)
    print('Existing completed partial size/hash verified and reused; no redownload')
if ARCHIVE.exists():
    assert ARCHIVE.stat().st_size == SIZE and digest(ARCHIVE) == SHA, 'Existing archive invalid; do not overwrite'
    print('Approved archive already valid; reused without network')
else:
    settings = subprocess.check_output(['scutil', '--proxy'], text=True)
    enabled = re.search(r'HTTPSEnable\s*:\s*(\d+)', settings)
    host = re.search(r'HTTPSProxy\s*:\s*(\S+)', settings)
    port = re.search(r'HTTPSPort\s*:\s*(\d+)', settings)
    assert enabled and enabled[1] == '1' and host and port, 'Configured system HTTPS proxy required'
    proxy = f'http://{host[1]}:{port[1]}'
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({'https': proxy}),
                                        urllib.request.HTTPSHandler(context=ssl.create_default_context()), SecureRedirect())
    temporary = ARCHIVE.with_suffix('.gz.partial')
    assert not temporary.exists() and not temporary.is_symlink(), 'Inspect existing partial before retry'
    total = 0
    with temporary.open('xb') as output, opener.open(URL, timeout=60) as response:
        assert response.status == 200
        if response.headers.get('Content-Length'):
            assert int(response.headers['Content-Length']) == SIZE, 'Unexpected response size'
        while True:
            chunk = response.read(min(65536, SIZE + 1 - total))
            if not chunk:
                break
            total += len(chunk)
            assert total <= SIZE, 'Approved exact compressed size exceeded'
            output.write(chunk)
    assert total == SIZE and digest(temporary) == SHA, 'Archive size/hash mismatch'
    assert not ARCHIVE.exists() and not ARCHIVE.is_symlink()
    temporary.rename(ARCHIVE)
    print(f'Official HTTPS download verified: bytes={SIZE} sha256={SHA}')

# Stream the one gzip member; bound output and compare rather than overwrite.
import zlib
decompressor = zlib.decompressobj(16 + zlib.MAX_WBITS)
temporary_binary = BINARY.with_name(BINARY.name + '.partial')
assert not temporary_binary.exists() and not temporary_binary.is_symlink()
total = 0
with ARCHIVE.open('rb') as source, temporary_binary.open('xb') as output:
    while True:
        compressed = source.read(65536)
        if not compressed:
            break
        data = decompressor.decompress(compressed, LIMIT + 1 - total)
        total += len(data)
        assert total <= LIMIT and not decompressor.unconsumed_tail, 'Expanded size exceeded'
        output.write(data)
        assert not decompressor.unused_data, 'Reject multiple gzip members/trailing data'
    assert decompressor.eof, 'Truncated gzip'
    data = decompressor.flush(LIMIT + 1 - total)
    total += len(data)
    assert total <= LIMIT
    output.write(data)
with temporary_binary.open('rb') as source:
    magic, cpu = struct.unpack('<II', source.read(8))
assert magic == 0xfeedfacf and cpu == 0x0100000c, 'Expected thin Mach-O arm64'
binary_sha = digest(temporary_binary)
if BINARY.exists():
    assert digest(BINARY) == binary_sha, 'Existing binary differs; refuse overwrite'
    assert temporary_binary.resolve() == CACHE / 'mihomo-v1.19.35.partial'
    temporary_binary.unlink()  # Exact newly-created, verified temporary only.
else:
    temporary_binary.chmod(0o700)
    temporary_binary.rename(BINARY)
print(f'Expanded thin Mach-O arm64: bytes={total} sha256={binary_sha}')

# A rejected launch is surfaced; never xattr/codesign/Gatekeeper bypass.
with tempfile.TemporaryDirectory(prefix='version-', dir=CACHE) as home:
    env = {'HOME': home, 'USERPROFILE': home, 'TMPDIR': home, 'XDG_CONFIG_HOME': home,
           'XDG_CACHE_HOME': home, 'XDG_DATA_HOME': home}
    result = subprocess.run([str(BINARY), '-v'], cwd=home, env=env, capture_output=True, text=True, timeout=5)
    assert result.returncode == 0, f'Version execution refused/failed: {result.stderr}'
    assert re.search(r'\bv1\.19\.35\b', result.stdout) and 'darwin arm64' in result.stdout, 'Wrong fixed version/platform'
    print('Version check: ' + result.stdout.strip())
print('PREPARE_PASS; no system install, TUN, proxy or service changes')
