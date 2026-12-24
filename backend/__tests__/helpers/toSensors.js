'use strict';
const { captureConsole } = require('./toCapture');
const { serve } = require('./toServe');

// Replaces authenticate, before a router takes it, with one that reads the account id from a
// request header.
function signInByHeader() {
  require('../../middleware/auth').authenticate = (req, res, next) => {
    const id = Number(req.headers['x-test-user']);
    if (!id) return res.status(401).json({ error: 'Authentication required' });
    req.user = { id, name: 'Owner', role: 'user' };
    return next();
  };
}

// Serves `app`, and returns a request that carries a device's key, an account id or neither.
function serveSensors(app) {
  const api = serve(app);
  return (path, { apiKey, body, method = 'POST', user } = {}) => api.call(method, path, body, {
    ...(apiKey === undefined ? {} : { 'x-api-key': apiKey }),
    ...(user === undefined ? {} : { 'x-test-user': String(user) }),
  });
}

// The console lines written while `fn` runs.
async function loggedLines(fn) {
  const logs = captureConsole();
  try {
    await fn();
  } finally {
    logs.restore();
  }
  return logs.lines;
}

module.exports = { signInByHeader, serveSensors, loggedLines };
