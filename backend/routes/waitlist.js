const router = require('express').Router();
const { body, validationResult } = require('express-validator');
const pool = require('../config/database');
// The confirmation mail goes through the shared service, not a route-owned Resend client.
const { sendWaitlistConfirmation } = require('../services/emailService');
// Shape before content — see validators/shape.js.
const { requireScalarBody } = require('../validators/shape');

// An earlier change budget: 3 signups/hour per IP, 500 confirmation sends/day globally.
// In-memory is fine on the single-instance deployment.
const ipHourly = new Map(); // ip -> { count, resetAt }
let dailySends = { count: 0, resetAt: 0 };
const WAITLIST_IP_HOURLY = 3;
const WAITLIST_GLOBAL_DAILY = 500;

// Charged on every request (that's the abuse signal), unlike the global send budget
// below.
function allowWaitlistSignup(req) {
  const now = Date.now();
  const ip = req.ip || 'unknown';
  if (ipHourly.size > 5000) {
    for (const [k, v] of ipHourly) { if (now > v.resetAt) ipHourly.delete(k); }
  }
  let entry = ipHourly.get(ip);
  if (!entry || now > entry.resetAt) {
    entry = { count: 0, resetAt: now + 60 * 60 * 1000 };
    ipHourly.set(ip, entry);
  }
  if (entry.count >= WAITLIST_IP_HOURLY) return false;
  entry.count += 1;
  return true;
}

// The global budget exists to bound outbound MAIL, so it is spent only when an email is
// actually sent.
function claimWaitlistSend() {
  const now = Date.now();
  if (now > dailySends.resetAt) {
    dailySends = { count: 0, resetAt: now + 24 * 60 * 60 * 1000 };
  }
  if (dailySends.count >= WAITLIST_GLOBAL_DAILY) return false;
  dailySends.count += 1;
  return true;
}

// Handing it back keeps the budget's own rule — spent only when an email is actually sent
// — true in keyless deployments too.
function refundWaitlistSend() {
  if (dailySends.count > 0) dailySends.count -= 1;
}

// waitlist table lives in migrations/003 — route-owned DDL raced the
// migration runner on fresh deployments (see REVIEW-ROUND5).

// POST /api/waitlist — no auth required
router.post('/',
  // Shape first, for the whole body. `{"email": ["a@b.com"]}` satisfies
  // isEmail — express-validator expands an array field into one instance per
  // element and validates each on its own, so a one-element array of a valid
  // address passes every rule in the chain — and then STAYS an array in
  // req.body, because normalizeEmail hands a non-string back untouched. The
  // array reached node-postgres as the parameter for `waitlist.email`
  // (VARCHAR(255)) and came back a 500. On the one unauthenticated write
  // surface in the product, reachable by anyone with the marketing site open.
  requireScalarBody,
  body('email').trim().isEmail().normalizeEmail().withMessage('Valid email is required'),
  async (req, res) => {
    try {
    if (!allowWaitlistSignup(req)) {
      return res.status(429).json({ error: 'Too many signups from this connection. Try again later.' });
    }

      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const { email } = req.body;

      // Insert (ignore duplicates)
      const result = await pool.query(
        `INSERT INTO waitlist (email) VALUES ($1) ON CONFLICT (email) DO NOTHING RETURNING id`,
        [email]
      );

      const isNew = result.rows.length > 0;

      // Send confirmation email for new signups.
      if (isNew && claimWaitlistSend()) {
        const outcome = await sendWaitlistConfirmation({ to: email });
        if (outcome.skipped) refundWaitlistSend();
      }

      res.status(201).json({
        success: true,
        alreadyOnList: !isNew,
        message: isNew ? "You're on the list." : "You're already on the list.",
      });
    } catch (err) {
      console.error('[Waitlist] Error:', err);
      res.status(500).json({ error: 'Server error' });
    }
  }
);

module.exports = router;

// Nothing in the running server calls this.
module.exports.__test = {
  reset() {
    ipHourly.clear();
    dailySends = { count: 0, resetAt: 0 };
  },
  exhaustMailBudget() {
    dailySends = { count: WAITLIST_GLOBAL_DAILY, resetAt: Date.now() + 24 * 60 * 60 * 1000 };
  },
  mailSendsToday: () => dailySends.count,
  WAITLIST_IP_HOURLY,
  WAITLIST_GLOBAL_DAILY,
};
