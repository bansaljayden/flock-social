import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import reportWebVitals from './reportWebVitals';
import ErrorBoundary from './components/ErrorBoundary';
// Already in the entry chunk through ErrorBoundary, so the two page-level
// fallbacks below get their birds for free.
import { BirdieStill, BIRDIE, WARM_BIRD } from './components/ui/BirdieBird';
import FloppyBird from './components/ui/FloppyBird';
// The app route's loading screen, which App.js paints again while GET /me
// answers. Small, and nothing in it reaches for services/api.js.
import { SessionBootSkeleton } from './components/ui/Skeleton';
import AuthOpening, { firstAuthScreen } from './components/auth/AuthOpening';
// The website's analytics bar. The app routes do not mount it: there, the
// signed-in account's own setting decides (followAccountForAnalytics below).
import ConsentBanner from './components/ConsentBanner';
import HashLanding from './website/hashLanding';
import WhenLoaded from './lib/whenLoaded';
import { hasAnalyticsConsent, onConsentChange, followOtherTabs, followAccountForAnalytics } from './services/analyticsConsent';
import { detectNativeShell } from './lib/nativeShell';
// Bearer tokens and live coordinates are scrubbed from every analytics and error payload
// that leaves the device.
import { scrubUrlTokens } from './lib/scrubUrlTokens';
import { answeredHere, guestLinkAt, startedPlanHere } from './lib/guestLink';
import { holdConsentBar } from './lib/consentBarHold';
import { installPress } from './lib/press';
import { realAddressFor } from './lib/spareAddress';

export { scrubUrlTokens };

// Read by public/start-again.js, which asks for this file again on a page it never reached.
window.flockStarted = true;

const realAddress = realAddressFor(typeof window !== 'undefined' ? window.location : null);
if (realAddress) window.location.replace(realAddress);

// Every control's press: :active on iOS at all, and which kind of press a
// button gets (lib/press.js, index.css PRESS). Before the first render, on the
// website and in the app alike, so the first tap anywhere already answers.
installPress();

// Sentry (B3) — no-op until REACT_APP_SENTRY_DSN is set (Vercel env).
const scrubSentrySpans = (event) => {
  const bags = [];
  if (Array.isArray(event?.spans)) {
    for (const span of event.spans) {
      if (typeof span?.description === 'string') span.description = scrubUrlTokens(span.description);
      if (span?.data) bags.push(span.data);
    }
  }
  if (event?.contexts?.trace?.data) bags.push(event.contexts.trace.data);
  for (const bag of bags) {
    for (const key of Object.keys(bag)) {
      if (typeof bag[key] === 'string') bag[key] = scrubUrlTokens(bag[key]);
    }
  }
};

if (process.env.REACT_APP_SENTRY_DSN) {
  import('@sentry/react').then((Sentry) => {
    Sentry.init({
      dsn: process.env.REACT_APP_SENTRY_DSN,
      environment: process.env.NODE_ENV,
      integrations: [Sentry.browserTracingIntegration()],
      tracesSampleRate: 0.1,
      beforeSend(event) {
        if (!event) return event;
        if (event.request?.url) event.request.url = scrubUrlTokens(event.request.url);
        if (event.request?.headers?.Referer) event.request.headers.Referer = scrubUrlTokens(event.request.headers.Referer);
        if (Array.isArray(event.breadcrumbs)) {
          for (const b of event.breadcrumbs) {
            if (b?.data?.url) b.data.url = scrubUrlTokens(b.data.url);
            if (typeof b?.message === 'string') b.message = scrubUrlTokens(b.message);
            // A console breadcrumb keeps the logged values in data.arguments, so
            // a URL with a key or token in one rode out unscrubbed.
            if (b?.data) scrubEventStrings(b.data);
          }
        }
        if (Array.isArray(event.exception?.values)) {
          for (const ex of event.exception.values) {
            if (typeof ex?.value === 'string') ex.value = scrubUrlTokens(ex.value);
          }
        }
        scrubSentrySpans(event);
        return event;
      },
      beforeSendTransaction(event) {
        if (!event) return event;
        if (event.request?.url) event.request.url = scrubUrlTokens(event.request.url);
        if (typeof event.transaction === 'string') event.transaction = scrubUrlTokens(event.transaction);
        scrubSentrySpans(event);
        return event;
      },
    });
  }).catch(() => { /* monitoring is never load-bearing */ });
}

// Depth-capped because the input is attacker-influencable via the URL and this must never
// be the thing that recurses forever.
const scrubEventStrings = (val, depth = 0) => {
  if (typeof val === 'string') return scrubUrlTokens(val);
  if (depth >= 4 || !val || typeof val !== 'object') return val;
  if (Array.isArray(val)) {
    for (let i = 0; i < val.length; i++) val[i] = scrubEventStrings(val[i], depth + 1);
    return val;
  }
  for (const k of Object.keys(val)) val[k] = scrubEventStrings(val[k], depth + 1);
  return val;
};

