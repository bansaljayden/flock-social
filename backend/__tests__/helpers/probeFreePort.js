'use strict';
// A bind-probe that runs as its own process.
const net = require('node:net');

const base = Number(process.argv[2]);
const span = Number(process.argv[3]);
const start = Number(process.argv[4]);

function tryBind(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen({ port, host: '127.0.0.1', exclusive: true }, () => {
      server.close(() => resolve(true));
    });
  });
}

(async () => {
  for (let i = 0; i < span; i += 1) {
    const port = base + (((start - base) + i) % span);
    // eslint-disable-next-line no-await-in-loop
    if (await tryBind(port)) {
      process.stdout.write(String(port));
      process.exit(0);
    }
  }
  process.exit(1);
})();
