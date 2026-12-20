import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { BASE_URL } from '../services/api';

import Icons from '../components/ui/Icons';
import { GoogleMapsMark, PhotoCredit } from '../components/ui/GoogleCredit';
import { demoNoteLead } from '../lib/crowd';
import { buildFlockStyle } from '../components/map/flockStyle';
import { keylessBasemapStyle } from '../components/map/keylessBasemap';
import { VENUE_PHOTO_PLACEHOLDER } from '../lib/venuePhoto';

export const photoHrefFor = (path) => Array.from(`${BASE_URL}${path}`, (c) => (
  (c.charCodeAt(0) < 33 || '"\'\\<>'.includes(c)) ? encodeURIComponent(c) : c
)).join('');

// The API's own address, then this site's /relay when a network will not let the browser
// reach it.
const DEMO_BASES = process.env.NODE_ENV === 'production'
  ? [`${BASE_URL}/api/public`, '/relay/public']
  : [`${BASE_URL}/api/public`];

// Live crowd demo for the marketing site.

// The demo draws the product's own map: "Flock Paper", the light Flock style,
// built as an object (components/map/flockStyle), so the landing page and the
// app show the same ground, the same POIs and the same labels. The site paper
// is the same #f1ede0 as the map's land, which is why only the light theme is
// used here. Tiles, glyphs and the icon sprite still load straight from
// https://api.maptiler.com, as the terms require.
const MAPTILER_KEY = process.env.REACT_APP_MAPTILER_KEY;
const MAP_STYLE = buildFlockStyle({ dark: false, key: MAPTILER_KEY }) || keylessBasemapStyle(false);

// Philadelphia by default: dense venues, works before anyone shares location.
const DEFAULT_CENTER = { lat: 39.9526, lng: -75.1652 };
const REFRESH_MS = 60_000; // live loop: re-score the open card every minute
const REQUEST_TIMEOUT_MS = 15_000; // a request that hangs must not skeleton forever
const MAP_BOOT_TIMEOUT_MS = 15_000; // no style by then and the basemap is not coming

// The colour has to break where the WORD breaks.
const CROWD_GREEN = '#2F8F5B';
const CROWD_AMBER = '#B97A12';
const CROWD_RED = '#CF4A33';
// Shut. Slate rather than a crowd colour, because a closed venue is not quiet,
// it is unavailable.
const CROWD_CLOSED = '#64748B';
// The same slate one step lighter, for the pin badge only, where it is the ground under
// 11px black type ("Closed", "Sign up").
const CROWD_CLOSED_BADGE = '#6B7B90';

// The same four bands again, dark enough to be READ.
const CROWD_GREEN_TEXT = '#15803D';
const CROWD_AMBER_TEXT = '#B45309';
const CROWD_RED_TEXT = '#B91C1C';
const CROWD_CLOSED_TEXT = '#475569';

// Scores arrive from the model as integers, but a malformed or missing one must
// not become `NaN%` on the dial or a `height: NaN%` bar.
const pct = (n) => {
  const v = Math.round(Number(n));
  return Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : 0;
};

// Back into [-180, 180]. The map counts longitude forever; the API does not.
const wrapLng = (lng) => (((lng + 180) % 360) + 360) % 360 - 180;

// Google's displayName is optional, so the backend can legitimately send an empty name.
const venueName = (v) => (v && typeof v.name === 'string' && v.name.trim()) || 'This spot';

const crowdColor = (score) => (score > 84 ? CROWD_RED : score > 39 ? CROWD_AMBER : CROWD_GREEN);
const crowdTextColor = (score) =>
  (score > 84 ? CROWD_RED_TEXT : score > 39 ? CROWD_AMBER_TEXT : CROWD_GREEN_TEXT);
const isShut = (v) => v && v.is_open === false;

// The visitor's clock: predictions are for THEIR hour, not the server's UTC.
const clockParams = () => {
  const d = new Date();
  return { localHour: String(d.getHours()), localDay: String(d.getDay()) };
};

const reducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// The engine still downloads at mount; only the construction waits for the scroll to
// pause.
function whenScrollSettles(quietMs = 150, maxMs = 1500) {
  return new Promise((resolve) => {
    if (typeof window === 'undefined') { resolve(); return; }
    let quiet = null;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(quiet);
      clearTimeout(cap);
      window.removeEventListener('scroll', onScroll, { capture: true });
      if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(() => resolve(), { timeout: 300 });
      } else {
        resolve();
      }
    };
    const onScroll = () => {
      clearTimeout(quiet);
      quiet = setTimeout(finish, quietMs);
    };
    const cap = setTimeout(finish, maxMs);
    window.addEventListener('scroll', onScroll, { passive: true, capture: true });
    quiet = setTimeout(finish, quietMs);
  });
}

// Each state now says what happened, in words, and says whether trying again is worth it.
const OFFLINE_MSG = 'You are offline. The demo needs a connection to score anything.';

function demoError(message, { retry = true } = {}) {
  const err = new Error(message);
  err.human = message;
  err.retry = retry;
  return err;
}

function httpError(status, data) {
  const fromServer = typeof data?.error === 'string' && data.error.trim() ? data.error.trim() : null;
  if (status === 429 || status === 503) {
    return demoError(fromServer || 'The demo cannot answer right now. The full thing is in the app.', { retry: false });
  }
  if (status === 404) return demoError("That spot is not in Google's index anymore. Pick another one.", { retry: false });
  if (status === 400) return demoError('That search did not come through. Try a different one.', { retry: false });
  return demoError('The demo hit a snag on our side. Try again in a minute.');
}

