'use strict';
// Flock Pro bought on the web. Never writes users.is_premium: that is routes/revenuecat.js
// (services/proBilling.js).
const express = require('express');
const { body } = require('express-validator');
const { rejectInvalid } = require('../validators/shape');
const pool = require('../config/database');
const { authenticate } = require('../middleware/auth');
const { getPremiumState } = require('../services/entitlements');
const billing = require('../services/proBilling');
const { syncFresh, syncPremiumFromRevenueCat } = require('./revenuecat');
const { acknowledgePurchase } = require('../services/proAcknowledgment');
const { PLACE_ID_RE } = require('../utils/places');

const router = express.Router();

const PLANS = ['monthly', 'yearly'];
// Where a checkout was started from (services/proBilling.js successUrl).
const RETURN_FROM = ['forecast', 'birdie', 'settings', 'pro_page'];

async function describePrices(prices) {
  const plans = [];
  for (const id of PLANS) {
    if (!prices[id]) continue;
    const p = await billing.describePrice(prices[id]);
    plans.push({ id, unitAmount: p.unitAmount, currency: p.currency, interval: p.interval, label: billing.formatAmount(p) });
  }
  return plans;
}

const describePlans = () => describePrices(billing.planPrices());

router.use(authenticate);

const errorSender = (tag) => (res, err, fallback) => {
  const status = err && Number.isInteger(err.status) ? err.status : 500;
  if (status >= 500) console.error(`[${tag}] ${fallback}:`, err?.message || err);
  res.status(status).json({
    error: status >= 500 ? fallback : err.message,
    // Only our own codes reach the client.
    ...(status < 500 && err && err.code ? { code: err.code } : {}),
  });
};
const sendError = errorSender('pro');

router.get('/status', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    const state = await getPremiumState(req.user.id);
    if (!state.known) {
      res.set('Retry-After', '5');
      return res.status(503).json({ error: 'Could not check your plan just now. Try again.', retryable: true });
    }
    const checkout = billing.webCheckout(req.user.id);
    const customerId = await billing.customerIdFor(req.user.id);
    // Known at once with no Stripe customer, else only once Stripe answers. Until then
    // hasWebSubscription is null: the app reads false as "not billed on the web" and opens Apple's
    // screen, which cannot cancel this.
    let webKnown = !customerId;
    let canManageWeb = false;
    if (customerId && billing.stripeConfigured()) {
      webKnown = true;
      canManageWeb = await billing.hasEverSubscribed(customerId).catch(() => {
        webKnown = false;
        return false;
      });
    }
    // Already set to end, so the page offers Keep Pro. A failed read leaves these null.
    let subscription = null;
    if (canManageWeb) {
      subscription = await billing.webSubscriptionState(req.user.id).catch((err) => {
        console.warn('[pro] status could not read the web subscription:', err?.message || err);
        webKnown = false;
        return null;
      });
    }
    // A failed price lookup hides the offer, not the page, which subscribers still need.
    let plans = [];
    let sellable = checkout.ready;
    if (sellable) {
      try {
        plans = await describePlans();
      } catch (err) {
        console.warn('[pro] status could not describe prices:', err?.message || err);
        sellable = false;
      }
    }
    res.json({
      isPremium: state.premium,
      checkoutAvailable: sellable,
      plans,
      // Only for somebody who has never subscribed, as checkout enforces.
      trialDays: sellable && !canManageWeb ? billing.trialDays() : 0,
      taxAdded: sellable ? billing.taxEnabled() : false,
      // Once a Stripe customer, the portal has something to show.
      canManageWeb,
      // Null when Stripe could not be asked.
      hasWebSubscription: subscription ? true : (webKnown ? false : null),
      cancelAtPeriodEnd: subscription ? subscription.cancelAtPeriodEnd : false,
      periodEnd: subscription ? subscription.periodEnd : null,
    });
  } catch (err) {
    sendError(res, err, 'Could not load Flock Pro just now.');
  }
});

