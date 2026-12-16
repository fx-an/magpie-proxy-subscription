// Synthetic test core. It authenticates SOCKS only and never connects outward.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
const [mode, ...args] = process.argv.slice(2);
const config = JSON.parse(readFileSync(args[args.indexOf('-f') + 1], 'utf8'));
if (mode === 'exit') process.exit(7);
if (mode === 'flood') {
  process.stdout.write('synthetic-private-diagnostic'.repeat(6000));
  setInterval(() => {}, 1000);
} else if (mode === 'silent') setInterval(() => {}, 1000);
else {
  const peers = new Set();
  const server = createServer(socket => {
    peers.add(socket); socket.on('error', () => {}); socket.once('close', () => peers.delete(socket));
    let data = Buffer.alloc(0), step = 0;
    socket.on('data', chunk => {
      data = Buffer.concat([data, chunk]);
      if (!step) {
        if (data.length < 3) return;
        if (!data.subarray(0, 3).equals(Buffer.from([5, 1, 2]))) return socket.destroy();
        data = data.subarray(3); step = 1; socket.write(Buffer.from([5, 2]));
      }
      if (step === 1) {
        if (data.length < 2 || data.length < 3 + data[1]) return;
        const userLength = data[1], passwordLength = data[2 + userLength];
        if (data.length < 3 + userLength + passwordLength) return;
        const user = data.subarray(2, 2 + userLength).toString();
        const password = data.subarray(3 + userLength, 3 + userLength + passwordLength).toString();
        const valid = mode !== 'wrong-auth' && data[0] === 1 && `${user}:${password}` === config.authentication[0];
        step = 2; socket.write(Buffer.from([1, valid ? 0 : 1]));
      } else if (step === 2 && data.length > 3 + data[1] + data[2 + data[1]]) {
        // The lifecycle probe must never issue a destination request.
        process.exit(9);
      }
    });
  });
  server.on('error', () => process.exit(8));
  server.listen(config['mixed-port'], config['bind-address']);
  process.on('SIGTERM', () => {
    if (mode === 'ignore-term') return;
    for (const socket of peers) socket.destroy();
    server.close(() => process.exit(0));
  });
}
