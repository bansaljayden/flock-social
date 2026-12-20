'use strict';
// GET /api/pro-offer: whether Flock Pro is on sale on the web, and at what price.
const express = require('express');
const billing = require('../services/proBilling');
const { describePlans } = require('./pro');

const router = express.Router();

router.get('/', async (req, res) => {
  try {
    res.set('Cache-Control', 'public, max-age=300');
    const checkout = billing.webCheckout();
    if (!checkout.ready) return res.json({ available: false, plans: [] });
    res.json({
      available: true,
      plans: await describePlans(),
      trialDays: billing.trialDays(),
      taxAdded: billing.taxEnabled(),
    });
  } catch (err) {
    console.error('[pro-offer]', err?.message || err);
    res.json({ available: false, plans: [] });
  }
});

module.exports = router;