// Users can be 13, so this collects as little as it can: pageviews and the hand-written events in
// services/api.js. Every capture PostHog would let its dashboard switch on is pinned off here, so
// widening it takes a code change.
// persistence 'localStorage' is what the privacy policy says (website/PrivacyPolicy.js); change
// both together. This is the config for a yes on the website's bar. The signed-in app's default,
// directly under it, stores nothing.
export const POSTHOG_PRIVACY_CONFIG = {
  api_host: process.env.REACT_APP_POSTHOG_HOST || 'https://us.i.posthog.com',
  // '2025-05-24' = SPA pageviews on history changes. Later dated defaults only
  // tune replay/rageclick/storage timing, none of which run here.
  defaults: '2025-05-24',
  // We track pageviews + the explicit events in api.js — nothing else.
  autocapture: false,
  // Session replay of a teenager's screen is off in code, not in a dashboard.
  disable_session_recording: true,
  capture_heatmaps: false,
  capture_dead_clicks: false,
  // Exception autocapture can embed thrown-error text, which can quote user
  // content. Sentry owns errors, with the same scrub applied above.
  capture_exceptions: false,
  capture_performance: false,
  disable_surveys: true,
  person_profiles: 'identified_only',
  // Device-local storage only: no analytics cookie rides on every request, nothing is
  // shared across subdomains, and clearing site data removes it.
  persistence: 'localStorage',
  // A browser asking not to be tracked is honored, 13+ audience or not.
  respect_dnt: true,
  // Masks ad-click ids (gclid, fbclid, ...) in captured URLs, plus any
  // ?token= query value as a second net under scrubUrlTokens.
  mask_personal_data_properties: true,
  custom_personal_data_properties: ['token'],
  before_send: (event) => {
    if (!event) return event;
    if (event.properties) {
      scrubEventStrings(event.properties);
      // Ask ingestion to skip GeoIP enrichment: no city/region derived from
      // a minor's IP. Belt to the dashboard's "Discard client IP" suspenders.
      event.properties.$geoip_disable = true;
    }
    if (event.$set) scrubEventStrings(event.$set);
    if (event.$set_once) scrubEventStrings(event.$set_once);
    return event;
  },
};

// In the app, analytics for a signed-in account runs because the account has not switched
// it off in Settings, not because this device said yes to anything.
export const POSTHOG_SIGNED_IN_CONFIG = {
  ...POSTHOG_PRIVACY_CONFIG,
  persistence: 'memory',
};

// Local development never reports: frontend/.env carries the live key, and a dev server's pageviews
// would drown the real ones. iOS serves the app from capacitor://localhost, which is not an http
// origin. Android serves it from https://localhost, so only the native bridge (window.Capacitor)
// tells it from a dev server.
export const isLocalAnalyticsOrigin = (loc, hasNativeBridge) => {
  try {
    if (!loc) return false;
    if (hasNativeBridge) return false;
    if (loc.protocol !== 'http:' && loc.protocol !== 'https:') return false;
    const host = String(loc.hostname || '').toLowerCase();
    return host === 'localhost'
      || host === '127.0.0.1'
      || host === '0.0.0.0'
      || host === '[::1]'
      || host === '::1'
      || host.endsWith('.local');
  } catch {
    return false;
  }
};

const analyticsEnabled = !!process.env.REACT_APP_POSTHOG_KEY && (
  process.env.REACT_APP_POSTHOG_ALLOW_LOCAL === 'true'
  || typeof window === 'undefined'
  || !isLocalAnalyticsOrigin(window.location, !!window.Capacitor)
);

/* PostHog loads only when something below starts it, never on page load: a visitor to the website
   sends nothing before a yes, and a no that came while it was loading stands. */
function initPostHog(deviceStorage, stillWanted = () => true) {
  return import('posthog-js').then(({ default: posthog }) => {
    if (!stillWanted()) return null;
    // Asked again: the yes may have been taken back in another tab while the SDK was loading.
    const kept = deviceStorage && hasAnalyticsConsent();
    posthog.init(process.env.REACT_APP_POSTHOG_KEY, kept ? POSTHOG_PRIVACY_CONFIG : POSTHOG_SIGNED_IN_CONFIG);
    return posthog;
  });
}

// Forget who this was, then turn capture off, in memory.
function switchOff(posthog) {
  posthog.reset(true);
  posthog.set_config({
    persistence: POSTHOG_SIGNED_IN_CONFIG.persistence,
    opt_out_capturing_by_default: true,
  });
}

let startedHere = false;
let switchedOffHere = false;

export function startAnalytics() {
  if (!analyticsEnabled || !hasAnalyticsConsent()) return;
  // Returned so a caller can wait for init before anything else reaches the
  // SDK. A call that lands before init is dropped (services/api.js).
  return initPostHog(true, hasAnalyticsConsent).then((posthog) => {
    if (!posthog) return;
    startedHere = true;
    // init does nothing the second time, so a yes after a no on one page undoes switchOff here.
    if (switchedOffHere) {
      switchedOffHere = false;
      posthog.set_config({ persistence: POSTHOG_PRIVACY_CONFIG.persistence, opt_out_capturing_by_default: false });
    }
    // A sign-out turns the SDK off (clearLocalSession in services/api.js), so that
    // nothing is recorded for the next person before they answer.
    if (posthog.has_opted_out_capturing()) posthog.opt_in_capturing({ captureEventName: false });
  }).catch(() => { /* analytics is never load-bearing */ });
}

/* The answer to the website's bar, and the one before it. A no after a yes stops what the yes
   started and clears what PostHog kept here. A first no downloads nothing. */
export function onBarAnswer(answer, before) {
  if (answer === 'yes') return startAnalytics();
  if (!analyticsEnabled || before !== 'yes') return undefined;
  startedHere = false;
  switchedOffHere = true;
  return import('posthog-js')
    .then(({ default: posthog }) => switchOff(posthog))
    .catch(() => { /* analytics is never load-bearing */ })
    .then(() => clearPostHogStorage());
}

/* The website's answer, given in another tab. */
function onAnswerElsewhere(answer) {
  if (answer === 'yes' || startedHere) onBarAnswer(answer, 'yes');
}

/* A yes that comes back with its own account, on the website's own pages. Ending a session takes
   the analytics answer and turns the SDK off; when the same account signs in again here,
   services/analyticsConsent.js gives the answer back without asking, and this starts the SDK, since
   nobody tapped the bar. Registered below for every route but the app's. */
function startAnalyticsForReturningYes() {
  if (!hasAnalyticsConsent()) return;
  const started = startAnalytics();
  if (!started) return;
  started
    .then(() => import('./services/api'))
    .then((api) => api.identifySignedInUser())
    .catch(() => { /* analytics is never load-bearing */ });
}

