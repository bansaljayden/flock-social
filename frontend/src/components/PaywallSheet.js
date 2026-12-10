import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useTheme } from '../context/ThemeContext';
import { isPurchasesAvailable, getProOffering, purchase, restore, introEligibleProducts } from '../services/purchases';
import { getEntitlements, getProStatus, startProCheckout, trackPaywallShown, trackPurchaseCompleted } from '../services/api';
import { yearlySavingsPercent, planSavingsPercent, perMonthLabel, storePerMonthLabel } from '../lib/proPricing';
import { birdieBackText, forecastBackText } from '../lib/meterResets';
import { isNativeShell } from '../lib/nativeShell';
import useSheetDrag from '../hooks/useSheetDrag';
import { SkeletonBar } from './ui/Skeleton';
import Icons from './ui/Icons';

// Flock Pro paywall bottom sheet. Sheet mechanics mirror ModerationSheet.js
// (overlay, 440px max, 20px top radius, a grabber that pulls it closed,
// sheetRise).
//
// Props: { open, onClose, showToast, onUpgraded, onAlreadyPro, accountIsPro, trigger, birdieResetsAt, place }
//   onUpgraded(kind): a 'purchase' went through (Pro came back with it or
//          not), or a 'restore' found Pro. App.js polls until the server
//          agrees (confirmUpgrade), and only after a purchase does it say so
//          when the server never does.
//   onAlreadyPro: the server already counts this account as Pro. App.js
//          re-reads its own copy (refreshEntitlements), with no poll and no
//          message, because nothing was bought here.
//   accountIsPro: App.js's copy of whether this account has Pro, so a
//          purchase that went through without Pro can be told when it lands.
//   trigger ∈ 'birdie' | 'forecast' | 'settings' | null: which limit opened it.
//   birdieResetsAt: the reset time the server sent with Birdie's refusal.
//   place: the venue a forecast was locked on, so the trip back from Stripe
//          reopens it.
//
// TWO STORES, ONE SHEET. Inside the iOS app Pro is Apple's in-app purchase,
// through RevenueCat, and the CTA only renders when an offering actually
// loaded (Apple 2.1). On the web the same sheet sells through Stripe: the
// plans and prices come from GET /api/pro/status, exactly what /pro shows,
// and the CTA goes to Stripe's hosted checkout. The App Store build
// (REACT_APP_PURCHASES=iap) is the app whatever its bridge says, so `native`
// below is the constant true there and the Stripe half is compiled out of it
// (lib/purchasesBuild.js).
//
// WHAT THE SCREEN DOES, AND THE EVIDENCE FOR EACH (the 2026-09-24 research
// pass; sources in the paywall research notes):
//   * The headline names the limit that was just hit and when it comes back,
//     then what Pro changes. A paywall at the moment of need converts better
//     than a generic upgrade screen, and the reset time keeps it honest.
//   * Three benefit lines at most, the one just hit first. Static: no video or
//     animation, which the data does not support for a screen this small.
//   * The billed price is the biggest price on each plan (Apple 3.1.2 wants
//     the amount charged most prominent). The yearly plan shows what it comes
//     to a month and the saving, both computed from the prices on screen, and
//     is labelled "Best value", never "Most popular", a claim nothing backs.
//   * Monthly stays preselected: the smaller commitment for an audience that
//     is often a teenager asking a parent. The first A/B test to run once real
//     buyers exist is which plan is preselected.
//   * The CTA states the charge, and one line under it says it renews, how to
//     cancel, and the refund window. Clear renewal terms raised conversion and
//     cut complaints in the published tests; California requires them anyway.
//   * No trial and no toggle at launch: the unmetered first week is the free
//     taste, and Apple has rejected trial toggles since January 2026. No
//     reviews, user counts or countdowns until any of them would be real.
//
// Never a dead button, never an Alert, never "coming soon". Natively the
// sheet never names the website: outside the US storefront that is steering
// under guideline 3.1.1.

// The limits Pro lifts. The same numbers /pro's table prints (website/ProPage.js)
// and the server enforces: FREE_DAILY_LIMIT / PREMIUM_DAILY_LIMIT in
// backend/services/birdieUsage.js, FREE_MONTHLY_FORECASTS in forecastUsage.js.
const BIRDIE_FREE_DAILY = 10;
const BIRDIE_PRO_DAILY = 150;
const FORECASTS_FREE_MONTHLY = 30;

const GENERIC_HEADLINE = 'Get more out of every night out';

// The headline and the line under it, for what opened the sheet.
function headlineFor(trigger, birdieResetsAt, now = new Date()) {
  if (trigger === 'forecast') {
    return {
      title: `You've checked ${FORECASTS_FREE_MONTHLY} venues this month`,
      sub: `Crowd levels for new venues come back ${forecastBackText(now)}. With Pro there is no monthly limit.`,
    };
  }
  if (trigger === 'birdie') {
    return {
      title: `You've used today's ${BIRDIE_FREE_DAILY} Birdie messages`,
      sub: `They come back ${birdieBackText(birdieResetsAt, now)}. Pro gives you ${BIRDIE_PRO_DAILY} a day.`,
    };
  }
  return { title: GENERIC_HEADLINE, sub: null };
}

