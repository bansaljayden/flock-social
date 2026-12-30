import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import reportWebVitals from './reportWebVitals';
import ErrorBoundary from './components/ErrorBoundary';
// Already in the entry chunk through ErrorBoundary.
import { BirdieStill, BIRDIE, WARM_BIRD } from './components/ui/BirdieBird';
import FloppyBird from './components/ui/FloppyBird';
// App.js paints this again while GET /me answers. Nothing in it reaches for services/api.js.
import { SessionBootSkeleton } from './components/ui/Skeleton';
import AuthOpening, { firstAuthScreen } from './components/auth/AuthOpening';
// The website's analytics bar. In the app the account's own setting decides
// (followAccountForAnalytics below).
import ConsentBanner from './components/ConsentBanner';
import HashLanding from './website/hashLanding';
import WhenLoaded from './lib/whenLoaded';
import { hasAnalyticsConsent, onConsentChange, followOtherTabs, followAccountForAnalytics } from './services/analyticsConsent';
import { detectNativeShell } from './lib/nativeShell';
// Scrubs bearer tokens and live coordinates from every analytics and error payload.
import { scrubUrlTokens } from './lib/scrubUrlTokens';
import { answeredHere, guestLinkAt, startedPlanHere } from './lib/guestLink';
import { holdConsentBar } from './lib/consentBarHold';
import { installPress } from './lib/press';
import { realAddressFor } from './lib/spareAddress';

export { scrubUrlTokens };

// Read by public/start-again.js.
window.flockStarted = true;

const realAddress = realAddressFor(typeof window !== 'undefined' ? window.location : null);
if (realAddress) window.location.replace(realAddress);

// Before the first render, so the first tap anywhere already answers (lib/press.js, index.css
// PRESS).
installPress();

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
            // A console breadcrumb keeps the logged values here.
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

// Depth-capped, because the URL can shape the input.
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

// Users can be 13, so every capture PostHog's dashboard could switch on is pinned off here.
// persistence is what the privacy policy says (website/PrivacyPolicy.js): change both together.
// This is the config for a yes on the website's bar; the signed-in app's, below, stores nothing.
export const POSTHOG_PRIVACY_CONFIG = {
  api_host: process.env.REACT_APP_POSTHOG_HOST || 'https://us.i.posthog.com',
  // SPA pageviews on history changes.
  defaults: '2025-05-24',
  autocapture: false,
  // Off in code, not in a dashboard: a teenager's screen is never replayed.
  disable_session_recording: true,
  capture_heatmaps: false,
  capture_dead_clicks: false,
  // Can embed thrown-error text, which can quote user content. Sentry owns errors.
  capture_exceptions: false,
  capture_performance: false,
  disable_surveys: true,
  // Flock has no feature flags, and the request for them carries the page's address past before_send.
  advanced_disable_flags: true,
  person_profiles: 'identified_only',
  // No analytics cookie, and clearing site data removes it.
  persistence: 'localStorage',
  respect_dnt: true,
  // Masks ad-click ids in captured URLs, and ?token= as a second net under scrubUrlTokens.
  mask_personal_data_properties: true,
  custom_personal_data_properties: ['token'],
  before_send: (event) => {
    if (!event) return event;
    if (event.properties) {
      scrubEventStrings(event.properties);
      // No city or region derived from a minor's IP.
      event.properties.$geoip_disable = true;
    }
    if (event.$set) scrubEventStrings(event.$set);
    if (event.$set_once) scrubEventStrings(event.$set_once);
    return event;
  },
};

// In the app, analytics runs because the account has not switched it off in Settings.
export const POSTHOG_SIGNED_IN_CONFIG = {
  ...POSTHOG_PRIVACY_CONFIG,
  persistence: 'memory',
};

// A dev server never reports. Android serves the app from https://localhost, so only the native
// bridge tells it from one.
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