/* Analytics for a signed-in account, web and iOS. The app asks no question on screen. start() runs
   PostHog with POSTHOG_SIGNED_IN_CONFIG, which writes nothing to the device unless this browser
   said yes on the website's bar. stop() resets it and clears what it kept.
   Neither calls opt_in_capturing or opt_out_capturing, because both write the choice to local
   storage; opt_out_capturing_by_default does the same job in memory. */
let accountPostHog = null;

// Removals only: PostHog's keys for this project, in local and session storage.
function clearPostHogStorage({ optOutRecordOnly = false } = {}) {
  const key = process.env.REACT_APP_POSTHOG_KEY || '';
  if (!key) return;
  const optOutRecord = `__ph_opt_in_out_${key}`;
  for (const name of ['localStorage', 'sessionStorage']) {
    try {
      const store = window[name];
      const doomed = [];
      for (let i = 0; i < store.length; i += 1) {
        const k = store.key(i);
        if (!k) continue;
        if (k === optOutRecord || (!optOutRecordOnly && k.startsWith(`ph_${key}`))) doomed.push(k);
      }
      doomed.forEach((k) => store.removeItem(k));
    } catch { /* storage blocked: nothing readable to clear */ }
  }
}

function startAccountAnalytics() {
  if (!analyticsEnabled) return Promise.resolve(false);
  const deviceStorage = hasAnalyticsConsent();
  if (!accountPostHog) {
    clearPostHogStorage({ optOutRecordOnly: deviceStorage });
    accountPostHog = initPostHog(deviceStorage).catch(() => null);
  } else {
    accountPostHog = accountPostHog.then((posthog) => {
      try {
        if (posthog) {
          posthog.set_config({
            persistence: deviceStorage ? POSTHOG_PRIVACY_CONFIG.persistence : POSTHOG_SIGNED_IN_CONFIG.persistence,
            opt_out_capturing_by_default: false,
          });
        }
      } catch { /* analytics is never load-bearing */ }
      return posthog;
    });
  }
  const running = accountPostHog.then((posthog) => !!posthog);
  // How fast the app is on a real device, measured only once analytics is on
  // for this account, for the same reason the website waits for its yes.
  running.then((on) => { if (on) attachWebVitals(); });
  return running;
}

function stopAccountAnalytics() {
  // Not started on this page is not the same as nothing on the device. A page
  // that ran with an explicit website yes left the account's identity in
  // PostHog's local-storage record; if a later page never starts PostHog (the
  // account now reads off, or the read failed) and signs out, that record would
  // otherwise stay, and the next anonymous yes on the website would load it and
  // send its page view under that account's number.
  if (!accountPostHog) {
    clearPostHogStorage();
    return;
  }
  accountPostHog = accountPostHog.then((posthog) => {
    try {
      if (posthog) switchOff(posthog);
    } catch { /* analytics is never load-bearing */ }
    clearPostHogStorage();
    return posthog;
  });
}

/* The website's yes, taken back in another tab: the account's own setting still decides whether
   PostHog runs here, and it keeps nothing on the device from now on. */
function keepNothingHere() {
  if (!accountPostHog) return;
  accountPostHog = accountPostHog.then((posthog) => {
    try {
      if (posthog) posthog.set_config({ persistence: POSTHOG_SIGNED_IN_CONFIG.persistence });
    } catch { /* analytics is never load-bearing */ }
    clearPostHogStorage();
    return posthog;
  });
}

// This file reads the URL once and mounts exactly one of three things: a marketing/legal
// page, the guest invite page, or the app.

// iOS serves the app from capacitor://localhost, but ANDROID serves it from
// https://localhost, so the protocol check alone never identified the Android
// shell: it rode entirely on window.Capacitor answering isNativePlatform().
const isNativeShell = detectNativeShell();

const rawPath = typeof window !== 'undefined' ? window.location.pathname : '/';
const rawSearch = typeof window !== 'undefined' ? window.location.search : '';

// Never hand this to a page: /i/<token> tokens and Google place ids in /checkin/<id> are
// case sensitive, and the pages read the raw pathname themselves.
const path = (() => {
  const lowered = String(rawPath || '/').toLowerCase().replace(/\/{2,}/g, '/');
  const trimmed = lowered.length > 1 ? lowered.replace(/\/+$/, '') : lowered;
  return trimmed || '/';
})();

// A query string that only the app can answer means the app boots, root or not.
const APP_INTENT_PARAMS = ['flock', 'dm', 'tab', 'admin', 'venue', 'email_verified'];
const appIntentQuery = new URLSearchParams(rawSearch);
const hasAppIntent = APP_INTENT_PARAMS.some((k) => appIntentQuery.has(k));

// Paths the app owns. Anything that matches neither these nor a page below is
// a genuinely wrong URL and gets a 404 instead of a silent app boot.
const APP_PATHS = [
  /^\/app(\/|$)/,                 // canonical web entry (backend/server.js)
  /^\/signup$/,                   // App.js picks the signup screen off this
  /^\/checkin\/.+/,               // NFC tag tap (App.js matches the id loosely too)
  /^\/(?:f|flock)\/\d+$/,         // deep links, services/pushNavigation.js
  /^\/dm\/\d+$/,
  // The password reset email points here (backend/services/emailService.js).
  /^\/reset-password$/,
];

// Worse, the provider now loads inside the lazy App chunk, so "after the effect" can be a
// second or more on a cold phone.
const readStore = (key) => {
  // Safari private mode and "block all cookies" make localStorage itself
  // throw. Uncaught here that is a white screen before React ever mounts.
  try { return window.localStorage.getItem(key); } catch { return null; }
};

const isNightTime = () => {
  // Production never sets the flag.
  if (process.env.REACT_APP_REVIEW_FORCE_LIGHT === 'true') return false;
  const hour = new Date().getHours();
  return hour >= 20 || hour < 6;
};

