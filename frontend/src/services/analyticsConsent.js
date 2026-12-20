/**
 * The website (the marketing pages, the legal pages, the guest invite, the other
 * standalone pages).
 */

const KEY = 'flock_analytics_consent';

/** Once somebody is signed in, the events carry their account number. */
let heldAtSignOut = null;
const listeners = new Set();

/** 'yes' | 'no' | null. Never throws: private windows and locked-down
 *  webviews make localStorage itself raise, and this runs during boot. */
export function readConsent() {
  try {
    const v = window.localStorage.getItem(KEY);
    return v === 'yes' || v === 'no' ? v : null;
  } catch {
    return null;
  }
}

/** True only for an explicit yes. Unset is not consent. */
export function hasAnalyticsConsent() {
  return readConsent() === 'yes';
}

/** True when nobody has answered yet, which is when the banner is due. */
export function consentUnanswered() {
  return readConsent() === null;
}

export function setConsent(answer) {
  // An answer given at this device now replaces whatever a signed-out account
  // left waiting below: it is the newer word from whoever is holding it.
  heldAtSignOut = null;
  try {
    window.localStorage.setItem(KEY, answer === 'yes' ? 'yes' : 'no');
  } catch { /* a browser that refuses to remember the answer will ask again */ }
}

/**
 * The bar uses it to open again for the next account, and index.js uses it to start
 * analytics for a yes that comes back.
 */
export function onConsentChange(listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function announceConsentChange(elsewhere = false) {
  const answer = readConsent();
  listeners.forEach((listener) => {
    try { listener(answer, elsewhere); } catch { /* one listener cannot stop the others */ }
  });
}

/** Tells the listeners about an answer given, or taken away, in another tab. */
export function followOtherTabs() {
  window.addEventListener('storage', ({ key }) => {
    if (key === null || key === KEY) announceConsentChange(true);
  });
}

/** Called by services/api.js as a session ends, BEFORE its sweep removes the key. */
export function holdConsentAtSignOut(account) {
  const answer = readConsent();
  // Nothing in force means nothing new to hold.
  if (answer === null) return;
  heldAtSignOut = account !== undefined && account !== null && String(account)
    ? { account: String(account), answer }
    : null;
}

/** Called by services/api.js whenever it learns which account is signed in. */
export function restoreConsentFor(account) {
  const held = heldAtSignOut;
  heldAtSignOut = null;
  if (!held || account === undefined || account === null) return;
  if (held.account !== String(account) || readConsent() !== null) return;
  try {
    window.localStorage.setItem(KEY, held.answer);
  } catch { return; /* not remembered, so the bar asks, which is safe */ }
  announceConsentChange();
}

/** The bar opens again for somebody changing an answer. The old one stands until they tap.
 *  The button that asked gets the focus back. */
const askers = new Set();

export function onAskAgain(listener) {
  askers.add(listener);
  return () => { askers.delete(listener); };
}

export function askAgain(button) {
  askers.forEach((listener) => listener(button));
}

/** Remove this device's stored answer, and anything held for a sign-in. */
export function forgetConsent() {
  heldAtSignOut = null;
  try {
    window.localStorage.removeItem(KEY);
  } catch { /* storage blocked: there was nothing readable to remove */ }
}

/* index.js registers one on the app routes, and only there: { enabled, start, stop }. */
let accountDriver = null;

export function followAccountForAnalytics(driver) {
  accountDriver = driver && typeof driver.start === 'function' && typeof driver.stop === 'function'
    ? driver
    : null;
}

/** True on the app routes: analytics follows the signed-in account's setting. */
export function analyticsFollowsAccount() {
  return accountDriver !== null;
}

/** True when this build and origin can report at all. */
export function accountAnalyticsCanRun() {
  return !!(accountDriver && accountDriver.enabled);
}

/** Resolves true once PostHog is running for the signed-in account. */
export function startAccountAnalytics() {
  if (!accountAnalyticsCanRun()) return Promise.resolve(false);
  try {
    return Promise.resolve(accountDriver.start()).then((running) => running === true, () => false);
  } catch {
    return Promise.resolve(false);
  }
}

/** Reset PostHog and turn capture off. A no-op when it never started. */
export function stopAccountAnalytics() {
  if (!accountDriver) return;
  try { accountDriver.stop(); } catch { /* analytics is never load-bearing */ }
}
