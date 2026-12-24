'use strict';

// `via` is for a suite that has replaced global fetch with a stub of its own.
module.exports = async function jsonRequest(method, url, body, { token, headers, via = fetch } = {}) {
  const res = await via(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* an empty or plain-text answer */ }
  return { status: res.status, headers: res.headers, body: json, text };
};
