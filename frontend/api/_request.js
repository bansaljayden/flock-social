'use strict';

// What invite-preview.js and marketing-page.js share.

// Every value that reaches a document goes through this.
function esc(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// One query parameter of a request. The rewrite supplies it and Vercel merges the request's own
// query string in alongside, so it can come twice: twice the same is one, two different are none.
function queryParam(req, name) {
  const only = (values) => (new Set(values).size === 1 ? values[0] : undefined);
  const raw = req && req.query ? req.query[name] : undefined;
  const value = Array.isArray(raw) ? only(raw) : raw;
  if (typeof value === 'string') return value;
  if (!req || typeof req.url !== 'string') return undefined;
  try {
    return only(new URL(req.url, 'http://localhost').searchParams.getAll(name));
  } catch (err) {
    return undefined;
  }
}

module.exports = { esc, queryParam };