function applyStoredTheme() {
  const mode = readStore('flock-theme-mode') === 'manual' ? 'manual' : 'auto';
  const saved = readStore('flock-theme') === 'dark' ? 'dark' : 'light';
  const theme = mode === 'auto' ? (isNightTime() ? 'dark' : 'light') : saved;
  document.documentElement.setAttribute('data-theme', theme);
}


// Landing hero is navy from the very top (.lp-hero), so cream would flash.
function LandingLoading() {
  return (
    <div style={{ position: 'fixed', inset: 0, background: '#0f172a' }}>
      <p className="sr-only" role="status">Loading Flock.</p>
    </div>
  );
}

// Legal and info pages (.pp) are cream on light, navy on dark, chosen by the
// system setting rather than the app's own theme.
function PaperLoading() {
  return (
    <div className="paper-loading">
      <style>{`
        .paper-loading { position: fixed; inset: 0; background: #f1ede0; }
        @media (prefers-color-scheme: dark) {
          .paper-loading { background: #0f172a; }
        }
      `}</style>
      <p className="sr-only" role="status">Loading the page.</p>
    </div>
  );
}

// /tap is navy edge to edge from the very first pixel (TapPage.css paints the element,
// not the photograph), so cream would flash.
function TapLoading() {
  return (
    <div style={{ position: 'fixed', inset: 0, background: '#0f172a' }}>
      <p className="sr-only" role="status">Loading Flock.</p>
    </div>
  );
}

// Moderation dashboard paints its own near-black page.
function DarkLoading() {
  return (
    <div style={{ position: 'fixed', inset: 0, background: '#0e0e11' }}>
      <p className="sr-only" role="status">Loading the dashboard.</p>
    </div>
  );
}

// The screen App.js draws next: the signed-in person's own, or the sign-in this address opens.
function AppLoading() {
  if (readStore('flockToken')) {
    return <SessionBootSkeleton pathname={path} search={rawSearch} savedMode={readStore('flockUserMode')} />;
  }
  const first = firstAuthScreen(rawPath, rawSearch);
  return <AuthOpening screen={isNativeShell && first === 'login' ? 'app' : first} />;
}

// Self-contained styles on purpose: GuestInvite.css ships inside the chunk
// that has not arrived yet. Values mirror src/website/GuestInvite.css.
const GUEST_LOADING_CSS = `
.gil {
  --gil-paper: #f1ede0;
  --gil-ink: #16283d;
  --gil-ink-3: #55637a;
  --gil-skel: rgba(22, 40, 61, 0.08);
  font-family: 'Hanken Grotesk', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  background: var(--gil-paper);
  color: var(--gil-ink-3);
  -webkit-font-smoothing: antialiased;
  line-height: 1.6;
  min-height: 100vh;
  padding: clamp(20px, 5vw, 48px) clamp(16px, 5vw, 40px) 72px;
}
@supports (min-height: 100dvh) { .gil { min-height: 100dvh; } }
@media (prefers-color-scheme: dark) {
  .gil {
    --gil-paper: #0f172a;
    --gil-ink: #f4efe3;
    --gil-ink-3: #9aa4b2;
    --gil-skel: rgba(244, 239, 227, 0.09);
    color-scheme: dark;
  }
}
.gil *, .gil *::before, .gil *::after { box-sizing: border-box; }
.gil-wrap { max-width: 34rem; margin: 0 auto; }
.gil-brand {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 10px;
  margin: 0 0 clamp(24px, 6vw, 40px);
}
.gil-mark {
  font-size: 15px;
  font-weight: 800;
  letter-spacing: -0.02em;
  color: var(--gil-ink);
  text-decoration: none;
}
.gil-line { font-size: 13.5px; color: var(--gil-ink-3); }
.gil-skel { display: block; border-radius: 8px; background: var(--gil-skel); }
.gil-h1 { height: clamp(34px, 8vw, 48px); max-width: 16rem; margin-bottom: 14px; }
.gil-meta { height: 15px; max-width: 12rem; margin-bottom: 32px; }
.gil-block { height: 120px; margin-bottom: 12px; border-radius: 12px; }
.gil-row { height: 56px; margin-bottom: 8px; border-radius: 12px; }
@media (prefers-reduced-motion: no-preference) {
  .gil-skel { animation: gil-pulse 1.4s ease-in-out infinite; }
}
@keyframes gil-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.55; } }
`;

function GuestInviteLoading() {
  return (
    <main className="gil">
      <style>{GUEST_LOADING_CSS}</style>
      <div className="gil-wrap">
        <p className="gil-brand">
          <a className="gil-mark" href="/">Flock</a>
          <span className="gil-line">Where a group picks the place and the time.</span>
        </p>
        <p className="sr-only" role="status">Loading the invite.</p>
        <span className="gil-skel gil-h1" />
        <span className="gil-skel gil-meta" />
        <span className="gil-skel gil-block" />
        <span className="gil-skel gil-row" />
        <span className="gil-skel gil-row" />
      </div>
    </main>
  );
}

function pageErrorFallback({ error, eventId, reload }) {
  const isChunkError = !!error && (
    error.name === 'ChunkLoadError'
    || /Loading (CSS )?chunk/i.test(error.message || '')
  );
  const offlineNow = typeof navigator !== 'undefined' && navigator.onLine === false;

  return (
    <div className="page-error" role="alert">
      <style>{PAGE_ERROR_CSS}</style>
      <div className="page-error-card">
        <BirdieStill bird={WARM_BIRD} size={72} eager style={{ margin: '0 0 12px' }} />
        <h1>{isChunkError ? "This page didn't finish loading" : "This page didn't load"}</h1>
        <p>
          {isChunkError
            ? 'Part of the page never arrived. That happens on a weak connection, or right after we ship an update.'
            : 'Something on this page broke while it was opening. Nothing you did caused it.'}
        </p>
        <p>
          {offlineNow
            ? "You're offline right now. Try again once you're back on signal."
            : 'Reloading usually fixes it.'}
        </p>
        <div className="page-error-actions">
          <button type="button" onClick={reload}>Reload the page</button>
          <a href="/">Go to flockcorp.com</a>
        </div>
        {/* The error's own text stays in the console and Sentry, off the page. */}
        {eventId && <p className="page-error-detail">Reference {eventId}</p>}
      </div>
    </div>
  );
}

