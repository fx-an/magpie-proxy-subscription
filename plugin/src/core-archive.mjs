import { createHash } from 'node:crypto';
import { crc32, inflateRawSync } from 'node:zlib';
function check(ok) {if(!ok)throw new Error('INVALID_CORE_ARCHIVE');}
function inflate(data, size) {
  const result=inflateRawSync(data,{info:true,maxOutputLength:size});
  check(result.buffer.length===size);
  return {bytes:result.buffer,read:result.engine.bytesWritten};
}
function gzip(data, size) {
  check(data.length>=18 && data[0]===0x1f && data[1]===0x8b && data[2]===8 && !(data[3]&0xe0));
  const flags=data[3];let start=10;
  if(flags&4){check(start+2<=data.length);const n=data.readUInt16LE(start);start+=2+n;}
  for(const flag of [8,16])if(flags&flag){const end=data.indexOf(0,start);check(end>=start && end-start<=4096);start=end+1;}
  if(flags&2){check(start+2<=data.length && (crc32(data.subarray(0,start))&0xffff)===data.readUInt16LE(start));start+=2;}
  check(start<=data.length-8);
  const result=inflate(data.subarray(start),size),end=start+result.read;
  check(end+8===data.length && data.readUInt32LE(end)===crc32(result.bytes) && data.readUInt32LE(end+4)===size);
  return result.bytes;
}
function zip(data, size, entry) {
  // Pinned official Windows assets use exactly one unencrypted deflated file,
  // no descriptor, multi-disk records, ZIP64 records, archive comment or prefix.
  const eocd=data.length-22;
  check(eocd>=0 && data.readUInt32LE(eocd)===0x06054b50 && data.readUInt16LE(eocd+20)===0);
  check(data.readUInt16LE(eocd+4)===0 && data.readUInt16LE(eocd+6)===0 &&
    data.readUInt16LE(eocd+8)===1 && data.readUInt16LE(eocd+10)===1);
  const cdSize=data.readUInt32LE(eocd+12),cd=data.readUInt32LE(eocd+16);
  check(cd>=30 && cd+cdSize===eocd && cdSize>=46 && data.readUInt32LE(cd)===0x02014b50);
  const flags=data.readUInt16LE(cd+8),method=data.readUInt16LE(cd+10),crc=data.readUInt32LE(cd+16);
  const compressed=data.readUInt32LE(cd+20),expanded=data.readUInt32LE(cd+24);
  const nameLength=data.readUInt16LE(cd+28),extra=data.readUInt16LE(cd+30),comment=data.readUInt16LE(cd+32);
  const type=(data.readUInt32LE(cd+38)>>>16)&0xf000;
  check(data.readUInt16LE(cd+6)<=20 && flags===0 && method===8 && expanded===size &&
    data.readUInt16LE(cd+34)===0 && data.readUInt32LE(cd+42)===0 && (type===0 || type===0x8000));
  check(cdSize===46+nameLength+extra+comment && nameLength===Buffer.byteLength(entry) &&
    data.subarray(cd+46,cd+46+nameLength).equals(Buffer.from(entry)));
  check(data.readUInt32LE(0)===0x04034b50 && data.readUInt16LE(4)<=20 &&
    data.readUInt16LE(6)===flags && data.readUInt16LE(8)===method && data.readUInt32LE(14)===crc &&
    data.readUInt32LE(18)===compressed && data.readUInt32LE(22)===expanded);
  const localName=data.readUInt16LE(26),start=30+localName+data.readUInt16LE(28);
  check(localName===nameLength && data.subarray(30,30+localName).equals(Buffer.from(entry)) && start+compressed===cd);
  const result=inflate(data.subarray(start,cd),size);
  check(result.read===compressed && crc32(result.bytes)===crc);
  return result.bytes;
}

// Decode only after authenticating the archive. Entry names are matched as
// bytes, never used as paths. The caller writes one chosen destination file.
export function decodeCoreArchive(data, release) {
  try {
    check(Buffer.isBuffer(data) && data.length===release.archive.size &&
      createHash('sha256').update(data).digest('hex')===release.archive.sha256);
    check(Number.isSafeInteger(release.size) && release.size>0 && release.size<=128*1024*1024);
    const bytes=release.archive.name.endsWith('.zip') ?
      zip(data,release.size,release.archive.entry) : gzip(data,release.size);
    check(createHash('sha256').update(bytes).digest('hex')===release.sha256);
    return bytes;
  } catch {throw new Error('INVALID_CORE_ARCHIVE');}
}
