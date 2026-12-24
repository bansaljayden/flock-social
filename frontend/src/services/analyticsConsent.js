// The answer to the website's analytics bar.

const KEY = 'flock_analytics_consent';

// Held for the account that signed out, and given back when it signs in again.
let heldAtSignOut = null;
const listeners = new Set();

// 'yes' | 'no' | null. Never throws: private windows make localStorage itself raise, and this runs
// during boot.
export function readConsent() {
  try {
    const v = window.localStorage.getItem(KEY);
    return v === 'yes' || v === 'no' ? v : null;
  } catch {
    return null;
  }
}

export function hasAnalyticsConsent() {
  return readConsent() === 'yes';
}

export function consentUnanswered() {
  return readConsent() === null;
}

export function setConsent(answer) {
  // Replaces whatever a signed-out account left waiting.
  heldAtSignOut = null;
  try {
    window.localStorage.setItem(KEY, answer === 'yes' ? 'yes' : 'no');
  } catch { /* a browser that refuses to remember the answer will ask again */ }
}

// For the bar, which opens again for the next account, and for index.js, which starts analytics for
// a yes that comes back.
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

// An answer given, or taken away, in another tab.
export function followOtherTabs() {
  window.addEventListener('storage', ({ key }) => {
    if (key === null || key === KEY) announceConsentChange(true);
  });
}

// Called as a session ends, BEFORE its sweep removes the key.
export function holdConsentAtSignOut(account) {
  const answer = readConsent();
  if (answer === null) return;
  heldAtSignOut = account !== undefined && account !== null && String(account)
    ? { account: String(account), answer }
    : null;
}

// Called whenever services/api.js learns which account is signed in.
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

// The old answer stands until they tap. The button that asked gets the focus back.
const askers = new Set();

export function onAskAgain(listener) {
  askers.add(listener);
  return () => { askers.delete(listener); };
}

export function askAgain(button) {
  askers.forEach((listener) => listener(button));
}

// This device's stored answer, and anything held for a sign-in.
export function forgetConsent() {
  heldAtSignOut = null;
  try {
    window.localStorage.removeItem(KEY);
  } catch { /* storage blocked: there was nothing readable to remove */ }
}

// Set by index.js on the app routes only: { enabled, start, stop }.
let accountDriver = null;

export function followAccountForAnalytics(driver) {
  accountDriver = driver && typeof driver.start === 'function' && typeof driver.stop === 'function'
    ? driver
    : null;
}

export function analyticsFollowsAccount() {
  return accountDriver !== null;
}

// Whether this build and origin can report at all.
export function accountAnalyticsCanRun() {
  return !!(accountDriver && accountDriver.enabled);
}

export function startAccountAnalytics() {
  if (!accountAnalyticsCanRun()) return Promise.resolve(false);
  try {
    return Promise.resolve(accountDriver.start()).then((running) => running === true, () => false);
  } catch {
    return Promise.resolve(false);
  }
}

// A no-op when it never started.
export function stopAccountAnalytics() {
  if (!accountDriver) return;
  try { accountDriver.stop(); } catch { /* analytics is never load-bearing */ }
}