// Loaded only when something below starts it: a visitor sends nothing before a yes, and a no that
// came while it was loading stands.
function initPostHog(deviceStorage, stillWanted = () => true) {
  return import('posthog-js').then(({ default: posthog }) => {
    if (!stillWanted()) return null;
    // The yes may have been taken back in another tab while the SDK was loading.
    const kept = deviceStorage && hasAnalyticsConsent();
    posthog.init(process.env.REACT_APP_POSTHOG_KEY, kept ? POSTHOG_PRIVACY_CONFIG : POSTHOG_SIGNED_IN_CONFIG);
    return posthog;
  });
}

// In memory.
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
  // Returned so a caller can wait: a call that lands before init is dropped.
  return initPostHog(true, hasAnalyticsConsent).then((posthog) => {
    if (!posthog) return;
    startedHere = true;
    // init does nothing the second time, so a yes after a no undoes switchOff here.
    if (switchedOffHere) {
      switchedOffHere = false;
      posthog.set_config({ persistence: POSTHOG_PRIVACY_CONFIG.persistence, opt_out_capturing_by_default: false });
    }
    // A sign-out turns the SDK off (clearLocalSession in services/api.js).
    if (posthog.has_opted_out_capturing()) posthog.opt_in_capturing({ captureEventName: false });
  }).catch(() => { /* analytics is never load-bearing */ });
}

// A no after a yes stops what the yes started and clears what PostHog kept here. A first no
// downloads nothing.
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

// Given in another tab.
function onAnswerElsewhere(answer) {
  if (answer === 'yes' || startedHere) onBarAnswer(answer, 'yes');
}

// When the account that said yes signs in again on a website page, services/analyticsConsent.js
// gives its answer back and this starts the SDK.
function startAnalyticsForReturningYes() {
  if (!hasAnalyticsConsent()) return;
  const started = startAnalytics();
  if (!started) return;
  started
    .then(() => import('./services/api'))
    .then((api) => api.identifySignedInUser())
    .catch(() => { /* analytics is never load-bearing */ });
}

// start() writes nothing to the device unless this browser said yes on the website's bar. Neither
// start nor stop calls opt_in_capturing or opt_out_capturing, because both write the choice to
// local storage.
let accountPostHog = null;

// Removals only: PostHog's keys for this project.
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
  // Measured only once analytics is on for this account.
  running.then((on) => { if (on) attachWebVitals(); });
  return running;
}

function stopAccountAnalytics() {
  // An earlier website yes can have left the account's identity in PostHog's storage, and the next
  // anonymous yes would send its page view under that account.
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

// The website's yes, taken back in another tab: PostHog may still run for the account, and keeps
// nothing on the device.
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

// The URL is read once and mounts one of three things: a website page, the guest invite page, or
// the app.

// Android serves the app from https://localhost, so the protocol alone never identifies it.
const isNativeShell = detectNativeShell();

const rawPath = typeof window !== 'undefined' ? window.location.pathname : '/';
const rawSearch = typeof window !== 'undefined' ? window.location.search : '';

// Never hand this to a page: tokens and Google place ids are case sensitive.
const path = (() => {
  const lowered = String(rawPath || '/').toLowerCase().replace(/\/{2,}/g, '/');
  const trimmed = lowered.length > 1 ? lowered.replace(/\/+$/, '') : lowered;
  return trimmed || '/';
})();

// Only the app can answer these, on any path.
const APP_INTENT_PARAMS = ['flock', 'invite', 'dm', 'tab', 'admin', 'venue', 'email_verified'];
const appIntentQuery = new URLSearchParams(rawSearch);
const hasAppIntent = APP_INTENT_PARAMS.some((k) => appIntentQuery.has(k));

// Anything that matches neither these nor a page below gets a 404.
const APP_PATHS = [
  /^\/app(\/|$)/,                 // canonical web entry (backend/server.js)
  /^\/signup$/,                   // App.js picks the signup screen off this
  /^\/checkin\/.+/,               // NFC tag tap (App.js matches the id loosely too)
  /^\/(?:f|flock)\/\d+$/,         // deep links, services/pushNavigation.js
  /^\/dm\/\d+$/,
  // The password reset email points here.
  /^\/reset-password$/,
];

const readStore = (key) => {
  // Safari private mode and "block all cookies" make localStorage throw.
  try { return window.localStorage.getItem(key); } catch { return null; }
};

const isNightTime = () => {
  // Production never sets this.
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

// The landing hero is navy, so cream would flash.
function LandingLoading() {
  return (
    <div style={{ position: 'fixed', inset: 0, background: '#0f172a' }}>
      <p className="sr-only" role="status">Loading Flock.</p>
    </div>
  );
}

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

// /tap is navy from the first pixel (TapPage.css).
function TapLoading() {
  return (
    <div style={{ position: 'fixed', inset: 0, background: '#0f172a' }}>
      <p className="sr-only" role="status">Loading Flock.</p>
    </div>
  );
}

// The moderation dashboard paints its own near-black page.
function DarkLoading() {
  return (
    <div style={{ position: 'fixed', inset: 0, background: '#0e0e11' }}>
      <p className="sr-only" role="status">Loading the dashboard.</p>
    </div>
  );
}

// The screen App.js draws next.
function AppLoading() {
  if (readStore('flockToken')) {
    return <SessionBootSkeleton pathname={path} search={rawSearch} savedMode={readStore('flockUserMode')} />;
  }
  const first = firstAuthScreen(rawPath, rawSearch);
  return <AuthOpening screen={isNativeShell && first === 'login' ? 'app' : first} />;
}

// GuestInvite.css is in the chunk that has not arrived yet. Values mirror it.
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
          <span className="gil-line">Friends vote by link, no account needed.</span>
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
        {/* The error's own text stays in the console and Sentry. */}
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
        {/* Scrubbed: a guest invite token must not end up in a screenshot or a support email. */}
        <p className="page-error-detail">Asked for {scrubUrlTokens(rawPath)}</p>
        <FloppyBird />
      </div>
    </main>
  );
}

