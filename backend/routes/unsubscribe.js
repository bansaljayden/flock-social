// The address-keyed unsubscribe link. Two verbs, and which one writes is the
// whole point, exactly as in routes/venueDigest.js.
const express = require('express');
const router = express.Router();
const { query, validationResult } = require('express-validator');
const { verifyUnsubscribeToken } = require('../services/emailUnsubscribe');
const { suppress, suppressionReason } = require('../services/emailSuppression');
const { escapeHtml, maskAddress } = require('../services/emailService');

function page(title, body, action = '') {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title></head>
<body style="font-family: -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif; background: #faf7f2; margin: 0; padding: 48px 24px;">
  <div style="max-width: 480px; margin: 0 auto;">
    <h1 style="font-size: 20px; color: #1a2b4a;">${title}</h1>
    <p style="font-size: 15px; color: #4a5568; line-height: 1.6;">${body}</p>${action}
  </div>
</body>
</html>`;
}

function confirmForm(formAction, label) {
  return `
    <form method="post" action="${escapeHtml(formAction)}" style="margin-top: 24px;">
      <button type="submit" style="font: inherit; font-size: 15px; background: #1a2b4a; color: #ffffff; border: 0; border-radius: 8px; padding: 12px 20px; cursor: pointer;">${escapeHtml(label)}</button>
    </form>`;
}

const tokenValidator = [
  query('token').isString().notEmpty().withMessage('Token is required').isLength({ max: 2048 }),
];

const MISSING_TOKEN = [
  'That link is not right',
  'This unsubscribe link is missing its token. Open the link from the email again.',
];

const BAD_TOKEN = [
  'That link is not valid',
  'This unsubscribe link did not check out. Open the link from the email again, or reply to the email and we will take you off the list by hand.',
];

const ANNOUNCEMENTS = {
  ask: [
    'Stop Flock emails to this address?',
    'This takes the address off the Flock announcement list and stops any other optional Flock email to it. A password reset you ask for still arrives, and so does an SOS alert from someone who named this address as a trusted contact.',
  ],
  button: 'Take me off the list',
  done: [
    'You are off the list',
    'This address will not get Flock announcements or other optional Flock email again. A password reset you ask for still arrives, and so does an SOS alert from someone who named this address as a trusted contact.',
  ],
  detail: 'unsubscribe link',
};

const LOCATION_SHARE = {
  ask: [
    'Stop location emails to this address?',
    'Flock emails this address when someone who added it as a trusted contact shares their location. This stops those emails and any other optional Flock email to it. An SOS alert from someone who named this address as a trusted contact still arrives.',
  ],
  button: 'Stop location emails',
  done: [
    'Location emails are off',
    'This address will not get location emails or other optional Flock email again. An SOS alert from someone who named this address as a trusted contact still arrives, and so does a password reset you ask for.',
  ],
  detail: 'location share stop link',
};

// The email a friend request, a plan invite or an answer to a plan sends when the account has no phone to
// ring.
const ACTIVITY = {
  ask: [
    'Stop these emails to this address?',
    'Flock emails this address when a friend request, a plan invite or an answer to a plan has no phone to reach. This stops those emails and any other optional Flock email to it. Requests, invites and answers still show up in the app. A password reset you ask for still arrives, and so does an SOS alert from someone who named this address as a trusted contact.',
  ],
  button: 'Stop these emails',
  done: [
    'These emails are off',
    'This address will not get friend request, plan invite or plan answer emails, or other optional Flock email, again. Requests, invites and answers still show up in the app. A password reset you ask for still arrives, and so does an SOS alert from someone who named this address as a trusted contact.',
  ],
  detail: 'activity stop link',
};

// The page deliberately does NOT print the address.
function showPage(copy) {
  return async (req, res) => {
    try {
      if (!validationResult(req).isEmpty()) {
        return res.status(400).type('html').send(page(...MISSING_TOKEN));
      }
      const address = verifyUnsubscribeToken(req.query.token);
      if (!address) {
        return res.status(400).type('html').send(page(...BAD_TOKEN));
      }
      if (await suppressionReason(address)) {
        return res.status(200).type('html').send(page(...copy.done));
      }
      const action = `${req.baseUrl}${req.path}?token=${encodeURIComponent(req.query.token)}`;
      return res.status(200).type('html').send(page(...copy.ask, confirmForm(action, copy.button)));
    } catch (err) {
      console.error('Unsubscribe page error:', err.message);
      return res.status(500).type('html').send(page(
        'Something went wrong',
        'We could not load this link. Try again in a minute, or reply to the email and we will take you off the list by hand.'
      ));
    }
  };
}

function recordOptOut(copy) {
  return async (req, res) => {
    try {
      if (!validationResult(req).isEmpty()) {
        return res.status(400).type('html').send(page(...MISSING_TOKEN));
      }
      const address = verifyUnsubscribeToken(req.query.token);
      if (!address) {
        return res.status(400).type('html').send(page(...BAD_TOKEN));
      }
      const ok = await suppress(address, 'unsubscribe', copy.detail);
      if (!ok) {
        // The write is the whole point of this verb, so a failed one must not answer with
        // the page that says it worked.
        console.error('[unsubscribe] could not record the opt-out for', maskAddress(address));
        return res.status(500).type('html').send(page(
          'We could not save that',
          'The request did not go through. Try again in a minute, or reply to the email and we will take you off the list by hand.'
        ));
      }
      return res.status(200).type('html').send(page(...copy.done));
    } catch (err) {
      console.error('Unsubscribe error:', err.message);
      return res.status(500).type('html').send(page(
        'Something went wrong',
        'We could not process this link. Try again in a minute, or reply to the email and we will take you off the list by hand.'
      ));
    }
  };
}

router.get('/', tokenValidator, showPage(ANNOUNCEMENTS));
router.post('/', tokenValidator, recordOptOut(ANNOUNCEMENTS));
router.get('/location-share', tokenValidator, showPage(LOCATION_SHARE));
router.post('/location-share', tokenValidator, recordOptOut(LOCATION_SHARE));
router.get('/activity', tokenValidator, showPage(ACTIVITY));
router.post('/activity', tokenValidator, recordOptOut(ACTIVITY));

module.exports = router;
module.exports.page = page;
module.exports.confirmForm = confirmForm;
module.exports.tokenValidator = tokenValidator;