// One more try: when our own clock runs out, and when the API's address cannot be reached
// from here at all.
export async function fetchDemo(path, signal, [direct, relay = direct] = DEMO_BASES) {
  try {
    return await fetchOnce(direct + path, signal);
  } catch (e) {
    const again = e && (e.timedOut || (e.unreachable && relay !== direct));
    if (!again || signal?.aborted) throw e;
    return fetchOnce(relay + path, signal);
  }
}

async function fetchOnce(url, signal) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw demoError(OFFLINE_MSG);
  }
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', onAbort);
  }
  // The clock covers the body read too.
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    let res;
    try {
      res = await fetch(url, { signal: ctrl.signal });
    } catch (e) {
      if (signal?.aborted) throw e; // the component moved on; nothing to show
      if (typeof navigator !== 'undefined' && navigator.onLine === false) throw demoError(OFFLINE_MSG);
      if (e && e.name === 'AbortError') {
        const timeout = demoError('That took longer than it should have. Try again.');
        timeout.timedOut = true;
        throw timeout;
      }
      const unreachable = demoError('Could not reach the demo. School and work networks often block it, so try a phone off the wifi. Otherwise check your connection and try again.');
      unreachable.unreachable = true;
      throw unreachable;
    }
    // A rate limiter, a proxy or a cold container can answer with HTML. Reading
    // the body must never be the thing that decides what the visitor is told.
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw httpError(res.status, data);
    return data;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

// backend/routes/publicCrowd.js gateDemoCard() marks that with `forecast_locked` and
// empties best_time, peak_hours and hourly.
const forecastIsLocked = (card) => !!card
  && card.forecast_locked === true
  && !(Array.isArray(card.hourly) && card.hourly.length > 0)
  && !(typeof card.best_time === 'string' && card.best_time.trim());

// Said to a screen reader when a card lands (cardSentence).
const LOCKED_FORECAST_COPY = 'The hour by hour forecast, the best time to go and when it peaks are in the app.';

// The venue limit is lifted, and Birdie gets Pro's daily cap rather than none, so the
// sentence says "no venue limit" and never "no limits".
const crowdCovered = (v) => !!v && v.crowd_locked === true;
const COVERED_COPY = 'Make a free account to see crowd levels. A new account with a confirmed email has no venue limit for its first week.';
// Sorting key for the pins: a covered venue has no number to rank on, so it
// goes after every venue that has one instead of sorting as a quiet 0.
const pinRank = (v) => (crowdCovered(v) ? -1 : pct(v.score));

// What the live region says when a card lands. Kept next to the card shape it
// reads so the spoken sentence and the printed one cannot drift.
function cardSentence(card) {
  if (!card) return '';
  if (crowdCovered(card)) {
    return card.is_open === false
      ? `${venueName(card)} is closed right now. ${COVERED_COPY}`
      : `${venueName(card)}. ${COVERED_COPY}`;
  }
  const s = pct(card.score);
  // A visitor using a screen reader hears the score and would otherwise never learn that
  // the rest of the card is a boundary and not an omission.
  const tail = forecastIsLocked(card) ? ` ${LOCKED_FORECAST_COPY}` : '';
  if (card.is_open === false) return `${venueName(card)} is closed right now.${tail}`;
  // "Good Dog Bar, 35 percent busy, Not Busy" is what reading the two fields in
  // order gets you. Said as a sentence it is "Good Dog Bar is not busy, 35 percent".
  return `${venueName(card)} is ${(card.label || crowdWord(s)).toLowerCase()}, ${s} percent.${tail}`;
}

// The app's AnimatedDial (App.js), verbatim technique at 104px: canvas ring
// with pre-rendered track, cubic ease fill, counting number, glow on a sibling.
function DemoDial({ score, color, textColor, label }) {
  const textRef = useRef(null);
  const canvasRef = useRef(null);
  // The value the ring last drew.
  const shownRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssSize = 104;
    const size = Math.round(cssSize * dpr);
    const center = size / 2;
    const radius = Math.round(45 * dpr);
    const lineWidth = Math.round(10 * dpr);
    canvas.width = size;
    canvas.height = size;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const trackColor = 'rgba(22, 40, 61, 0.12)';

    const trackCanvas = document.createElement('canvas');
    trackCanvas.width = size;
    trackCanvas.height = size;
    const tctx = trackCanvas.getContext('2d');
    if (tctx) {
      tctx.beginPath();
      tctx.arc(center, center, radius, 0, Math.PI * 2);
      tctx.strokeStyle = trackColor;
      tctx.lineWidth = lineWidth;
      tctx.stroke();
    }

    const draw = (val) => {
      ctx.clearRect(0, 0, size, size);
      ctx.drawImage(trackCanvas, 0, 0);
      if (val > 0) {
        ctx.beginPath();
        ctx.arc(center, center, radius, -Math.PI / 2, -Math.PI / 2 + (val / 100) * Math.PI * 2);
        ctx.strokeStyle = color;
        ctx.lineWidth = lineWidth;
        ctx.lineCap = 'round';
        ctx.stroke();
      }
    };

    if (reducedMotion()) {
      draw(score);
      if (textRef.current) textRef.current.textContent = `${score}%`;
      shownRef.current = score;
      return;
    }

    let raf;
    const from = shownRef.current == null ? 0 : shownRef.current;
    // The first reading fills from empty; every later one is a shorter move.
    const duration = shownRef.current == null ? 700 : 450;
    const start = performance.now();
    const ease = (t) => 1 - Math.pow(1 - t, 4);
    const tick = (now) => {
      const t = Math.min((now - start) / duration, 1);
      const val = from + (score - from) * ease(t);
      // Kept current every frame, so a pick made mid-sweep starts from where
      // the ring actually is rather than jumping.
      shownRef.current = val;
      draw(val);
      if (textRef.current) textRef.current.textContent = `${Math.round(val)}%`;
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    draw(from);
    if (textRef.current) textRef.current.textContent = `${Math.round(from)}%`;
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [score, color]);

  // A number counting up from zero inside a canvas ring is a picture, not a reading.
  return (
    <div className="lpd-dial" role="img" aria-label={label}>
      <div aria-hidden className="lpd-dial-glow" style={{ boxShadow: `0 4px 12px rgba(0,0,0,0.18), 0 0 8px ${color}30` }} />
      <canvas aria-hidden ref={canvasRef} style={{ width: '104px', height: '104px', position: 'absolute', top: 0, left: 0 }} />
      <div className="lpd-dial-core" aria-hidden>
        <span ref={textRef} className="lpd-dial-num" style={{ color: textColor }}>0%</span>
      </div>
    </div>
  );
}