const PAGE_ERROR_CSS = `
.page-error {
  --pe-paper: #f1ede0;
  --pe-card: #fbf9f3;
  --pe-ink: #16283d;
  --pe-ink-2: #33475e;
  --pe-ink-3: #55637a;
  --pe-accent: #2d5a87;
  --pe-accent-ink: #f4efe3;
  --pe-rule: rgba(22, 40, 61, 0.16);
  font-family: 'Hanken Grotesk', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  background: var(--pe-paper);
  color: var(--pe-ink-2);
  line-height: 1.6;
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: clamp(20px, 5vw, 48px) 20px;
}
@media (prefers-color-scheme: dark) {
  .page-error {
    --pe-paper: #0f172a;
    --pe-card: #1d293d;
    --pe-ink: #f4efe3;
    --pe-ink-2: #c8c3b2;
    --pe-ink-3: #9aa4b2;
    --pe-accent: #8fb4d6;
    --pe-accent-ink: #0f172a;
    --pe-rule: rgba(244, 239, 227, 0.18);
    color-scheme: dark;
  }
}
.page-error *, .page-error *::before, .page-error *::after { box-sizing: border-box; }
.page-error-card {
  width: 100%;
  max-width: 32rem;
  background: var(--pe-card);
  border: 1px solid var(--pe-rule);
  border-radius: 14px;
  padding: clamp(20px, 5vw, 28px);
}
.page-error h1 {
  margin: 0 0 12px;
  font-size: clamp(22px, 5vw, 28px);
  line-height: 1.2;
  letter-spacing: -0.02em;
  color: var(--pe-ink);
}
.page-error p { margin: 0 0 12px; font-size: 15px; }
.page-error-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 20px;
}
.page-error-actions button,
.page-error-actions a {
  flex: 1 1 10rem;
  min-height: 44px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 10px 16px;
  border-radius: 10px;
  font: inherit;
  font-size: 15px;
  font-weight: 600;
  cursor: pointer;
  text-decoration: none;
}
.page-error-actions button {
  background: var(--pe-accent);
  color: var(--pe-accent-ink);
  border: 1px solid var(--pe-accent);
}
.page-error-actions a {
  background: transparent;
  color: var(--pe-ink);
  border: 1px solid var(--pe-rule);
}
.page-error-detail {
  margin: 16px 0 0;
  font-size: 11.5px;
  line-height: 1.5;
  word-break: break-word;
  color: var(--pe-ink-3);
}
`;

function NotFound() {
  React.useEffect(() => {
    document.title = 'Page not found | Flock';
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex';
    document.head.appendChild(meta);
    return () => { meta.remove(); };
  }, []);

  return (
    <main className="page-error">
      <style>{PAGE_ERROR_CSS}</style>
      <div className="page-error-card">
        {/* Two birds on the one page that has nothing else on it. */}
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: '4px', margin: '0 0 12px' }}>
          <BirdieStill bird={BIRDIE} size={72} eager />
          <BirdieStill bird={WARM_BIRD} size={56} eager />
        </div>
        <h1>There's nothing at this address</h1>
        <p>
          The link was either mistyped or it points at a page we no longer have.
        </p>
        <div className="page-error-actions">
          <a href="/">Flock home</a>
          <a href="/support">Support</a>
        </div>
        {/* Scrubbed for the same reason every other outbound copy of the path is: a guest
            invite token must not end up quoted on screen, in a screenshot, or in a
            support email. */}
        <p className="page-error-detail">Asked for {scrubUrlTokens(rawPath)}</p>
        {/* The one page with nothing else on it already gets two birds.
            This makes one of them flyable. Collapsed until asked for. */}
        <FloppyBird />
      </div>
    </main>
  );
}

