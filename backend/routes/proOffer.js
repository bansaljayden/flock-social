'use strict';
// GET /api/pro-offer: whether Flock Pro is on sale on the web, and at what price.
const express = require('express');
const billing = require('../services/proBilling');
const { describePlans } = require('./pro');

const router = express.Router();

router.get('/', async (req, res) => {
  try {
    const checkout = billing.webCheckout();
    const offer = checkout.ready
      ? { available: true, plans: await describePlans(), trialDays: billing.trialDays(), taxAdded: billing.taxEnabled() }
      : { available: false, plans: [] };
    res.set('Cache-Control', 'public, max-age=300').json(offer);
  } catch (err) {
    console.error('[pro-offer]', err?.message || err);
    // The server forgets a failed lookup in a minute, so a browser must not keep this answer.
    res.set('Cache-Control', 'no-store').json({ available: false, plans: [] });
  }
});

module.exports = router;
