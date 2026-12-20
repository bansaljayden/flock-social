// The @revenuecat/purchases-capacitor plugin only has a native implementation,
// so every function here is loaded via dynamic import() and guarded — on web
// (Vercel) the plugin is never touched and every export degrades gracefully
// (null / false returns, never a throw to the caller).

import { isNativeShell } from '../lib/nativeShell';
import { purchasesInBuild } from '../lib/purchasesBuild';

const API_KEY = process.env.REACT_APP_REVENUECAT_IOS_KEY;

/** lib/nativeShell.js, the same answer the purchase screens act on. */
// that build sells nothing, so RevenueCat is never configured and StoreKit is
// never asked, whatever key the build carries. The App Store build
// (REACT_APP_PURCHASES=iap) sells Flock Pro here, and nowhere else.
export const isPurchasesAvailable = () => purchasesInBuild() && isNativeShell() && !!API_KEY;

// The account this session signed in as, as RevenueCat must name it: a string of our
// numeric user id (the webhook contract above).
let sessionUserId = null;
// Every sign-out, counted, so a request can tell that the session it was made
// in has ended even when the same account has since signed back in.
let signOuts = 0;
// Who is asking, read when they ask: the account and the session it is in.
const askedBy = () => ({ account: sessionUserId, signOuts });
const stillSignedIn = (asker) =>
  !!asker.account && asker.account === sessionUserId && asker.signOuts === signOuts;
// One configure per page load, shared by whoever asks first.
let configuring = null;
// Identity changes and store calls, one at a time, in the order asked for.
let chain = Promise.resolve();
const serially = (task) => {
  const run = chain.then(() => task());
  chain = run.catch(() => undefined);
  return run;
};

const loadPlugin = async () => {
  if (!isPurchasesAvailable()) return null;
  try {
    // Spelled out beside the import so webpack leaves the plugin's chunk out
    // of a REACT_APP_PURCHASES=off build (lib/purchasesBuild.js says why).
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
    // With the account when one is known, so RevenueCat never starts this page
    // load as the last account it held or as an anonymous id.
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

// Make RevenueCat the account that asked, or say it cannot.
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

/** Configure RevenueCat and identify the user. */
export const initPurchases = async (userId) => {
  const account = userId !== undefined && userId !== null ? String(userId) : null;
  // Named before anything waits, so a sign-out that lands while the plugin is
  // still loading clears this instead of being overwritten by it.
  if (account) sessionUserId = account;
  const { Purchases } = (await loadPlugin()) || {};
  if (!Purchases) return false;
  return serially(async () => {
    try {
      await configureOnce(Purchases);
      // app_user_id === our numeric user id (backend webhook contract).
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

/**
 * The sign-out half: forget the session's account and log RevenueCat out, so the next
 * account on this device cannot buy under this one.
 */
export const endPurchasesSession = async () => {
  sessionUserId = null;
  // Before anything waits, like the line above: a buy or restore still in the
  // queue from this session is refused from here on (askedBy).
  signOuts += 1;
  const { Purchases } = (await loadPlugin()) || {};
  if (!Purchases) return false;
  return serially(async () => {
    // Somebody signed in again while this waited: their logIn replaces the
    // old account anyway, and a logOut now would only undo it.
    if (sessionUserId !== null) return false;
    try {
      // Configured by this page load, or by an earlier one in the same app
      // process: a reloaded web view keeps the native SDK and the id it held.
      const ready = configuring
        ? await configuring.then(() => true, () => false)
        : !!(await Purchases.isConfigured())?.isConfigured;
      if (!ready) return false;
      // Rejects for a user who is already anonymous, which is the state this
      // wants anyway.
      await Purchases.logOut();
      return true;
    } catch (err) {
      return false;
    }
  });
};

/**
 * Returns the 'default' offering's availablePackages (array), or null when purchases are
 * unavailable / the offering has no packages / anything fails.
 */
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

// RevenueCat's INTRO_ELIGIBILITY_STATUS_ELIGIBLE. The plugin is loaded lazily
// (loadPlugin), so its enum is not in scope here.
const INTRO_ELIGIBLE = 2;

/**
 * Which of these App Store products this Apple ID can still start a free
 * trial on. A product carrying an introductory offer says nothing about the
 * customer: somebody whose trial in the subscription group is used up is
 * charged at once. Answers a Set of the eligible product ids; ineligible and
 * unknown are left out, so the sheet shows the plain price, which is what
 * RevenueCat advises for unknown. Never throws: a failed check is an empty set.
 */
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

/** Purchase a RevenueCat package (as returned by getProOffering()). */
export const purchase = async (pkg) => {
  // Who asked, read before anything here waits (askedBy).
  const asker = askedBy();
  const { Purchases } = (await loadPlugin()) || {};
  if (!Purchases || !pkg) return { success: false, isPro: false };
  return serially(async () => {
    if (!(await becomeSessionAccount(Purchases, asker))) return { success: false, isPro: false, reason: 'account' };
    try {
      const { customerInfo } = await Purchases.purchasePackage({ aPackage: pkg });
      const isPro = proFromCustomerInfo(customerInfo);
      // purchasePackage resolving means the App Store finished the purchase.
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

/** Returns { success, isPro } where success means the restore call itself completed. */
export const restore = async () => {
  // Who asked, read before anything here waits (askedBy).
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
