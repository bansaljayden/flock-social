// The base a shared link is minted on.
const { baseWebUrl } = require('../services/emailService');

function inviteBase() {
  const raw = (process.env.PUBLIC_WEB_URL || '').trim().replace(/\/+$/, '');
  if (process.env.NODE_ENV !== 'production' && /^https?:\/\/[^\s/]+/.test(raw)) return raw;
  return baseWebUrl();
}

module.exports = { inviteBase };
