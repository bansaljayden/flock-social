const express = require('express');
const { body } = require('express-validator');
const { rejectInvalid } = require('../validators/shape');
const pool = require('../config/database');
const { authenticate } = require('../middleware/auth');

const router = express.Router();
router.use(authenticate);

// A phone, a tablet, a laptop, a couple of browsers.
const MAX_TOKENS_PER_USER = 20;

router.post('/register',
  [
    // An FCM token is about 160 to 350 characters, and the column is TEXT.
    body('token').isString().trim().isLength({ min: 8, max: 1024 })
      .withMessage('Token is required'),
    body('deviceType').optional({ values: 'null' }).isIn(['web', 'ios', 'android'])
      .withMessage('Unknown device type'),
    // The device's own IANA zone name, e.g. 'America/New_York'.
    body('timezone').optional({ values: 'falsy' }).isString().trim()
      .isLength({ min: 1, max: 64 }).matches(/^[A-Za-z0-9_+/-]+$/)
      .withMessage('Invalid timezone'),
  ],
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

      const token = String(req.body.token).trim();
      const { deviceType } = req.body;
      const safeDeviceType = ['web', 'ios', 'android'].includes(deviceType) ? deviceType : 'web';
      // Only ever WIDENED, never cleared, by the upsert below.
      const rawZone = typeof req.body.timezone === 'string' ? req.body.timezone.trim() : '';
      const timezone = rawZone ? rawZone.slice(0, 64) : null;

      // A device token is on one account. UNIQUE(token) (migration 002) makes this one upsert a
      // transfer.
      const claim = await pool.query(
        `INSERT INTO device_tokens (user_id, token, device_type, timezone, signed_in_at, timezone_reported_at)
         VALUES ($1, $2, $3, $4::text, to_timestamp($5::double precision),
                 CASE WHEN $4::text IS NULL THEN NULL ELSE NOW() END)
         ON CONFLICT (token) DO UPDATE
         SET user_id = EXCLUDED.user_id,
             device_type = EXCLUDED.device_type,
             timezone = COALESCE(EXCLUDED.timezone, device_tokens.timezone),
             timezone_reported_at = COALESCE(EXCLUDED.timezone_reported_at, device_tokens.timezone_reported_at),
             signed_in_at = CASE WHEN device_tokens.user_id = EXCLUDED.user_id
                                 THEN GREATEST(device_tokens.signed_in_at, EXCLUDED.signed_in_at)
                                 ELSE EXCLUDED.signed_in_at END,
             updated_at = NOW()
         WHERE device_tokens.user_id = EXCLUDED.user_id
            OR device_tokens.signed_in_at IS NULL
            OR EXCLUDED.signed_in_at >= device_tokens.signed_in_at
         RETURNING id`,
        [req.user.id, token, safeDeviceType, timezone, req.tokenIssuedAt ?? null]
      );
      // A newer sign-in on this device holds it.
      if (claim && claim.rowCount === 0) {
        return res.status(409).json({ error: 'This device is signed in to a newer session.' });
      }

      // Nothing bounded how many tokens one account could accumulate.
      await pool.query(
        `DELETE FROM device_tokens
          WHERE user_id = $1
            AND id NOT IN (
              SELECT id FROM device_tokens
               WHERE user_id = $1
               ORDER BY updated_at DESC NULLS LAST, id DESC
               LIMIT $2
            )`,
        [req.user.id, MAX_TOKENS_PER_USER]
      ).catch((e) => console.warn('Device token prune failed:', e.message));

      res.json({ registered: true });
    } catch (err) {
      console.error('Register token error:', err);
      res.status(500).json({ error: 'Failed to register token' });
    }
  }
);

// This device only. POST /api/auth/logout deletes the row too, so it goes if either request lands.
router.delete('/unregister',
  [body('token').isString().trim().isLength({ min: 1, max: 1024 }).withMessage('Token is required')],
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

      await pool.query(
        'DELETE FROM device_tokens WHERE user_id = $1 AND token = $2',
        [req.user.id, String(req.body.token).trim()]
      );

      res.json({ unregistered: true });
    } catch (err) {
      console.error('Unregister token error:', err);
      res.status(500).json({ error: 'Failed to unregister token' });
    }
  }
);

router.delete('/unregister-all', async (req, res) => {
  try {
    // A browser cannot own an iOS row, so it must not delete one.
    const kind = ['web', 'ios', 'android'].includes(req.query.deviceType) ? req.query.deviceType : null;
    await pool.query(
      'DELETE FROM device_tokens WHERE user_id = $1 AND ($2::text IS NULL OR device_type = $2)',
      [req.user.id, kind]
    );
    res.json({ cleared: true });
  } catch (err) {
    console.error('Unregister all tokens error:', err);
    res.status(500).json({ error: 'Failed to clear tokens' });
  }
});

module.exports = router;
