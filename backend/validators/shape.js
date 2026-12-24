// Shape before content — the one definition, for every route.

const { validationResult } = require('express-validator');
const { stripHtml } = require('../utils/sanitize');

const isScalar = (v) => v === undefined || v === null || typeof v !== 'object';

// Put it FIRST in the chain, so the rules after it are reading a value whose shape is
// already settled.
const scalarOnly = (chain, label) => chain.custom(isScalar).withMessage(`Invalid ${label}`);

// `shape -> trim -> strip markup -> trim again`, as a reusable chain fragment, for any
// field a person types that is read back on a surface this route does not own.
const freeText = (chain, label) => scalarOnly(chain, label).trim().customSanitizer(stripHtml).trim();

// For normalizeEmail(). A hyphen is part of a Yahoo address: by default main-street@yahoo.com
// becomes main@yahoo.com, somebody else's mailbox.
const EMAIL_FORM = { yahoo_remove_subaddress: false };

// Whole-body gate, for a route on which EVERY body field is a single scalar and nothing
// it accepts is ever legitimately structured.
function requireScalarBody(req, res, next) {
  const body = req.body;
  // body-parser runs in strict mode, so this is an object or an array; either
  // way the validators below will answer for the missing required fields.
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

module.exports = { isScalar, scalarOnly, freeText, EMAIL_FORM, requireScalarBody, rejectInvalid };
