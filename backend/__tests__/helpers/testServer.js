'use strict';

const listen = (server) => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
});

const close = (server, pool) => new Promise((resolve) => {
  server.close(() => resolve());
  pool?.end?.().catch(() => {});
});

module.exports = { listen, close };
