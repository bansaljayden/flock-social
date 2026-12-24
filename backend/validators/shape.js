// Shape before content — the one definition, for every route.

const { validationResult } = require('express-validator');
const { stripHtml } = require('../utils/sanitize');

// Ids are INT4: an unbounded isInt() turns a long number into a 500.
const INT4_MAX = 2147483647;

const isScalar = (v) => v === undefined || v === null || typeof v !== 'object';

// First in the chain, so the rules after it read a settled shape.
const scalarOnly = (chain, label) => chain.custom(isScalar).withMessage(`Invalid ${label}`);

// For anything a person types that is read somewhere else.
const freeText = (chain, label) => scalarOnly(chain, label).trim().customSanitizer(stripHtml).trim();

// For normalizeEmail(). A hyphen is part of a Yahoo address: by default main-street@yahoo.com
// becomes main@yahoo.com, somebody else's mailbox.
const EMAIL_FORM = { yahoo_remove_subaddress: false };

// For a route where every body field is one scalar.
function requireScalarBody(req, res, next) {
  const body = req.body;
  // An object or an array: body-parser is strict.
  if (body === null || body === undefined) return next();
  if (typeof body !== 'object') return next();
  for (const [field, value] of Object.entries(body)) {
    if (value !== null && typeof value === 'object') {
      return res.status(400).json({ error: `${field} must be a single value` });
    }
  }
  return next();
}

// A validator chain does nothing until its result is read: true means a 400 has been sent.
function rejectInvalid(req, res, message) {
  const errors = validationResult(req);
  if (errors.isEmpty()) return false;
  res.status(400).json({ error: message || errors.array()[0].msg });
  return true;
}

module.exports = { INT4_MAX, isScalar, scalarOnly, freeText, EMAIL_FORM, requireScalarBody, rejectInvalid };