// App-style circular photo pin (App.js buildPhotoPin): photo clipped in a
// circle, ring colored by crowd level, % badge underneath.
function buildDemoPin(venue, onClick) {
  const score = pct(venue.score);
  const covered = crowdCovered(venue);
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'lpd-pin';
  el.setAttribute('aria-label', isShut(venue)
    ? `${venueName(venue)}, closed right now`
    : (covered
      ? `${venueName(venue)}, crowd level shown with a free account`
      : `${venueName(venue)}, ${score} percent busy`));
  el.setAttribute('aria-pressed', 'false');
  el.addEventListener('click', onClick);

  // A shut venue has no crowd. Painting it green at 12% reads as "quiet, go
  // now" for a place with the lights off.
  const shut = isShut(venue);
  // A covered venue gets the neutral ring: green would say "quiet" about a
  // venue whose level this visitor has not been shown.
  const ring = (shut || covered) ? CROWD_CLOSED : crowdColor(score);
  const photo = document.createElement('div');
  photo.className = 'lpd-pin-photo';
  el.appendChild(photo);

  const initial = () => {
    photo.style.backgroundImage = '';
    photo.classList.add('lpd-pin-noimg');
    photo.textContent = venueName(venue)[0];
  };
  if (venue.photo_url) {
    // ESCAPED ONCE, USED TWICE. `venue.photo_url` is a server string, and it
    // used to be interpolated raw into a CSS `url("...")` value. A `"` in it
    // closes the CSS string, and everything after it is parsed as more of the
    // declaration. `background-image` is a single property assignment so a `;`
    // cannot open a second declaration and this was never script execution,
    // but it is server data reaching a CSS parser unescaped, which is not a
    // property to keep. photoHrefFor (top of file) encodes the quote, the
    // backslash and the control characters, so the value cannot leave the
    // quotes, and leaves the server's own percent-encoding alone, which the
    // encodeURI that stood here did not.
    const photoHref = photoHrefFor(venue.photo_url);
    const img = new Image();
    img.onload = () => {
      // The initial has to come back off. Setting only the background left the
      // letter sitting on top of the photo it was standing in for.
      photo.classList.remove('lpd-pin-noimg');
      photo.textContent = '';
      photo.style.backgroundImage = `url("${photoHref}")`;
    };
    img.onerror = initial;
    img.src = photoHref;
    initial(); // shown until (and unless) the photo lands
  } else {
    initial();
  }

  const badge = document.createElement('span');
  badge.className = 'lpd-pin-badge';
  badge.style.backgroundColor = (shut || covered) ? CROWD_CLOSED_BADGE : ring;
  badge.textContent = shut ? 'Closed' : (covered ? 'Sign up' : `${score}%`);
  el.appendChild(badge);

  return { el, photo, ring };
}

// The pin under the open card gets an ink collar so the card and the map are visibly
// about the same venue.
function paintPin(entry, selected) {
  entry.photo.style.boxShadow = selected
    ? `0 0 0 3px ${entry.ring}, 0 0 0 6px var(--ink), 0 6px 18px rgba(0,0,0,0.4)`
    : `0 0 0 3px ${entry.ring}, 0 4px 14px rgba(0,0,0,0.35)`;
  entry.el.setAttribute('aria-pressed', selected ? 'true' : 'false');
}

function agoLabel(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  return `${Math.floor(m / 60)}h ago`;
}

