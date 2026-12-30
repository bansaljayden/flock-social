import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { budgetQuestionFor } from '../lib/nestTime';
import { samePlace } from '../lib/venuePick';
import Icons from '../components/ui/Icons';
import { GoogleMapsMark } from '../components/ui/GoogleCredit';
import VenueDealLine, { dealOf } from '../components/venue/VenueDealLine';
import { lsGet } from '../lib/storage';
import { guestKeyFor, guestLinkAt, hostIdentityIn, hostLinkFor, startedPlanHere } from '../lib/guestLink';
import { inAppBrowser } from '../lib/inAppBrowser';
import { choiceOfClock, hourSaid, nightOf, timeChoiceOf } from '../lib/planTime';
import { wasCalledOff } from '../lib/planNight';
import { mapsChoices } from '../lib/mapsLinks';
import { holdConsentBar } from '../lib/consentBarHold';
import { copyText } from '../lib/copyText';
import useRestoredPage from '../hooks/useRestoredPage';
import PlanChanges, { PLACE_MAX, RemovePlace } from './PlanChanges';
import START from './startPlanHead.json';
import './GuestInvite.css';

const API = process.env.REACT_APP_API_URL || 'https://api.flockcorp.com';

// Guest invite (/i/:token, and /w/:token for a plan started on the website): the growth
// channel's entire first impression.

// Matches the server's param('token').isLength({ min: 8, max: 64 }) in
// backend/routes/guest.js.
const TOKEN_MIN = 8;
const TOKEN_MAX = 64;

// An event is treated as over six hours past its start time.
const OVER_AFTER_MS = 6 * 60 * 60 * 1000;
// One that starts on December 31 at noon or later can be there for midnight, so it lasts until 3 AM.
const isOver = (at) => {
  const eve = at.getMonth() === 11 && at.getDate() === 31 && at.getHours() >= 12;
  const until = eve ? new Date(at.getFullYear() + 1, 0, 1, 3).getTime() : 0;
  return Date.now() > Math.max(at.getTime() + OVER_AFTER_MS, until);
};
// A weekly plan's answer is for one date, and one this far away is another week's (OTHER_WEEK_MS
// in backend/utils/webPlanWeekly.js). Nearer than that the host moved the same week's plan.
const OTHER_WEEK_MS = 4 * 24 * 60 * 60 * 1000;

const JOIN_NAME_MAX = 18;

const ROSTER_SHOWN = 14;
// How many of the places up the Where line names.
const WHERE_SHOWN = 4;
// Of places that share the lead, how many the host is offered to lock in.
const LOCKS_SHOWN = 3;

// The most vote rows the server sends: guestTalliesWeighted in backend/routes/guest.js keeps the
// twelve places with the most votes.
const VENUES_SENT_MAX = 12;

// Escaped rather than literal so the source file stays pure ASCII and cannot
// pick up mojibake from a tool that guesses the encoding wrong.
const DOT = String.fromCharCode(0xb7);

const readStore = (key) => {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    // Safari private mode, disabled storage, or corrupt JSON. The page still
    // works, it just cannot remember them between visits.
    return null;
  }
};

// Whether the browser kept it: storage that is blocked may throw, or take the write and drop it.
export const writeStore = (key, value) => {
  try {
    const kept = JSON.stringify(value);
    window.localStorage.setItem(key, kept);
    return window.localStorage.getItem(key) === kept;
  } catch {
    /* not remembering is survivable; crashing on the RSVP is not */
    return false;
  }
};

// The identity this device already holds for a name, under ANY link's key.
const sameGuestName = (a, b) => String(a || '').trim().toLowerCase().replace(/\s+/g, ' ')
  === String(b || '').trim().toLowerCase().replace(/\s+/g, ' ');
// The name as the others read it: the first word, and a last initial where two share that
// (toldApart in backend/routes/guest.js).
const nameShown = (typed, people) => {
  const words = String(typed || '').trim().split(/\s+/);
  const initial = words.length > 1 && words[words.length - 1].match(/[\p{L}\p{N}]/u);
  const told = initial ? `${words[0].slice(0, 24)} ${initial[0].toUpperCase()}` : '';
  return people.some((p) => p.name === told) ? told : words[0].slice(0, 24);
};
const carriedIdentityFor = (name, exceptKey, tried = []) => {
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key || !key.startsWith('flock_guest_') || key === exceptKey) continue;
      const entry = readStore(key);
      if (entry && entry.guestToken && entry.joined !== true && sameGuestName(entry.name, name) && !tried.includes(entry.guestToken)) return entry.guestToken;
    }
  } catch {
    /* no storage, no memory */
  }
  return null;
};

// The answer this browser holds that the server retired because its person joined in the app.
const joinedEntry = (key) => {
  const held = readStore(key);
  return held && held.guestToken && held.joined === true ? held : null;
};

const clearStore = (key) => {
  try { window.localStorage.removeItem(key); } catch { /* see above */ }
};

const PENDING_KEY_PREFIX = 'flock_rsvp_pending_';
export const mintGuestToken = () => {
  try {
    const c = window.crypto;
    if (c && typeof c.randomUUID === 'function') return c.randomUUID();
    if (c && typeof c.getRandomValues === 'function') {
      const b = c.getRandomValues(new Uint8Array(16));
      b[6] = (b[6] & 0x0f) | 0x40; // version 4
      b[8] = (b[8] & 0x3f) | 0x80; // RFC 4122 variant
      const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
    }
  } catch { /* fall through to the server minting one */ }
  return null;
};

// The invite token, handed to the app so it survives signup, login, the Google popup and
// the native Sign in with Apple sheet.
const HANDOFF_KEY = 'flock_pending_invite';
// The name they answered under, kept by this tab alone for the sign-up form it opens next.
const JOIN_NAME_KEY = 'flock_join_name';

// This page deliberately imports nothing from services/api.js at module scope.
const trackGuest = (pick) => {
  import('../services/api')
    .then((api) => { try { pick(api); } catch { /* analytics is never load-bearing */ } })
    .catch(() => { /* same */ });
};

const stashInvite = (token, flockName, guestToken, guestName, keep) => {
  const at = Date.now();
  try {
    window.localStorage.setItem(HANDOFF_KEY, JSON.stringify({
      token,
      at,
      flockName: flockName ? String(flockName).slice(0, 80) : null,
      // The guest identity this person answered under, if they answered.
      guestToken: (typeof guestToken === 'string'
        && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(guestToken))
        ? guestToken : null,
      // The plan's starter is keeping it, so the screens after this one say keep and not join.
      ...(keep === true ? { keep: true } : {}),
    }));
    try {
      // Kept by this tab: see holdInviteHandoff in services/api.js.
      window.sessionStorage.setItem(HANDOFF_KEY, String(at));
      if (typeof guestName === 'string' && guestName.trim()) {
        window.sessionStorage.setItem(JOIN_NAME_KEY, JSON.stringify({ token, guestToken, name: guestName.trim().slice(0, 80) }));
      } else {
        window.sessionStorage.removeItem(JOIN_NAME_KEY);
      }
    } catch { /* the sign-up form starts empty */ }
    return true;
  } catch {
    // The account still gets made, they just land on the home screen instead of in this
    // flock, which is why the button copy below promises the chat and not "instantly".
    return false;
  }
};

const parseWhen = (ts) => {
  if (!ts) return null;
  const d = new Date(ts);
  return isNaN(d.getTime()) ? null : d;
};

const dayLabel = (d) => {
  const opts = { weekday: 'long', month: 'short', day: 'numeric' };
  // A plan five months out reading "Friday, Jan 9" with no year is the kind of
  // small ambiguity that makes someone answer for the wrong night.
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString('en-US', opts);
};
// Midnight is the end of the day before it.
const dayOfPlan = (d) => (timeChoiceOf(d) === '12 AM' ? nightOf(d) : d);
const planDay = (d) => dayLabel(dayOfPlan(d));
const whenLabel = (d) => {
  if (!d) return null;
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
  return `${planDay(d)} ${DOT} ${time.replace(/^12:00\s[AP]M/, hourSaid(timeChoiceOf(d)))}`;
};
// On the page the dot stays on the line of the day before it.
const dotHeld = (label) => label.replace(` ${DOT}`, `\u00a0${DOT}`);