const PAGES = [
  {
    id: 'privacy',
    test: (p) => p === '/privacy',
    // A build that does not sell on the web (REACT_APP_PURCHASES off, or iap,
    // the App Store one) carries no copy of the policy, which names where each
    // plan is bought, and points at the published text instead
    // (website/LegalOnTheWeb.js has why). The literal test keeps the full
    // page's chunk out of those builds.
    load: (process.env.REACT_APP_PURCHASES === 'off' || process.env.REACT_APP_PURCHASES === 'iap')
      ? () => import('./website/LegalOnTheWeb').then((m) => ({ default: () => <m.default doc="privacy" /> }))
      : () => import('./website/PrivacyPolicy'),
    Loading: PaperLoading,
  },
  {
    id: 'support',
    test: (p) => p === '/support',
    load: () => import('./website/SupportPage'),
    Loading: PaperLoading,
  },
  {
    id: 'terms',
    test: (p) => p === '/terms',
    // Same as /privacy: the Terms price Roost and set out how Flock Pro is
    // sold on the web, so the off and iap builds point at the published text.
    load: (process.env.REACT_APP_PURCHASES === 'off' || process.env.REACT_APP_PURCHASES === 'iap')
      ? () => import('./website/LegalOnTheWeb').then((m) => ({ default: () => <m.default doc="terms" /> }))
      : () => import('./website/TermsOfService'),
    Loading: PaperLoading,
  },
  {
    id: 'guidelines',
    test: (p) => p === '/guidelines',
    load: () => import('./website/CommunityGuidelines'),
    Loading: PaperLoading,
  },
  {
    id: 'about',
    test: (p) => p === '/about',
    // Same as /terms: the About page sets out Roost and Flock Pro and asks
    // venues to write in for early access, so the off and iap builds point at
    // the published page and leave this one's chunk out.
    load: (process.env.REACT_APP_PURCHASES === 'off' || process.env.REACT_APP_PURCHASES === 'iap')
      ? () => import('./website/LegalOnTheWeb').then((m) => ({ default: () => <m.default doc="about" /> }))
      : () => import('./website/AboutPage'),
    Loading: PaperLoading,
  },
  {
    // What the research found, in plain words, and the paper. Linked from the
    // landing page's menu only.
    id: 'research',
    test: (p) => p === '/research',
    load: () => import('./website/ResearchPage'),
    Loading: PaperLoading,
  },
  {
    // Owl's paper on a page of its own: the title, the author, the abstract
    // and the PDF, with the tags Google Scholar indexes a paper by
    // (website/owlPaper.js says why it is not a section of /research). Linked
    // from /research.
    id: 'owl-paper',
    test: (p) => p === '/papers/owl',
    load: () => import('./website/OwlPaperPage'),
    Loading: PaperLoading,
  },
  // One plan from the first invite to the bill, the venue side, the four AIs and the
  // pitch video.
  ...((process.env.REACT_APP_PURCHASES === 'off' || process.env.REACT_APP_PURCHASES === 'iap') ? [] : [{
    id: 'how-it-works',
    test: (p) => p === '/how-it-works' && !isNativeShell,
    load: () => import(/* webpackChunkName: "howitworks" */ './website/HowItWorksPage'),
    Loading: PaperLoading,
  }]),
  // Web only, like How it works: /ai describes Roost, and nothing inside the app links to
  // either.
  ...((process.env.REACT_APP_PURCHASES === 'off' || process.env.REACT_APP_PURCHASES === 'iap') ? [] : [{
    id: 'flux',
    test: (p) => p === '/flux' && !isNativeShell,
    load: () => import(/* webpackChunkName: "flux" */ './website/FluxPage'),
    Loading: PaperLoading,
  }, {
    id: 'ai',
    test: (p) => p === '/ai' && !isNativeShell,
    load: () => import(/* webpackChunkName: "aipage" */ './website/AiPage'),
    Loading: PaperLoading,
  }]),
  // Flock Pro on the web. WEB ONLY: inside the native shell this route does
  // not match, so the WebView falls through to the app like any other path.
  ...((process.env.REACT_APP_PURCHASES === 'off' || process.env.REACT_APP_PURCHASES === 'iap') ? [] : [{
    id: 'pro',
    test: (p) => p === '/pro' && !isNativeShell,
    load: () => import('./website/ProPage'),
    Loading: PaperLoading,
  }]),
  {
    // A chip holds exactly one URL, so the page is the thing that changes, never the
    // tags.
    id: 'tap',
    test: (p) => p === '/tap',
    load: () => import('./website/TapPage'),
    Loading: TapLoading,
  },
  {
    id: 'delete-account',
    test: (p) => p === '/delete-account',
    load: () => import('./website/DeleteAccount'),
    Loading: PaperLoading,
  },
  {
    id: 'guest-invite',
    test: (p) => p === '/i' || p.startsWith('/i/'),
    load: () => import(/* webpackChunkName: "guestinvite" */ './website/GuestInvite'),
    Loading: GuestInviteLoading,
  },
  {
    // The link of a plan started on the website, /w/<token>: the same page, on a path the
    // iPhone app does not claim. Never in the native shell, like /plan/.
    id: 'guest-invite',
    test: (p) => p.startsWith('/w/') && !isNativeShell,
    load: () => import(/* webpackChunkName: "guestinvite" */ './website/GuestInvite'),
    Loading: GuestInviteLoading,
  },
  {
    // The same link with its token cut off.
    id: 'guest-invite',
    test: (p) => p === '/w' && !isNativeShell,
    load: () => import(/* webpackChunkName: "guestinvite" */ './website/GuestInvite'),
    Loading: GuestInviteLoading,
  },
  {
    // A friend's code, /add/FLOCK-XXXXXXXX: what the QR and the share sheet
    // carry. The page offers the App Store and the web app and keeps the code
    // through the sign-in (website/FriendLink.js). The native shell never
    // sits on this path, and must never render a website page if it did.
    id: 'friend-link',
    test: (p) => p.startsWith('/add/') && !isNativeShell,
    load: () => import('./website/FriendLink'),
    Loading: PaperLoading,
  },
  {
    // A venue's link, /plan/<place id>: the page keeps the place through the sign-in
    // (website/PlanLink.js). Never in the native shell, like /add/.
    id: 'plan-link',
    test: (p) => p.startsWith('/plan/') && !isNativeShell,
    load: () => import(/* webpackChunkName: "planlink" */ './website/PlanLink'),
    Loading: PaperLoading,
  },
  {
    // The same link with its place cut off.
    id: 'plan-link',
    test: (p) => p === '/plan' && !isNativeShell,
    load: () => import(/* webpackChunkName: "planlink" */ './website/PlanLink'),
    Loading: PaperLoading,
  },
  {
    // A plan started with no account (website/StartPlan.js). Never in the native shell, like
    // /plan/.
    id: 'start-plan',
    test: (p) => p === '/start' && !isNativeShell,
    load: () => import(/* webpackChunkName: "startplan" */ './website/StartPlan'),
    Loading: PaperLoading,
  },
  {
    // The weekly nights out near a town: the areas, then /tonight/<area> (website/Tonight.js).
    // Never in the native shell, like /start, which every night on it opens.
    id: 'tonight',
    test: (p) => p === '/tonight' && !isNativeShell,
    load: () => import(/* webpackChunkName: "tonight" */ './website/Tonight'),
    Loading: PaperLoading,
  },
  {
    id: 'tonight',
    test: (p) => p.startsWith('/tonight/') && !isNativeShell,
    load: () => import(/* webpackChunkName: "tonight" */ './website/Tonight'),
    Loading: PaperLoading,
  },
  {
    // Places to go with friends near a town, on the same pattern (website/ThingsToDo.js).
    id: 'things-to-do',
    test: (p) => p === '/things-to-do' && !isNativeShell,
    load: () => import(/* webpackChunkName: "thingstodo" */ './website/ThingsToDo'),
    Loading: PaperLoading,
  },
  {
    id: 'things-to-do',
    test: (p) => p.startsWith('/things-to-do/') && !isNativeShell,
    load: () => import(/* webpackChunkName: "thingstodo" */ './website/ThingsToDo'),
    Loading: PaperLoading,
  },
  {
    // New Year's Eve out near a town, on the same pattern (website/NewYearsEve.js).
    id: 'new-years-eve',
    test: (p) => p === '/new-years-eve' && !isNativeShell,
    load: () => import(/* webpackChunkName: "newyearseve" */ './website/NewYearsEve'),
    Loading: PaperLoading,
  },
  {
    id: 'new-years-eve',
    test: (p) => p.startsWith('/new-years-eve/') && !isNativeShell,
    load: () => import(/* webpackChunkName: "newyearseve" */ './website/NewYearsEve'),
    Loading: PaperLoading,
  },
  {
    // A venue's own link, /claim#<token> (components/auth/ClaimVenuePage.js). Never in the native
    // shell, like /plan/.
    id: 'claim-venue',
    test: (p) => p === '/claim' && !isNativeShell,
    load: () => import(/* webpackChunkName: "claimvenue" */ './components/auth/ClaimVenuePage'),
    Loading: () => <AuthOpening screen="claim" />,
  },
  {
    id: 'moderation',
    test: (p) => p === '/admin/moderation',
    load: () => import('./website/ModerationDashboard'),
    Loading: DarkLoading,
  },
];