export default function LiveDemo() {
  const stageRef = useRef(null);
  const mapDivRef = useRef(null);
  const mapRef = useRef(null);
  const mlRef = useRef(null); // the maplibre module, once the chunk lands
  const markersRef = useRef([]);
  const selectedIdRef = useRef(null);
  const inViewRef = useRef(false);
  const abortRef = useRef(null);
  const retryRef = useRef(null); // what the "Try again" button re-runs
  const aliveRef = useRef(true);
  const bootTimerRef = useRef(null);
  const fittedRef = useRef(''); // which set of pins the map was last framed for
  const [queryText, setQueryText] = useState('');
  const [venues, setVenues] = useState([]);
  const [resultQuery, setResultQuery] = useState(''); // what the venues on screen answer
  // The venue this search opened on. Set only by a search, never by tapping a
  // pin, so choosing a different pin does not reshuffle the pins.
  const [featuredId, setFeaturedId] = useState(null);
  const [selected, setSelected] = useState(null); // full card payload
  const [phase, setPhase] = useState('loading'); // loading | ready | card-loading | error
  const [errorMsg, setErrorMsg] = useState('');
  const [canRetry, setCanRetry] = useState(true);
  const [notice, setNotice] = useState(''); // location troubles, told next to the button that caused them
  const [announce, setAnnounce] = useState('Scoring venues.');
  const [locating, setLocating] = useState(false);
  const [mapState, setMapState] = useState('idle'); // idle | booting | ready | failed
  const [ageTick, setAgeTick] = useState(0); // re-render the "updated X ago" line
  const centerRef = useRef(DEFAULT_CENTER);
  const lastSearchRef = useRef(null); // what the pins on screen were scored for

  const applyCard = useCallback((card) => {
    selectedIdRef.current = card.place_id;
    setSelected({ ...card, fetched_at: Date.now() });
  }, []);

  // One in-flight user-visible request at a time.
  const beginRequest = useCallback(() => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    return ctrl.signal;
  }, []);

  const showError = useCallback((e) => {
    const msg = e?.human || 'The demo hit a snag. Try again in a minute.';
    setPhase('error');
    setErrorMsg(msg);
    setAnnounce(msg);
    setCanRetry(e?.retry !== false);
  }, []);

  const loadCard = useCallback(async (placeId, { quiet } = {}) => {
    const path = `/demo/venue/${encodeURIComponent(placeId)}?${new URLSearchParams(clockParams())}`;
    if (quiet) {
      // The minute loop. It borrows no state and reports no failures: the next
      // tick tries again and the card keeps saying how old it really is.
      try {
        const data = await fetchDemo(path);
        if (selectedIdRef.current === placeId) applyCard(data);
      } catch { /* the freshness line already tells the truth */ }
      return;
    }
    const signal = beginRequest();
    retryRef.current = { kind: 'card', placeId };
    setPhase('card-loading');
    setAnnounce('Scoring venues.');
    try {
      const data = await fetchDemo(path, signal);
      applyCard(data);
      setAnnounce(cardSentence(data));
      setPhase('ready');
    } catch (e) {
      if (signal.aborted) return;
      showError(e);
    }
  }, [applyCard, beginRequest, showError]);

  // 2 decimals is about 1km: neighborhood is all a venue search needs.
  const venuesPath = useCallback((center, q) => {
    const params = new URLSearchParams({ lat: center.lat.toFixed(2), lng: center.lng.toFixed(2), ...clockParams() });
    if (q) params.set('q', q);
    return `/demo/venues?${params}`;
  }, []);

  const loadVenues = useCallback(async (center, q) => {
    const signal = beginRequest();
    retryRef.current = { kind: 'venues', center, q };
    setPhase('loading');
    setErrorMsg('');
    setAnnounce('Scoring venues.');
    lastSearchRef.current = { center, q, hour: new Date().getHours() };
    try {
      const data = await fetchDemo(venuesPath(center, q), signal);
      if (signal.aborted) return;
      const list = Array.isArray(data.venues) ? data.venues : [];
      setVenues(list);
      setResultQuery(q || '');
      if (data.card) {
        applyCard(data.card); // one round trip: card ships with the venues
        setFeaturedId(data.card.place_id);
        setAnnounce(cardSentence(data.card));
        setPhase('ready');
      } else if (list.length > 0) {
        const busiest = [...list].sort((a, b) => pinRank(b) - pinRank(a))[0];
        setFeaturedId(busiest.place_id);
        loadCard(busiest.place_id);
      } else {
        selectedIdRef.current = null;
        setSelected(null);
        setFeaturedId(null);
        setAnnounce(emptySentence(q));
        setPhase('ready');
      }
    } catch (e) {
      if (signal.aborted) return;
      showError(e);
    }
  }, [applyCard, beginRequest, loadCard, showError, venuesPath]);

  // Pins are re-scored quietly when the hour rolls; nothing else about the view changes.
  const refreshPins = useCallback(async () => {
    const last = lastSearchRef.current;
    if (!last) return;
    try {
      const data = await fetchDemo(venuesPath(last.center, last.q));
      if (Array.isArray(data.venues)) {
        setVenues(data.venues);
        // Google can hand back a different set an hour later.
        if (selectedIdRef.current) setFeaturedId(selectedIdRef.current);
        lastSearchRef.current = { ...last, hour: new Date().getHours() };
      }
    } catch { /* the next tick tries again */ }
  }, [venuesPath]);

  const initMap = useCallback(async () => {
    if (mapRef.current) return;
    // No style this build may draw: the list at once, with no engine chunk
    // and no tile requested.
    if (!MAP_STYLE) {
      setMapState('failed');
      return;
    }
    setMapState('booting');
    let ml;
    // Engine and stylesheet requested together, awaited before the map is constructed so
    // the controls are never painted bare.
    const styleSheetReady = import('maplibre-gl/dist/maplibre-gl.css').catch(() => {});
    try {
      const mod = await import('maplibre-gl');
      ml = mod.default || mod;
    } catch {
      setMapState('failed');
      return;
    }
    await styleSheetReady;
    await whenScrollSettles();
    // The chunk can land after the visitor has navigated away. Building a WebGL
    // map into a detached container leaks the context for the life of the tab.
    if (!aliveRef.current) return;
    const container = mapDivRef.current;
    if (!container || mapRef.current) return;
    let map;
    try {
      // No WebGL (old hardware, a hardened browser, a headless crawler) throws
      // here. Uncaught, that took the whole landing page down with it.
      map = new ml.Map({
        container,
        style: MAP_STYLE,
        center: [DEFAULT_CENTER.lng, DEFAULT_CENTER.lat],
        zoom: 13.2,
        attributionControl: { compact: true },
        cooperativeGestures: true,
      });
    } catch {
      setMapState('failed');
      return;
    }
    mlRef.current = ml;
    mapRef.current = map;

    let styleUp = false;
    const markReady = () => {
      if (styleUp) return;
      styleUp = true;
      clearTimeout(bootTimerRef.current);
      setMapState('ready');
    };
    // Torn down on the next tick rather than inside maplibre's own event dispatch.
    const giveUp = () => {
      if (styleUp) return;
      clearTimeout(bootTimerRef.current);
      setMapState('failed');
      setTimeout(() => {
        if (mapRef.current === map) { map.remove(); mapRef.current = null; }
      }, 0);
    };
    // `style.load` is the honest signal: the sheet parsed and the map can draw.
    map.on('style.load', markReady);
    map.on('load', markReady);
    // maplibre reports a missing tile and a dead style sheet through the same event.
    map.on('error', giveUp);
    bootTimerRef.current = setTimeout(giveUp, MAP_BOOT_TIMEOUT_MS);

    try {
      map.addControl(new ml.NavigationControl({ showCompass: false }), 'top-right');
    } catch { /* the map still pans and pinches without the buttons */ }
  }, []);

  // LandingPage only mounts this component when the section is within 800px of
  // the viewport (WhenNear), so mounting IS the "we're close" signal: starting
  // here rather than behind a second, tighter observer is what lets the demo be
  // scored and drawn before it reaches the screen. Location is only ever
  // requested by the explicit "Use my location" button, because scrolling a
  // section into view is not consent to hand a marketing page your coordinates.
  useEffect(() => {
    aliveRef.current = true;
    initMap();
    loadVenues(DEFAULT_CENTER, '');
    return () => {
      aliveRef.current = false;
      clearTimeout(bootTimerRef.current);
      abortRef.current?.abort();
      markersRef.current.forEach(m => m.marker.remove());
      markersRef.current = [];
      mapRef.current?.remove();
      mapRef.current = null;
      fittedRef.current = '';
    };
  }, [initMap, loadVenues]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof IntersectionObserver === 'undefined') {
      inViewRef.current = true;
      return undefined;
    }
    const obs = new IntersectionObserver((entries) => {
      inViewRef.current = entries.some(e => e.isIntersecting);
    }, { threshold: 0, rootMargin: '250px 0px' });
    obs.observe(stage);
    return () => obs.disconnect();
  }, []);

  // Busiest first, and never two pins crowding each other: any venue within ~500m of an
  // already-placed (busier) pin is skipped.
  const ranked = useMemo(() => {
    const sorted = [...venues].sort((a, b) => pinRank(b) - pinRank(a));
    const feature = featuredId ? sorted.find(v => v.place_id === featuredId) : null;
    return feature ? [feature, ...sorted.filter(v => v !== feature)] : sorted;
  }, [venues, featuredId]);

  const shownVenues = useMemo(() => {
    const MIN_GAP = 0.006; // degrees, about 500m
    const shown = [];
    for (const v of ranked.filter(v => Number.isFinite(v.lat) && Number.isFinite(v.lng))) {
      if (shown.length >= 5) break;
      const crowded = shown.some(s => Math.abs(s.lat - v.lat) < MIN_GAP && Math.abs(s.lng - v.lng) < MIN_GAP);
      if (!crowded) shown.push(v);
    }
    return shown;
  }, [ranked]);

  // What the section lists when there is no map.
  const listVenues = useMemo(() => ranked.slice(0, 5), [ranked]);

  // Pins
  useEffect(() => {
    const map = mapRef.current;
    const ml = mlRef.current;
    if (!map || !ml || mapState !== 'ready') return;
    markersRef.current.forEach(m => m.marker.remove());
    markersRef.current = [];
    if (shownVenues.length === 0) return;

    const bounds = new ml.LngLatBounds();
    shownVenues.forEach(v => {
      const built = buildDemoPin(v, () => loadCard(v.place_id));
      const marker = new ml.Marker({ element: built.el }).setLngLat([v.lng, v.lat]).addTo(map);
      const entry = { ...built, id: v.place_id, marker };
      paintPin(entry, v.place_id === selectedIdRef.current);
      markersRef.current.push(entry);
      bounds.extend([v.lng, v.lat]);
    });
    // Tight zoom so downtown venues don't stack on each other.
    const signature = shownVenues.map(v => v.place_id).sort().join('|');
    if (signature !== fittedRef.current) {
      fittedRef.current = signature;
      map.fitBounds(bounds, { padding: 90, maxZoom: 16, duration: reducedMotion() ? 0 : 600 });
    }
  }, [shownVenues, loadCard, mapState]);

  // Which pin the open card belongs to. Markers get their first collar as they
  // are built, so this only has to handle the visitor changing their mind.
  useEffect(() => {
    markersRef.current.forEach(entry => paintPin(entry, entry.id === selected?.place_id));
  }, [selected]);

  // Live loop: quietly re-score the open card every minute, and tick the freshness label
  // every 5s.
  useEffect(() => {
    const refresh = setInterval(() => {
      if (document.visibilityState !== 'visible' || !inViewRef.current) return;
      if (selectedIdRef.current) loadCard(selectedIdRef.current, { quiet: true });
      const last = lastSearchRef.current;
      if (last && last.hour !== new Date().getHours()) refreshPins();
    }, REFRESH_MS);
    /* This tick only exists to re-render the relative "updated 13s ago" line, which is
       drawn solely when a venue is selected. */
    const age = setInterval(() => {
      if (document.visibilityState !== 'visible' || !inViewRef.current) return;
      if (!selectedIdRef.current) return;
      setAgeTick(t => t + 1);
    }, 5000);
    return () => { clearInterval(refresh); clearInterval(age); };
  }, [loadCard, refreshPins]);

  const searchCenter = useCallback(() => {
    const map = mapRef.current;
    if (map && mapState === 'ready') {
      try {
        const c = map.getCenter();
        if (Number.isFinite(c.lat) && Number.isFinite(c.lng)) {
          return { lat: Math.max(-90, Math.min(90, c.lat)), lng: wrapLng(c.lng) };
        }
      } catch { /* fall through to the last known center */ }
    }
    return centerRef.current;
  }, [mapState]);

  const onSearch = (e) => {
    e.preventDefault();
    setNotice('');
    loadVenues(searchCenter(), queryText.trim());
  };

  const useMyLocation = () => {
    // Every branch here ends in either a map move or a sentence next to the button.
    if (locating) return;
    if (!navigator.geolocation) {
      setNotice('This browser will not share a location. Search a city or a kind of place instead.');
      return;
    }
    setNotice('');
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const c = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        centerRef.current = c;
        try { mapRef.current?.jumpTo({ center: [c.lng, c.lat], zoom: 13.2 }); } catch { /* list still updates */ }
        loadVenues(c, queryText.trim());
      },
      (err) => {
        setLocating(false);
        // This used to set the error state's message without setting the error
        // state, so a denied prompt printed nothing anywhere on the page.
        setNotice(err && err.code === 1
          ? 'You kept your location private. Search a city or a kind of place instead.'
          : 'Could not get your location. Search a city or a kind of place instead.');
      },
      { timeout: 10_000, maximumAge: 300_000 }
    );
  };

  // Checked as an array, not for truthiness.
  const hourly = Array.isArray(selected?.hourly) ? selected.hourly : [];
  // The chart runs forward from the venue's current hour, so say so out loud
  // for anyone reading it with a screen reader.
  const chartSummary = hourly.length
    ? `Crowd forecast for the next ${hourly.length} hours, starting now: ${hourly.map(h => (h.open === false ? `${h.hour} closed` : `${h.hour} ${pct(h.score)} percent`)).join(', ')}`
    : 'Hour by hour crowd forecast';
  // What made the numbers the note under the chart describes.
  const crowdBars = hourly.filter((h) => h && h.open !== false);
  const note = demoNoteLead(crowdBars, selected);
  const shut = isShut(selected);
  // A failed photo is per venue, so the flag resets when the card changes.
  const [photoFailed, setPhotoFailed] = useState(false);
  const selectedPhoto = selected?.photo_url || null;
  useEffect(() => { setPhotoFailed(false); }, [selectedPhoto]);
  const photoSrc = !selectedPhoto
    ? null
    : (photoFailed ? VENUE_PHOTO_PLACEHOLDER : photoHrefFor(selectedPhoto));

  const bestTime = (typeof selected?.best_time === 'string' && selected.best_time) ? selected.best_time : null;
  const covered = crowdCovered(selected);
  const score = pct(selected?.score);
  const dialLabel = selected
    ? (shut
      ? `${venueName(selected)} is closed right now`
      : `Crowd this hour: ${score} percent, ${selected.label || crowdWord(score)}`)
    : '';
  // Subtracting a server epoch from Date.now() made a phone whose clock is four minutes
  // fast read a card built one second ago as "4m ago".
  const ageMs = selected
    ? (selected.age_ms ?? 0) + Math.max(0, Date.now() - (selected.fetched_at || Date.now()))
    : null;
  // A star with no rating, or a separator with no address either side, is how
  // "star 4.5 ·  · Open now" got on screen. Only real parts go in the line.
  const metaParts = [];
  if (selected) {
    const rating = Number(selected.rating);
    if (Number.isFinite(rating) && rating > 0) {
      metaParts.push(
        <span className="lpd-rating">
          {Icons.starFilled('currentColor', 13)}
          {rating.toFixed(1)}
        </span>
      );
    }
    const street = (selected.address || '').split(',')[0].trim();
    if (street) metaParts.push(street);
    // When the venue is shut the label above already says so in slate; saying
    // it twice on one card reads like a stutter.
    if (selected.is_open === true) metaParts.push('Open now');
  }
  void ageTick; // freshness label re-renders on the 5s tick

  const busy = phase === 'loading' || phase === 'card-loading';
  const emptyMsg = emptySentence(resultQuery);

  return (
    <div className="lpd">
      <form className="lpd-controls" onSubmit={onSearch} role="search" aria-label="Look up crowd levels">
        <input
          className="lpd-input"
          type="search"
          name="demo-query"
          value={queryText}
          onChange={(e) => setQueryText(e.target.value)}
          placeholder="Try “pizza” or a bar’s name"
          aria-label="What kind of place"
          enterKeyHint="search"
          // type=search buys the phone keyboard a Search key and an inline clear button.
          style={{ WebkitAppearance: 'none', appearance: 'none' }}
        />
        <button className="lp-btn lp-btn-navy lpd-go" type="submit">Check it</button>
        <button
          className="lpd-locate"
          type="button"
          onClick={useMyLocation}
          // useMyLocation returns early while locating, and the stylesheet's
          // [aria-disabled='true'] rule carries cursor and pointer-events.
          aria-disabled={locating || undefined}
          // 44px is the touch floor; the stylesheet's padding lands this
          // control at 37px next to a 46px button.
          style={{ minHeight: 44, opacity: locating ? 0.6 : 1 }}
        >
          {locating ? 'Finding you...' : 'Use my location'}
        </button>
      </form>

      {/* Always in the DOM so it is a live region a screen reader is already
          watching, and it costs no space until it has something to say. */}
      <p role="status" style={{ margin: notice ? '0 0 12px' : 0, fontSize: 13, color: 'var(--cream-2)' }}>{notice}</p>

      <div className="lpd-stage" ref={stageRef}>
        <div
          className="lpd-map"
          role="region"
          // Named for what is actually in it.
          aria-label={mapState === 'failed' ? 'Nearby venues' : 'Crowd map'}
          style={{ position: 'relative' }}
        >
          <div
            ref={mapDivRef}
            style={{ position: 'absolute', inset: 0, visibility: mapState === 'failed' ? 'hidden' : 'visible' }}
          />
          {mapState === 'booting' && (
            <p style={{ position: 'absolute', inset: 0, margin: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 14, color: 'var(--ink-3)' }}>
              Bringing up the map.
            </p>
          )}
          {mapState === 'failed' && (
            <div style={{ position: 'absolute', inset: 0, overflow: 'auto', padding: 20 }}>
              <p style={{ margin: '0 0 14px', fontSize: 13.5, color: 'var(--ink-3)' }}>
                The map did not load here, so the venues are listed instead.
              </p>
              {listVenues.length === 0 ? (
                <p style={{ margin: 0, fontSize: 14, color: 'var(--ink-3)' }}>Nothing to list yet.</p>
              ) : (
                <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                  {listVenues.map(v => {
                    const s = pct(v.score);
                    const off = isShut(v);
                    const hidden = crowdCovered(v);
                    return (
                      <li key={v.place_id} style={{ borderTop: '1px solid var(--rule)' }}>
                        <button
                          type="button"
                          onClick={() => loadCard(v.place_id)}
                          aria-pressed={v.place_id === selected?.place_id}
                          style={{
                            display: 'flex', width: '100%', gap: 12, alignItems: 'baseline',
                            padding: '12px 2px', minHeight: 44, background: 'none', border: 'none',
                            font: 'inherit', fontSize: 14, color: 'var(--ink)', textAlign: 'left', cursor: 'pointer',
                          }}
                        >
                          <span style={{ flex: 1, minWidth: 0 }}>{venueName(v)}</span>
                          <span style={{ fontWeight: 700, color: (off || hidden) ? CROWD_CLOSED_TEXT : crowdTextColor(s) }}>
                            {off ? 'Closed' : (hidden ? 'Sign up' : `${s}%`)}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </div>

        <div className="lpd-card" aria-busy={busy}>
          {/* One live region for the whole widget, mounted for the life of the section. */}
          <p className="sr-only" role="status">{announce}</p>

          {/* The map's own text equivalent, off screen: the same venues, the
              same numbers, in reading order. */}
          {shownVenues.length > 0 && mapState !== 'failed' && (
            <ul className="sr-only" aria-label="Venues on the map">
              {shownVenues.map(v => (
                <li key={v.place_id}>{isShut(v)
                  ? `${venueName(v)}, closed right now`
                  : (crowdCovered(v)
                    ? `${venueName(v)}, crowd level shown with a free account`
                    : `${venueName(v)}, ${pct(v.score)} percent busy`)}</li>
              ))}
            </ul>
          )}

          {phase === 'error' && (
            <div className="lpd-empty">
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
                <p style={{ margin: 0 }}>{errorMsg}</p>
                {canRetry && (
                  <button
                    className="lp-btn lp-btn-navy"
                    type="button"
                    onClick={() => {
                      const t = retryRef.current;
                      if (!t) loadVenues(centerRef.current, queryText.trim());
                      else if (t.kind === 'card') loadCard(t.placeId);
                      else loadVenues(t.center, t.q);
                    }}
                  >
                    Try again
                  </button>
                )}
              </div>
            </div>
          )}

          {busy && (
            <div className="lpd-skel" aria-hidden>
              <div className="lpd-skel-dial" />
              <div className="lpd-skel-line" style={{ width: '70%' }} />
              <div className="lpd-skel-line" style={{ width: '45%' }} />
              <div className="lpd-skel-bars" />
            </div>
          )}

          {phase === 'ready' && selected && (
            <>
              {photoSrc && (
                // Google does not have a photo of every place, and that is the only
                // reason this frame is ever absent.
                <div className="lpd-photo" style={{ position: 'relative' }}>
                  <img
                    src={photoSrc}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    onError={() => setPhotoFailed(true)}
                  />
                  {/* Who took it, as Google requires on its photos. Not on the
                      placeholder, which is ours. */}
                  {!photoFailed && (
                    <PhotoCredit credit={selected.photo_attribution} style={{ position: 'absolute', top: 8, left: 8, maxWidth: 'calc(100% - 16px)' }} />
                  )}
                </div>
              )}
              <div className="lpd-card-head">
                {/* Closed means nobody is inside, so the dial reads zero in slate rather
                    than showing the model's guess at a crowd that cannot exist. */}
                {/* No dial on a covered card: an empty ring, or a ring at 0,
                    would be a reading this visitor was not given. */}
                {!covered && (
                  <DemoDial
                    score={shut ? 0 : score}
                    color={shut ? CROWD_CLOSED : crowdColor(score)}
                    textColor={shut ? CROWD_CLOSED_TEXT : crowdTextColor(score)}
                    label={dialLabel}
                  />
                )}
                <div className="lpd-card-title">
                  <h3>{venueName(selected)}</h3>
                  {(!covered || shut) && (
                    <p className="lpd-label" style={{ color: shut ? CROWD_CLOSED_TEXT : crowdTextColor(score) }}>
                      {shut ? 'Closed right now' : (selected.label || crowdWord(score))}
                    </p>
                  )}
                  {/* Built by joining the parts that exist. */}
                  {metaParts.length > 0 && (
                    <p className="lpd-addr">
                      {metaParts.map((part, i) => (
                        <React.Fragment key={i}>
                          {i > 0 ? ' · ' : ''}
                          {part}
                        </React.Fragment>
                      ))}
                    </p>
                  )}
                  {/* The name, photo, rating and address are Google Maps data
                      shown off a Google map (components/ui/GoogleCredit.js).
                      Gray on the card's light panel. */}
                  <p style={{ margin: '6px 0 0' }}><GoogleMapsMark dark={false} /></p>
                </div>
              </div>

              {covered && (
                <div
                  className="lpd-covered"
                  style={{
                    margin: '14px 0 0',
                    padding: '14px 16px',
                    borderRadius: 12,
                    border: '1px solid var(--rule)',
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: 12,
                  }}
                >
                  <p style={{ margin: 0, flex: '1 1 220px', fontSize: 14, lineHeight: 1.5, color: 'var(--ink-2)' }}>
                    {COVERED_COPY}
                  </p>
                  <a className="lp-btn lp-btn-navy" href="/signup" style={{ minHeight: 44 }}>
                    Create your account
                  </a>
                </div>
              )}

              {bestTime && (
                selected.best_is_now
                  // "Best time to go: Packed now, and it stays that way" is not a
                  // sentence.
                  ? <p className="lpd-best"><strong>{bestTime}</strong></p>
                  : <p className="lpd-best">Best time to go: <strong>{bestTime}</strong></p>
              )}

              {hourly.length > 0 && (
                <div className="lpd-chart" role="img" aria-label={chartSummary}>
                  {hourly.map((h, i) => {
                    // The card's own hour is bar 0 and the backend names WHICH ENTRY it
                    // recommended, so the ring sits on the hour the sentence above named.
                    const isNow = i === 0;
                    const isBest = selected.best_index === i;
                    const besideBest = !isNow && Number.isInteger(selected.best_index)
                      && Math.abs(selected.best_index - i) === 1;
                    // An hour the doors are shut has no crowd to draw. A stub
                    // in slate says "closed" instead of implying a quiet room.
                    const closed = h.open === false;
                    const hs = pct(h.score);
                    return (
                      <div className={besideBest ? 'lpd-bar-col is-quiet' : 'lpd-bar-col'} key={`${i}-${h.hour}`}>
                        <div
                          className="lpd-bar"
                          style={{
                            // Height is the percentage itself, the same number the dial
                            // counts to.
                            height: closed ? '6%' : `${Math.max(6, hs)}%`,
                            backgroundColor: closed ? CROWD_CLOSED : crowdColor(hs),
                            opacity: closed ? 0.45 : 1,
                            boxShadow: isBest ? '0 0 0 2px var(--ink)' : 'none',
                          }}
                          title={closed
                            ? `${h.hour}: closed`
                            : `${h.hour}: ${hs}% busy${isNow ? ' (now)' : ''}${isBest ? ' (best time to go)' : ''}`}
                        />
                        <span
                          className="lpd-bar-hour"
                          // Every other label is hidden by the stylesheet to stop them
                          // colliding.
                          style={isNow || isBest
                            ? { visibility: 'visible', fontWeight: 700, color: 'var(--ink)' }
                            : undefined}
                        >
                          {isNow ? 'Now' : String(h.hour).replace(' ', '')}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              {note && (
                <p className="lpd-note">
                  {/* The headline answers only when no chart is drawn. */}
                  {note.text}{ageMs != null ? ` · updated ${agoLabel(ageMs)}` : ''}.
                </p>
              )}
              <a className="lp-btn lp-btn-navy lpd-cta" href="#get">See the hour-by-hour forecast in Flock</a>
            </>
          )}

          {phase === 'ready' && !selected && (
            <div className="lpd-empty"><p style={{ margin: 0 }}>{emptyMsg}</p></div>
          )}
        </div>
      </div>
    </div>
  );
}

// Said in the card and said in the live region, from one place, so a visitor
// reading it and a visitor hearing it are told the same thing.
function emptySentence(q) {
  return q
    ? `Google has no "${q}" around here. Try another word, or move the map.`
    : 'No venues came back for this spot. Move the map or search a kind of place.';
}

// The server sends the word with the score.
function crowdWord(s) {
  if (s <= 20) return 'Quiet';
  if (s <= 39) return 'Not Busy';
  if (s <= 69) return 'Steady';
  if (s <= 84) return 'Busy';
  return 'Packed';
}
