'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const jsonRequest = require('./jsonRequest');
const { listen } = require('./testServer');

// The multi-element array satisfies isLength by joining, and the empty array satisfies
// every length and range rule by having nothing to check.
const NON_SCALARS = [[], ['x'], ['a', 'b'], [1], [['x']], {}, { a: 1 }, { $ne: null }];

// `reset` runs before each call; `statements` answers the SQL sent since, past the auth lookup.
module.exports = function shapeSweep(app, { token, reset, statements }) {
  const server = http.createServer(app);
  let base;
  test.before(async () => { base = await listen(server); });
  test.after(() => server.close());

  function call(method, path, body, { auth = true } = {}) {
    reset();
    return jsonRequest(method, base + path, body, { token: auth && token });
  }

  async function refusedBeforeSql(method, path, payload, label, opts) {
    const res = await call(method, path, payload, opts);
    assert.strictEqual(res.status, 400, `${label} -> ${res.status} ${res.text}`);
    assert.deepStrictEqual(statements(), [], `${label}: reached the database anyway`);
  }

  function sweep(name, { method, path, base: basePayload, fields, auth = true }) {
    test(`${name}: a non-scalar in any scalar field is a 400 before any query`, async () => {
      for (const field of fields) {
        for (const v of NON_SCALARS) {
          await refusedBeforeSql(method, path, { ...basePayload(), [field]: v },
            `${name} ${field}=${JSON.stringify(v)}`, { auth });
        }
      }
    });
  }

  return { call, refusedBeforeSql, sweep };
};