// services/purchases.js refuses to send a buy or a restore to the App Store
// until it has confirmed the store has the signed-in account (reason:
// 'account'). Nothing was charged when it refuses, and saying so is the point.
const ACCOUNT_UNCONFIRMED_BUY = 'Nothing was charged. Flock could not confirm your account with the App Store. Check your connection and try again.';
const ACCOUNT_UNCONFIRMED_RESTORE = 'Flock could not confirm your account with the App Store. Check your connection and try again.';

const TERMS_URL = 'https://www.flockcorp.com/terms';
const PRIVACY_URL = 'https://www.flockcorp.com/privacy';
const CONTACT_EMAIL = 'social@flockcorp.com';

// The App Store finished the purchase and RevenueCat's answer did not carry Pro
// (reason: 'not_granted' from services/purchases.js). That person has paid, so
// the sheet says so and names the two things that can fix it: Restore, which
// sits under this line, and us. The support address is for help with this
// purchase and names no other place to buy.
const PAID_NOT_ON_YET = `Your payment went through, but Flock Pro isn't on yet. Tap Restore purchases or try again in a minute. If it still isn't on, write to ${CONTACT_EMAIL}.`;

const FONT = "'Hanken Grotesk', -apple-system, BlinkMacSystemFont, sans-serif";

// Each benefit's mark, from the app's own set (components/ui/Icons.js), in
// place of a stock chat bubble, pulse line and bell: Birdie's head for the
// Birdie messages, the hour bars the venue sheet draws its forecast with, and
// the bell. Birdie is the one solid glyph, so it draws a size under the
// outlines (as everywhere it sits beside them).
const BENEFIT_GLYPH = {
  birdie: [Icons.birdie, 16],
  forecast: [Icons.barChart, 18],
  alerts: [Icons.bell, 18],
};
// A benefit with no mark of its own draws a tick rather than throwing during
// render (the old inline svg drew nothing there).
const BenefitIcon = ({ name, color }) => {
  const [glyph, size] = BENEFIT_GLYPH[name] || [Icons.check, 18];
  return <span data-benefit-icon="" style={{ display: 'inline-flex', flexShrink: 0, width: '18px', justifyContent: 'center' }}>{glyph(color, size)}</span>;
};

// Every line here must name something that actually ships (DESIGN-STANDARD.md C1).
// Birdie cap: backend/services/birdieUsage.js. Crowd levels: forecastUsage.js.
// Alerts: crowdAlerts.js cron sends to Pro users when the flag is on.
const BENEFIT = {
  forecast: { icon: 'forecast', label: 'Crowd levels and forecasts for every venue' },
  alerts: { icon: 'alerts', label: 'A heads-up push before your spot gets packed' },
  birdie: { icon: 'birdie', label: `${BIRDIE_PRO_DAILY} Birdie messages a day, up from ${BIRDIE_FREE_DAILY}` },
};

// The one just hit first, then the push, then the rest.
function benefitsFor(trigger) {
  if (trigger === 'birdie') return [BENEFIT.birdie, BENEFIT.alerts, BENEFIT.forecast];
  return [BENEFIT.forecast, BENEFIT.alerts, BENEFIT.birdie];
}

// Match RevenueCat packages to our two plans by packageType / identifier.
const pickPackage = (packages, kind) => {
  if (!Array.isArray(packages)) return null;
  const wantType = kind === 'yearly' ? 'ANNUAL' : 'MONTHLY';
  const wantId = kind === 'yearly' ? '$rc_annual' : '$rc_monthly';
  return (
    packages.find((p) => p?.packageType === wantType) ||
    packages.find((p) => p?.identifier === wantId) ||
    null
  );
};

// A free trial is only named when the store product really carries one. This
// sheet used to promise "7-day free trial" on the yearly plan in three places
// whatever the product said, and the App Store products are created without
// an introductory offer (PAYWALL.md 1c), so the promise would have been false
// on the day it could first be read. The product carrying one is not enough
// either: an Apple ID that has used its trial is charged at once, so the
// label also needs the store to say this customer is eligible (eligible, a
// Set of product ids from introEligibleProducts).
const UNIT_WORDS = { DAY: 'day', WEEK: 'week', MONTH: 'month', YEAR: 'year' };
function freeTrialLabel(pkg, eligible) {
  if (eligible && !eligible.has(pkg?.product?.identifier)) return null;
  const intro = pkg?.product?.introPrice;
  if (!intro || Number(intro.price) !== 0) return null;
  const n = Number(intro.periodNumberOfUnits);
  const unit = UNIT_WORDS[String(intro.periodUnit || '').toUpperCase()];
  if (!Number.isFinite(n) || n <= 0 || !unit) return null;
  return `${n}-${unit} free trial`;
}

