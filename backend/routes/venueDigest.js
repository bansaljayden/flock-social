// The responses are small HTML pages, not JSON, because a person is looking at
// them. They flip venue_profiles.notification_prefs.weekly, the same column the
// dashboard's "Monday email" switch writes, so the dashboard shows the truth
// the next time the owner opens it.
const express = require('express');
const router = express.Router();
const { validationResult } = require('express-validator');
const { applyOptOut, readOptOutState } = require('../services/venueDigest');
const { page, confirmForm, tokenValidator } = require('./unsubscribe');

// Every page here calls the send "the Monday email", which is also the name of the switch
// in the venue dashboard.
const MISSING_TOKEN = [
  'That link is not right',
  'This unsubscribe link is missing its token. Open the link from the email again, or turn off the Monday email in your venue dashboard.',
];

const BAD_TOKEN = [
  'That link has expired',
  'This unsubscribe link is no longer valid. You can still turn off the Monday email in your venue dashboard, or use the link in a newer Monday email.',
];

const DONE = [
  'You are unsubscribed',
  'The Monday email for your venue is off. You can turn it back on any time with the Monday email switch in your venue dashboard.',
];

// GET: read and draw. Every branch here is a response and none of them writes.
router.get('/opt-out', tokenValidator, async (req, res) => {
  try {
    if (!validationResult(req).isEmpty()) {
      return res.status(400).type('html').send(page(...MISSING_TOKEN));
    }
    const state = await readOptOutState(req.query.token);
    if (!state.ok) {
      return res.status(400).type('html').send(page(...BAD_TOKEN));
    }
    if (state.alreadyOff) {
      return res.status(200).type('html').send(page(...DONE));
    }
    const action = `${req.baseUrl}${req.path}?token=${encodeURIComponent(req.query.token)}`;
    return res.status(200).type('html').send(page(
      'Turn off the Monday email?',
      'This stops the Monday email for your venue. Nothing else about your account changes, and your dashboard keeps working the same way.',
      confirmForm(action, 'Turn off the Monday email')
    ));
  } catch (err) {
    console.error('Digest opt-out page error:', err);
    return res.status(500).type('html').send(page(
      'Something went wrong',
      'We could not load this link. Try again in a minute, or turn off the Monday email in your venue dashboard.'
    ));
  }
});

// POST: the write. Reached from the button above and from a mail client doing
// RFC 8058 one-click.
router.post('/opt-out', tokenValidator, async (req, res) => {
  try {
    if (!validationResult(req).isEmpty()) {
      return res.status(400).type('html').send(page(...MISSING_TOKEN));
    }
    const result = await applyOptOut(req.query.token);
    if (!result.ok) {
      // A database failure is not a dead link, so it gets its own answer, for the person and for
      // one-click unsubscribe (RFC 8058). routes/unsubscribe.js makes the same split.
      if (result.error === 'server error') {
        console.error('[venueDigest] opt-out write failed for a valid token');
        return res.status(500).type('html').send(page(
          'We could not save that',
          'The link is fine. The request did not go through. Try again in a minute, or reply to the email and we will take you off the list by hand.'
        ));
      }
      return res.status(400).type('html').send(page(...BAD_TOKEN));
    }
    return res.status(200).type('html').send(page(...DONE));
  } catch (err) {
    console.error('Digest opt-out error:', err);
    return res.status(500).type('html').send(page(
      'Something went wrong',
      'We could not process this link. Try again in a minute, or turn off the Monday email in your venue dashboard.'
    ));
  }
});

module.exports = router;
