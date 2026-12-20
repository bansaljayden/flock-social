// Run: node --test (from backend/)

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { Server } = require('socket.io');

const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

let clientIo = null;
let skipReason = false;
try {
  const resolved = require.resolve('socket.io-client', { paths: [path.join(__dirname, '..', '..', 'frontend')] });
  clientIo = require(resolved).io;
} catch (_) {
  skipReason = 'socket.io-client is not installed under frontend/ (run npm install there); '
    + 'this suite drives the real client the app ships';
}

// The reconnect settings frontend/src/services/socket.js gives the app, with the delays
// shortened so the test does not wait out a real backoff.
const CLIENT_OPTS = {
  transports: ['websocket', 'polling'],
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 50,
  reconnectionDelayMax: 200,
  randomizationFactor: 0.5,
};

// `ended` records why the SERVER ended each session.
function startInstance(port = 0) {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    const io = new Server(server, { transports: ['websocket', 'polling'] });
    const seen = [];
    const ended = [];
    io.on('connection', (socket) => {
      seen.push(socket.id);
      socket.on('disconnect', (reason) => ended.push(reason));
    });
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve({ server, io, seen, ended, port: server.address().port }));
  });
}

// shutdown() lifted out of server.js exactly as observability.test.js lifts it, with the
// REAL io and http server handed in.
function loadShutdown({ io, server }) {
  const start = serverSrc.indexOf('const SHUTDOWN_DEADLINE_MS');
  assert.ok(start > 0, 'server.js must declare SHUTDOWN_DEADLINE_MS');
  const endAnchor = "process.on('SIGINT', () => shutdown('SIGINT'));";
  const at = serverSrc.indexOf(endAnchor, start);
  assert.ok(at > start, 'server.js must register the SIGINT handler');
  const body = serverSrc.slice(start, at + endAnchor.length);

  const signals = {};
  let exited;
  const exitedAt = new Promise((resolve) => { exited = resolve; });
  const proc = {
    exitCodes: [],
    exit(code) { this.exitCodes.push(code); exited(code); },
    on: (sig, fn) => { signals[sig] = fn; },
  };
  const quiet = { log: () => {}, warn: () => {}, error: () => {} };
  const pool = { end: () => Promise.resolve() };
  const usageStore = { flushNow: () => Promise.resolve() };
  const timerHandles = [...serverSrc.matchAll(/^let (\w+(?:Interval|Kickoff)) = null;/gm)].map((m) => m[1]);
  // eslint-disable-next-line no-new-func
  new Function(
    'io', 'server', 'pool', 'usageStore', 'console', 'process', ...timerHandles,
    `${body}\nreturn shutdown;`
  )(io, server, pool, usageStore, quiet, proc, ...timerHandles.map(() => null));
  return { signals, proc, exitedAt };
}

function waitFor(emitter, event, ms, what) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms waiting for ${what}`)), ms);
    emitter.once(event, (...args) => { clearTimeout(timer); resolve(args); });
  });
}

async function until(check, ms, what) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out after ${ms}ms waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

// Both transports the app allows: a websocket (nearly everyone) and long polling (the
// fallback when a network will not carry a websocket).
for (const transports of [['websocket', 'polling'], ['polling']]) {
  test(`a deploy's SIGTERM leaves every connected client dialling the next instance, and it gets there (${transports[0]})`,
    { skip: skipReason, timeout: 20000 }, async () => {
    const old = await startInstance();
    const client = clientIo(`http://127.0.0.1:${old.port}`, { ...CLIENT_OPTS, transports });
    let next = null;
    try {
      await waitFor(client, 'connect', 5000, 'the first connect');
      assert.strictEqual(old.seen.length, 1);

      const reasons = [];
      client.on('disconnect', (reason) => reasons.push(reason));
      const gone = waitFor(client, 'disconnect', 5000, 'the client to notice the shutdown');

      const { signals, proc, exitedAt } = loadShutdown({ io: old.io, server: old.server });
      signals.SIGTERM();
      await gone;
      await until(() => old.ended.length > 0, 2000, 'the server to record why the session ended');

      assert.strictEqual(old.ended.length, 1, 'the server must have ended the one session it held');
      assert.notStrictEqual(old.ended[0], 'server namespace disconnect',
        'shutdown ended the session with a socket.io DISCONNECT packet, which the client never reconnects from '
        + '(over polling the packet happens not to be flushed in time, over a websocket it is)');

      assert.notStrictEqual(reasons[0], 'io server disconnect',
        'shutdown sent a socket.io DISCONNECT packet, and socket.io-client never reconnects from one: '
        + 'every open app would sit on a dead socket after every deploy');
      assert.strictEqual(client.active, true,
        `the client must still be trying after the shutdown (disconnect reason: ${reasons[0]})`);

      const code = await Promise.race([
        exitedAt,
        new Promise((_, reject) => setTimeout(() => reject(new Error('the drain never finished')), 5000)),
      ]);
      assert.strictEqual(code, 0);
      assert.deepStrictEqual(proc.exitCodes, [0]);

      // The next deploy comes up on the same address. Nobody backgrounds the
      // app, nobody flips the network: the client has to find it by itself.
      next = await startInstance(old.port);
      await waitFor(client, 'connect', 8000, 'the client to reconnect to the new instance on its own');
      assert.strictEqual(client.connected, true);
      assert.strictEqual(next.seen.length, 1, 'the reconnect must land on the new instance');
    } finally {
      client.close();
      if (next) await next.io.close();
      if (old.server.listening) await new Promise((r) => old.server.close(r));
    }
  });
}

test('the premise: socket.io-client does not come back from a server DISCONNECT, so shutdown must not send one',
  { skip: skipReason, timeout: 10000 }, async () => {
    // If this ever fails, the client library changed its rules, and the comment above
    // shutdown() in server.js needs rereading.
    const inst = await startInstance();
    const client = clientIo(`http://127.0.0.1:${inst.port}`, CLIENT_OPTS);
    try {
      await waitFor(client, 'connect', 5000, 'the first connect');
      const gone = waitFor(client, 'disconnect', 5000, 'the disconnect');
      inst.io.disconnectSockets(true);
      const [reason] = await gone;
      assert.strictEqual(reason, 'io server disconnect');
      assert.strictEqual(client.active, false, 'no retry is scheduled after a server DISCONNECT');
      // And the server-side reason the deploy test asserts against is what
      // that call produces, so the assertion there is not vacuous.
      await until(() => inst.ended.length > 0, 2000, 'the server to record why the session ended');
      assert.deepStrictEqual(inst.ended, ['server namespace disconnect']);
    } finally {
      client.close();
      await inst.io.close();
    }
  });
