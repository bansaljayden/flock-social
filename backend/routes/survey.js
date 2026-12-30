'use strict';
const express = require('express');
const { authenticate } = require('../middleware/auth');
const survey = require('../services/outingSurvey');

const router = express.Router();
router.use(authenticate);

const isCount = (v) => Number.isInteger(v) && v >= 0 && v <= survey.MAX_COUNT;

router.get('/', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await survey.surveyState(req.user.id));
  } catch (err) {
    console.error('Survey read error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/', async (req, res) => {
  const { before, last_month: lastMonth, again } = req.body || {};
  if (!isCount(before) || !isCount(lastMonth)) {
    return res.status(400).json({ error: `Type a number from 0 to ${survey.MAX_COUNT} for both.` });
  }
  try {
    const saved = await survey.saveAnswer(req.user.id, before, lastMonth, again);
    if (!saved) return res.status(409).json({ error: 'This survey is not open to you, or you already answered it.' });
    res.status(201).json({ success: true });
  } catch (err) {
    console.error('Survey save error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/later', async (req, res) => {
  try {
    await survey.putOff(req.user.id);
    res.json({ success: true });
  } catch (err) {
    console.error('Survey put-off error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