const PAGES = [
  {
    id: 'privacy',
    test: (p) => p === '/privacy',
    // A build that does not sell on the web points at the published text, because the policy names
    // where each plan is bought (website/LegalOnTheWeb.js). The literal test keeps the page's chunk
    // out of it.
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
    // As /privacy: the Terms price Roost and Flock Pro.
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
    // As /terms: the About page sets out Roost and Flock Pro.
    load: (process.env.REACT_APP_PURCHASES === 'off' || process.env.REACT_APP_PURCHASES === 'iap')
      ? () => import('./website/LegalOnTheWeb').then((m) => ({ default: () => <m.default doc="about" /> }))
      : () => import('./website/AboutPage'),
    Loading: PaperLoading,
  },
  {
    id: 'research',
    test: (p) => p === '/research',
    load: () => import('./website/ResearchPage'),
    Loading: PaperLoading,
  },
  {
    // On a page of its own, with the tags Google Scholar indexes a paper by (website/owlPaper.js).
    id: 'owl-paper',
    test: (p) => p === '/papers/owl',
    load: () => import('./website/OwlPaperPage'),
    Loading: PaperLoading,
  },
  ...((process.env.REACT_APP_PURCHASES === 'off' || process.env.REACT_APP_PURCHASES === 'iap') ? [] : [{
    id: 'how-it-works',
    test: (p) => p === '/how-it-works' && !isNativeShell,
    load: () => import(/* webpackChunkName: "howitworks" */ './website/HowItWorksPage'),
    Loading: PaperLoading,
  }]),
  // Web only: it links to /ai, which describes Roost.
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
  // Web only: the native shell falls through to the app.
  ...((process.env.REACT_APP_PURCHASES === 'off' || process.env.REACT_APP_PURCHASES === 'iap') ? [] : [{
    id: 'pro',
    test: (p) => p === '/pro' && !isNativeShell,
    load: () => import('./website/ProPage'),
    Loading: PaperLoading,
  }]),
  {
    // A chip holds exactly one URL, so the page is what changes, never the tags.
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
    // A plan started on the website, /w/<token>: a path the iPhone app does not claim.
    id: 'guest-invite',
    test: (p) => p.startsWith('/w/') && !isNativeShell,
    load: () => import(/* webpackChunkName: "guestinvite" */ './website/GuestInvite'),
    Loading: GuestInviteLoading,
  },
  {
    id: 'guest-invite',
    test: (p) => p === '/w' && !isNativeShell,
    load: () => import(/* webpackChunkName: "guestinvite" */ './website/GuestInvite'),
    Loading: GuestInviteLoading,
  },
  {
    // /add/FLOCK-XXXXXXXX, from the QR and the share sheet (website/FriendLink.js).
    id: 'friend-link',
    test: (p) => p.startsWith('/add/') && !isNativeShell,
    load: () => import('./website/FriendLink'),
    Loading: PaperLoading,
  },
  {
    // /plan/<place id> (website/PlanLink.js).
    id: 'plan-link',
    test: (p) => p.startsWith('/plan/') && !isNativeShell,
    load: () => import(/* webpackChunkName: "planlink" */ './website/PlanLink'),
    Loading: PaperLoading,
  },
  {
    id: 'plan-link',
    test: (p) => p === '/plan' && !isNativeShell,
    load: () => import(/* webpackChunkName: "planlink" */ './website/PlanLink'),
    Loading: PaperLoading,
  },
  {
    // A plan started with no account (website/StartPlan.js).
    id: 'start-plan',
    test: (p) => p === '/start' && !isNativeShell,
    load: () => import(/* webpackChunkName: "startplan" */ './website/StartPlan'),
    Loading: PaperLoading,
  },
  {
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
    // Places to go with friends near a town (website/ThingsToDo.js).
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
    // New Year's Eve out near a town (website/NewYearsEve.js).
    id: 'new-years-eve',
    test: (p) => p === '/new-years-eve' && !isNativeShell,
    load: () => import(/* webpackChunkName: "newyearseve" */ './website/NewYearsEve'),
    Loading: PaperLoading,
  },
  {
    id: 'new-years-eve-drops',
    test: (p) => p === '/new-years-eve/drops' && !isNativeShell,
    load: () => import(/* webpackChunkName: "newyearsevedrops" */ './website/NewYearsEveDrops'),
    Loading: PaperLoading,
  },
  {
    id: 'new-years-eve-drops',
    test: (p) => p === '/new-years-eve/fireworks' && !isNativeShell,
    load: () => import(/* webpackChunkName: "newyearsevedrops" */ './website/NewYearsEveDrops'),
    Loading: PaperLoading,
  },
  {
    // One drop or show (website/NewYearsEveDrop.js).
    id: 'new-years-eve-drop',
    test: (p) => p.startsWith('/new-years-eve/drops/') && !isNativeShell,
    load: () => import(/* webpackChunkName: "newyearsevedrop" */ './website/NewYearsEveDrop'),
    Loading: PaperLoading,
  },
  {
    id: 'new-years-eve-drop',
    test: (p) => p.startsWith('/new-years-eve/fireworks/') && !isNativeShell,
    load: () => import(/* webpackChunkName: "newyearsevedrop" */ './website/NewYearsEveDrop'),
    Loading: PaperLoading,
  },
  {
    id: 'new-years-eve-kids',
    test: (p) => p === '/new-years-eve/kids' && !isNativeShell,
    load: () => import(/* webpackChunkName: "newyearsevekids" */ './website/NewYearsEveKids'),
    Loading: PaperLoading,
  },
  {
    id: 'new-years-eve',
    test: (p) => p.startsWith('/new-years-eve/') && !isNativeShell,
    load: () => import(/* webpackChunkName: "newyearseve" */ './website/NewYearsEve'),
    Loading: PaperLoading,
  },
  {
    // New Year's Day: hikes, plunges, dinners and runs (website/NewYearsDay.js).
    id: 'new-years-day',
    test: (p) => p === '/new-years-day' && !isNativeShell,
    load: () => import(/* webpackChunkName: "newyearsday" */ './website/NewYearsDay'),
    Loading: PaperLoading,
  },
  {
    id: 'new-years-day',
    test: (p) => p.startsWith('/new-years-day/') && !isNativeShell,
    load: () => import(/* webpackChunkName: "newyearsday" */ './website/NewYearsDay'),
    Loading: PaperLoading,
  },
  {
    // Winter's festivals, shows, restaurant weeks and plunges (website/Winter.js).
    id: 'winter',
    test: (p) => p === '/winter' && !isNativeShell,
    load: () => import(/* webpackChunkName: "winter" */ './website/Winter'),
    Loading: PaperLoading,
  },
  {
    // One festival, plunge, show or restaurant week (website/WinterEvent.js).
    id: 'winter-event',
    test: (p) => p.startsWith('/winter/ice-festivals/') && !isNativeShell,
    load: () => import(/* webpackChunkName: "winterevent" */ './website/WinterEvent'),
    Loading: PaperLoading,
  },
  {
    id: 'winter-event',
    test: (p) => p.startsWith('/winter/polar-plunges/') && !isNativeShell,
    load: () => import(/* webpackChunkName: "winterevent" */ './website/WinterEvent'),
    Loading: PaperLoading,
  },
  {
    id: 'winter-event',
    test: (p) => p.startsWith('/winter/shows-and-fairs/') && !isNativeShell,
    load: () => import(/* webpackChunkName: "winterevent" */ './website/WinterEvent'),
    Loading: PaperLoading,
  },
  {
    id: 'winter-event',
    test: (p) => p.startsWith('/winter/card-and-record-shows/') && !isNativeShell,
    load: () => import(/* webpackChunkName: "winterevent" */ './website/WinterEvent'),
    Loading: PaperLoading,
  },
  {
    id: 'winter-event',
    test: (p) => p.startsWith('/winter/model-train-shows/') && !isNativeShell,
    load: () => import(/* webpackChunkName: "winterevent" */ './website/WinterEvent'),
    Loading: PaperLoading,
  },
  {
    id: 'winter-event',
    test: (p) => p.startsWith('/winter/reptile-shows/') && !isNativeShell,
    load: () => import(/* webpackChunkName: "winterevent" */ './website/WinterEvent'),
    Loading: PaperLoading,
  },
  {
    id: 'winter-event',
    test: (p) => p.startsWith('/winter/restaurant-weeks/') && !isNativeShell,
    load: () => import(/* webpackChunkName: "winterevent" */ './website/WinterEvent'),
    Loading: PaperLoading,
  },
  {
    id: 'winter-event',
    test: (p) => p.startsWith('/winter/groundhog-day/') && !isNativeShell,
    load: () => import(/* webpackChunkName: "winterevent" */ './website/WinterEvent'),
    Loading: PaperLoading,
  },
  {
    id: 'winter-event',
    test: (p) => p.startsWith('/winter/lunar-new-year/') && !isNativeShell,
    load: () => import(/* webpackChunkName: "winterevent" */ './website/WinterEvent'),
    Loading: PaperLoading,
  },
  {
    id: 'winter-event',
    test: (p) => p.startsWith('/winter/st-patricks-parades/') && !isNativeShell,
    load: () => import(/* webpackChunkName: "winterevent" */ './website/WinterEvent'),
    Loading: PaperLoading,
  },
  {
    id: 'winter',
    test: (p) => p.startsWith('/winter/') && !isNativeShell,
    load: () => import(/* webpackChunkName: "winter" */ './website/Winter'),
    Loading: PaperLoading,
  },
  {
    // /claim#<token> (components/auth/ClaimVenuePage.js).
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

// It sells Flock Pro with its prices, so a build made for the iPhone app does not carry it
// (lib/purchasesBuild.js).
const LANDING_PAGE = (process.env.REACT_APP_PURCHASES === 'off' || process.env.REACT_APP_PURCHASES === 'iap') ? null : {
  id: 'landing',
  load: () => import(/* webpackChunkName: "landing" */ './website/LandingPage'),
  Loading: LandingLoading,
};

const isMarketingRoot = !!LANDING_PAGE && !isNativeShell && !hasAppIntent
  && (path === '/' || path === '/landing' || path === '/index.html');

const page = isMarketingRoot ? LANDING_PAGE : PAGES.find((r) => r.test(path));

// Held back over the link a plan's host came to send, the answer a guest came to give and the hour,
// place and button at the top of a drop's page. The page keeps it in step from there.
if (page && page.id === 'guest-invite') {
  const { token } = guestLinkAt(rawPath);
  if (token && (startedPlanHere(token) || !answeredHere(token))) holdConsentBar(true);
}
if (page && page.id === 'new-years-eve-drop') holdConsentBar(true);

// The native shell never shows a 404 or a marketing page, whatever path the WebView is on.
const wantsApp = !page && (
  isNativeShell
  || hasAppIntent
  || path === '/'
  || APP_PATHS.some((re) => re.test(path))
);

// Starts the tab over as whoever is signed in now.
window.addEventListener('flock-account-switched', () => { window.location.reload(); });

// No page claimed the path, and it is neither of the two standalone auth pages.
const appMounted = wantsApp && !page && path !== '/reset-password' && path !== '/verify-email';

// The website's bar. A visitor who already said yes starts PostHog once the page has loaded, not
// ahead of its chunk.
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

// The Pages build writes some routes as real HTML (scripts/build-cloudflare.js).
const prerendered = !!page && !!rootEl && rootEl.hasAttribute('data-prerendered');

// After the page, so its effect finds the page's sections.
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
      {/* After the page in the document, or it puts two Tab stops ahead of "Skip to the main
          content". Not on /start or /claim, where it would sit over the form. */}
      {page.id !== 'start-plan' && page.id !== 'claim-venue' && <ConsentBanner onAnswer={onBarAnswer} />}
    </React.StrictMode>
  );
}

