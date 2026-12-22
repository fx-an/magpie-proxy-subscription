// Explicit offline integration check. Uses an already cached, pinned official
// executable, temporary synthetic profiles, and -t only. No download/install.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildCoreConfig } from '../plugin/src/core-config.mjs';
import { checkCoreConfig, coreConfigChecker, inspectCoreExecutable } from '../plugin/src/core-check.mjs';
import { temporaryPrivateDirectory } from '../plugin/src/filesystem.mjs';
import { spawn } from 'node:child_process';
import { canonicalConnection } from '../plugin/src/connection.mjs';
import { vlessNode, hysteria2Node, anytlsNode } from './fixtures/modern-subscription.mjs';
const [executable, mode] = process.argv.slice(2);
if (!executable || mode && mode !== '--rosetta') throw new Error('EXPECTED_PINNED_EXECUTABLE_PATH');
const root = temporaryPrivateDirectory(tmpdir(), 'magpie-core-offline-');
let check=checkCoreConfig;
if(mode==='--rosetta'){
  if(process.platform!=='darwin'||process.arch!=='arm64')throw new Error('ROSETTA_TEST_PLATFORM');
  check=coreConfigChecker({verify:path=>{inspectCoreExecutable(path,{platform:'darwin',arch:'x64'});return path;},
    launch:(binary,args,options)=>spawn('/usr/bin/arch',['-x86_64',binary,...args],options)});
}
const examples = [
  ['http', {server:'192.0.2.1',port:8080}],
  ['http', {server:'proxy.invalid',port:80,username:'synthetic',password:'synthetic-pass:/#'}],
  ['socks5', {server:'2001:db8::1',port:1080}],
  ['socks5', {server:'192.0.2.2',port:1080,username:'synthetic',password:'synthetic-pass:/#'}],
];
for (const node of [
  { ...vlessNode, name: 'Plain VLESS', tls: false, 'reality-opts': undefined },
  { ...vlessNode, name: 'TLS VLESS', 'reality-opts': undefined },
  vlessNode, hysteria2Node, anytlsNode,
]) {
  const { name, type, ...record } = node;
  for (const key of Object.keys(record)) if (record[key] === undefined) delete record[key];
  examples.push([type, canonicalConnection(type, record)]);
}
try {
  for (const [i,[protocol, data]] of examples.entries()) {
    const plan=buildCoreConfig(protocol,JSON.stringify(canonicalConnection(protocol,data)),{port:31000+i,auth:randomBytes(32).toString('base64url')});
    assert.deepEqual(await check(plan,{executable:resolve(executable),directory:root}),
      {valid:true,coreVersion:'1.19.35',configDigest:plan.digest});
    assert.deepEqual(readdirSync(root),[]);
    process.stdout.write(`case ${i+1}: ${protocol} offline check passed\n`);
  }
  process.stdout.write(`${examples.length}/${examples.length} pinned-core configuration checks passed${mode?' (Rosetta x64)':''}\n`);
} finally {rmSync(root,{recursive:true});}
