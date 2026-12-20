// Disposable / throwaway email domains, blocked at signup.
const DISPOSABLE_DOMAINS = new Set([
  '10minutemail.com', '10minutemail.net', '10minemail.com',
  'guerrillamail.com', 'guerrillamail.net', 'guerrillamail.org',
  'guerrillamailblock.com', 'sharklasers.com', 'grr.la',
  'mailinator.com', 'mailinator.net', 'mailinator2.com',
  'tempmail.com', 'temp-mail.org', 'temp-mail.io', 'tempmail.dev',
  'tempmailo.com', 'tmpmail.org', 'tmpmail.net', 'tmails.net',
  'throwawaymail.com', 'trashmail.com', 'trashmail.de', 'kurzepost.de',
  'yopmail.com', 'yopmail.fr', 'yopmail.net', 'cool.fr.nf', 'jetable.org',
  'maildrop.cc', 'mailnesia.com', 'mintemail.com', 'mohmal.com',
  'dispostable.com', 'fakeinbox.com', 'spamgourmet.com', 'mytemp.email',
  'burnermail.io', 'getnada.com', 'nada.email', 'inboxkitten.com',
  'moakt.com', 'moakt.cc', 'tempr.email', 'discard.email', 'discardmail.com',
  'mail-temp.com', 'emailondeck.com', 'mailsac.com', 'tempinbox.com',
  '33mail.com', 'mailcatch.com', 'spamex.com', 'mailexpire.com',
  'harakirimail.com', 'meltmail.com', 'anonbox.net', 'emailfake.com',
  'crazymailing.com', 'tempail.com', 'cs.email', 'spam4.me',
  // Seen 2026-12-08: a signup from a random subdomain of it, confirmed within
  // a minute, never used. The subdomain walk below catches every variant.
  'dervixo.com',
]);

// True when the address's domain (or any parent domain) is a known disposable-email
// service.
function isDisposableEmail(email) {
  const value = typeof email === 'string' ? email : String(email == null ? '' : email);
  const at = value.lastIndexOf('@');
  if (at === -1) return false;
  // Trailing dots are the root label, not part of the name.
  let domain = value.slice(at + 1).trim().toLowerCase().replace(/\.+$/, '');
  while (domain) {
    if (DISPOSABLE_DOMAINS.has(domain)) return true;
    const dot = domain.indexOf('.');
    if (dot === -1) break;
    domain = domain.slice(dot + 1);
  }
  return false;
}

module.exports = { isDisposableEmail };
