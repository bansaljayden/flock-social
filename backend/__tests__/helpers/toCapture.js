'use strict';
const { stubModule } = require('./toStubModule');

function put(values) {
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

// setEnv changes environment variables, and resetEnv puts back every one it has changed.
function envKeeper() {
  const saved = {};
  return {
    setEnv(vars) {
      for (const k of Object.keys(vars)) if (!(k in saved)) saved[k] = process.env[k];
      put(vars);
    },
    resetEnv: () => put(saved),
  };
}

// Runs `fn` with these environment variables set, or unset where undefined, and puts them back
// when it finishes or its promise settles.
function withEnv(vars, fn) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  put(vars);
  let out;
  try { out = fn(); } catch (e) { put(saved); throw e; }
  if (out && typeof out.then === 'function') return out.finally(() => put(saved));
  put(saved);
  return out;
}

const printed = (x) => {
  if (x instanceof Error) return `${x.name}: ${x.message}`;
  return typeof x === 'string' ? x : JSON.stringify(x);
};

// Everything written to the console until `restore`.
function captureConsole() {
  const real = { log: console.log, warn: console.warn, error: console.error };
  const lines = [];
  const push = (...a) => lines.push(a.map(printed).join(' '));
  Object.assign(console, { log: push, warn: push, error: push });
  return { lines, text: () => lines.join('\n'), restore: () => Object.assign(console, real) };
}

async function capturingLogs(fn) {
  const logs = captureConsole();
  try {
    return { result: await fn(), lines: logs.text() };
  } finally {
    logs.restore();
  }
}

// A fetch that always gives `answer` and records its calls.
function fakeFetch(answer) {
  const fn = async (url, init) => {
    fn.calls.push({ url: String(url), init });
    return typeof answer === 'function' ? answer(url, init) : answer;
  };
  fn.calls = [];
  return fn;
}

// Replaces the `resend` package until `restore`, with a client that records every send.
function stubResend({ error = null, throws = null } = {}) {
  const file = require.resolve('resend');
  const real = require.cache[file];
  const sends = [];
  stubModule(file, {
    Resend: class {
      constructor(key) {
        this.emails = {
          send: async (payload, options) => {
            sends.push({ payload, options, key });
            if (throws) throw new Error(throws);
            if (error) return { data: null, error };
            return { data: { id: `msg_${sends.length}` }, error: null };
          },
        };
      }
    },
  });
  return {
    sends,
    restore() {
      if (real) require.cache[file] = real;
      else delete require.cache[file];
    },
  };
}

module.exports = { envKeeper, withEnv, captureConsole, capturingLogs, fakeFetch, stubResend };