// A plan that is on every week, as the server sends it: { day: 0-6 from Sunday, time: 'HH:MM' }
// on the plan's own clock.
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const weekdayOf = ({ day, time }) => WEEKDAYS[choiceOfClock(time) === '12 AM' ? (day + 6) % 7 : day];
// Where a plan is once its place is locked in, else null.
const placeOf = (flock) => (
  flock && ['confirmed', 'locked', 'completed'].includes(flock.status) && flock.chosenVenue ? flock.chosenVenue : null
);
// What this browser keeps, with the vote the server says is theirs. One from before it said leaves it as it was.
// A vote the server has no more went with its place: `lost` names it until they pick another.
const votedAs = (entry, vote) => {
  if (vote === undefined) return entry;
  const { vote: was, lost, ...rest } = entry;
  if (vote) return { ...rest, vote };
  return was || lost ? { ...rest, lost: was || lost } : rest;
};
// "Kome, Center Valley, PA": a place as the site's own lists put it into a plan.
const IN_FULL = /, [A-Z]{2}$/;
const mapsOf = (place) => {
  if (!place || !IN_FULL.test(place)) return [];
  try {
    return mapsChoices({
      place: { name: place },
      googleUrl: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`,
    });
  } catch {
    return [];
  }
};
const weeklyOf = (flock) => {
  const w = flock && flock.weekly;
  return w && typeof w === 'object' && WEEKDAYS[w.day] && choiceOfClock(w.time) ? w : null;
};
const browserZone = () => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch { return null; }
};

// The hour a night-of question closes, in the reader's own clock.
const timeLabel = (d) => (
  d ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : null
);

// "$30", "$12.50": a whole number stays whole and anything else gets its
// cents, so the page never prints "$12.5" at somebody.
const money = (n) => {
  const v = Number(n);
  if (!Number.isFinite(v)) return null;
  return `$${Number.isInteger(v) ? v : v.toFixed(2)}`;
};

const stillness = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const votesOf = (v) => `${v.votes} ${v.votes === 1 ? 'vote' : 'votes'}`;

// A count the server sent, or the one already on the page.
const countOf = (sent, was) => (Number.isFinite(Number(sent)) ? Number(sent) : (was || 0));

// How long after the last read a tab somebody comes back to is read again, by what it is
// showing. A page that failed gets its next try almost at once.
const REREAD_AFTER_MS = { ready: 4000, slow: 60000, error: 2000, stalled: 2000, blocked: 2000 };
// Their own answer is asked about again no sooner than this: the server meters POST /:token/me.
const ME_AGAIN_AFTER_MS = 60000;
// A page left open keeps up with the group this often, until nobody has touched it for ten minutes.
const KEEP_UP_EVERY_MS = 30000;
const KEEP_UP_FOR_MS = 10 * 60 * 1000;

// The server's own bounds on an amount (routes/guest.js, the same validators POST
// /api/budget/:id/submit carries).
const AMOUNT_MIN = 0.01;
const AMOUNT_MAX = 10000;

const REQUEST_TIMEOUT_MS = 15000;

// Statuses this file invents so one number can carry both what the server said and what
// happened instead of the server saying anything.
const NO_REACH = 0; // the request never got an answer at all
const TOO_SLOW = -1; // our own clock ran out

// The app's session, sent with the read so the server leaves out whoever this viewer has blocked, or
// is blocked by (routes/guest.js viewerFrom).
const SESSION_KEY = 'flockToken';
const previewOptions = () => {
  const session = lsGet(SESSION_KEY);
  return session ? { headers: { Authorization: `Bearer ${session}` } } : undefined;
};

export async function ask(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    let res;
    try {
      res = await fetch(url, { ...options, signal: controller.signal });
    } catch (e) {
      return { status: e && e.name === 'AbortError' ? TOO_SLOW : NO_REACH, body: {} };
    }
    let body;
    try {
      body = await res.json();
    } catch (e) {
      // Two shapes, and they are not the same fact, so they are not told to the guest as
      // the same thing.
      return { status: res.status, body: {}, torn: (e && e.name === 'AbortError') ? 'cut' : 'foreign' };
    }
    return { status: res.status, body: (body && typeof body === 'object') ? body : {} };
  } finally {
    clearTimeout(timer);
  }
}

// One place decides what the guest is told when a write fails, so a raw
// "TypeError: Failed to fetch" can never reach the screen.
export const failureText = (r, fallback) => {
  const serverText = r.body && r.body.error;
  if (r.status === NO_REACH) return 'That did not go through. Check your connection and try again.';
  if (r.status === TOO_SLOW) return 'That took too long to come back. Try it again.';
  if (r.status === 429) {
    return serverText || 'Too many tries from this network. Give it a few minutes.';
  }
  if (r.status >= 500) return 'Flock is having a problem on our end. Try that again in a second.';
  if (r.torn === 'foreign') {
    return 'This network answered instead of Flock. If this wifi has a sign-in page, open it, or switch to cellular data.';
  }
  if (r.torn === 'cut') return 'The reply did not arrive in one piece. Reload the page to see where you stand.';
  return serverText || fallback;
};

// The server says it too, but a page that has the code does not need the server's
// sentence to be kind.
const JOINED_IN_APP_NOTE = 'You joined this plan in the app, so your answer and the chat are there now.';

// The three answers, in one table, so the icon, the word and the row's weight can never
// drift apart.
const ANSWERS = {
  in: { word: 'Going', glyph: 'check', tone: 'yes' },
  out: { word: 'Out', glyph: 'x', tone: 'no' },
  none: { word: 'No answer', glyph: 'clock', tone: 'quiet' },
};

function Feedback({ where, feedback }) {
  const isHere = feedback.where === where;
  return (
    <>
      <p className="gi-msg" role="status">
        {isHere && feedback.kind === 'note' ? feedback.text : ''}
      </p>
      <p className="gi-msg gi-msg-bad" id={`gi-problem-${where}`} role="alert">
        {isHere && feedback.kind === 'problem' ? feedback.text : ''}
      </p>
    </>
  );
}

function Shell({ children }) {
  return (
    <main className="gi">
      {/* The target div carries tabIndex -1 so activating this moves focus past the
          letterhead with the scroll. */}
      <a className="gi-skip" href="#gi-content">Skip to the invitation</a>
      <div className="gi-wrap">
        <p className="gi-brand">
          <a className="gi-mark hit44" href="/">
            <img src="/marks/logo-64.png?v=2" width="24" height="24" alt="" aria-hidden="true" />
            Flock
          </a>
          <span className="gi-brand-line">{START.line}</span>
        </p>
        <div id="gi-content" tabIndex={-1}>
          {children}
        </div>
      </div>
    </main>
  );
}

// One ruled row of the plan rail.
function Fact({ glyph, label, children }) {
  return (
    <div className="gi-fact">
      <span className="gi-fact-k">
        {Icons[glyph]('var(--gi-accent)', 13)}
        {label}
      </span>
      <span className="gi-fact-v">{children}</span>
    </div>
  );
}

// The plan's link, which a tap selects. Too long for a phone's line: it breaks after its last slash,
// not a few letters from the end.
function PlanLinkText({ link }) {
  const shown = link.replace(/^https?:\/\//, '');
  const cut = shown.lastIndexOf('/') + 1;
  return <p className="gi-host-link">{shown.slice(0, cut)}<wbr />{shown.slice(cut)}</p>;
}

// A verified venue's deal: the line the app draws, in this page's size and inks, and in full.
function Deal({ deal }) {
  return <VenueDealLine deal={deal} className="gi-deal" style={{ display: 'block', fontSize: 'inherit', lineHeight: 'inherit' }} />;
}

export default function GuestInvite() {
  const { path: linkPath, token } = guestLinkAt(window.location.pathname);
  const storageKey = guestKeyFor(token);
  // The identity a first answer is going out under (mintGuestToken above).
  const pendingKey = `${PENDING_KEY_PREFIX}${token}`;

  // loading | ready | gone | badlink | error | slow | stalled | blocked
  const [phase, setPhase] = useState('loading');
  const [data, setData] = useState(null);
  const [holdOrder, setHoldOrder] = useState(false);
  const [name, setName] = useState('');
  // A starter's mark with no identity left under it is nobody to answer as.
  const [guest, setGuest] = useState(() => {
    const held = readStore(storageKey);
    return held && held.guestToken && held.joined !== true ? held : null;
  });
  const [editingName, setEditingName] = useState(false);
  // { kind: 'rsvp' | 'vote', key } rather than a bare string, so a venue that
  // happens to be named "in" cannot put the RSVP button into a saving state.
  const [busy, setBusy] = useState(null);
  const [pendingRsvp, setPendingRsvp] = useState(null);
  // The venue just tapped, shown as this guest's vote while the vote is on its way, the
  // way pendingRsvp shows an answer.
  const [pendingVote, setPendingVote] = useState(null);
  const [placeText, setPlaceText] = useState('');
  const placeRef = useRef(null);
  const [feedback, setFeedback] = useState({ where: 'rsvp', kind: '', text: '' });
  const [nameProblem, setNameProblem] = useState(false);
  const nameRef = useRef(null);
  const deadEndRef = useRef(null);
  // The amount field's text, kept as a string until the tap so a half-typed
  // "12." is not parsed out from under someone.
  const [budgetText, setBudgetText] = useState('');
  const [budgetProblem, setBudgetProblem] = useState(false);
  // "Change" on an answered budget puts the field back WITHOUT forgetting the
  // answer, so a re-submit that fails still leaves the old one standing.
  const [budgetEditing, setBudgetEditing] = useState(false);
  // The group's banded ceiling, and the ONLY dollar figure on this page that is not this
  // guest's own.
  const [ceiling, setCeiling] = useState(null);
  // Whether POST /:token/me knows this browser as the host of a plan started on the website.
  // Until it answers, the mark this browser kept when it started the plan stands in.
  const [isHost, setIsHost] = useState(() => startedPlanHere(token));
  // Whether this browser started the plan. The mark outlives the identity, which the server
  // retires once the plan is kept in the app.
  const [startedHere, setStartedHere] = useState(() => startedPlanHere(token));
  // The server retired this browser's answer because its person joined the plan in the app.
  // Its identity is kept apart from `guest`: it is only ever asked about again, never answered under.
  const [joinedAs, setJoinedAs] = useState(() => joinedEntry(storageKey));
  const [joinedInApp, setJoinedInApp] = useState(!!joinedAs);
  const appNoteRef = useRef(null);
  // The host's form for the plan itself: 'when' or 'where' while it is open, for the button that
  // opened it, which focus goes back to.
  const [changing, setChanging] = useState(null);
  const changeRefs = { when: useRef(null), where: useRef(null) };
  const voteHeadRef = useRef(null);
  const lockRef = useRef(null);
  const closedRef = useRef(null);
  const cancelling = useRef(false);
  // The identity a link for the host's other phone brought to this browser, until its person has said whose it is.
  const [brought, setBrought] = useState(() => hostIdentityIn(window.location.hash));
  const hostBandRef = useRef(null);
  const cameAsHost = useRef(false);
  const [allNames, setAllNames] = useState(false);
  const firstMoreRef = useRef(null);
  useEffect(() => {
    if (allNames && firstMoreRef.current) firstMoreRef.current.focus();
  }, [allNames]);
  const budgetRef = useRef(null);
  // The identity POST /:token/me was last asked about, and the date the plan was on then, so the
  // question is put once for each and not once per render or once per refresh.
  const meAskedFor = useRef(null);
  const meAskedWhen = useRef(null);
  // And whether the budget was set then: the number, and their own amount after a restart, come from /me alone.
  const meAskedSet = useRef(false);
  const meAskedAt = useRef(0);
  const joinAfterAnswer = useRef(null);
  // Which phase the last committed render used, so a phase CHANGE can be told
  // apart from the phase this page happened to open on.
  const lastPhase = useRef(null);
  // Whether the page has shown an answer yet, loading aside. See the focus
  // effect below.
  const settledOnce = useRef(false);
  // Which answer the page is showing, as a number that only goes up.
  const stateSeq = useRef(0);
  const claim = useCallback(() => { stateSeq.current += 1; return stateSeq.current; }, []);
  const askedAt = useRef(0);
  const [visit, setVisit] = useState(0);

  const post = (what, payload) => ask(`${API}/api/guest/${encodeURIComponent(token)}/${what}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  // `quiet` is for the refresh that runs AFTER a successful write. `back` is for a tab
  // somebody came back to: a read that fails leaves the plan up, and a closed link is said.
  const readPlan = useCallback(async (opts = {}) => {
    const seq = claim();
    const current = () => seq === stateSeq.current;
    askedAt.current = Date.now();

    if (opts.showLoading) setPhase('loading');
    const fail = (next) => {
      if (opts.quiet || (opts.back && next !== 'gone')) return;
      if (current()) setPhase(next);
    };
    const url = `${API}/api/guest/${encodeURIComponent(token)}`;
    // The signed-in viewer, if there is one (previewOptions above).
    let viewer = previewOptions();

    let r = await ask(url, viewer);
    // A session the server will not take at all is a stranger's page, not a dead end:
    // asked once more with nothing attached, and the retry below stays without it.
    if (r.status === 401 && viewer && current()) {
      viewer = undefined;
      r = await ask(url);
    }
    const dropped = r.status === NO_REACH && !opts.quiet && !opts.back;
    if ((r.status === TOO_SLOW || dropped) && current()) r = await ask(url, viewer);

    if (r.status === 404) { fail('gone'); return; }
    if (r.status === 400) { fail('badlink'); return; }
    if (r.status === 429) { fail('slow'); return; }
    if (r.status === TOO_SLOW) { fail('stalled'); return; }
    // NO_REACH is 0, so a request that never got an answer lands here too.
    if (r.status < 200 || r.status >= 300) { fail('error'); return; }
    if (r.torn === 'cut') { fail('stalled'); return; }
    if (r.torn === 'foreign') { fail('blocked'); return; }
    if (!r.body.flock) { fail('error'); return; }
    if (!current()) return;
    setHoldOrder(opts.still === true);
    setData(r.body);
    setPhase('ready');
  }, [token, claim]);

  // Out of the address bar at once: that is what people copy to send on.
  useEffect(() => {
    const take = () => {
      const identity = hostIdentityIn(window.location.hash);
      if (!identity) return;
      setBrought(identity);
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}`);
    };
    take();
    window.addEventListener('hashchange', take);
    return () => window.removeEventListener('hashchange', take);
  }, []);

  // How many reads of the plan are on their way, so coming back never starts one beside another.
  const reading = useRef(0);
  const load = useCallback((opts) => {
    reading.current += 1;
    return readPlan(opts).finally(() => { reading.current -= 1; });
  }, [readPlan]);

  useEffect(() => {
    if (!token || token.length < TOKEN_MIN || token.length > TOKEN_MAX) {
      setPhase('badlink');
      return;
    }
    load();
  }, [token, load]);

  // The tab shown again and the window focused again often arrive together: the first one asks.
  const comeBack = useCallback(() => {
    const wait = REREAD_AFTER_MS[phase];
    if (wait === undefined || document.visibilityState === 'hidden') return;
    if (reading.current > 0 || Date.now() - askedAt.current < wait) return;
    if (Date.now() - meAskedAt.current >= ME_AGAIN_AFTER_MS) {
      meAskedFor.current = null;
      setVisit((n) => n + 1);
    }
    // What the last tap did was said of the plan as it stood then. An answer's line is read off the
    // plan as it is now.
    setFeedback((f) => (f.kind === 'note' && !f.answer ? { where: f.where, kind: '', text: '' } : f));
    load({ back: true });
  }, [phase, load]);
  useRestoredPage(comeBack);
  useEffect(() => {
    document.addEventListener('visibilitychange', comeBack);
    window.addEventListener('focus', comeBack);
    return () => {
      document.removeEventListener('visibilitychange', comeBack);
      window.removeEventListener('focus', comeBack);
    };
  }, [comeBack]);

  // Started in this browser and since kept by an account: the plan is in the app now.
  const kept = startedHere && !!data && data.unclaimed !== true;
  // Kept by its starter or joined by a guest: this person's place on the plan is in the app, so
  // the page offers the app and nothing to answer here.
  const inApp = kept || joinedInApp;

  const flock = data && data.flock ? data.flock : null;
  const weekly = weeklyOf(flock);
  const flockName = (flock && flock.name) || '';
  const host = (data && data.host) || '';
  const eventDate = useMemo(() => parseWhen(flock && flock.when), [flock]);

  useEffect(() => {
    if (phase === 'loading') { document.title = 'Invite | Flock'; return; }
    if (phase !== 'ready') { document.title = 'Invite link | Flock'; return; }
    const who = host ? `${host} invited you` : "You're invited";
    document.title = flockName ? `${who}: ${flockName} | Flock` : `${who} | Flock`;
  }, [phase, host, flockName]);

  // The host revokes the link while the tab is open, so an RSVP or a vote comes back 404
  // and the whole plan is swapped for "This invite has closed".
  useEffect(() => {
    const changed = lastPhase.current !== null && lastPhase.current !== phase;
    lastPhase.current = phase;
    if (phase === 'loading') return;
    const first = !settledOnce.current;
    settledOnce.current = true;
    if (!changed || first) return;
    if (phase === 'ready') return;
    if (deadEndRef.current) deadEndRef.current.focus();
  }, [phase]);

  // The three ways a plan can be closed to new answers. `status` comes straight
  // from flocks.status, which the guest preview returns.
  const calledOff = flock ? wasCalledOff(flock.status, flock.when) : false;
  const finished = flock
    ? ['completed', 'cancelled'].includes(flock.status) || (!!eventDate && isOver(eventDate))
    : false;
  const closed = calledOff || finished;

  const touchedAt = useRef(Date.now());
  const busyRef = useRef(false);
  busyRef.current = busy !== null;
  const keepsUp = phase === 'ready' && !closed;
  useEffect(() => {
    if (!keepsUp) return undefined;
    const touched = () => { touchedAt.current = Date.now(); };
    const again = setInterval(() => {
      const now = Date.now();
      if (document.visibilityState === 'hidden' || busyRef.current || reading.current > 0) return;
      if (now - touchedAt.current > KEEP_UP_FOR_MS || now - askedAt.current < KEEP_UP_EVERY_MS / 2) return;
      load({ back: true, still: true });
    }, KEEP_UP_EVERY_MS);
    const events = ['pointerdown', 'keydown', 'scroll'];
    events.forEach((e) => window.addEventListener(e, touched, { passive: true }));
    return () => {
      clearInterval(again);
      events.forEach((e) => window.removeEventListener(e, touched));
    };
  }, [keepsUp, load]);
  // The start form and the lists lead back to a plan its starter still has ahead (startedPlansAhead).
  const stands = keepsUp && startedHere && data.unclaimed === true;
  const standsAt = (flock && flock.when) || null;
  useEffect(() => {
    if (phase !== 'ready' && phase !== 'gone') return;
    const mark = readStore(storageKey);
    if (!mark || mark.host !== true) return;
    const plan = stands ? { title: flockName, when: standsAt } : undefined;
    if (JSON.stringify(mark.plan) !== JSON.stringify(plan)) writeStore(storageKey, { ...mark, plan });
  }, [phase, stands, flockName, standsAt, guest, storageKey]);
  // The host who cancels loses the form they did it from, so focus moves to the line that says it is off.
  useEffect(() => {
    if (closed && cancelling.current && closedRef.current) closedRef.current.focus();
  }, [closed]);

  // flocks.venue_name is NOT proof the group decided anything: a host can set a venue at
  // creation time, before a single vote exists.
  const settled = flock
    ? ['confirmed', 'locked', 'completed'].includes(flock.status)
    : false;

  // The venue the group locked in may have zero votes, in which case the tally query
  // never returns it.
  const venues = useMemo(() => {
    const rows = (data && Array.isArray(data.venues) ? data.venues : [])
      .filter((v) => v && typeof v.venue_name === 'string' && v.venue_name)
      .map((v) => ({ venue_name: v.venue_name, votes: Number(v.votes) || 0, deal: dealOf(v.deal) }));
    const chosen = flock && flock.chosenVenue;
    if (chosen && !rows.some((v) => samePlace(v.venue_name, chosen))) {
      // A full list is the places with the most votes, so the one it left out may have as many
      // as its last place. A list with room left would have carried it.
      const atMost = rows.length >= VENUES_SENT_MAX ? Math.min(...rows.map((v) => v.votes)) : 0;
      rows.push({ venue_name: chosen, votes: 0, atMost });
    }
    return rows.sort((a, b) => b.votes - a.votes);
  }, [data, flock]);

  // Counts that came in while somebody looks at the list move no row from under a finger.
  const orderShown = useRef([]);
  const shownVenues = useMemo(() => {
    const was = orderShown.current;
    const at = (v) => (was.includes(v.venue_name) ? was.indexOf(v.venue_name) : was.length);
    return holdOrder ? [...venues].sort((a, b) => at(a) - at(b)) : venues;
  }, [venues, holdOrder]);
  useEffect(() => { orderShown.current = shownVenues.map((v) => v.venue_name); }, [shownVenues]);

  // What the lists say of the places up that are named their way.
  const [there, setThere] = useState({});
  const [lookedUp, setLookedUp] = useState('');
  const inFull = venues.map((v) => v.venue_name).filter((name) => IN_FULL.test(name)).sort().join('\n');
  const startsAt = flock && flock.when;
  useEffect(() => {
    if (!inFull) return undefined;
    let gone = false;
    import('./whatsThere')
      .then(({ whatsThere }) => whatsThere(inFull.split('\n'), parseWhen(startsAt)))
      .then((found) => { if (!gone) setThere(found); })
      .catch(() => { /* their names alone will do */ })
      .then(() => { if (!gone) setLookedUp(inFull); });
    return () => { gone = true; };
  }, [inFull, startsAt]);

  // Whether a vote row is the host's pick, under whichever spelling it was voted for.
  const isThePick = (v) => !!flock && samePlace(v.venue_name, flock.chosenVenue);

  // Set when another place has more votes than the host's own pick, which the Where line
  // then may not call the vote's.
  const aheadOfThePick = (() => {
    if (venues.length === 0 || isThePick(venues[0])) return null;
    const pick = venues.find(isThePick);
    if (!pick || venues[0].votes <= Math.max(pick.votes, pick.atMost || 0)) return null;
    const tied = venues.filter((v) => !isThePick(v) && v.votes === venues[0].votes);
    return tied.length === 1 ? `${venues[0].venue_name} has more votes.` : 'Other places have more votes.';
  })();

  // The one place its host started it with on the website, and no other up yet: nothing to vote
  // between. A plan of the app's says of its pick what the app says.
  const onePlace = !!data && data.unclaimed === true && !settled && venues.length === 1 && isThePick(venues[0]);
  // Where it is, once that is not up to a vote.
  const settledPlace = placeOf(flock) || (onePlace ? flock.chosenVenue : null);

  // An answer's line is read off the plan as it is now, so a place locked in later ends its ask to say where.
  // The host is not told what the host can see.
  const seenBy = isHost ? '' : host || 'They';
  const rsvpFeedback = !feedback.answer ? feedback : {
    ...feedback,
    text: feedback.answer !== 'in'
      ? `Answered. ${seenBy ? `${seenBy} can see you can't make it.` : "You're down as out."}`
      : !settled && !onePlace && !(guest && guest.vote)
        ? "You're in. Now say where."
        : `You're in.${seenBy ? ` ${seenBy} can see it.` : ''}`,
  };

  // The roster, defended against a payload that is not the shape it should be.
  const hasRoster = !!(data && Array.isArray(data.people));
  const people = useMemo(() => {
    const rows = (data && Array.isArray(data.people) ? data.people : [])
      .filter((p) => p && typeof p.name === 'string' && p.name.trim())
      .map((p) => ({
        name: p.name.trim(),
        rsvp: ANSWERS[p.rsvp] ? p.rsvp : 'none',
        isGuest: p.kind === 'guest',
        // The guest who started a plan no account has kept yet.
        isHost: p.isHost === true,
        // === true: an old server sends no such key, and absent is "has not
        // said", never anything else.
        reconfirmed: p.reconfirmed === true,
      }));
    const RANK = { in: 0, out: 1, none: 2 };
    return rows.sort((a, b) => RANK[a.rsvp] - RANK[b.rsvp]);
  }, [data]);

  const tally = useMemo(() => {
    const t = { in: 0, out: 0, none: 0 };
    for (const p of people) t[p.rsvp] += 1;
    return t;
  }, [people]);

  // The page does not ask /me of a server that cannot answer it.
  const serverHasMe = !!(data && typeof data === 'object' && ('budget' in data || 'reconfirm' in data));
  // The budget as the link sees it: counts, the floor, whether it settled.
  // === true on `enabled` for the same reason `full` is tested that way.
  const budget = (data && data.budget && typeof data.budget === 'object' && data.budget.enabled === true)
    ? data.budget : null;
  // The night-of window, only while it is open. The server sends null outside
  // it, and a block that does not say open is read as null too.
  const reconfirm = (data && data.reconfirm && typeof data.reconfirm === 'object' && data.reconfirm.open === true)
    ? data.reconfirm : null;
  const budgetSet = !!budget && budget.locked === true;
  const budgetAnswers = budget ? `${Number(budget.submissionCount) || 0} of ${Number(budget.totalMembers) || 0} answered.` : '';
  const reconfirmDeadline = useMemo(() => parseWhen(reconfirm && reconfirm.deadline), [reconfirm]);

  // The time this guest answered to, kept with the answer, against the plan's time now.
  const movedBy = guest && flock && guest.when !== undefined
    ? Math.abs((parseWhen(guest.when) || 0).valueOf() - (eventDate || 0).valueOf()) : 0;
  const timeMoved = movedBy > 0;
  const otherWeek = !!weekly && movedBy >= OTHER_WEEK_MS;
  // And the place it was at, once there was one.
  const placeMoved = !!guest && !!settledPlace && !!guest.place && !samePlace(guest.place, settledPlace);
  useEffect(() => {
    if (!guest || !settledPlace || guest.place) return;
    const next = { ...guest, place: settledPlace };
    setGuest(next);
    writeStore(storageKey, next);
  }, [guest, settledPlace, storageKey]);
  // The week they had answered for, while it is still to come: it is off.
  const weekOff = parseWhen(guest && (otherWeek ? guest.when : guest.off));

  const topVotes = venues.reduce((m, v) => Math.max(m, v.votes), 0);
  const answered = !!(guest && guest.guestToken);
  // An answer on a plan that is on every week is for one date. Once that has gone by they are asked again.
  const askedAgain = answered && (!guest.status || otherWeek);
  const rsvpStatus = pendingRsvp || (!askedAgain && guest && guest.status) || null;
  const myVote = pendingVote || (!askedAgain && guest && guest.vote) || null;
  const said = answered && rsvpStatus !== null;

  // The page-view question would sit over the link the host came to send, and over the answer
  // and the vote a guest came to give. It waits for a visit that opens already answered, and
  // only while an answer can be given: not on a link that shows no plan, and not once the guest
  // list is full. Coming back for the next week counts as not answered yet, from before the plan
  // has loaded.
  const cameAnswered = useRef(answered || joinedInApp).current;
  const [askedThisVisit, setAskedThisVisit] = useState(() => !!guest && (parseWhen(guest.when) || Infinity) < Date.now());
  useEffect(() => {
    if (!askedAgain) return;
    setAskedThisVisit(true);
    // Last week's answer and vote are gone, and so are the lines that said they were counted.
    setFeedback((f) => (['vote', 'budget', 'reconfirm'].includes(f.where) || (f.where === 'rsvp' && f.kind === 'note')
      ? { where: f.where, kind: '', text: '' } : f));
  }, [askedAgain]);
  const noRoom = !!(data && data.guestsFull === true) && !answered;
  const takesAnswers = phase === 'loading' || (phase === 'ready' && !closed && !noRoom);
  const holdQuestion = !kept && takesAnswers && (isHost || !cameAnswered || askedThisVisit);
  useEffect(() => {
    holdConsentBar(holdQuestion);
    return () => holdConsentBar(false);
  }, [holdQuestion]);
  // A place locked in closes the vote, here as on the server.
  const canVote = answered && !closed && !settled && rsvpStatus === 'in';
  // The place they had picked, once it is on the list no more. A full list may only have cut it off.
  const isUp = (name) => venues.some((v) => samePlace(v.venue_name, name));
  const lostPlace = canVote && !isHost && !askedAgain && !onePlace && venues.length > 0
    ? [guest.vote && venues.length < VENUES_SENT_MAX && guest.vote, guest.lost].find((name) => name && !isUp(name)) || null
    : null;
  const savingRsvp = busy && busy.kind === 'rsvp' ? busy.key : null;

  const say = (where, text) => setFeedback({ where, kind: 'note', text });
  const complain = (where, text) => setFeedback({ where, kind: 'problem', text });
  const hush = (where) => setFeedback({ where, kind: '', text: '' });

  const dropIdentity = (keepTyped) => {
    setGuest(null);
    clearStore(storageKey);
    // An identity on its way out goes too: the server refused it, so the next
    // answer starts from a new one rather than being refused the same way.
    clearStore(pendingKey);
    setEditingName(true);
    // A read the person did not start leaves a name box that is on screen as they have it.
    if (!(keepTyped && nameRef.current)) setName('');
    setPendingRsvp(null);
    setBudgetEditing(false);
    setBudgetText('');
    setCeiling(null);
    setIsHost(false);
    setStartedHere(false);
    setJoinedAs(null);
    setJoinedInApp(false);
  };
  const meAsked = (guestToken, when = (flock && flock.when) || null, set = budgetSet) => {
    meAskedFor.current = guestToken;
    meAskedWhen.current = when;
    meAskedSet.current = set;
  };
  const startOver = () => {
    dropIdentity();
    // The field carries aria-describedby="gi-problem-rsvp", so landing on it reads the
    // complaint out as the field's description rather than racing the alert.
    setTimeout(() => nameRef.current && nameRef.current.focus(), 0);
  };
  // The server retired this identity because its person joined in the app. The browser that
  // started the plan stays marked as its starter, with no identity left to answer under. Any
  // other keeps it, so the next visit can ask whether that person is still on the plan.
  const retireToApp = (guestToken, tapped) => {
    const started = startedPlanHere(token);
    const entry = { ...(guest || joinedAs), guestToken, joined: true };
    dropIdentity();
    if (started) {
      writeStore(storageKey, { host: true });
      setStartedHere(true);
    } else {
      writeStore(storageKey, entry);
      setJoinedAs(entry);
      meAsked(guestToken);
    }
    setJoinedInApp(true);
    say('rsvp', JOINED_IN_APP_NOTE);
    // The button they tapped goes with the form, so focus moves to the line that replaces it.
    if (tapped) setTimeout(() => appNoteRef.current && appNoteRef.current.focus(), 0);
  };

  // The refusals every write but the answer itself shares: the link closed, the plan joined in the
  // app, or no answer left to write under. True once one of them has been said.
  const lostAnswer = (r, then) => {
    if (r.status === 404) { claim(); setPhase('gone'); return true; }
    if (saysJoined(r)) { retireToApp(guest.guestToken, true); return true; }
    if (r.status !== 403) return false;
    startOver();
    complain('rsvp', `Your RSVP is not on this plan anymore. Answer again${then}`);
    return true;
  };
  // The server's row says out, whatever this page thought (an answer changed on another device).
  const markOut = () => {
    const next = { ...guest, status: 'out' };
    setGuest(next);
    writeStore(storageKey, next);
    setPendingRsvp(null);
  };

  // Another tab learned of the join while this one still showed the form: nothing is sent under
  // that identity, and the server is asked where it stands.
  const joinedElsewhere = () => {
    const held = joinedEntry(storageKey);
    if (!held) return false;
    retireToApp(held.guestToken, true);
    meAskedFor.current = null;
    return true;
  };
  // Its person joined and has since left the plan. The plan's starter keeps the starter's page.
  const leftInApp = (r) => r.status === 403 && !!r.body && r.body.code === 'LEFT_IN_APP' && !startedPlanHere(token);
  const saysJoined = (r) => r.status === 403 && !!r.body
    && (r.body.code === 'JOINED_IN_APP' || (r.body.code === 'LEFT_IN_APP' && startedPlanHere(token)));

  // What POST /:token/me said about this identity, taken field by field.
  const mergeMe = (body) => {
    const mine = guest || joinedAs;
    if (!mine) return;
    setIsHost(body.isHost === true);
    if (body.isHost !== true) setStartedHere(false);
    const status = body.status === 'in' || body.status === 'out' ? body.status : null;
    const me = body.budget && typeof body.budget === 'object' ? body.budget : null;
    const next = { ...mine };
    if (joinedAs) {
      delete next.joined;
      if (!next.name) next.name = body.name;
      setJoinedAs(null);
      setJoinedInApp(false);
      setEditingName(false);
      hush('rsvp');
    }
    if (body.isHost === true) next.host = true;
    else delete next.host;
    if (status) next.status = status;
    if (body.status === 'none') delete next.status;
    // Last week's vote went with last week's answer.
    if (body.status === 'none' || askedAgain) delete next.vote;
    // The server's word is about the date the plan is on now. A guest whose plan was moved a little
    // keeps the time they answered to, and is told the new one.
    if (body.isHost === true || otherWeek || body.status === 'none') {
      next.when = (flock && flock.when) || null;
      next.place = settledPlace;
    }
    // The date they had answered for, for as long as it has not come and they are asked about another.
    if (otherWeek && body.status === 'none') next.off = mine.when;
    else if (status) delete next.off;
    if (typeof body.reconfirmed === 'boolean') next.reconfirmed = body.reconfirmed;
    if (me) {
      if (me.userSubmitted === true) {
        const own = Number(me.userAmount);
        next.budget = me.userSkipped === true || !Number.isFinite(own)
          ? { amount: null, skipped: true }
          : { amount: own, skipped: false };
      } else {
        delete next.budget;
      }
    }
    const merged = votedAs(next, body.vote);
    setGuest(merged);
    writeStore(storageKey, merged);
    if (me) {
      // The band, or null. Null here IS the answer (not in, not settled, or
      // fewer than three sharers), so it replaces rather than being ignored.
      const band = Number(me.ceiling);
      setCeiling(me.ceiling !== null && me.ceiling !== undefined && Number.isFinite(band) ? band : null);
    }
    setData((d) => {
      if (!d) return d;
      const out = { ...d };
      if (me) {
        const was = d.budget && typeof d.budget === 'object' ? d.budget : {};
        out.budget = {
          ...was,
          enabled: true,
          context: typeof me.context === 'string' ? me.context : (was.context || null),
          locked: me.locked === true,
          submissionCount: countOf(me.submissionCount, was.submissionCount),
          totalMembers: countOf(me.totalMembers, was.totalMembers),
          isReady: me.isReady === true,
        };
      }
      // Present on every reply from a server that has the route: the open block, or null
      // once the window has closed.
      if ('reconfirm' in body) {
        out.reconfirm = (body.reconfirm && typeof body.reconfirm === 'object' && body.reconfirm.open === true)
          ? body.reconfirm : null;
      }
      return out;
    });
  };

  // The host, on another phone or in another browser: their identity takes the place of any other here.
  const comeAsHost = async () => {
    if (busy) return;
    setBusy({ kind: 'plan', key: 'host' });
    hush('brought');
    const r = await post('me', { guestToken: brought });
    setBusy(null);
    if (r.status === 200 && !r.torn && r.body.isHost === true) {
      const { name: hostName, status, vote } = r.body;
      const next = votedAs({
        guestToken: brought, name: hostName, host: true, when: (flock && flock.when) || null, place: settledPlace,
        ...(status === 'in' || status === 'out' ? { status } : {}),
      }, vote);
      clearStore(pendingKey);
      writeStore(storageKey, next);
      setGuest(next);
      setIsHost(true);
      setStartedHere(true);
      setEditingName(false);
      setBrought(null);
      hush('rsvp');
      cameAsHost.current = true;
      return;
    }
    if (r.status === 200 || r.status === 403) {
      setBrought(null);
      complain('rsvp', "That link for the host doesn't work anymore.");
      return;
    }
    complain('brought', failureText(r, 'That did not open. Try again.'));
  };

  // The question above goes with its buttons, so focus moves to what it opened.
  useEffect(() => {
    if (!cameAsHost.current || !hostBandRef.current) return;
    cameAsHost.current = false;
    hostBandRef.current.focus();
  }, [guest, isHost]);

  // The public preview carries what anyone with the link may see.
  const planWhen = (flock && flock.when) || null;
  useEffect(() => {
    if (phase !== 'ready' || !serverHasMe) return undefined;
    const guestToken = (guest || joinedAs || {}).guestToken;
    if (!guestToken || (meAskedFor.current === guestToken && meAskedWhen.current === planWhen && meAskedSet.current === budgetSet)) return undefined;
    meAsked(guestToken);
    meAskedAt.current = Date.now();
    const seq = stateSeq.current;
    let stale = false;
    let landed = false;
    (async () => {
      const r = await post('me', { guestToken });
      landed = true;
      if (stale || seq !== stateSeq.current) return;
      if (saysJoined(r)) {
        retireToApp(guestToken);
        return;
      }
      if (leftInApp(r)) {
        // Another tab may have answered again since, and that answer is this browser's now.
        const now = readStore(storageKey);
        const newer = now && now.guestToken && now.guestToken !== guestToken && now.joined !== true ? now : null;
        dropIdentity(true);
        hush('rsvp');
        if (newer) {
          writeStore(storageKey, newer);
          setGuest(newer);
          setEditingName(false);
        }
        return;
      }
      if (r.status === 403) {
        dropIdentity(true);
        complain('rsvp', 'Your earlier answer is not on this plan anymore. Answer again if you are coming.');
        return;
      }
      if (r.status < 200 || r.status >= 300 || r.torn) return;
      if (r.body.budget) meAskedSet.current = r.body.budget.locked === true;
      mergeMe(r.body);
    })();
    return () => {
      stale = true;
      if (!landed && meAskedFor.current === guestToken) meAskedFor.current = null;
    };
  }, [phase, serverHasMe, guest, joinedAs, token, visit, planWhen, budgetSet]); // eslint-disable-line react-hooks/exhaustive-deps

  // Stash the token, then hand the browser to the app's signup entry. An answer that has just
  // finished passes what it left: the identity it made, or null when the server refused the old one.
  const goJoin = (where, settled) => {
    const stored = joinedEntry(storageKey) ? null : readStore(storageKey);
    const fresh = settled === undefined ? stored : settled;
    const held = settled === undefined ? guest : settled;
    // Only the sign-up form starts with their name; a sign-in leaves none behind for someone else's sign-up.
    const joinName = where === '/signup' ? (fresh && fresh.name) || (held && held.name) : '';
    // A reply lost on the way may still have been saved, so the identity it went out with goes too.
    const carried = (fresh && fresh.guestToken) || (held && held.guestToken) || (readStore(pendingKey) || {}).guestToken;
    // Only the host's band is on the page while they are hosting, so this is its button.
    stashInvite(token, flockName, carried, joinName, hosting);
    trackGuest((api) => api.trackInviteHandoffStarted(where));
    window.location.assign(where);
  };

  // A Join tapped while an answer is on its way waits for it, so it carries the identity that answer makes.
  const joinWhenAnswered = (where) => {
    if (busy && busy.kind === 'rsvp') joinAfterAnswer.current = where;
    else goJoin(where);
  };

  const submitRsvp = async (status, carried = null, tried = [], startNew = false) => {
    if (busy && !carried) return;
    if (!carried && !startNew && joinedElsewhere()) return null;
    const typed = (editingName || !guest ? name : (guest.name || '')).trim();
    if (!typed) {
      setNameProblem(true);
      complain('rsvp', 'Put your name in first so they know who answered.');
      if (nameRef.current) nameRef.current.focus();
      return;
    }
    setNameProblem(false);
    setBusy({ kind: 'rsvp', key: status });
    setPendingRsvp(status); // optimistic: the choice reads as made immediately
    hush('rsvp');

    const held = startNew ? null : carried || (guest && guest.guestToken) || (readStore(storageKey) || {}).guestToken;
    let pending = null;
    if (!held) {
      pending = (readStore(pendingKey) || {}).guestToken || mintGuestToken();
      if (pending) writeStore(pendingKey, { guestToken: pending });
    }

    const r = await post('rsvp', {
      name: typed,
      status,
      ...(weekly ? { when: flock.when } : {}),
      ...(startNew ? { guestToken: pending || undefined } : {
        guestToken: carried || (guest && guest.guestToken) || (readStore(storageKey) || {}).guestToken || pending || undefined,
      }),
    });
    const body = r.body;

    setBusy(null);

    // "Someone already answered as that name": if this device answered under an earlier
    // link to the same plan, that identity is the answer, and it is resent.
    if (r.status === 409 && body && body.code === 'NAME_TAKEN' && tried.length < 3) {
      const remembered = carriedIdentityFor(typed, storageKey, tried);
      if (remembered) return submitRsvp(status, remembered, [...tried, remembered]);
    }

    if (r.status === 404) {
      setPendingRsvp(null);
      claim();
      setPhase('gone');
      return;
    }
    if (saysJoined(r)) {
      setPendingRsvp(null);
      retireToApp(held || pending, true);
      return null;
    }
    // The tap still counts: it goes again as a new guest's answer under the same name.
    if (!startNew && leftInApp(r)) {
      dropIdentity();
      setName(typed);
      return submitRsvp(status, null, tried, true);
    }
    const askForAnotherName = () => {
      setName(typed);
      setEditingName(true);
      setNameProblem(true);
      setTimeout(() => nameRef.current && nameRef.current.focus(), 0);
    };
    if (r.status === 403 && body.code === 'NAME_NOT_ALLOWED') {
      // Only the name was refused, so an answer they already have stays theirs.
      setPendingRsvp(null);
      complain('rsvp', failureText(r, 'That name did not go through. Try a different one.'));
      askForAnotherName();
      return null;
    }
    if (r.status === 403) {
      // The RSVP behind this token was removed.
      setPendingRsvp(null);
      startOver();
      complain('rsvp', body.error || 'That did not go through. Try a different name.');
      return null;
    }
    if (r.status === 409) {
      // The page is still showing the flock it loaded, so every control under this one is
      // now offering something the server will refuse the same way.
      setPendingRsvp(null);
      const theirs = !isHost && data && data.unclaimed === true && sameGuestName(nameShown(typed, []), host);
      complain('rsvp', `${body.error || 'This plan is not taking answers anymore.'}${body.nameTaken && theirs ? ' Started this plan? On the phone you used, tap "Copy a link for my other phone" and open it here.' : ''}`);
      if (body.nameTaken) askForAnotherName();
      load({ quiet: true });
      return;
    }
    // NO_REACH and TOO_SLOW are 0 and -1, so this one bound covers every real
    // refusal and both of the answers that were never an answer.
    if (r.status < 200 || r.status >= 300 || r.torn) {
      setPendingRsvp(null);
      complain('rsvp', failureText(r, 'Your answer did not save. Try again.'));
      return;
    }

    if (!body.guestToken) {
      // A 2xx with no identity in it would leave them unable to vote and unable
      // to edit, silently re-creating a guest row on every tap.
      setPendingRsvp(null);
      complain('rsvp', 'Your answer did not save properly. Try that again.');
      return;
    }

    trackGuest((api) => api.trackGuestRsvp(status));
    // Whoever is in is asked about once more when the budget is set, for its number.
    if (!carried) meAsked(body.guestToken, undefined, status === 'out' && budgetSet);
    // The same row, re-answered: a budget answer survives a change of answer on the
    // server, so it survives here.
    const sameRow = !!(guest && guest.guestToken === body.guestToken);
    const next = {
      guestToken: body.guestToken,
      name: typed,
      status,
      when: (flock && flock.when) || null,
      place: settledPlace,
      vote: startNew || askedAgain ? undefined : guest && guest.vote,
      ...(sameRow && guest.host === true ? { host: true } : {}),
      ...(sameRow && guest.budget ? { budget: guest.budget } : {}),
      ...(sameRow && guest.reconfirmed && guest.status === 'in' && status === 'in' ? { reconfirmed: true } : {}),
    };
    setGuest(next);
    writeStore(storageKey, next);
    clearStore(pendingKey);
    setPendingRsvp(null);
    setEditingName(false);
    setFeedback({ where: 'rsvp', kind: 'note', text: '', answer: status === 'in' ? 'in' : 'out' });
    const read = load({ quiet: true });
    // The read redraws the page, which stops a scroll on its way. Somebody changing their name stays at it.
    if (status === 'in' && !next.vote && !settled && !onePlace && !joinAfterAnswer.current && !(editingName && said)) {
      Promise.race([read, new Promise((done) => { setTimeout(done, 800); })]).then(() => setTimeout(showPlaces, 60));
    }
    return next;
  };

  // On a phone the places are below the answer that asks for one.
  const showPlaces = () => {
    const head = voteHeadRef.current;
    if (!head || !head.scrollIntoView || head.closest('section').getBoundingClientRect().bottom <= window.innerHeight) return;
    head.scrollIntoView({ block: 'start', behavior: stillness() ? 'auto' : 'smooth' });
  };

  const answer = async (status) => {
    // A second answer while one is on its way does nothing, so it cannot let a waiting Join go early.
    if (busy) return;
    let settled;
    try {
      settled = await submitRsvp(status);
    } finally {
      const where = joinAfterAnswer.current;
      joinAfterAnswer.current = null;
      if (where) goJoin(where, settled);
    }
  };

  // `isNew` is a place typed here: the vote for it puts it up.
  const submitVote = async (venueName, isNew = false) => {
    if (busy) return;
    if (!canVote || joinedElsewhere()) return;
    setBusy({ kind: 'vote', key: venueName });
    if (!isNew) setPendingVote(venueName); // optimistic: "Your vote" moves on the tap
    hush('vote');

    const r = await post('vote', { guestToken: guest.guestToken, ...(isNew ? { place: venueName } : { venueName }) });
    const body = r.body;

    setBusy(null);
    // Every branch below but the last is a refusal, and the vote that shows goes back to
    // the one the server holds.
    setPendingVote(null);

    if (lostAnswer(r, ', then vote.')) return;
    if (r.status === 409 && body.code === 'NOT_IN') {
      markOut();
      complain('vote', "Tap I'm in first. The vote only counts people who are going.");
      return;
    }
    if (r.status === 409) {
      complain('vote', body.error || 'This plan is not taking votes anymore.');
      load({ quiet: true });
      return;
    }
    if (r.status === 400 && isNew) {
      complain('vote', failureText(r, 'That place did not go up. Try again.'));
      return;
    }
    if (r.status === 400) {
      complain('vote', 'That place is not on the list anymore. Getting the current options.');
      load({ quiet: true });
      return;
    }
    if (r.status < 200 || r.status >= 300 || r.torn) {
      complain('vote', failureText(r, 'Your vote did not save. Try again.'));
      return;
    }

    claim();
    if (Array.isArray(body.venues)) {
      // Their own vote moves no row from under the finger either.
      setHoldOrder(true);
      setData((d) => ({ ...d, venues: body.venues }));
    }
    trackGuest((api) => api.trackGuestVenueVote());
    // The plan may have had the place already, under its own spelling.
    const picked = isNew && typeof body.venueName === 'string' && body.venueName ? body.venueName : venueName;
    const next = votedAs(guest, picked);
    setGuest(next);
    writeStore(storageKey, next);
    if (isNew) setPlaceText('');
    say('vote', `Counted. You picked ${String(picked).replace(/\.+$/, '')}.`);
    load({ quiet: true, still: true });
  };

  const suggestPlace = (e) => {
    e.preventDefault();
    const typed = placeText.trim();
    if (!typed) {
      if (placeRef.current) placeRef.current.focus();
      return;
    }
    const listed = venues.find((v) => samePlace(v.venue_name, typed));
    if (listed) setPlaceText('');
    submitVote(listed ? listed.venue_name : typed, !listed);
  };

  // A number, or a skip, into the same pipe a member's answer takes (routes/guest.js runs
  // routes/budget.js's own settle after its upsert).
  const submitBudget = async (skipped) => {
    if (busy) return;
    if (!answered || closed || joinedElsewhere()) return;
    let amount = null;
    if (!skipped) {
      const typed = budgetText.trim();
      amount = Number(typed);
      if (!typed || !Number.isFinite(amount) || amount < AMOUNT_MIN || amount > AMOUNT_MAX) {
        // Marked and described the way the name field is, so the complaint
        // reads as the field's own and not as a line somewhere below it.
        setBudgetProblem(true);
        complain('budget', typed
          ? 'Amount must be between $0.01 and $10,000.'
          : 'Put an amount in first, or skip.');
        if (budgetRef.current) budgetRef.current.focus();
        return;
      }
      amount = Math.round(amount * 100) / 100;
    }
    setBudgetProblem(false);
    setBusy({ kind: 'budget', key: skipped ? 'skip' : 'amount' });
    hush('budget');

    const r = await post('budget', skipped
      ? { guestToken: guest.guestToken, amount: 0, skipped: true }
      : { guestToken: guest.guestToken, amount });
    const body = r.body;

    setBusy(null);

    if (lostAnswer(r, ', then the budget.')) return;
    if (r.status === 409 && body.code === 'NOT_IN') {
      markOut();
      complain('budget', "Tap I'm in first. The budget only counts people who are going.");
      return;
    }
    if (r.status === 409 && body.code === 'BUDGET_LOCKED') {
      // Settled between the load and the tap. Said in words, as the member
      // door says it, and the refresh brings the count the settle produced.
      setData((d) => (d && d.budget && typeof d.budget === 'object'
        ? { ...d, budget: { ...d.budget, locked: true } } : d));
      complain('budget', 'The group budget is already set.');
      load({ quiet: true });
      return;
    }
    if (r.status === 409) {
      // FLOCK_CLOSED, or the plan finishing between the load and the tap. The
      // refresh flips the page into its closed shape, as the RSVP's does.
      complain('budget', body.error || 'This plan is not taking answers anymore.');
      load({ quiet: true });
      return;
    }
    if (r.status < 200 || r.status >= 300 || r.torn) {
      complain('budget', failureText(r, 'Your answer did not save. Try again.'));
      return;
    }

    // Claimed, as the vote is: this replaces the count in place, and the
    // refresh the RSVP started may still be in the air with the old one.
    claim();
    meAskedSet.current = body.budgetLocked === true;
    const next = {
      ...guest,
      budget: skipped ? { amount: null, skipped: true } : { amount, skipped: false },
    };
    setGuest(next);
    writeStore(storageKey, next);
    setData((d) => {
      if (!d) return d;
      const was = d.budget && typeof d.budget === 'object' ? d.budget : {};
      return {
        ...d,
        budget: {
          ...was,
          enabled: true,
          submissionCount: countOf(body.submissionCount, was.submissionCount),
          totalMembers: countOf(body.totalMembers, was.totalMembers),
          isReady: body.isReady === true,
          locked: body.budgetLocked === true,
        },
      };
    });
    const band = Number(body.ceiling);
    if (body.ceiling !== null && body.ceiling !== undefined && Number.isFinite(band)) setCeiling(band);
    setBudgetEditing(false);
    setBudgetText('');
    say('budget', skipped
      ? 'Skipped. You will not count toward the group number.'
      : 'Saved. Nobody sees your amount, only the group number once there is one.');
    load({ quiet: true });
  };

  // The reply carries the new count; the roster's marks and the count both move on screen
  // at once, and the quiet refresh that follows brings everyone else's.
  const submitReconfirm = async () => {
    if (busy) return;
    if (!answered || closed || !reconfirm || joinedElsewhere()) return;
    setBusy({ kind: 'reconfirm', key: 'me' });
    hush('reconfirm');

    const r = await post('reconfirm', { guestToken: guest.guestToken });
    const body = r.body;

    setBusy(null);

    if (lostAnswer(r, ' first.')) return;
    if (r.status === 409 && body.code === 'NOT_IN') {
      markOut();
      complain('reconfirm', body.error || "You're down as out. Tap I'm in first if that changed.");
      return;
    }
    if (r.status === 409 && body.code === 'NOT_OPEN') {
      complain('reconfirm', 'That question has closed. Here is the plan as it stands.');
      load({ quiet: true });
      return;
    }
    if (r.status === 409) {
      complain('reconfirm', body.error || 'This plan is not taking answers anymore.');
      load({ quiet: true });
      return;
    }
    if (r.status < 200 || r.status >= 300 || r.torn) {
      complain('reconfirm', failureText(r, 'That did not save. Try again.'));
      return;
    }

    claim();
    const next = { ...guest, reconfirmed: true };
    setGuest(next);
    writeStore(storageKey, next);
    setData((d) => {
      if (!d) return d;
      const was = d.reconfirm && typeof d.reconfirm === 'object' ? d.reconfirm : {};
      return {
        ...d,
        reconfirm: {
          ...was,
          open: true,
          count: countOf(body.count, was.count),
          total: countOf(body.total, was.total),
          deadline: body.deadline || was.deadline || null,
        },
        // This guest's own row, marked now rather than when the refresh
        // lands, so the list and the line above it agree at once.
        people: Array.isArray(d.people)
          ? d.people.map((p) => (
            p && p.kind === 'guest' && sameGuestName(p.name, guest.name) ? { ...p, reconfirmed: true } : p
          ))
          : d.people,
      };
    });
    say('reconfirm', `Counted.${seenBy ? ` ${seenBy} can see you're still in.` : ''}`);
    load({ quiet: true });
  };

  // The host changes the plan itself. `where` is the line that says what went wrong. Resolves to
  // the plan as it now stands, or null when nothing was saved.
  const changePlan = async (change, where) => {
    if (busy || !answered) return null;
    setBusy({ kind: 'plan', key: 'plan' });
    hush(where);

    const r = await post('plan', { guestToken: guest.guestToken, ...change });

    setBusy(null);

    if (r.status === 404 || r.status === 409 || r.status === 403) {
      complain(where, (r.status !== 404 && r.body.error) || 'That did not save. Try again.');
      // A link that has closed says so on its own screen.
      load(r.status === 404 ? { back: true } : { quiet: true });
      return null;
    }
    if (r.status < 200 || r.status >= 300 || r.torn || !r.body.flock) {
      complain(where, failureText(r, 'That did not save. Try again.'));
      // A place it was refused may have gone from the list since.
      if (r.status === 400) load({ quiet: true });
      return null;
    }

    claim();
    const { flock: plan, venues: places, vote } = r.body;
    const from = eventDate ? eventDate.getTime() : 0;
    const to = (parseWhen(plan.when) || 0).valueOf();
    // Their own answer goes with the plan, and to another week as the server took it there.
    const next = { ...guest, when: plan.when || null, place: placeOf(plan) };
    meAsked(guest.guestToken, next.when);
    if (to !== from) delete next.reconfirmed;
    if (weekly && Math.abs(to - from) >= OTHER_WEEK_MS && next.status === 'out') delete next.status;
    const mine = votedAs(next, vote);
    setGuest(mine);
    writeStore(storageKey, mine);
    setData((d) => (d && d.flock ? {
      ...d,
      ...(Array.isArray(places) ? { venues: places } : {}),
      flock: {
        ...d.flock, when: plan.when, chosenVenue: plan.chosenVenue, status: plan.status, weekly: weeklyOf(plan), deal: plan.deal,
      },
    } : d));
    load({ quiet: true });
    return plan;
  };

  const closeChanges = () => {
    const from = changing && changeRefs[changing].current;
    setChanging(null);
    if (from) from.focus();
  };
  const saveChanges = async (change) => {
    if (Object.keys(change).length === 0) { closeChanges(); return; }
    if (await changePlan(change, 'change')) {
      closeChanges();
      say('host', 'Saved. Send the link again so your group sees it.');
    }
  };
  const skipWeek = async () => {
    // With the date it is for, so a tap sent twice skips one week.
    const plan = await changePlan({ change: 'skip', when: flock.when }, 'change');
    if (!plan) return;
    closeChanges();
    say('host', `The next one is ${planDay(parseWhen(plan.when))}. Everybody answers again.`);
  };
  const cancelPlan = async () => {
    cancelling.current = true;
    if (!await changePlan({ change: 'off' }, 'change')) cancelling.current = false;
  };
  const removePlace = async (name) => {
    if (!await changePlan({ remove: name }, 'vote')) return;
    say('vote', `${name} is off the list.${people.length > 1 ? ' Send the link again so your group sees it.' : ''}`);
    // Its row went with the button, so focus moves to the heading over the list.
    if (voteHeadRef.current) voteHeadRef.current.focus();
  };
  const lockIn = async (place) => {
    if (await changePlan({ place }, 'vote')) {
      say('vote', place ? 'Locked in. Send the link again so your group sees it.' : 'The vote is open again. Send the link again so your group sees it.');
      // Of several places offered, the button tapped may be gone. With no votes in, opening the vote
      // again leaves none to lock in.
      if (!place) voteHeadRef.current.focus({ preventScroll: true });
      else if (lockRef.current) lockRef.current.focus();
    }
  };

  // The host's switch between once and every week, in the zone this browser is on.
  const submitWeekly = async () => {
    if (busy || !answered) return;
    const on = !weekly;
    setBusy({ kind: 'weekly', key: on ? 'on' : 'off' });
    hush('host');

    const r = await post('weekly', { guestToken: guest.guestToken, weekly: on, ...(on ? { zone: browserZone() } : {}) });

    setBusy(null);

    if (r.status === 404) { claim(); setPhase('gone'); return; }
    if (r.status === 409 || r.status === 403) {
      complain('host', r.body.error || 'This plan is over.');
      load({ quiet: true });
      return;
    }
    if (r.status < 200 || r.status >= 300 || r.torn) {
      complain('host', failureText(r, 'That did not save. Try again.'));
      return;
    }

    claim();
    const next = weeklyOf(r.body);
    setData((d) => (d && d.flock ? { ...d, flock: { ...d.flock, weekly: next } } : d));
    say('host', next
      ? `This link is good for every ${weekdayOf(next)} now. Everybody answers again each week.`
      : `On ${planDay(eventDate)} only.`);
    load({ quiet: true });
  };

  // The path the page was opened on, so a /w/ link is never handed on as an /i/ one.
  const planLink = `${window.location.origin}/${linkPath}/${encodeURIComponent(token)}`;
  const putOnClipboard = async (link, done, refused) => {
    try {
      await copyText(link);
      say('host', done);
    } catch {
      complain('host', refused);
    }
  };
  const copyLink = () => putOnClipboard(planLink, 'Link copied. Paste it in your group chat.', 'That did not copy. Select the link above and copy it.');

  // ---------------------------------------------------------------- states

  if (phase === 'loading') {
    return (
      <Shell>
        <p className="gi-sr" role="status">Loading the plan.</p>
        <span className="gi-skel gi-skel-h1" />
        <span className="gi-skel gi-skel-meta" />
        <span className="gi-skel gi-skel-row" />
        <span className="gi-skel gi-skel-row" />
        <span className="gi-skel gi-skel-block" />
      </Shell>
    );
  }

  if (phase !== 'ready') {
    const copy = {
      gone: {
        title: 'This invite has closed',
        lead: 'The plan may have been called off or already be over. Invite links also stop working after a couple of weeks, or when part of the link is missing.',
        help: 'Ask whoever sent it to share the plan with you again.',
        retry: false,
      },
      badlink: {
        title: "That link isn't complete",
        lead: 'Invite links break when only part of the message gets copied.',
        help: 'Open it straight from the message they sent you, or ask them to send it again.',
        retry: false,
      },
      slow: {
        title: 'Too many tries from here',
        lead: 'Your network has asked for this page a lot in a short time.',
        help: 'Wait a minute and load it again. Nothing is wrong with the link.',
        retry: true,
      },
      stalled: {
        title: 'That took too long',
        lead: 'The request went out and nothing came back in time. In a crowded room, the network is usually what failed.',
        help: 'Try it again. It normally lands on the second go.',
        retry: true,
      },
      blocked: {
        title: 'This network answered instead of Flock',
        lead: 'Something on this connection replied instead. Wifi that makes you sign in on a web page does exactly this.',
        help: 'Open the sign-in page for this wifi, or switch to cellular data, then try again.',
        retry: true,
      },
      error: {
        title: "We couldn't load this invite",
        lead: 'Either your connection dropped or Flock is having a problem.',
        help: 'The link is probably fine. Try it again.',
        retry: true,
      },
    }[phase];

    // Whoever started a plan that is still ahead has a link to send, whether or not its page opens.
    const { plan: started } = readStore(storageKey) || {};
    const startedAt = parseWhen(started && started.when);
    if (startedHere && copy.retry && startedAt && !isOver(startedAt)) {
      return (
        <Shell>
          <header className="gi-header">
            <h1 ref={deadEndRef} tabIndex={-1}>Your plan is saved</h1>
            <p className="gi-meta">{`It did not open here just now. ${copy.lead} ${copy.help}`}</p>
            <p className="gi-row">
              <button type="button" className="gi-btn gi-btn-strong" onClick={() => load({ showLoading: true })}>Try again</button>
            </p>
          </header>
          <div className="gi-join gi-host" role="region" aria-labelledby="gi-host-h">
            <div className="gi-join-body">
              <h2 id="gi-host-h">Send this link to your group</h2>
              <PlanLinkText link={planLink} />
              <div className="gi-host-row">
                <button type="button" className="gi-join-btn" onClick={copyLink}>Copy link</button>
              </div>
              <Feedback where="host" feedback={feedback} />
            </div>
          </div>
        </Shell>
      );
    }

    return (
      <Shell>
        <header className="gi-header">
          {/* tabIndex -1 so the effect above can put focus here when the page
              swaps itself out. It is not in the Tab order. */}
          <h1 ref={deadEndRef} tabIndex={-1}>{copy.title}</h1>
          <p className="gi-meta">{copy.lead}</p>
        </header>
        <section className="gi-sec">
          <p>{copy.help}</p>
          {copy.retry && (
            <p className="gi-row">
              <button type="button" className="gi-btn gi-btn-strong" onClick={() => load({ showLoading: true })}>
                Try again
              </button>
            </p>
          )}
          <p>
            Flock is a free app for sorting out where a group is going.{' '}
            <a href="/">See what it does</a>.
          </p>
        </section>
        <footer className="gi-footer">
          <p>Flock {DOT} <a href="/">flockcorp.com</a></p>
        </footer>
      </Shell>
    );
  }

  // ---------------------------------------------------------------- the plan

  const when = whenLabel(eventDate);
  const going = Number(data && data.going) || 0;
  // The server's answer to "can a NEW account still be admitted", which is a different
  // question from "is this plan closed".
  const atCapacity = !!(data && data.full === true);
  const guestsFull = !!(data && data.guestsFull === true);
  // Started on the website and not yet kept by an account: only its host can move it into the
  // app, so nobody else is offered the join.
  const unclaimed = !!(data && data.unclaimed === true);
  const theirPlan = unclaimed && isHost;
  const hosting = theirPlan && !closed;
  // A server from before the weekly plan sends no such field, and has no route for either.
  const hasWeekly = !!eventDate && flock.weekly !== undefined;
  const repeats = busy && busy.kind === 'weekly' ? busy.key === 'on' : !!weekly;
  const night = eventDate ? nightOf(eventDate) : null;
  const lastOfYear = !!night && night.getMonth() === 11 && night.getDate() === 31;
  const showRepeat = hosting && answered && hasWeekly && (!!weekly || (browserZone() !== null && !lastOfYear));
  const showCalendar = hasWeekly && !closed && (hosting || rsvpStatus === 'in')
    && (!!weekly || eventDate.getTime() > Date.now()) && !inAppBrowser();
  const canChange = hosting && answered && !!eventDate;
  const changeButton = (what, name) => canChange && (
    <button
      type="button" ref={changeRefs[what]} className="gi-fact-link hit44" aria-label={name}
      aria-expanded={changing === what} aria-controls="gi-change"
      aria-disabled={changing !== null && busy !== null}
      onClick={() => {
        // The form stays while its save is on the way, to say so if that fails.
        if (changing && busy) return;
        hush('change');
        setChanging(changing === what ? null : what);
      }}
    >
      Change
    </button>
  );
  // What the host is offered to lock in: the places in the lead, their own vote first among equals.
  // While nobody has voted, only a place that is up alone.
  const inTheLead = topVotes > 0 || venues.length === 1 ? venues.filter((v) => v.votes === topVotes) : [];
  const toLock = [
    ...inTheLead.filter((v) => v.venue_name === myVote), ...inTheLead.filter((v) => v.venue_name !== myVote),
  ].slice(0, LOCKS_SHOWN);
  const thePick = flock.chosenVenue ? there[flock.chosenVenue] : null;
  // Its line and link come a second after the page. Their room is there from the first, or the send
  // buttons would move down under a thumb.
  const pickIsComing = !thePick && lookedUp !== inFull && IN_FULL.test(flock.chosenVenue || '');
  const pickDeal = flock.chosenVenue && !closed ? dealOf(flock.deal) || (venues.find(isThePick) || {}).deal : null;
  const pickMaps = closed ? [] : mapsOf(flock.chosenVenue);
  // The same plan for its next such day, filled in on /start. New Year's Eve has no next week.
  const again = finished && !calledOff && !inApp && eventDate && !lastOfYear ? `/start#${new URLSearchParams({
    plan: flockName,
    on: WEEKDAYS[nightOf(eventDate).getDay()].slice(0, 3).toLowerCase(),
    at: `${String(eventDate.getHours()).padStart(2, '0')}:${String(eventDate.getMinutes()).padStart(2, '0')}`,
    ...(flock.chosenVenue ? { where: flock.chosenVenue } : {}),
  })}` : null;
  const showNameField = !guest || editingName;
  // A new name for an answer already given goes with that answer.
  const renaming = editingName && said;
  const shown = allNames ? people : people.slice(0, ROSTER_SHOWN);
  const hidden = people.length - shown.length;

  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const copyHostLink = () => putOnClipboard(
    hostLinkFor(planLink, guest.guestToken),
    'Copied. Keep this one for yourself: it changes the plan from any phone.',
    'That did not copy. Try it in your own browser.',
  );
  const spot = (settledPlace || '').split(',')[0];
  const shareLink = async () => {
    try {
      await navigator.share({
        title: flockName || 'Flock',
        text: `${flockName || 'A plan'}${weekly
          ? `, every ${weekdayOf(weekly)} at ${hourSaid(choiceOfClock(weekly.time)).replace(/^[NM]/, (first) => first.toLowerCase())}`
          : when ? `, ${when}` : ''}${spot && !flockName.toLowerCase().includes(spot.toLowerCase()) ? ` at ${spot}` : ''}. Say if you're in, no app needed.`,
        url: planLink,
      });
      say('host', 'Answers show up on this page.');
    } catch (e) {
      if (e && e.name === 'AbortError') return; // closed the share sheet
      copyLink();
    }
  };

  return (
    <Shell>
      <header className="gi-header">
        <p className="gi-eyebrow">{theirPlan || kept ? 'Your plan' : host ? `${host} invited you to` : 'You are invited to'}</p>
        <h1>{flockName || 'A plan with friends'}</h1>

        <div className="gi-facts">
          <Fact glyph="calendar" label="When">
            <span>{when ? `${dotHeld(when)}${weekly ? ', every\u00a0week' : ''}` : 'Not set yet'}</span>
            {(showCalendar || canChange) && (
              <span className="gi-fact-links">
                {showCalendar && (
                  <a className="gi-fact-link hit44" href={`${API}/api/guest/${encodeURIComponent(token)}/calendar`}>
                    Add to calendar
                  </a>
                )}
                {changeButton('when')}
              </span>
            )}
          </Fact>
          <Fact glyph="mapPin" label="Where">
            <span>{settled && flock.chosenVenue
              ? flock.chosenVenue
              : flock.chosenVenue
                // A host can set a venue at creation, before a single vote exists, so an
                // unconfirmed one is a proposal and is named as one.
                ? `${flock.chosenVenue}${closed || onePlace ? '' : aheadOfThePick ? ` for now. ${aheadOfThePick}` : ', if the vote holds'}`
                : closed
                  ? 'Never settled'
                  : venues.length > 0 ? 'Up for a vote' : 'Not decided yet'}</span>
            {!flock.chosenVenue && !closed && venues.slice(0, WHERE_SHOWN).map((v) => (
              <span key={v.venue_name} className="gi-fact-what">{v.votes > 0 ? `${v.venue_name}, ${votesOf(v)}` : v.venue_name}</span>
            ))}
            {!flock.chosenVenue && !closed && venues.length > WHERE_SHOWN && (
              <span className="gi-fact-what">{`and ${venues.length - WHERE_SHOWN} more`}</span>
            )}
            {(thePick || pickIsComing) && <span className="gi-fact-what">{thePick ? thePick.line : '\u00a0'}</span>}
            {pickDeal && <span className="gi-fact-what"><Deal deal={pickDeal} /></span>}
            {(pickMaps.length > 0 || canChange) && (
              <span className="gi-fact-links">
                {pickMaps.map(({ app, label, url }) => (
                  <a key={app} className="gi-fact-link hit44" target="_blank" rel="noreferrer" href={url}>{label}</a>
                ))}
                {thePick && <a className="gi-fact-link hit44" target="_blank" rel="noreferrer" href={thePick.href}>{thePick.site}</a>}
                {pickIsComing && <span className="gi-fact-link gi-fact-coming" aria-hidden="true">Details</span>}
                {changeButton('where', 'Change the place')}
              </span>
            )}
          </Fact>
        </div>
        {canChange && changing && (
          <PlanChanges
            id="gi-change"
            eventDate={eventDate}
            day={planDay(eventDate)}
            about={changing}
            typed={venues.length === 0 || (venues.length === 1 && isThePick(venues[0]))}
            at={flock.chosenVenue || ''}
            places={venues.map((v) => v.venue_name)}
            pick={(settled && (venues.find(isThePick) || {}).venue_name) || ''}
            weekly={!!weekly}
            busy={busy !== null}
            onSave={saveChanges}
            onClose={closeChanges}
            onSkip={skipWeek}
            onCancel={cancelPlan}
            onProblem={(text) => complain('change', text)}
          >
            <Feedback where="change" feedback={feedback} />
          </PlanChanges>
        )}
      </header>

      {brought && unclaimed && !closed && brought !== (guest && guest.guestToken) && (
        <div className="gi-notice" role="group" aria-labelledby="gi-brought">
          <p id="gi-brought"><strong>{`This is ${host ? `${host}'s` : "the host's"} own link. It changes the plan.`}</strong></p>
          <div className="gi-row">
            <button type="button" className="gi-btn gi-btn-strong" onClick={comeAsHost} aria-disabled={busy !== null}>
              {host ? `I'm ${host}` : "I'm the host"}
            </button>
            <button type="button" className="gi-btn" onClick={() => { setBrought(null); hush('brought'); }}>I'm not</button>
          </div>
          <Feedback where="brought" feedback={feedback} />
        </div>
      )}

      {/* ---------------------------------------------------- the host's band */}
      {/* A div, so the roster below stays the page's first section. */}
      {hosting && (
        <div className="gi-join gi-host" role="region" aria-labelledby="gi-host-h">
          <div className="gi-join-body">
            <h2 id="gi-host-h" ref={hostBandRef} tabIndex={-1}>Send this link to your group</h2>
            <PlanLinkText link={planLink} />
            <div className="gi-host-row">
              <button type="button" className="gi-join-btn" onClick={copyLink}>Copy link</button>
              {canShare && (
                <button type="button" className="gi-host-btn" onClick={shareLink}>Share</button>
              )}
            </div>
            <Feedback where="host" feedback={feedback} />
            {showRepeat && (
              <button
                type="button"
                className="gi-host-btn gi-host-repeat"
                role="switch"
                aria-checked={repeats}
                aria-disabled={busy !== null}
                onClick={submitWeekly}
              >
                <span>{`Repeat every ${weekly ? weekdayOf(weekly) : WEEKDAYS[dayOfPlan(eventDate).getDay()]}`}</span>
                <span className="gi-switch" aria-hidden="true" />
              </button>
            )}
            {/* An account keeps one date, so a plan that repeats is not offered to one. */}
            {!repeats && (
              <button type="button" className="gi-host-btn" onClick={() => joinWhenAnswered('/signup')}>
                Keep this plan with an account
              </button>
            )}
            {answered && (
              <p className="gi-join-alt">
                <button type="button" className="gi-join-link hit44" onClick={copyHostLink}>Copy a link for my other phone</button>
              </p>
            )}
          </div>
        </div>
      )}

      {/* The starter's own plan, kept, or a guest who joined: the app has it, so that is the one
          thing offered. */}
      {inApp && !closed && (
        <div className="gi-notice">
          <p ref={appNoteRef} tabIndex={joinedInApp ? -1 : undefined}><strong>{JOINED_IN_APP_NOTE}</strong></p>
          <p className="gi-row">
            <button type="button" className="gi-btn gi-btn-strong" onClick={() => joinWhenAnswered('/app')}>
              Sign in and open it
            </button>
          </p>
        </div>
      )}

      {closed && (
        <div className="gi-notice">
          <p ref={closedRef} tabIndex={-1}><strong>{calledOff ? 'This plan was called off.' : settled ? 'This one already happened.' : 'This plan is over.'}</strong></p>
        </div>
      )}

      {(timeMoved || placeMoved || askedAgain) && answered && !closed && !inApp && !hosting && (
        <div className="gi-notice" role="status">
          <p>
            <strong>
              {(askedAgain ? [
                weekOff && weekOff > new Date() && weekOff < eventDate && `${planDay(weekOff)} is off.`,
                `Are you in${eventDate ? ` for ${planDay(eventDate)}` : ''}?`,
              ] : [
                timeMoved && (when ? `The time is now ${dotHeld(when)}.` : 'This plan has no set time now.'),
                placeMoved && `It's at ${settledPlace} now.`,
              ]).filter(Boolean).join(' ')}
            </strong>
          </p>
          <div className="gi-row">
            <button type="button" className="gi-btn" onClick={() => answer('in')} aria-disabled={busy !== null}>
              {!askedAgain && guest.status === 'in' ? 'That works' : "I'm in"}
            </button>
            <button type="button" className="gi-btn" onClick={() => answer('out')} aria-disabled={busy !== null}>
              Can't make it
            </button>
          </div>
        </div>
      )}

      {lostPlace && (
        <div className="gi-notice" role="status">
          <p><strong>{`${lostPlace} was taken off the list. Pick another.`}</strong></p>
          <div className="gi-row">
            <button type="button" className="gi-btn" onClick={() => { voteHeadRef.current.focus({ preventScroll: true }); showPlaces(); }}>See the places</button>
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------ roster */}
      <section className="gi-sec" aria-labelledby="gi-who-h">
        {/* Past tense once it is over. "Who is coming" over a plan that was
            called off last week is the page not reading its own data. */}
        <h2 id="gi-who-h">{closed ? 'Who was coming' : 'Who is coming'}</h2>

        {people.length === 0 ? (
          <p className="gi-sub">
            {!hasRoster && going > 0
              ? `${going} ${going === 1 ? 'person is' : 'people are'} in so far.`
              : closed
                ? 'Nobody answered this one.'
                : 'Nobody has answered yet. You would be the first.'}
          </p>
        ) : (
          <>
            <div className="gi-tally">
              {[['in', tally.in], ['out', tally.out], ['none', tally.none]].map(([key, n]) => (
                <p className="gi-tally-cell" key={key}>
                  <span className="gi-tally-n">{n}</span>
                  <span className="gi-tally-k">
                    {Icons[ANSWERS[key].glyph](key === 'in' ? 'var(--gi-accent)' : 'var(--gi-ink-3)', 12)}
                    {ANSWERS[key].word}
                  </span>
                </p>
              ))}
            </div>

            <ul className="gi-who">
              {shown.map((p, i) => {
                const a = ANSWERS[p.rsvp];
                const firstMore = allNames && i === ROSTER_SHOWN;
                return (
                  <li className={`gi-who-row gi-tone-${a.tone}`} key={`${p.name}-${i}`} ref={firstMore ? firstMoreRef : null} tabIndex={firstMore ? -1 : undefined}>
                    <span className="gi-who-mark">
                      {Icons[a.glyph](a.tone === 'yes' ? 'var(--gi-accent)' : 'var(--gi-ink-3)', 14)}
                    </span>
                    <span className="gi-who-name">{p.name}</span>
                    {/* Somebody who answered the link but has no account. With no members beside
                        them, that is everybody. */}
                    {(p.isHost || (p.isGuest && !unclaimed)) && <span className="gi-who-kind">{p.isHost ? 'Host' : 'Guest'}</span>}
                    {/* Drawn only while the window is open: outside it the flag is a fact
                        about a night nobody is being asked about, and a plan can carry it
                        for a week afterwards. */}
                    {reconfirm && p.reconfirmed && (
                      <span className="gi-who-still">
                        {Icons.checkDouble('var(--gi-accent)', 12)}
                        Still in
                      </span>
                    )}
                    {/* The glyph is decoration, so the answer is spelled out
                        here for anyone who is not looking at the legend. */}
                    <span className="gi-sr">{a.word}</span>
                  </li>
                );
              })}
            </ul>
            {hidden > 0 && (
              <p className="gi-who-more">
                <button type="button" className="gi-btn" onClick={() => setAllNames(true)}>{`Show all ${people.length}`}</button>
              </p>
            )}
          </>
        )}
      </section>

      {/* -------------------------------------------------------- the way in */}
      {!closed && !unclaimed && !inApp && (
        <section className="gi-join" aria-labelledby="gi-join-h">
          <div className="gi-join-body">
            <h2 id="gi-join-h">{atCapacity ? 'This plan is full' : 'Get in the chat'}</h2>
            {atCapacity ? (
              <>
                <p className="gi-join-lead">
                  It already holds as many people as a flock can, so making an
                  account will not put you in this one.
                  {guestsFull
                    ? ' It has taken as many guest answers as it can, too. Ask them to add you from the app.'
                    : ` You can still answer below, and ${host || 'they'} will see it.`}
                </p>
                <p className="gi-join-alt">
                  Already on this plan?{' '}
                  <button type="button" className="gi-join-link hit44" onClick={() => joinWhenAnswered('/app')}>
                    Sign in and open it
                  </button>
                </p>
              </>
            ) : (
              <>
                <p className="gi-join-lead">
                  Making an account puts you in this group chat once your email
                  is confirmed.
                </p>
                <button type="button" className="gi-join-btn" onClick={() => joinWhenAnswered('/signup')}>
                  {flockName && flockName.length <= JOIN_NAME_MAX
                    ? `Join "${flockName}"`
                    : 'Join this flock'}
                </button>
                <p className="gi-join-alt">
                  Already have Flock?{' '}
                  <button type="button" className="gi-join-link hit44" onClick={() => joinWhenAnswered('/app')}>
                    Sign in and join
                  </button>
                </p>
              </>
            )}
          </div>
          {/* The warm bird, not the cobalt one, for a reason that is not preference: this
              band is navy in both themes, and cobalt Birdie is navy plumage. */}
          <span className="gi-join-bird" aria-hidden="true">
            <picture>
              <source type="image/webp" srcSet="/birdie/warm-bird-400.webp" />
              <img src="/birdie/warm-bird-400.png" alt="" width="166" height="166" loading="lazy" decoding="async" fetchPriority="low" />
            </picture>
            <picture>
              <source type="image/webp" srcSet="/birdie/warm-bird-head-400.webp" />
              <img src="/birdie/warm-bird-head-400.png" alt="" width="166" height="166" loading="lazy" decoding="async" fetchPriority="low" />
            </picture>
          </span>
        </section>
      )}

      {/* ---------------------------------------------------------- still in? */}
      {/* The night-of question, and on the night it is THE question, which is why it sits
          above the RSVP rather than under it. */}
      {!closed && (reconfirm || (feedback.where === 'reconfirm' && feedback.kind === 'problem')) && (
        <section className="gi-sec" aria-labelledby="gi-still-h">
          <h2 id="gi-still-h">Still in?</h2>
          {reconfirm && (
            <p className="gi-sub">
              {`${reconfirm.count} of ${reconfirm.total} have said so.${reconfirmDeadline ? ` Answer by ${timeLabel(reconfirmDeadline)}.` : ''}`}
            </p>
          )}
          {reconfirm && !said && !inApp && (
            <p className="gi-sub">Say I'm in below first, then you can answer this.</p>
          )}
          {reconfirm && said && rsvpStatus !== 'in' && (
            <p className="gi-sub">You're down as out.</p>
          )}
          {reconfirm && answered && rsvpStatus === 'in' && (guest.reconfirmed ? (
            <p className="gi-sub">{`You're in. ${reconfirm.count} of ${reconfirm.total} still in.`}</p>
          ) : (
            <div className="gi-row">
              <button
                type="button"
                className="gi-btn"
                onClick={submitReconfirm}
                aria-disabled={busy !== null}
              >
                {busy && busy.kind === 'reconfirm' ? 'Saving' : "I'm still in"}
              </button>
            </div>
          ))}
          <Feedback where="reconfirm" feedback={feedback} />
        </section>
      )}

      {/* ------------------------------------------------- the quieter path */}
      {!closed && !inApp && (
        <section className="gi-sec" aria-labelledby="gi-rsvp-h">
          <h2 id="gi-rsvp-h">{unclaimed ? 'Your answer' : 'Or just answer'}</h2>
          {guestsFull && !answered ? (
            <p className="gi-sub">
              {unclaimed
                ? `This plan already has as many answers as it can take. Message ${host || 'whoever sent the link'} instead.`
                : `This plan already has as many guest answers as it can take. Ask ${host || 'whoever sent the link'} to add you in the app instead.`}
            </p>
          ) : (
          <>
          {/* Who sees the name, said before it is typed: the one notice at this field. */}
          {!unclaimed && (
          <p className="gi-sub">
            Your name and answer show up here and in their app. Answering does
            not put you in the chat.
          </p>
          )}

          <form onSubmit={(e) => { e.preventDefault(); answer('in'); }}>
            {showNameField ? (
              <span className="gi-field">
                <label className="gi-label" htmlFor="gi-name">Your first name</label>
                <span className="gi-place-row">
                  <input
                    id="gi-name"
                    ref={nameRef}
                    className="gi-input"
                    type="text"
                    value={name}
                    onChange={(e) => { setName(e.target.value); if (nameProblem) { setNameProblem(false); hush('rsvp'); } }}
                    onKeyDown={(e) => {
                      if (!renaming || e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                      e.preventDefault();
                      answer(rsvpStatus);
                    }}
                    autoComplete="given-name"
                    enterKeyHint="go"
                    maxLength={60}
                    aria-invalid={nameProblem ? 'true' : undefined}
                    aria-describedby="gi-problem-rsvp"
                  />
                  {renaming && (
                    <button type="button" className="gi-btn" onClick={() => answer(rsvpStatus)} aria-disabled={busy !== null}>Save</button>
                  )}
                </span>
              </span>
            ) : (
              <p className="gi-sub">
                Answering as <strong>{nameShown(guest.name, people)}</strong>.{' '}
                <button
                  type="button"
                  className="gi-btn-quiet"
                  onClick={() => {
                    setName(guest.name || '');
                    setEditingName(true);
                    setTimeout(() => nameRef.current && nameRef.current.focus(), 0);
                  }}
                >
                  Change name
                </button>
              </p>
            )}
            {/* What is wrong with a name is said at the name, above a phone's keyboard. */}
            {nameProblem && <Feedback where="rsvp" feedback={rsvpFeedback} />}

            {/* Both outline, never filled: the join band above is the only filled control
                on this page until an answer is given, which is what makes it
                unmistakable. */}
            <div className="gi-row">
              <button
                type="submit"
                className="gi-btn"
                aria-pressed={rsvpStatus === 'in'}
                aria-disabled={busy !== null}
              >
                {savingRsvp === 'in' ? 'Saving' : "I'm in"}
              </button>
              <button
                type="button"
                className="gi-btn"
                aria-pressed={rsvpStatus === 'out'}
                onClick={() => answer('out')}
                aria-disabled={busy !== null}
              >
                {savingRsvp === 'out' ? 'Saving' : "Can't make it"}
              </button>
            </div>
          </form>
          </>
          )}

          {!nameProblem && <Feedback where="rsvp" feedback={rsvpFeedback} />}
        </section>
      )}

      {/* --------------------------------------------------------- the budget */}
      {/* In a group chat this is the one question that has to be said out loud, and it is
          the one a person can answer here with no account. */}
      {!closed && budget && (
        <section className="gi-sec" aria-labelledby="gi-budget-h">
          <h2 id="gi-budget-h">{budget.locked ? 'The budget' : budgetQuestionFor(eventDate) || "What's your budget tonight?"}</h2>
          {budget.context && <p className="gi-sub">For {budget.context}.</p>}

          {!said ? (
            inApp || budget.locked ? null : <p className="gi-sub">Answer above first. The budget only counts people who are going.</p>
          ) : rsvpStatus !== 'in' ? (
            budget.locked ? null : <p className="gi-sub">This only counts people who are going. Tap I'm in above if that changes.</p>
          ) : guest.budget && (!budgetEditing || budget.locked) ? (
            <p className="gi-sub">
              {guest.budget.skipped ? 'You skipped.' : `You said ${money(guest.budget.amount)}.`}
              {/* The way back, while there still is one. */}
              {!budget.locked && (
                <>
                  {' '}
                  <button
                    type="button"
                    className="gi-btn-quiet"
                    onClick={() => {
                      setBudgetText(guest.budget.skipped || guest.budget.amount == null ? '' : String(guest.budget.amount));
                      setBudgetEditing(true);
                      setTimeout(() => budgetRef.current && budgetRef.current.focus(), 0);
                    }}
                  >
                    {guest.budget.skipped ? 'Set an amount' : 'Change'}
                  </button>
                </>
              )}
            </p>
          ) : budget.locked ? null : (
            <form onSubmit={(e) => { e.preventDefault(); submitBudget(false); }}>
              <span className="gi-field">
                <label className="gi-label" htmlFor="gi-budget">Amount</label>
                <span className="gi-amount">
                  <span className="gi-amount-prefix" aria-hidden="true">$</span>
                  <input
                    id="gi-budget"
                    ref={budgetRef}
                    className="gi-input gi-amount-input"
                    type="text"
                    inputMode="decimal"
                    value={budgetText}
                    onChange={(e) => {
                      // Digits and a point, nothing else: the field is text so
                      // iOS shows the decimal pad, and text takes anything.
                      setBudgetText(e.target.value.replace(/[^0-9.]/g, ''));
                      if (budgetProblem) setBudgetProblem(false);
                    }}
                    placeholder="30"
                    autoComplete="off"
                    enterKeyHint="done"
                    maxLength={7}
                    aria-invalid={budgetProblem ? 'true' : undefined}
                    aria-describedby="gi-problem-budget"
                  />
                </span>
              </span>
              {/* What happens to the amount, said before it is sent: the one notice at
                  this field. */}
              <p className="gi-sub">
                This is anonymous. No one sees your answer. The group sees only
                one number, rounded down.
              </p>
              {/* Outline and quiet, never filled: the join band stays the only
                  filled control on the page. */}
              <div className="gi-row">
                <button type="submit" className="gi-btn" aria-disabled={busy !== null}>
                  {busy && busy.kind === 'budget' && busy.key === 'amount' ? 'Saving' : 'That works'}
                </button>
                <button
                  type="button"
                  className="gi-btn-quiet"
                  onClick={() => submitBudget(true)}
                  aria-disabled={busy !== null}
                >
                  {busy && busy.kind === 'budget' && busy.key === 'skip' ? 'Saving' : 'Skip'}
                </button>
              </div>
            </form>
          )}

          <Feedback where="budget" feedback={feedback} />

          {/* A ceiling is shown only to a guest who is in, which is the only guest the
              server ever sends one to. */}
          {ceiling != null && answered && rsvpStatus === 'in' ? (
            <>
              <p><strong>Group budget: up to {money(ceiling)} per person.</strong></p>
              <p className="gi-sub">
                {budgetAnswers}
              </p>
            </>
          ) : (
            <p className="gi-sub">
              {budget.locked
                ? 'The budget is set.'
                : `${budgetAnswers}${(Number(budget.totalMembers) || 0) < 3 || budget.isReady !== true
                  ? ' It takes three amounts from people in the group chat before Flock can show one. Answers from this link go into the number but do not count toward the three.'
                  : ''}`}
            </p>
          )}
        </section>
      )}

      {/* ------------------------------------------------------------ venues */}
      {/* One place is in the Where line already. Whoever is in can put another up beside it. */}
      {(!onePlace || (!closed && (canVote || canChange))) && (
      <section className="gi-sec" aria-labelledby="gi-vote-h">
        <h2 id="gi-vote-h" ref={voteHeadRef} tabIndex={-1}>{onePlace ? 'Somewhere else?' : closed || settled ? 'The vote' : 'Where should it be?'}</h2>

        {!onePlace && (venues.length === 0 ? (
          <p className="gi-sub">
            {closed
              ? 'No places were put up for a vote on this one.'
              : said || settled || inApp || guestsFull
                ? 'Nobody has suggested a place yet.'
                : 'Nobody has suggested a place yet. Answer above first, then you can.'}
          </p>
        ) : (
          <>
            {/* Only when the rows are not buttons, to say why and what opens them. */}
            {!closed && !settled && !canVote && !(inApp && !answered) && (
              <p className="gi-sub">
                {said
                  ? "The vote only counts people who are going. Tap I'm in above if that changes."
                  : guestsFull && !answered
                    ? 'The guest list on this plan is full, so voting here is closed.'
                    : 'Answer above first, then you can vote.'}
              </p>
            )}
            <ul className="gi-venues">
              {shownVenues.map((v) => {
                const pct = topVotes > 0 ? Math.round((v.votes / topVotes) * 100) : 0;
                // A guest who is out keeps the pick they made (it counts again if they
                // come back in), but the tally beside it leaves them out, so the row does
                // not say it is theirs.
                const mine = rsvpStatus === 'in' && myVote === v.venue_name;
                const chosen = settled && isThePick(v);
                // The pick's own is up in the Where line.
                const what = isThePick(v) ? null : there[v.venue_name];
                const site = what && (
                  <a className="gi-venue-site" target="_blank" rel="noreferrer" href={what.href} aria-label={what.ours ? `Details of ${v.venue_name}` : `${v.venue_name} on ${what.site}`}>
                    {what.site}
                  </a>
                );
                const under = (site || (canChange && !settled)) && (
                  <div className="gi-venue-under">
                    {site}
                    {canChange && !settled && (
                      <RemovePlace name={v.venue_name} votes={v.votes} busy={busy !== null} onRemove={removePlace} />
                    )}
                  </div>
                );
                const inner = (
                  <>
                    <span className="gi-venue-top">
                      <span className="gi-venue-name">{v.venue_name}</span>
                      <span className="gi-venue-count">
                        {votesOf(v)}
                      </span>
                    </span>
                    <span className="gi-bar" style={{ '--gi-fill': `${pct}%` }} aria-hidden="true">
                      <span />
                    </span>
                    {(chosen || mine || canVote) && (
                      <span className="gi-tags">
                        {chosen && <span className="gi-tag gi-tag--locked">Locked in</span>}
                        {mine && <span className="gi-tag">Your vote</span>}
                        {canVote && !mine && <span className="gi-tag gi-tag--do">Vote</span>}
                      </span>
                    )}
                    {what && <span className="gi-venue-what">{what.line}</span>}
                    {v.deal && !closed && !isThePick(v) && <span className="gi-venue-what"><Deal deal={v.deal} /></span>}
                  </>
                );

                // Not answered yet, answered out, or the plan is closed: a row, not a
                // button.
                if (!canVote) {
                  return <li key={v.venue_name} className={mine ? 'gi-mine' : undefined}><div className="gi-venue">{inner}</div>{under}</li>;
                }
                return (
                  <li key={v.venue_name} className={mine ? 'gi-mine' : undefined}>
                    <button
                      type="button"
                      className="gi-venue gi-venue-btn"
                      aria-pressed={mine}
                      aria-disabled={busy !== null}
                      onClick={() => submitVote(v.venue_name)}
                    >
                      {inner}
                    </button>
                    {under}
                  </li>
                );
              })}
            </ul>
            {/* The places up for the vote are named off a Google map, so the list ends on Google's
                attribution (components/ui/GoogleCredit.js) whenever a venue is named: this page
                gets no place id. Its colour is the page's own token, which follows it into dark
                mode. */}
            <div className="gi-google-mark">
              <GoogleMapsMark />
            </div>
          </>
        ))}

        {canVote && !inApp && venues.length < VENUES_SENT_MAX && (
          <form className="gi-suggest" onSubmit={suggestPlace} noValidate>
            <label className="gi-label" htmlFor="gi-place">{onePlace ? 'Put another place to a vote' : venues.length > 0 ? 'Add another place to the vote' : 'Add a place to the vote'}</label>
            <span className="gi-place-row">
              <input
                id="gi-place"
                ref={placeRef}
                className="gi-input"
                type="text"
                value={placeText}
                onChange={(e) => setPlaceText(e.target.value)}
                autoComplete="off"
                enterKeyHint="send"
                maxLength={PLACE_MAX}
              />
              <button type="submit" className="gi-btn" aria-disabled={busy !== null}>Add</button>
            </span>
          </form>
        )}

        {canChange && venues.length > 0 && (settled || toLock.length > 0) && (
          <p className="gi-row gi-lock">
            {(settled ? [null] : toLock.map((v) => v.venue_name)).map((place, i) => (
              <button key={i} ref={i === 0 ? lockRef : null} type="button" className="gi-btn" aria-disabled={busy !== null} onClick={() => lockIn(place)}>
                {place ? `Lock in ${place}` : 'Open the vote again'}
              </button>
            ))}
          </p>
        )}

        <Feedback where="vote" feedback={feedback} />
      </section>
      )}

      {again && (
        <section className="gi-sec" aria-labelledby="gi-again-h">
          <h2 id="gi-again-h">Doing it again?</h2>
          <p className="gi-sub"><a className="hit44" href={again}>Plan the next one</a></p>
        </section>
      )}

      {/* Never before an answer: this plan's own question comes first. */}
      {(said || closed) && !again && !isHost && !inApp && (
        <section className="gi-sec" aria-labelledby="gi-own-h">
          <h2 id="gi-own-h">Got a plan of your own?</h2>
          <p className="gi-sub">
            <a className="hit44" href="/start">Start one and send the link</a>. You don't need an account.
          </p>
        </section>
      )}

      <footer className="gi-footer">
        <p>
          Flock {DOT} <a href="/">flockcorp.com</a> {DOT} <a href="/privacy">Privacy</a>{' '}
          {DOT} <a href="/terms">Terms</a>
        </p>
      </footer>
    </Shell>
  );
}