const PaywallSheet = ({ open, onClose, showToast, onUpgraded, onAlreadyPro, accountIsPro, trigger, birdieResetsAt, place }) => {
  const { isDark } = useTheme();
  const accent = isDark ? '#6d9ac3' : '#2d5a87';
  // lib/nativeShell.js's answer, the one index.js boots on, so a shell booted
  // as the app can never be shown the Stripe half below. Always the App Store
  // half in the App Store build, spelled out so that build carries no other.
  const native = process.env.REACT_APP_PURCHASES === 'iap' || isNativeShell();

  // Monthly first: it is the smaller commitment, and the web checkout
  // (website/ProPage.js) opens on it too. Which plan is preselected is the
  // first A/B test to run once there are real buyers to run it on.
  const [selected, setSelected] = useState('monthly');
  const [busy, setBusy] = useState(false);
  const [restoring, setRestoring] = useState(false);
  // Native: 'loading' | 'ready' | 'unavailable' | 'pro'
  // Web:    'web-loading' | 'web-ready' | 'web-off' | 'web-pro' | 'web-error'
  const [loadState, setLoadState] = useState('loading');
  const [packages, setPackages] = useState(null);
  // Product ids whose free trial this Apple ID can still take (freeTrialLabel).
  const [trialEligible, setTrialEligible] = useState(() => new Set());
  const [webStatus, setWebStatus] = useState(null);
  const [actionError, setActionError] = useState('');
  // True from a purchase that went through without Pro (reason 'not_granted')
  // until Pro lands, for this opening of the sheet. While it is, a restore
  // that finds nothing keeps PAID_NOT_ON_YET on screen instead of saying "No
  // previous purchases found" about an Apple ID that was charged a moment ago.
  const paidNotOnRef = useRef(false);

  // One paywall_shown per opening, and what opened it (services/api.js, THE
  // PAYWALL FUNNEL). Its own effect so a change of trigger while open counts
  // as the new reason it is on screen.
  useEffect(() => {
    if (open) trackPaywallShown(trigger);
  }, [open, trigger]);

  // The web half: the same answer /pro renders, from the same route. A sheet
  // that is open with a failed read offers to ask again rather than a price.
  const onAlreadyProRef = useRef(onAlreadyPro);
  onAlreadyProRef.current = onAlreadyPro;
  const loadWeb = useCallback(() => {
    let live = true;
    setLoadState('web-loading');
    setActionError('');
    getProStatus()
      .then((data) => {
        if (!live) return;
        setWebStatus(data);
        const plans = Array.isArray(data?.plans) ? data.plans : [];
        if (data?.isPremium) {
          setLoadState('web-pro');
          // The rest of the app catches up now, as the iPhone half does:
          // without it the limit that opened this sheet still applied after
          // the sheet had said the account already has Pro.
          onAlreadyProRef.current?.();
        } else if (data?.checkoutAvailable && plans.length) {
          if (!plans.some((p) => p.id === 'monthly')) setSelected(plans[0].id);
          setLoadState('web-ready');
        } else setLoadState('web-off');
      })
      .catch(() => { if (live) setLoadState('web-error'); });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    setSelected('monthly');
    setBusy(false);
    setRestoring(false);
    setActionError('');
    paidNotOnRef.current = false;
    if (!native) return loadWeb();
    if (!isPurchasesAvailable()) {
      setLoadState('unavailable');
      setPackages(null);
      return undefined;
    }
    setLoadState('loading');
    setTrialEligible(new Set());
    // ALREADY PRO, ASKED AS THE SHEET OPENS. The app's own copy of Pro can be
    // half a minute behind (App.js re-reads it on the way back to the
    // foreground at most that often), so somebody who had just subscribed on
    // the web and switched back was offered the App Store plans, and could
    // pay twice. The server is asked beside the store's plans, and an account
    // it says has Pro is told so instead of being sold to. A failed read
    // shows the plans as before: it says nothing about Pro either way.
    const alreadyPro = (async () => {
      try {
        return (await getEntitlements())?.isPremium === true;
      } catch {
        return false;
      }
    })();
    Promise.all([getProOffering(), alreadyPro]).then(async ([pkgs, isPremium]) => {
      if (cancelled) return;
      if (isPremium) {
        setPackages(null);
        setLoadState('pro');
        // The rest of the app catches up now rather than on its next read.
        // A plain re-read: this used to start the purchase poll, whose
        // give-up line says a payment has not switched Pro on, under a sheet
        // saying the account already has it, when nothing was bought here.
        onAlreadyPro?.();
        return;
      }
      if (pkgs && (pickPackage(pkgs, 'yearly') || pickPackage(pkgs, 'monthly'))) {
        // Asked before the plans show, so a trial cannot appear (or vanish)
        // under somebody's finger, and only when a product carries one.
        const offered = pkgs.filter((p) => freeTrialLabel(p)).map((p) => p?.product?.identifier).filter(Boolean);
        const eligible = offered.length ? await introEligibleProducts(offered) : new Set();
        if (cancelled) return;
        // Only a plan that loaded can be the one selected, as on the web
        // (loadWeb). With the yearly product alone, monthly stayed selected
        // and the button read "Get Pro, /month" and could not be pressed.
        if (!pickPackage(pkgs, 'monthly')) setSelected('yearly');
        setTrialEligible(eligible);
        setPackages(pkgs);
        setLoadState('ready');
      } else {
        setPackages(null);
        setLoadState('unavailable');
      }
    });
    return () => { cancelled = true; };
    // `native` is fixed for the life of the page; loadWeb is stable, and so is
    // onAlreadyPro (App.js's refreshEntitlements).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Back from the checkout page can restore this page as it was left, with
  // busy still on, and busy locks Close, Escape and the backdrop.
  useEffect(() => {
    const back = (e) => { if (e && e.persisted) setBusy(false); };
    window.addEventListener('pageshow', back);
    return () => window.removeEventListener('pageshow', back);
  }, []);

  // PRO LANDED AFTER A PURCHASE THAT WENT THROUGH WITHOUT IT. The poll App.js
  // started for that purchase (onUpgraded('purchase')) found it, so the sheet
  // says so and closes, rather than leave "isn't on yet" over an account that
  // has Pro now. Nothing happens on any other change of accountIsPro.
  useEffect(() => {
    if (!open || !accountIsPro || !paidNotOnRef.current) return;
    paidNotOnRef.current = false;
    setActionError('');
    showToast?.('Welcome to Flock Pro', 'success');
    onClose?.();
  }, [open, accountIsPro, showToast, onClose]);

  // Dialog behavior. This sheet had none of it: no role, no label, no focus
  // move, no Escape, and no close control of any kind. The only way out was a
  // tap on the backdrop, which is a div, so on a keyboard or with VoiceOver
  // there was no way out at all. It is also `position: absolute; inset: 0` over
  // the app, so a screen reader landing behind it read the screen underneath a
  // sheet the user could not see and could not leave.
  //
  // Third copy of this block in components/. ModerationSheet.js and
  // safety/EmergencySheet.js carry the same one for the same stated reason:
  // App.js's DialogBehavior is defined inside App.js and is not exported.
  // stopImmediatePropagation matches those two, so Escape here does not also
  // dismiss whatever opened this.
  //
  // MOUNT AND UNMOUNT ONLY, which this block was not. The dep array read
  // [open, busy, restoring, onClose], and onClose arrives from the mount site
  // as an inline arrow (onClose={() => setPaywallTrigger(null)}), so it is a
  // new function on every render of the host. The effect therefore tore down
  // and re-added the document capture listener and re-armed the 0 ms focus
  // timer on every one of those renders, and that timer moves focus to the
  // sheet's first button: somebody reading the plan cards, or sitting on
  // Monthly with the keyboard, loses their place for a reason that has nothing
  // to do with this sheet. busy and restoring did the same thing twice per
  // purchase attempt. The live values reach the handler through refs instead,
  // which is how the other two copies of this block already hold it
  // (FlockProfileSheet's useSheetDialog says it outright: re-running the trap
  // on every prop change is how DialogBehavior once grabbed focus back on each
  // render). Dep array is [open], so the listener and the timer belong to the
  // open, not to the render.
  const sheetRef = useRef(null);
  const onCloseRef = useRef(onClose);
  const busyRef = useRef(busy);
  const restoringRef = useRef(restoring);
  onCloseRef.current = onClose;
  busyRef.current = busy;
  restoringRef.current = restoring;
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      // Read at event time rather than closure time. The three locals keep the
      // names of the props and state they mirror, so the rule below still says
      // exactly what it said when the handler closed over them.
      const busy = busyRef.current;
      const restoring = restoringRef.current;
      const onClose = onCloseRef.current;
      // Never mid-purchase: closing the sheet under a running transaction is
      // how someone ends up charged with no confirmation on screen.
      if (!busy && !restoring) onClose?.();
    };
    document.addEventListener('keydown', onKeyDown, true);
    const t = setTimeout(() => {
      // Focus already inside the sheet stays where the user put it. The same
      // guard sits ahead of EmergencySheet's focus move, for the same reason:
      // a focus() on a re-run is a focus() the user did not ask for.
      if (sheetRef.current?.contains(document.activeElement) && document.activeElement !== document.body) return;
      const first = sheetRef.current?.querySelector('button');
      try { first?.focus({ preventScroll: true }); } catch { /* detached */ }
    }, 0);
    return () => { document.removeEventListener('keydown', onKeyDown, true); clearTimeout(t); };
  }, [open]);

  // The grabber pulls the sheet down to close it (hooks/useSheetDrag.js), and
  // like the backdrop and Escape it is inert while a purchase, a restore or
  // the trip to checkout is under way.
  const { handleProps: grabProps } = useSheetDrag(onClose, { enabled: !busy && !restoring, sheetRef });

  if (!open) return null;

  // ---- native (App Store) ----
  const yearlyPkg = pickPackage(packages, 'yearly');
  const monthlyPkg = pickPackage(packages, 'monthly');
  // The saving is worked out from the two store prices on screen, never typed
  // in: a typed-in percentage outlived the price pair it was true for.
  const numericPrice = (pkg) => (typeof pkg?.product?.price === 'number' ? pkg.product.price : null);
  const nativeSavePct = yearlySavingsPercent(numericPrice(monthlyPkg), numericPrice(yearlyPkg));
  const yearlyTrial = freeTrialLabel(yearlyPkg, trialEligible);
  const monthlyTrial = freeTrialLabel(monthlyPkg, trialEligible);
  const selectedTrial = selected === 'yearly' ? yearlyTrial : monthlyTrial;
  const selectedPkg = selected === 'yearly' ? yearlyPkg : monthlyPkg;

  // ---- web (Stripe) ----
  const webPlans = Array.isArray(webStatus?.plans) ? webStatus.plans : [];
  const webMonthly = webPlans.find((p) => p.id === 'monthly');
  const webYearly = webPlans.find((p) => p.id === 'yearly');
  const webSelected = webPlans.find((p) => p.id === selected) || webPlans[0] || null;
  const webTrialDays = Number(webStatus?.trialDays) > 0 ? Number(webStatus.trialDays) : 0;
  const webTax = webStatus?.taxAdded ? ' plus tax' : '';

  const savePct = native ? nativeSavePct : planSavingsPercent(webMonthly, webYearly);
  const { title: headline, sub: subline } = headlineFor(trigger, birdieResetsAt);
  const benefits = benefitsFor(trigger);

  const periodOf = (kind) => (kind === 'yearly' ? 'year' : 'month');

  const handlePurchase = async () => {
    if (!selectedPkg || busy || restoring) return;
    setBusy(true);
    setActionError('');
    try {
      const { success, isPro, reason } = await purchase(selectedPkg);
      if (success && isPro) {
        trackPurchaseCompleted('app_store', selected);
        showToast?.('Welcome to Flock Pro', 'success');
        onUpgraded?.('purchase');
        onClose?.();
      } else if (reason === 'account') {
        // services/purchases.js would not send the buy to the App Store
        // because it could not confirm the store has this account signed in,
        // so the purchase could not land on anybody else's. The tap would
        // otherwise look dead.
        setActionError(ACCOUNT_UNCONFIRMED_BUY);
      } else if (reason === 'not_granted') {
        // Charged, and Pro did not come back with the receipt. The sheet
        // stays open so Restore is right there, and App.js starts the same
        // sync a purchase gets (the server asks RevenueCat, then the
        // entitlements are read again), so Pro can still arrive without the
        // person doing anything. The effect above says so if it does.
        paidNotOnRef.current = true;
        setActionError(PAID_NOT_ON_YET);
        onUpgraded?.('purchase');
      }
      // Cancelled / failed purchases stay quiet: the sheet remains usable.
    } finally {
      setBusy(false);
    }
  };

  const handleRestore = async () => {
    if (busy || restoring) return;
    setRestoring(true);
    // A payment that has not switched Pro on keeps its sentence through a
    // restore that does not fix it (paidNotOnRef).
    if (!paidNotOnRef.current) setActionError('');
    try {
      const { success, isPro, reason } = await restore();
      if (success && isPro) {
        // Still a purchase for App.js when this sheet took the payment that
        // the restore has now matched to Pro: if the server never agrees,
        // that person has paid and is owed the sentence that says so.
        const paid = paidNotOnRef.current;
        paidNotOnRef.current = false;
        setActionError('');
        showToast?.('Welcome to Flock Pro', 'success');
        onUpgraded?.(paid ? 'purchase' : 'restore');
        onClose?.();
      } else if (success && paidNotOnRef.current) {
        // The store answered with nothing for the Apple ID it charged a moment
        // ago. "No previous purchases found" would contradict that payment, so
        // the paid-but-not-on sentence, with the address to write to, stays.
        setActionError(PAID_NOT_ON_YET);
      } else if (success) {
        showToast?.('No previous purchases found', 'error');
      } else if (reason === 'account') {
        showToast?.(ACCOUNT_UNCONFIRMED_RESTORE, 'error');
      } else {
        showToast?.('Could not restore purchases', 'error');
      }
    } finally {
      setRestoring(false);
    }
  };

  // Web: to Stripe's hosted checkout, carrying what opened the sheet so the
  // trip back lands on it. busy stays on through the redirect, so Escape
  // cannot close the sheet between the click and the page change.
  const handleWebCheckout = async () => {
    if (busy || !webSelected) return;
    setBusy(true);
    setActionError('');
    try {
      const from = ['forecast', 'birdie', 'settings'].includes(trigger) ? trigger : undefined;
      const { url } = await startProCheckout(webSelected.id, {
        from,
        place: from === 'forecast' && typeof place === 'string' ? place : undefined,
      });
      if (!url) throw new Error('Could not start checkout. Try again.');
      window.location.assign(url);
    } catch (err) {
      setBusy(false);
      if (err?.code === 'ALREADY_PRO' || err?.code === 'ALREADY_SUBSCRIBED' || err?.code === 'CHECKOUT_OFF') loadWeb();
      setActionError(err?.message || 'Could not start checkout. Try again.');
    }
  };

  const restoreButton = (
    <button
      type="button"
      className="hit44"
      onClick={handleRestore}
      disabled={busy || restoring}
      style={{ display: 'block', width: '100%', marginTop: '6px', padding: '8px', border: 'none', background: 'none', fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)', cursor: 'pointer', fontFamily: FONT }}
    >
      {restoring ? 'Restoring…' : 'Restore purchases'}
    </button>
  );

  // One plan. The billed price is the biggest thing on it; the yearly plan
  // adds what it comes to a month and the saving, smaller, underneath. A free
  // trial is named on the card of the plan that carries one (there is none at
  // launch; freeTrialLabel says when there would be).
  const planCard = ({ kind, price, perMonth, trial }) => {
    const active = selected === kind;
    const yearly = kind === 'yearly';
    return (
      <button
        key={kind}
        type="button"
        onClick={() => setSelected(kind)}
        disabled={busy || restoring}
        aria-pressed={active}
        style={{
          flex: 1,
          minWidth: 0,
          padding: '12px',
          textAlign: 'left',
          borderRadius: 'var(--r-md)',
          border: active ? `2px solid ${accent}` : '1px solid var(--border-subtle)',
          backgroundColor: active ? (isDark ? 'rgba(109,154,195,0.10)' : 'rgba(45,90,135,0.06)') : 'var(--bg-card-solid)',
          cursor: 'pointer',
          fontFamily: FONT,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '6px', flexWrap: 'wrap' }}>
          <span style={{ fontSize: 'var(--t-label)', fontWeight: '700', color: 'var(--text-primary)' }}>{yearly ? 'Yearly' : 'Monthly'}</span>
          {yearly && (
            <span style={{ fontSize: 'var(--t-micro)', fontWeight: '700', color: accent, border: `1px solid ${accent}`, borderRadius: 'var(--r-pill)', padding: '1px 7px', whiteSpace: 'nowrap' }}>Best value</span>
          )}
        </div>
        <div style={{ color: 'var(--text-primary)', marginBottom: '3px', whiteSpace: 'nowrap' }}>
          <span style={{ fontSize: 'var(--t-title)', fontWeight: '700', letterSpacing: '-0.3px' }}>{price}</span>
          <span style={{ fontSize: 'var(--t-meta)', fontWeight: '600', color: 'var(--text-secondary)' }}>/{periodOf(kind)}</span>
        </div>
        <div style={{ fontSize: 'var(--t-micro)', fontWeight: '500', color: 'var(--text-secondary)' }}>
          {yearly ? (
            <>
              {perMonth ? <span>{perMonth}/mo</span> : null}
              {perMonth && savePct ? ' · ' : null}
              {savePct ? <span>Save {savePct}%</span> : null}
            </>
          ) : 'Billed monthly'}
        </div>
        {trial ? <div style={{ fontSize: 'var(--t-micro)', fontWeight: '700', color: accent, marginTop: '3px' }}>{trial}</div> : null}
      </button>
    );
  };

  const quiet = { fontSize: 'var(--t-label)', fontWeight: '500', color: 'var(--text-secondary)', textAlign: 'center', margin: '4px 0', lineHeight: 1.45 };
  const smallPrint = { fontSize: 'var(--t-micro)', fontWeight: '500', color: 'var(--text-tertiary)', textAlign: 'center', lineHeight: 1.5, margin: '10px 0 0' };
  const linkButton = { border: 'none', background: 'none', padding: 0, fontSize: 'var(--t-micro)', fontWeight: '600', color: 'var(--text-secondary)', textDecoration: 'underline', cursor: 'pointer', fontFamily: FONT };
  // hit44 (index.css) lays a 44 by 44 target over these 11px words without
  // moving a pixel of the fine print, the same for Restore below. Restore
  // comes later in the page, so where the two targets meet, Restore's wins.
  const legalLinks = (
    <>
      <button type="button" className="hit44" onClick={() => window.open(TERMS_URL, '_blank', 'noopener,noreferrer')} style={linkButton}>Terms</button>
      {' '}·{' '}
      <button type="button" className="hit44" onClick={() => window.open(PRIVACY_URL, '_blank', 'noopener,noreferrer')} style={linkButton}>Privacy</button>
    </>
  );
  const cta = { width: '100%', padding: '15px', borderRadius: 'var(--r-md)', fontSize: 'var(--t-body)', fontWeight: '700', fontFamily: FONT };

  // WHILE THE STORE OR STRIPE ANSWERS: the two plan cards and the button, in
  // planCard's and cta's own sizes, with no price in them, because none has
  // been read. "Loading plans..." used to sit alone where both go, and the
  // sheet grew by their height when they landed. The sentence sits beside the
  // busy shapes, not inside them (components/ui/Skeleton.js SkeletonStatus
  // says why).
  const plansSkeleton = (
    <>
      <p className="sr-only" role="status">Loading plans</p>
      <div aria-busy="true">
        <div aria-hidden="true" style={{ display: 'flex', gap: '10px', marginBottom: '14px' }}>
          {[96, 56].map((w) => (
            <div key={w} style={{ flex: 1, minWidth: 0, height: '92px', boxSizing: 'border-box', padding: '12px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-subtle)', backgroundColor: 'var(--bg-card-solid)' }}>
              <SkeletonBar width={w} height={13} style={{ margin: '2px 0 9px' }} />
              <SkeletonBar width="72%" height={20} radius="var(--r-xs)" style={{ marginBottom: '7px' }} />
              <SkeletonBar width="58%" height={10} />
            </div>
          ))}
        </div>
        <SkeletonBar height={49} radius="var(--r-md)" />
      </div>
    </>
  );

  // The CTA says what it charges, and follows the plan selected.
  const nativePrice = selectedPkg?.product?.priceString || '';
  const nativeCta = busy
    ? (selectedTrial ? 'Starting trial…' : 'Subscribing…')
    : (selectedTrial ? `Start ${selectedTrial}` : `Get Pro, ${nativePrice}/${periodOf(selected)}`);
  const webCta = busy
    ? 'Opening checkout…'
    : (webTrialDays > 0 ? `Start ${webTrialDays}-day free trial` : `Get Pro, ${webSelected?.label || ''}/${periodOf(webSelected?.id)}`);

  // The backdrop keeps the rule Escape and the close button keep: never while
  // a purchase, a restore or the trip to Stripe's checkout is under way. A tap
  // outside the sheet used to close it mid-checkout, and the redirect to
  // Stripe still happened a moment later, from a sheet that was gone.
  const closeFromBackdrop = () => {
    if (busy || restoring) return;
    onClose?.();
  };

  return (
    <div
      onClick={closeFromBackdrop}
      style={{ position: 'absolute', inset: 0, zIndex: 200, backgroundColor: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}
    >
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-label="Flock Pro"
        onClick={(e) => e.stopPropagation()}
        style={{ position: 'relative', width: '100%', maxWidth: '440px', backgroundColor: 'var(--bg-card-solid)', borderTopLeftRadius: '20px', borderTopRightRadius: '20px', overflow: 'hidden', boxShadow: '0 -8px 30px rgba(0,0,0,0.25)', animation: 'sheetRise 280ms cubic-bezier(0.2, 0.8, 0.2, 1)', fontFamily: FONT }}
      >
        {/* The grabber, in a strip the width of the sheet that a pull down
            closes it from (useSheetDrag above). */}
        <div aria-hidden="true" className="sheet-grab" {...grabProps} style={{ padding: '10px 0' }}>
          <div style={{ width: '38px', height: '4px', borderRadius: '2px', backgroundColor: 'var(--border-default)', margin: '0 auto' }} />
        </div>
        {/* A real exit, visible from the first frame. The grabber above answers
            a pull, but it is not focusable and not labelled, so this is still
            the only control that can dismiss the sheet without a pointer. */}
        <button
          type="button"
          className="hit44"
          onClick={onClose}
          disabled={busy || restoring}
          aria-label="Close"
          style={{ position: 'absolute', top: '10px', right: '12px', width: '30px', height: '30px', display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: 'var(--r-pill)', border: 'none', background: 'none', color: 'var(--text-secondary)', cursor: busy || restoring ? 'default' : 'pointer', padding: 0 }}
        >
          {Icons.x('currentColor', 16)}
        </button>

        <div style={{ padding: '6px 20px 20px' }}>
          <p style={{ fontSize: 'var(--t-micro)', fontWeight: '700', color: accent, letterSpacing: '0.4px', textTransform: 'uppercase', margin: '4px 0 4px' }}>Flock Pro</p>
          <h3 style={{ fontSize: 'var(--t-title)', fontWeight: '700', letterSpacing: '-0.3px', color: 'var(--text-primary)', margin: subline ? '0 36px 6px 0' : '0 36px 14px 0' }}>{headline}</h3>
          {subline && (
            <p style={{ fontSize: 'var(--t-body)', fontWeight: '500', color: 'var(--text-secondary)', lineHeight: 1.45, margin: '0 0 14px' }}>{subline}</p>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '16px' }}>
            {benefits.map((b) => (
              <div key={b.icon} style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <BenefitIcon name={b.icon} color={accent} />
                <span style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: 'var(--text-primary)' }}>{b.label}</span>
              </div>
            ))}
          </div>

          {/* ---------------- native: App Store ---------------- */}
          {native && loadState === 'ready' && (
            <>
              <div style={{ display: 'flex', gap: '10px', marginBottom: '14px' }}>
                {yearlyPkg && planCard({ kind: 'yearly', price: yearlyPkg.product?.priceString || '', perMonth: storePerMonthLabel(yearlyPkg.product), trial: yearlyTrial })}
                {monthlyPkg && planCard({ kind: 'monthly', price: monthlyPkg.product?.priceString || '', trial: monthlyTrial })}
              </div>
              <button className="glass-btn glass-primary" onClick={handlePurchase} disabled={busy || restoring || !selectedPkg} style={cta}>
                {nativeCta}
              </button>
              {actionError && <p role="alert" style={{ ...quiet, color: 'var(--accent-red-text)', marginTop: '8px' }}>{actionError}</p>}
              <p style={smallPrint}>
                {selectedTrial
                  ? `The ${selected} plan starts with a ${selectedTrial}, then renews at ${nativePrice} every ${periodOf(selected)} until you cancel in your App Store settings. Cancel before the trial ends and you are not charged. `
                  : `Renews at ${nativePrice} every ${periodOf(selected)} until you cancel in your App Store settings. `}
                {legalLinks}
              </p>
              {restoreButton}
            </>
          )}

          {native && loadState === 'loading' && plansSkeleton}

          {/* The server says this account has Pro, wherever it was bought, so
              there is nothing here to buy (the effect above says why it asks). */}
          {native && loadState === 'pro' && (
            <p style={quiet}>You already have Flock Pro on this account.</p>
          )}

          {/* Inside the app, with no App Store product to sell. One plain
              sentence, and no pointer anywhere else (see the header). */}
          {native && loadState === 'unavailable' && (
            <p style={quiet}>Flock Pro can't be bought in the app yet.</p>
          )}
          {/* Restoring needs the store, not the plans: somebody who already
              paid must be able to get Pro back on this account even when the
              plans failed to load (App Store guideline 3.1.1). */}
          {native && loadState === 'unavailable' && isPurchasesAvailable() && restoreButton}

          {/* ---------------- web: Stripe ---------------- */}
          {!native && loadState === 'web-loading' && plansSkeleton}

          {!native && loadState === 'web-ready' && (
            <>
              {webPlans.length > 1 && (
                <div style={{ display: 'flex', gap: '10px', marginBottom: '14px' }}>
                  {webYearly && planCard({ kind: 'yearly', price: webYearly.label, perMonth: perMonthLabel(webYearly), trial: webTrialDays > 0 ? `${webTrialDays}-day free trial` : null })}
                  {webMonthly && planCard({ kind: 'monthly', price: webMonthly.label, trial: webTrialDays > 0 ? `${webTrialDays}-day free trial` : null })}
                </div>
              )}
              <button
                className="glass-btn glass-primary"
                onClick={handleWebCheckout}
                disabled={busy}
                aria-busy={busy || undefined}
                style={cta}
              >
                {webCta}
              </button>
              {actionError && <p role="alert" style={{ ...quiet, color: 'var(--accent-red-text)', marginTop: '8px' }}>{actionError}</p>}
              {/* The terms a web buyer reads before paying, in the same words
                  as /pro's "Before you pay" and Terms 10.2. */}
              <p style={smallPrint}>
                {webTrialDays > 0 ? `Free for ${webTrialDays} days, then it ` : 'It '}
                renews at {webSelected?.label}{webTax} every {periodOf(webSelected?.id)} until you cancel. Cancel any time in You, Flock Pro. Full refund within 14 days of your first payment: {CONTACT_EMAIL}. Under 18? A parent or guardian needs to buy it.{' '}
                {legalLinks}
              </p>
            </>
          )}

          {!native && loadState === 'web-off' && (
            <p style={quiet}>Flock Pro is not on sale on the web yet.</p>
          )}

          {!native && loadState === 'web-pro' && (
            <p style={quiet}>You already have Flock Pro on this account.</p>
          )}

          {!native && loadState === 'web-error' && (
            <div role="alert" style={{ textAlign: 'center' }}>
              <p style={quiet}>Could not load Flock Pro just now.</p>
              <button
                type="button"
                onClick={loadWeb}
                style={{ marginTop: '6px', padding: '8px 14px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-subtle)', background: 'var(--bg-card-solid)', fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-primary)', cursor: 'pointer', fontFamily: FONT }}
              >
                Try again
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default PaywallSheet;
