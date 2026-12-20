const express = require('express');
const { query, validationResult } = require('express-validator');
const { authenticate } = require('../middleware/auth');
const { getWeather, getForecast } = require('../services/weatherService');
// Shape before content — see validators/shape.js.
const { scalarOnly } = require('../validators/shape');

const router = express.Router();

router.use(authenticate);

// Both endpoints take latitude and longitude straight from the caller, and
// weatherService's daily and per-minute ceilings are GLOBAL.

const scalarCoord = (name, min, max, label) =>
  scalarOnly(query(name), label).isFloat({ min, max }).withMessage(`Valid ${label} required`);

// GET /api/weather?lat=...&lon=...
router.get('/',
  scalarCoord('lat', -90, 90, 'latitude'),
  scalarCoord('lon', -180, 180, 'longitude'),
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const lat = parseFloat(req.query.lat);
      const lon = parseFloat(req.query.lon);
      const weather = await getWeather(lat, lon, { userId: req.user.id });

      if (!weather) {
        return res.status(502).json({ error: 'Weather data unavailable' });
      }

      res.json(weather);
    } catch (err) {
      console.error('[Weather] Route error:', err);
      res.status(500).json({ error: 'Failed to fetch weather' });
    }
  }
);

// GET /api/weather/forecast?lat=...&lon=... — 5-day daily forecast
router.get('/forecast',
  scalarCoord('lat', -90, 90, 'latitude'),
  scalarCoord('lon', -180, 180, 'longitude'),
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const lat = parseFloat(req.query.lat);
      const lon = parseFloat(req.query.lon);
      const forecast = await getForecast(lat, lon, { userId: req.user.id });

      // An empty forecast is not a forecast (§o round: "does nothing").
      if (!forecast || (Array.isArray(forecast) && forecast.length === 0)) {
        return res.status(502).json({ error: 'Forecast data unavailable' });
      }

      res.json({ forecast });
    } catch (err) {
      console.error('[Weather] Forecast route error:', err);
      res.status(500).json({ error: 'Failed to fetch forecast' });
    }
  }
);

module.exports = router;
