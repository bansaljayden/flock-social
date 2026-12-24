// The plugin has only a native implementation, so it is loaded on demand and every export answers
// null or false on the web, never a throw.

import { isNativeShell } from '../lib/nativeShell';
import { purchasesInBuild } from '../lib/purchasesBuild';

const API_KEY = process.env.REACT_APP_REVENUECAT_IOS_KEY;

// RevenueCat is never configured in a build that sells nothing, whatever key it carries. The App
// Store build (REACT_APP_PURCHASES=iap) sells Flock Pro here and nowhere else.
export const isPurchasesAvailable = () => purchasesInBuild() && isNativeShell() && !!API_KEY;

// As RevenueCat must name the account: our numeric user id, as a string.
let sessionUserId = null;
// Counted, so a request can tell its session has ended even when the same account is back.
let signOuts = 0;
// Read before anything waits.
const askedBy = () => ({ account: sessionUserId, signOuts });
const stillSignedIn = (asker) =>
  !!asker.account && asker.account === sessionUserId && asker.signOuts === signOuts;
// One per page load, shared by whoever asks first.
let configuring = null;
// Identity changes and store calls, one at a time, in order.
let chain = Promise.resolve();
const serially = (task) => {
  const run = chain.then(() => task());
  chain = run.catch(() => undefined);
  return run;
};

const loadPlugin = async () => {
  if (!isPurchasesAvailable()) return null;
  try {
    // Spelled out here so webpack leaves the plugin's chunk out of an "off" build.
    const mod = process.env.REACT_APP_PURCHASES === 'off'
      ? null
      : await import('@revenuecat/purchases-capacitor');
    return mod?.Purchases ? { Purchases: mod.Purchases } : null;
  } catch (err) {
    console.warn('RevenueCat plugin unavailable:', err?.message || err);
    return null;
  }
};

const configureOnce = (Purchases) => {
  if (!configuring) {
    // So RevenueCat never starts as the last account it held or as an anonymous id.
    const options = sessionUserId ? { apiKey: API_KEY, appUserID: sessionUserId } : { apiKey: API_KEY };
    configuring = Promise.resolve(Purchases.configure(options)).catch((err) => {
      configuring = null;
      throw err;
    });
  }
  return configuring;
};

const proFromCustomerInfo = (customerInfo) =>
  !!customerInfo?.entitlements?.active?.['pro'];

// Makes RevenueCat the account that asked, or says it cannot.
const becomeSessionAccount = async (Purchases, asker) => {
  const { account } = asker;
  if (!stillSignedIn(asker)) return null;
  try {
    await configureOnce(Purchases);
    let current = (await Purchases.getAppUserID())?.appUserID;
    if (current !== account) {
      await Purchases.logIn({ appUserID: account });
      current = (await Purchases.getAppUserID())?.appUserID;
    }
    return current === account && stillSignedIn(asker) ? account : null;
  } catch (err) {
    console.warn('RevenueCat could not be set to the signed-in account:', err?.message || err);
    return null;
  }
};

export const initPurchases = async (userId) => {
  const account = userId !== undefined && userId !== null ? String(userId) : null;
  // Before anything waits, so a sign-out that lands meanwhile clears it.
  if (account) sessionUserId = account;
  const { Purchases } = (await loadPlugin()) || {};
  if (!Purchases) return false;
  return serially(async () => {
    try {
      await configureOnce(Purchases);
      // Skipped when the session ended while this waited its turn.
      if (account && sessionUserId === account) {
        await Purchases.logIn({ appUserID: account });
      }
      return true;
    } catch (err) {
      console.warn('initPurchases failed:', err?.message || err);
      return false;
    }
  });
};

// The sign-out half, so the next account on this device cannot buy under this one.
export const endPurchasesSession = async () => {
  sessionUserId = null;
  // A buy or restore still queued from this session is refused from here on.
  signOuts += 1;
  const { Purchases } = (await loadPlugin()) || {};
  if (!Purchases) return false;
  return serially(async () => {
    // Somebody signed in while this waited, and a logOut now would undo their logIn.
    if (sessionUserId !== null) return false;
    try {
      // A reloaded web view keeps the native SDK and the id it held.
      const ready = configuring
        ? await configuring.then(() => true, () => false)
        : !!(await Purchases.isConfigured())?.isConfigured;
      if (!ready) return false;
      // Rejects for a user who is already anonymous.
      await Purchases.logOut();
      return true;
    } catch (err) {
      return false;
    }
  });
};

// The 'default' offering's packages, or null.
export const getProOffering = async () => {
  const { Purchases } = (await loadPlugin()) || {};
  if (!Purchases) return null;
  try {
    await configureOnce(Purchases);
    const offerings = await Purchases.getOfferings();
    const offering = offerings?.all?.['default'] || offerings?.current || null;
    const packages = offering?.availablePackages;
    return Array.isArray(packages) && packages.length > 0 ? packages : null;
  } catch (err) {
    console.warn('getProOffering failed:', err?.message || err);
    return null;
  }
};

// RevenueCat's INTRO_ELIGIBILITY_STATUS_ELIGIBLE; the plugin's enum is not in scope here.
const INTRO_ELIGIBLE = 2;

// The products this Apple ID can still start a free trial on. Unknown is left out, so the sheet
// shows the plain price. Never throws.
export const introEligibleProducts = async (productIds) => {
  const ids = Array.isArray(productIds) ? productIds.filter((id) => typeof id === 'string' && id) : [];
  const { Purchases } = (await loadPlugin()) || {};
  if (!Purchases || !ids.length) return new Set();
  try {
    await configureOnce(Purchases);
    const answer = await Purchases.checkTrialOrIntroductoryPriceEligibility({ productIdentifiers: ids });
    return new Set(ids.filter((id) => answer?.[id]?.status === INTRO_ELIGIBLE));
  } catch (err) {
    console.warn('introEligibleProducts failed:', err?.message || err);
    return new Set();
  }
};

// A package from getProOffering().
export const purchase = async (pkg) => {
  const asker = askedBy();
  const { Purchases } = (await loadPlugin()) || {};
  if (!Purchases || !pkg) return { success: false, isPro: false };
  return serially(async () => {
    if (!(await becomeSessionAccount(Purchases, asker))) return { success: false, isPro: false, reason: 'account' };
    try {
      const { customerInfo } = await Purchases.purchasePackage({ aPackage: pkg });
      const isPro = proFromCustomerInfo(customerInfo);
      // purchasePackage resolving means only that the App Store finished.
      if (!isPro) return { success: false, isPro: false, reason: 'not_granted' };
      return { success: true, isPro };
    } catch (err) {
      if (!err?.userCancelled) {
        console.warn('purchase failed:', err?.message || err);
      }
      return { success: false, isPro: false };
    }
  });
};

// `success` means the restore call itself completed.
export const restore = async () => {
  const asker = askedBy();
  const { Purchases } = (await loadPlugin()) || {};
  if (!Purchases) return { success: false, isPro: false };
  return serially(async () => {
    if (!(await becomeSessionAccount(Purchases, asker))) return { success: false, isPro: false, reason: 'account' };
    try {
      const { customerInfo } = await Purchases.restorePurchases();
      return { success: true, isPro: proFromCustomerInfo(customerInfo) };
    } catch (err) {
      console.warn('restore failed:', err?.message || err);
      return { success: false, isPro: false };
    }
  });
};
