// Official v1.19.35 archive metadata was checked against the GitHub release.
// Expanded executable hashes are independently calculated from those archives.
const records = [
  {
    "version": "1.19.35",
    "platform": "darwin",
    "arch": "x64",
    "size": 60890144,
    "sha256": "4b60d500df44067371a76365a9d1538640274d8f39322b5d4a077604ea182aca",
    "archive": {
      "name": "mihomo-darwin-amd64-v1-v1.19.35.gz",
      "url": "https://github.com/MetaCubeX/mihomo/releases/download/v1.19.35/mihomo-darwin-amd64-v1-v1.19.35.gz",
      "size": 22234895,
      "sha256": "567882f7d0d037947046a572c5c89e647f9e1fb4d66274f6ecb3d31e880acc4d",
      "id": 869492469
    },
    "format": "macho"
  },
  {
    "version": "1.19.35",
    "platform": "darwin",
    "arch": "arm64",
    "size": 56733090,
    "sha256": "059cdc6ea7b10b4fdbf61be6541160a833a095f53ba1618aec3363a8c37c0f05",
    "archive": {
      "name": "mihomo-darwin-arm64-v1.19.35.gz",
      "url": "https://github.com/MetaCubeX/mihomo/releases/download/v1.19.35/mihomo-darwin-arm64-v1.19.35.gz",
      "size": 20665854,
      "sha256": "82964a173f0c8741e22cf361dd9b78da1e8840c02ec0a1af6b5aa849a684aed7",
      "id": 869492457
    },
    "format": "macho"
  },
  {
    "version": "1.19.35",
    "platform": "linux",
    "arch": "x64",
    "size": 61997182,
    "sha256": "183f7f842cd7cd5d545e663c83dfa40af50dd82ed1984670157297ad1f3aa6d4",
    "archive": {
      "name": "mihomo-linux-amd64-v1-v1.19.35.gz",
      "url": "https://github.com/MetaCubeX/mihomo/releases/download/v1.19.35/mihomo-linux-amd64-v1-v1.19.35.gz",
      "size": 22782307,
      "sha256": "9380a643f794c115f4ac25ee6a78267e88992290222dea2b3e3523ae5e622ccb",
      "id": 869492416
    },
    "format": "elf"
  },
  {
    "version": "1.19.35",
    "platform": "linux",
    "arch": "arm64",
    "size": 57344126,
    "sha256": "482a2c247334e892356598d956d492067d100cc7cc874145b0e0c96e4529db13",
    "archive": {
      "name": "mihomo-linux-arm64-v1.19.35.gz",
      "url": "https://github.com/MetaCubeX/mihomo/releases/download/v1.19.35/mihomo-linux-arm64-v1.19.35.gz",
      "size": 20698645,
      "sha256": "c905e5b269be631c0b0335ea23e26693d168f01ffc6bedcd818f6e7fa86fcf94",
      "id": 869492377
    },
    "format": "elf"
  },
  {
    "version": "1.19.35",
    "platform": "win32",
    "arch": "x64",
    "size": 61241856,
    "sha256": "91252a65f22b21fe9185872f38b58e793c994bd2a3749df2327612c827eef292",
    "archive": {
      "name": "mihomo-windows-amd64-v1-v1.19.35.zip",
      "entry": "mihomo-windows-amd64-v1.exe",
      "url": "https://github.com/MetaCubeX/mihomo/releases/download/v1.19.35/mihomo-windows-amd64-v1-v1.19.35.zip",
      "size": 22436760,
      "sha256": "41c6bb95874d4975a4438e7afbebbb148cfc3167bf81d421a7243ceb9a338962",
      "id": 869492336
    },
    "format": "pe"
  },
  {
    "version": "1.19.35",
    "platform": "win32",
    "arch": "arm64",
    "size": 55825920,
    "sha256": "3e673a3fe151bc27648a04a48067512fc51cf2995703869d4d0ce4045b9a4d16",
    "archive": {
      "name": "mihomo-windows-arm64-v1.19.35.zip",
      "entry": "mihomo-windows-arm64.exe",
      "url": "https://github.com/MetaCubeX/mihomo/releases/download/v1.19.35/mihomo-windows-arm64-v1.19.35.zip",
      "size": 20084978,
      "sha256": "1c97ca17a867bad9a5052cb3a3e2773c7ae6da814acb662c6047549ed7c243d2",
      "id": 869492315
    },
    "format": "pe"
  }
];
export const coreReleases = Object.freeze(records.map(record => Object.freeze({
  ...record, archive: Object.freeze(record.archive),
})));
export function coreRelease(platform = process.platform, arch = process.arch, version = '1.19.35') {
  const record = coreReleases.find(item => item.platform === platform && item.arch === arch && item.version === version);
  if (!record) throw new Error('UNSUPPORTED_CORE');
  return record;
}
