const express = require('express');
const { authenticate } = require('../middleware/auth');
const { getEntitlements } = require('../services/entitlements');

const router = express.Router();

router.use(authenticate);

// GET /api/entitlements — current user's premium status + Birdie quota.
router.get('/', async (req, res) => {
  try {
    // Nothing may keep a copy: it could show one person another's subscription, or "not a
    // subscriber" after a purchase.
    res.set('Cache-Control', 'no-store');

    if (!req.user?.id) return res.status(401).json({ error: 'Authentication required' });

    const entitlements = await getEntitlements(req.user.id);
    res.json(entitlements);
  } catch (err) {
    // The client keeps this for the session, so a false read during a database blip would show the
    // upgrade sheet to somebody who paid. A 503 is retried.
    if (err?.entitlementUnavailable) {
      console.error('Get entitlements unavailable:', err.reason);
      res.set('Retry-After', '5');
      return res.status(503).json({
        error: 'Could not check your plan just now. Try again.',
        code: 'ENTITLEMENT_UNAVAILABLE',
        retryable: true,
      });
    }
    console.error('Get entitlements error:', err);
    res.status(500).json({ error: 'Failed to get entitlements' });
  }
});

module.exports = router;
