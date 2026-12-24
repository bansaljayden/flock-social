const router = require('express').Router();
const { body } = require('express-validator');
const pool = require('../config/database');
// The confirmation mail goes through the shared service, not a route-owned Resend client.
const { sendWaitlistConfirmation } = require('../services/emailService');
// Shape before content — see validators/shape.js.
const { EMAIL_FORM, requireScalarBody, rejectInvalid } = require('../validators/shape');

// 3 signups an hour per address, 500 confirmation emails a day.
const ipHourly = new Map(); // ip -> { count, resetAt }
let dailySends = { count: 0, resetAt: 0 };
const WAITLIST_IP_HOURLY = 3;
const WAITLIST_GLOBAL_DAILY = 500;

// On every request.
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

// Only when an email is sent.
function claimWaitlistSend() {
  const now = Date.now();
  if (now > dailySends.resetAt) {
    dailySends = { count: 0, resetAt: now + 24 * 60 * 60 * 1000 };
  }
  if (dailySends.count >= WAITLIST_GLOBAL_DAILY) return false;
  dailySends.count += 1;
  return true;
}

// Nothing was sent, so nothing is spent.
function refundWaitlistSend() {
  if (dailySends.count > 0) dailySends.count -= 1;
}

router.post('/',
  // isEmail accepts ["a@b.com"], which would be a 500 at the column.
  requireScalarBody,
  body('email').trim().isEmail().normalizeEmail(EMAIL_FORM).withMessage('Valid email is required'),
  async (req, res) => {
    try {
    if (!allowWaitlistSignup(req)) {
      return res.status(429).json({ error: 'Too many signups from this connection. Try again later.' });
    }

      if (rejectInvalid(req, res)) return;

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
