'use strict';
const http = require('node:http');
const test = require('node:test');

// Taken when this loads, so a test that replaces global.fetch still reaches its own server.
const realFetch = global.fetch;

// JSON requests to `api.base`, which is read at each call.
function requests(api) {
  api.call = async (method, path, body, headers = {}) => {
    const res = await realFetch(api.base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, body: json, text, headers: res.headers };
  };
  // A read whose body is the plain text when it is not JSON.
  api.get = async (path) => {
    const res = await api.call('GET', path);
    return res.body === null ? { ...res, body: res.text } : res;
  };
  return api;
}

// Serves `app` on a free local port from the file's first test to its last.
function serve(app) {
  const server = http.createServer(app);
  const api = requests({ base: null });
  test.before(() => new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      api.base = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  }));
  test.after(() => new Promise((resolve) => server.close(resolve)));
  return api;
}

module.exports = { serve, requests };
