"""No upstream edits: assert tracked fixture source/module/old-spike hashes stable."""
import hashlib
import json
import os
from pathlib import Path
import sys

if not __debug__:
    print('Refuse optimized Python: source hash assertions must stay enabled.', file=sys.stderr)
    raise SystemExit(2)

repo=Path(os.environ['P0_REPO']); source=Path(os.environ['P0_SOURCE']); directory=Path(os.environ['P0_REAL_DIR'])
assert source == repo/'.cache/upstream-d4ac6cbf'
target=source/'internal/plugin/p0_real_core_test.go'
assert not target.exists() and not target.is_symlink()
paths=[]
for root in (source/'internal/plugin', source/'internal/proc', repo/'spikes/p0/host-lease', repo/'spikes/p0/kernel-lease', repo/'spikes/p0/runtime'):
    for path in root.rglob('*'):
        if path.is_file() and not path.is_symlink() and '.cache' not in path.relative_to(root).parts and 'evidence' not in path.relative_to(root).parts:
            paths.append(path)
paths += [source/'go.mod',source/'go.sum']
hashes={str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in paths}
snapshot=directory/'evidence/before-hashes.json'
if sys.argv[1]=='before':
    snapshot.write_text(json.dumps(hashes,sort_keys=True))
    (directory/'evidence/overlay.json').write_text(json.dumps({'Replace':{str(target):str(directory/'p0_real_core_test.go')}}))
    print(f'BEFORE_HASHES: {len(hashes)} stock/module/old-spike files recorded')
else:
    assert hashes==json.loads(snapshot.read_text()),'Stock/module/old-spike source changed during probe'
    print(f'AFTER_HASHES_IDENTICAL: {len(hashes)} stock/module/old-spike files unchanged')
