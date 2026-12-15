import { request } from 'node:https';
import { readFileSync } from 'node:fs';
import { subscriptionFetcher } from '../plugin/src/fetch.mjs';
const [port, certificate] = process.argv.slice(2);
const fetcher = subscriptionFetcher({
  resolve: async () => [{address:'93.184.216.34',family:4}],
  send: (options, callback) => request({ ...options, hostname:'127.0.0.1',port:Number(port),
    ca:readFileSync(certificate) }, callback),
});
try {
  const bytes = await fetcher('https://fixture.invalid/list', {timeoutMs:2000});
  if (!bytes.toString().startsWith('http://')) throw new Error('INVALID_FIXTURE');
  process.stdout.write('direct\n');
} catch { process.exitCode = 1; }