// The marketing page sells Flock Pro on the web, with its prices, and the
// native shell never shows it (isMarketingRoot below), so a build made for the
// iPhone app, REACT_APP_PURCHASES off or iap, does not carry it
// (lib/purchasesBuild.js).
const LANDING_PAGE = (process.env.REACT_APP_PURCHASES === 'off' || process.env.REACT_APP_PURCHASES === 'iap') ? null : {
  id: 'landing',
  load: () => import(/* webpackChunkName: "landing" */ './website/LandingPage'),
  Loading: LandingLoading,
};

// "/" is the marketing site on the web and the app inside the native shell.
const isMarketingRoot = !!LANDING_PAGE && !isNativeShell && !hasAppIntent
  && (path === '/' || path === '/landing' || path === '/index.html');

const page = isMarketingRoot ? LANDING_PAGE : PAGES.find((r) => r.test(path));

// The page-view question would sit over the link a plan's host came to send and over the answer
// a guest came to give, so the bar starts held back for the browser that started the plan and
// for one that has not answered. A path with no token has no plan to answer. The page keeps it
// in step from there, and lets it go when the link turns out to take no answers.
if (page && page.id === 'guest-invite') {
  const { token } = guestLinkAt(rawPath);
  if (token && (startedPlanHere(token) || !answeredHere(token))) holdConsentBar(true);
}

// The native shell must never 404 and never render a marketing page: whatever path the
// WebView happens to be sitting on, the app is the only correct answer inside it.
const wantsApp = !page && (
  isNativeShell
  || hasAppIntent
  || path === '/'
  || APP_PATHS.some((re) => re.test(path))
);

// Reloading starts the tab over as whoever is signed in now.
window.addEventListener('flock-account-switched', () => { window.location.reload(); });

// The app itself is what mounts below when no page claimed the path and it is neither of
// the two standalone auth pages, which match APP_PATHS but render on their own.
const appMounted = wantsApp && !page && path !== '/reset-password' && path !== '/verify-email';

// Every other route: the website's bar, as before. A returning visitor who
// already said yes starts once the page they came for has loaded. That used
// to be a bare call at module scope, hundreds of lines above root.render(),
// which put import('posthog-js') (~70 KB gzipped), the init and a cold DNS +
// TLS handshake to PostHog AHEAD of the route chunk the person was waiting
// for; afterLoad (a hoisted declaration at the foot of this file) defers it.
if (appMounted) {
  followAccountForAnalytics({
    enabled: analyticsEnabled,
    start: startAccountAnalytics,
    stop: stopAccountAnalytics,
  });
  onConsentChange((answer, elsewhere) => { if (elsewhere && answer !== 'yes') keepNothingHere(); });
} else {
  onConsentChange((answer, elsewhere) => (elsewhere ? onAnswerElsewhere(answer) : startAnalyticsForReturningYes()));
  if (hasAnalyticsConsent()) afterLoad(startAnalytics);
}
followOtherTabs();

const rootEl = document.getElementById('root');
const root = ReactDOM.createRoot(rootEl);

// The Pages build writes the marketing routes as real HTML, and what the link pages draw first
// (scripts/build-cloudflare.js prerender, OPENINGS), and marks #root data-prerendered.
const prerendered = !!page && !!rootEl && rootEl.hasAttribute('data-prerendered');

// The hash scroll comes after the page, so its effect finds the page's sections.
const pageThenHash = (Page) => (
  <>
    <Page />
    <HashLanding />
  </>
);

function renderPage(content) {
  const { Loading } = page;
  root.render(
    <React.StrictMode>
      <ErrorBoundary label={page.id} fallback={pageErrorFallback}>
        <React.Suspense fallback={<Loading />}>{content}</React.Suspense>
      </ErrorBoundary>
      {/* The website's ask, on every route but the app's. Renders nothing
          once answered, and declining is remembered. After the page in the
          document, though it is drawn on top of it: first, it put two Tab
          stops ahead of every page's "Skip to the main content" link. Nothing
          is counted before an answer, so nothing is lost by asking second.
          Not on /start or /claim, where it would sit over the form. */}
      {page.id !== 'start-plan' && page.id !== 'claim-venue' && <ConsentBanner onAnswer={onBarAnswer} />}
    </React.StrictMode>
  );
}