if (page && prerendered) {
  // A chunk that will not load falls back to the lazy path and its error boundary.
  page.load().then((m) => renderPage(pageThenHash(m.default)), () => renderPage(pageThenHash(React.lazy(page.load))));
} else if (page) {
  const { Loading } = page;
  renderPage(<WhenLoaded load={page.load} fallback={<Loading />}>{pageThenHash}</WhenLoaded>);
} else if (path === '/reset-password') {
  const PasswordResetPage = React.lazy(() => import('./components/auth/PasswordReset')
    .then((m) => ({ default: m.PasswordResetPage })));
  root.render(
    <React.StrictMode>
      <ErrorBoundary label="reset-password" fallback={pageErrorFallback}>
        <React.Suspense fallback={null}><PasswordResetPage /></React.Suspense>
      </ErrorBoundary>
    </React.StrictMode>
  );
} else if (path === '/verify-email') {
  // Where the signup confirmation link lands.
  const VerifyEmailPage = React.lazy(() => import('./components/auth/VerifyEmailPage'));
  root.render(
    <React.StrictMode>
      <ErrorBoundary label="verify-email" fallback={pageErrorFallback}>
        <React.Suspense fallback={null}><VerifyEmailPage /></React.Suspense>
      </ErrorBoundary>
    </React.StrictMode>
  );
} else if (appMounted) {
  // On <html>, so it holds for overlays drawn outside the app's root too. Only the app turns
  // selection off.
  try { document.documentElement.classList.add('flock-app'); } catch { /* selection stays on */ }
  // Nothing about the theme is worth a white screen.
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
      <ErrorBoundary label="app-root">
        <React.Suspense fallback={<AppLoading />}>
          <WhenLoaded load={loadAppRoot} fallback={<AppLoading />}>{(AppRoot) => <AppRoot />}</WhenLoaded>
        </React.Suspense>
      </ErrorBoundary>
    </React.StrictMode>
  );
} else {
  // Boundaried, so the page that says "no route matched" can fail safely.
  root.render(
    <React.StrictMode>
      <ConsentBanner onAnswer={onBarAnswer} />
      <ErrorBoundary label="not-found" fallback={pageErrorFallback}>
        <NotFound />
      </ErrorBoundary>
    </React.StrictMode>
  );
}

function afterLoad(fn) {
  if (typeof window === 'undefined') return;
  if (document.readyState === 'complete') { setTimeout(fn, 0); return; }
  window.addEventListener('load', () => setTimeout(fn, 0), { once: true });
}

// The client is asked for only where one of its two opening events is sent.
if (analyticsEnabled && (appMounted || (page && page.id === 'guest-invite'))) {
  afterLoad(() => {
    import('./services/api').then((api) => {
      // In the app, services/api.js holds this until the account's setting is known.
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