router.post('/checkout', [
  body('plan').isString().isIn(PLANS).withMessage('Choose monthly or yearly.'),
  body('from').optional({ values: 'null' }).isString().isIn(RETURN_FROM).withMessage('That return place is not valid.'),
  body('place').optional({ values: 'null' }).isString().matches(PLACE_ID_RE).withMessage('That venue is not valid.'),
  body('code').optional({ values: 'null' }).isString().matches(/^[A-Za-z0-9]{3,32}$/).withMessage('That code is not valid.'),
], async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;
    const checkout = billing.webCheckout(req.user.id);
    if (!checkout.ready) {
      return res.status(503).json({ error: 'Flock Pro is not on sale on the web yet.', code: 'CHECKOUT_OFF' });
    }
    const state = await getPremiumState(req.user.id);
    if (!state.known) {
      res.set('Retry-After', '5');
      return res.status(503).json({ error: 'Could not check your plan just now. Try again.', retryable: true });
    }
    if (state.premium) {
      return res.status(409).json({ error: 'You already have Flock Pro.', code: 'ALREADY_PRO' });
    }
    const u = await pool.query('SELECT id, email, name FROM users WHERE id = $1', [req.user.id]);
    if (!u.rows[0]) return res.status(404).json({ error: 'Account not found.' });
    const url = await billing.createCheckout(u.rows[0], req.body.plan, {
      from: req.body.from || undefined,
      place: req.body.from === 'forecast' ? req.body.place || undefined : undefined,
      code: req.body.code || undefined,
    });
    res.json({ url });
  } catch (err) {
    sendError(res, err, 'Could not start checkout. Try again.');
  }
});

async function changeRenewal(req, res, cancel) {
  try {
    if (!billing.stripeConfigured()) {
      return res.status(503).json({ error: 'Web billing is not available right now.', code: 'BILLING_OFF' });
    }
    const result = cancel
      ? await billing.cancelAtPeriodEnd(req.user.id)
      : await billing.resumeSubscription(req.user.id);
    res.json(result);
  } catch (err) {
    sendError(res, err, cancel ? 'Could not cancel just now. Try again.' : 'Could not keep Pro just now. Try again.');
  }
}

router.post('/cancel', (req, res) => changeRenewal(req, res, true));
router.post('/resume', (req, res) => changeRenewal(req, res, false));

router.post('/portal', async (req, res) => {
  try {
    if (!billing.stripeConfigured()) {
      return res.status(503).json({ error: 'Web billing is not available right now.', code: 'BILLING_OFF' });
    }
    const url = await billing.createPortal(req.user.id);
    res.json({ url });
  } catch (err) {
    sendError(res, err, 'Could not open billing. Try again.');
  }
});

router.post('/confirm', [
  body('sessionId').isString().isLength({ min: 8, max: 200 }).matches(/^cs_[A-Za-z0-9_]+$/)
    .withMessage('That checkout reference is not valid.'),
], async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;
    if (!billing.stripeConfigured()) {
      return res.status(503).json({ error: 'Web billing is not available right now.', code: 'BILLING_OFF' });
    }
    const result = await billing.confirmCheckout(req.user.id, req.body.sessionId);
    if (!result.complete) return res.json({ complete: false, isPremium: false });
    // Now, so the buyer lands in the app already Pro.
    let isPremium = false;
    try {
      isPremium = await syncPremiumFromRevenueCat(req.user.id);
    } catch (err) {
      console.warn('[pro] confirm could not reach RevenueCat yet:', err?.message || err);
    }
    // If the webhook's send failed. Not awaited.
    if (result.session) {
      acknowledgePurchase(req.user.id, result.session).catch((err) => {
        console.warn('[pro] purchase acknowledgment failed:', err?.message || err);
      });
    }
    res.json({ complete: true, isPremium });
  } catch (err) {
    sendError(res, err, 'Could not confirm your purchase yet. It can take a minute.');
  }
});

// A restore sends no event, and a missed webhook stays missed, so this asks for the account's whole
// state.
router.post('/sync', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    if (!billing.revenueCatApiConfigured()) {
      return res.status(503).json({ error: 'Could not check your plan just now. Try again.', code: 'SYNC_OFF' });
    }
    const isPremium = await syncFresh(req.user.id);
    res.json({ isPremium });
  } catch (err) {
    // Nothing was written, and the app polls.
    console.warn('[pro] sync could not reach RevenueCat:', err?.message || err);
    res.set('Retry-After', '5');
    res.status(503).json({ error: 'Could not check your plan just now. Try again.', retryable: true });
  }
});

module.exports = router;
module.exports.describePlans = describePlans;
module.exports.describePrices = describePrices;
module.exports.errorSender = errorSender;