if (page && prerendered) {
  // A chunk that will not load falls back to the lazy path, whose error
  // boundary shows the page's own failure state.
  page.load().then((m) => renderPage(pageThenHash(m.default)), () => renderPage(pageThenHash(React.lazy(page.load))));
} else if (page) {
  const { Loading } = page;
  renderPage(<WhenLoaded load={page.load} fallback={<Loading />}>{pageThenHash}</WhenLoaded>);
} else if (path === '/reset-password') {
  // PasswordResetPage is self-contained (no props, navigates by URL) and its own file
  // spells out this branch.
  const PasswordResetPage = React.lazy(() => import('./components/auth/PasswordReset')
    .then((m) => ({ default: m.PasswordResetPage })));
  root.render(
    <React.StrictMode>
      {/* The website's ask, on every route but the app's. Renders nothing
          once answered, and declining is remembered. Never in the iPhone app,
          which opens this page for a link tapped in Mail. */}
      {!isNativeShell && <ConsentBanner onAnswer={onBarAnswer} />}
      <ErrorBoundary label="reset-password" fallback={pageErrorFallback}>
        <React.Suspense fallback={null}><PasswordResetPage /></React.Suspense>
      </ErrorBoundary>
    </React.StrictMode>
  );
} else if (path === '/verify-email') {
  // Where the signup confirmation link lands (backend/services/emailService.js
  // verificationLink).
  const VerifyEmailPage = React.lazy(() => import('./components/auth/VerifyEmailPage'));
  root.render(
    <React.StrictMode>
      {/* The website's ask, on every route but the app's. Renders nothing
          once answered, and declining is remembered. Never in the iPhone app,
          which opens this page for a link tapped in Mail. */}
      {!isNativeShell && <ConsentBanner onAnswer={onBarAnswer} />}
      <ErrorBoundary label="verify-email" fallback={pageErrorFallback}>
        <React.Suspense fallback={null}><VerifyEmailPage /></React.Suspense>
      </ErrorBoundary>
    </React.StrictMode>
  );
} else if (appMounted) {
  // On <html> and here, before the first render, for the theme's reasons: it
  // holds for the boot skeleton and for every overlay drawn outside the app's
  // root. Only this branch adds it, so the website, the paper, the legal pages
  // and the invite page keep ordinary selection. A throw costs nothing worse
  // than selectable labels.
  try { document.documentElement.classList.add('flock-app'); } catch { /* selection stays on */ }
  // Nothing about the theme is worth a white screen: everything below this
  // point still renders if the attribute never gets written.
  try { applyStoredTheme(); } catch { /* index.css defaults to the light tokens */ }

  const loadAppRoot = () => Promise.all([
    import(/* webpackChunkName: "app" */ './App'),
    import('./context/ThemeContext'),
  ]).then(([app, theme]) => {
    const App = app.default;
    const { ThemeProvider } = theme;
    return {
      default: function AppWithTheme() {
        return (
          <ThemeProvider>
            <App />
          </ThemeProvider>
        );
      },
    };
  });

  root.render(
    <React.StrictMode>
      {/* No analytics bar in the app, on the web or in the iOS shell. */}
      <ErrorBoundary label="app-root">
        <React.Suspense fallback={<AppLoading />}>
          <WhenLoaded load={loadAppRoot} fallback={<AppLoading />}>{(AppRoot) => <AppRoot />}</WhenLoaded>
        </React.Suspense>
      </ErrorBoundary>
    </React.StrictMode>
  );
} else {
  // Boundaried like every other route, so "no route matched" can never become
  // "no route matched AND the page that says so threw".
  root.render(
    <React.StrictMode>
      {/* The website's ask, on every route but the app's. Renders nothing
          once answered, and declining is remembered. */}
      <ConsentBanner onAnswer={onBarAnswer} />
      <ErrorBoundary label="not-found" fallback={pageErrorFallback}>
        <NotFound />
      </ErrorBoundary>
    </React.StrictMode>
  );
}


// Three callers now, and one of them is above this line.
function afterLoad(fn) {
  if (typeof window === 'undefined') return;
  if (document.readyState === 'complete') { setTimeout(fn, 0); return; }
  window.addEventListener('load', () => setTimeout(fn, 0), { once: true });
}

// The client is asked for only where one of its two opening events is sent.
if (analyticsEnabled && (appMounted || (page && page.id === 'guest-invite'))) {
  afterLoad(() => {
    import('./services/api').then((api) => {
      // In the app, services/api.js holds this until the signed-in account's
      // setting is known, and drops it when nobody is signed in.
      if (page && page.id === 'guest-invite') api.trackInviteLinkOpened(path !== '/i' && path !== '/w');
      else if (appMounted) api.trackAppOpened(isNativeShell ? 'native' : 'web');
    }).catch(() => { /* see above */ });
  });
}

/* Gated on consent at the call, not merely at the capture. */
let webVitalsAttached = false;
function attachWebVitals() {
  if (webVitalsAttached) return;
  webVitalsAttached = true;
  const runAtAttach = import('./services/api')
    .then((api) => api.analyticsRunToken())
    .catch(() => undefined);
  reportWebVitals((metric) => {
    Promise.all([import('./services/api'), runAtAttach])
      .then(([api, run]) => api.trackWebVital(metric, page ? page.id : (wantsApp ? 'app' : 'other'), run))
      .catch(() => { /* a number is never load-bearing */ });
  });
}

if (analyticsEnabled && !appMounted && hasAnalyticsConsent()) {
  afterLoad(attachWebVitals);
}
