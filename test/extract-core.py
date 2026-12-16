"""CI fixture extraction only, after the caller has authenticated the archive."""
import pathlib, sys, zipfile, zlib
source, target = map(pathlib.Path, sys.argv[1:])
limit = 128 * 1024 * 1024
if source.suffix == '.zip':
    with zipfile.ZipFile(source) as archive:
        entries = archive.infolist()
        candidates = [item for item in entries if item.filename.endswith('.exe') and not item.is_dir()]
        if len(entries) > 16 or len(candidates) != 1 or candidates[0].file_size > limit:
            raise ValueError('INVALID_ARCHIVE')
        data = archive.read(candidates[0])
else:
    decoder = zlib.decompressobj(16 + zlib.MAX_WBITS)
    data = decoder.decompress(source.read_bytes(), limit + 1)
    if len(data) > limit or not decoder.eof or decoder.unused_data:
        raise ValueError('INVALID_ARCHIVE')
with target.open('xb') as output:
    output.write(data)
target.chmod(0o700)
