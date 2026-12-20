// This is one half of a two-part switch and the half that lives in this repo.

const TEAM_ID_PATTERN = /^[A-Z0-9]{10}$/;

function handler(req, res) {
  const teamId = (process.env.APPLE_TEAM_ID || '').trim();

  if (!teamId) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    return res.status(503).json({
      error: 'APPLE_TEAM_ID is not set on this deployment, so the app association cannot be served.',
    });
  }

  // An Apple Team ID is ten uppercase alphanumerics.
  if (!TEAM_ID_PATTERN.test(teamId)) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    return res.status(503).json({
      error: 'APPLE_TEAM_ID is set but is not a ten character Apple Team ID.',
    });
  }

  const appId = `${teamId}.com.flockcorp.flock`;

  const payload = {
    applinks: {
      details: [
        {
          appIDs: [appId],
          components: [
            { '/': '/checkin/*', comment: 'NFC venue check-in; routed by intentFromUrl' },
            { '/': '/tap', exclude: true, comment: 'the NFC landing page offers the App Store on purpose' },
            { '/': '/tap*', exclude: true, comment: 'same page with a source parameter' },
            // The invite path is excluded until the app can route one, and that is the
            // whole point of this entry rather than an oversight.
            { '/': '/i/*', comment: 'invite link; routed by intentFromUrl and redeemed by inviteHandoff' },
            // The friend link a share sheet carries, and the QR once the server's
            // FRIEND_QR_LINK is on (backend routes/friends.js).
            { '/': '/add/*', comment: 'friend link; routed by intentFromUrl as addFriend' },
            // The app routes both (openEmailLink in services/pushNavigation.js) from
            // 1.0.7.
          ],
        },
      ],
    },
    // Declared so a future Sign in with Apple or password autofill flow works
    // without a second round trip through the portal. Harmless while unused.
    webcredentials: { apps: [appId] },
  };

  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  // iOS caches this aggressively and re-fetches on app install and update.
  // A short cache keeps a corrected Team ID from being stuck for a day.
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.status(200).json(payload);
}

module.exports = handler;
module.exports.default = handler;
