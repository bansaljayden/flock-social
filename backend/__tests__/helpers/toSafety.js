'use strict';
const http = require('node:http');
const express = require('express');
const jwt = require('jsonwebtoken');

const ME = { id: 7, email: 'me@example.com', name: 'Me', role: 'user', is_banned: false, token_version: 0 };

// One request to `router`, signed in as `userId`, behind the real authenticate.
async function call(router, method, urlPath, body, { userId = ME.id, io = null } = {}) {
  const app = express();
  app.use(express.json());
  if (io) app.set('io', io);
  app.use('/api', router);
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const token = jwt.sign({ userId, tv: 0 }, process.env.JWT_SECRET);
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${urlPath}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  } finally {
    await new Promise((r) => server.close(r));
  }
}

// Sends every statement to `handler`, except authenticate's read of the caller's row and the
// transaction ones, and records them all.
function stubPool(handler, userRow = ME) {
  const pool = require('../../config/database');
  const { query, connect } = pool;
  const calls = [];
  const run = async (text, params) => {
    const sql = String(text);
    calls.push({ text: sql, params });
    if (sql.includes('FROM users WHERE id = $1') && sql.includes('token_version')) {
      return { rows: [typeof userRow === 'function' ? userRow(Number(params[0])) : userRow] };
    }
    return (await handler(sql, params)) || { rows: [], rowCount: 0 };
  };
  pool.query = run;
  pool.connect = async () => ({
    query: async (text, params) => {
      const sql = String(text);
      if (!/^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(sql) && !sql.includes('pg_advisory_xact_lock')) return run(text, params);
      calls.push({ text: sql, params });
      return { rows: [], rowCount: 0 };
    },
    release: () => {},
  });
  return { calls, restore: () => Object.assign(pool, { query, connect }) };
}

// Captures the mail that would have been sent.
function stubMail(result = { sent: true, id: 't' }) {
  const emailService = require('../../services/emailService');
  const { sendEmail } = emailService;
  const mails = [];
  emailService.sendEmail = async (msg) => {
    mails.push(msg);
    return typeof result === 'function' ? result(msg) : result;
  };
  return { mails, restore: () => { emailService.sendEmail = sendEmail; } };
}

module.exports = { ME, call, stubPool, stubMail };
