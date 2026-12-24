'use strict';
// For the verified owner, then Roost (checkVenueTier), as the table routes in routes/sensors.js. No
// model call. The app's own table summary never carries the forecast.
const express = require('express');
const { param, query } = require('express-validator');
const pool = require('../config/database');
const { authenticate } = require('../middleware/auth');
const { checkVenueTier } = require('../services/venueEntitlements');
const { scalarOnly, rejectInvalid } = require('../validators/shape');
const tableInsights = require('../services/tableInsights');

const router = express.Router();

const NOT_THE_OWNER = { error: 'Table monitoring is for the verified owner of this venue.' };

async function ownerMay(req, res) {
  if (rejectInvalid(req, res)) return false;
  const owns = await pool.query(
    'SELECT 1 FROM venue_profiles WHERE user_id = $1 AND google_place_id = $2 AND verified = true LIMIT 1',
    [req.user.id, req.params.placeId]
  );
  if (!owns.rows.length) {
    res.status(403).json(NOT_THE_OWNER);
    return false;
  }
  const plan = await checkVenueTier(req.user.id, 'pro');
  if (!plan.ok) {
    res.status(403).json(plan.body);
    return false;
  }
  return true;
}

const placeIdParam = () => param('placeId').isString().isLength({ min: 1, max: 255 }).withMessage('placeId required');

router.get('/:placeId/last-night', authenticate, [placeIdParam()], async (req, res) => {
  try {
    if (!(await ownerMay(req, res))) return undefined;
    const lastNight = await tableInsights.lastNightSummary(req.params.placeId);
    return res.json({ last_night: lastNight });
  } catch (err) {
    console.error('Table last night error:', err.message);
    return res.status(500).json({ error: 'Server error' });
  }
});

router.get('/:placeId/free-forecast', authenticate, [
  placeIdParam(),
  scalarOnly(query('dow'), 'dow').bail().isInt({ min: 0, max: 6 }).withMessage('dow must be 0 (Sunday) to 6').toInt(),
  scalarOnly(query('hour'), 'hour').bail().isInt({ min: 0, max: 23 }).withMessage('hour must be 0 to 23').toInt(),
], async (req, res) => {
  try {
    if (!(await ownerMay(req, res))) return undefined;
    const forecast = await tableInsights.freeForecast(req.params.placeId, req.query.dow, req.query.hour);
    return res.json({ forecast });
  } catch (err) {
    console.error('Table free forecast error:', err.message);
    return res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
