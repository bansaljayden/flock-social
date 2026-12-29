import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BirdieStill, BirdNote, ROOST_BIRD, WARM_BIRD } from './ui/BirdieBird';
import { SkeletonBar } from './ui/Skeleton';
import Icons from './ui/Icons';
import { signInKey } from '../lib/sessionIdentity';
import { isNativeShell } from '../lib/nativeShell';
import { landingTop, awayFromEnd } from '../lib/threadLanding';
import { CARD_STYLE } from './VenueInsightCards';

// Roost, the chat half of the venue advisor.

const ADVISOR_NAME = 'Roost';
const BLOCK_TITLE = 'Ask a question';

const CHIP_STYLE = {
  display: 'inline-block',
  padding: '7px 11px',
  margin: '0 6px 6px 0',
  fontSize: 'var(--t-meta)',
  lineHeight: 1.3,
  color: 'var(--text-primary)',
  backgroundColor: 'transparent',
  border: '1px solid var(--border-light)',
  borderRadius: 'var(--r-sm)',
  cursor: 'pointer',
  textAlign: 'left',
};

const QUIET_LINK_STYLE = {
  background: 'none',
  border: 'none',
  padding: 0,
  font: 'inherit',
  fontSize: 'var(--t-micro)',
  color: 'var(--text-tertiary)',
  textDecoration: 'underline',
  cursor: 'pointer',
};
const QUIET_TOGGLE_STYLE = { ...QUIET_LINK_STYLE, padding: '8px 0' };

const SOURCE_LABELS = {
  intake: 'your settings',
  owner_report: 'your own readings',
  model_holdout: 'model estimate',
  user_reports: 'user reports',
  votes: 'Flock group activity',
  events: 'Ticketmaster listings',
  weather: 'weather service',
  served_prediction: 'what Flock served',
  google_baseline: "your Google profile's pattern",
  // See advisorFacts.js weekendClosedFact.
  google_listing: 'your Google listing',
  arithmetic: 'arithmetic on your numbers',
  category_pattern: "Flock's forecast for places like yours",
  cohort_reported: 'readings from venues like yours',
  corpus: 'Google patterns of venues like yours',
  table_sensor: 'your table sensor',
  // The server adds it to every advice answer (advisorFreeText TRADE_SOURCE).
  trade_practice: 'general restaurant practice',
  // Tested moves, with no model call (roostPlaybook.js PLAYBOOK_SOURCE).
  roost_playbook: 'Roost playbook',
};
const sourceLabel = (s) => SOURCE_LABELS[s] || String(s || '').replace(/_/g, ' ');

// A week-ahead peak keeps source 'model_holdout'; numberSource says what the served number really
// came from.
const SERVED_SOURCE_LABELS = {
  venue_pattern: "your venue's usual pattern",
  venue_pattern_live: "your venue's usual pattern and live readings",
};
const CARRIED_READING = /^live_reading_([1-9]|1[0-2])h$/;
export const answerSourceLabel = (s) => {
  const served = s && typeof s.numberSource === 'string' ? s.numberSource : '';
  if (Object.prototype.hasOwnProperty.call(SERVED_SOURCE_LABELS, served)) return SERVED_SOURCE_LABELS[served];
  if (CARRIED_READING.test(served)) return 'your readings taken in earlier hours, carried forward';
  return sourceLabel(s && s.source);
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const sourceDate = (asOf) => {
  const m = typeof asOf === 'string' ? asOf.match(/^(\d{4})-(\d{2})-(\d{2})/) : null;
  if (!m) return null;
  const month = MONTHS[Number(m[2]) - 1];
  if (!month) return null;
  const sameYear = Number(m[1]) === new Date().getFullYear();
  return `${month} ${Number(m[3])}${sameYear ? '' : `, ${m[1]}`}`;
};

// One line naming every distinct source and the latest date it speaks for.
export const sourcesLine = (sources) => {
  if (!Array.isArray(sources) || sources.length === 0) return null;
  const order = [];
  const latest = new Map();
  for (const s of sources) {
    const label = answerSourceLabel(s);
    if (!label) continue;
    if (!order.includes(label)) order.push(label);
    const iso = typeof s?.asOf === 'string' && /^\d{4}-\d{2}-\d{2}/.test(s.asOf) ? s.asOf.slice(0, 10) : null;
    if (iso && (!latest.has(label) || iso > latest.get(label))) latest.set(label, iso);
  }
  if (order.length === 0) return null;
  const parts = order.map((label) => {
    const when = sourceDate(latest.get(label));
    return when ? `${label} (${when})` : label;
  });
  return `Sources: ${parts.join(', ')}.`;
};

const POINT = /^•\s+/;

const AnswerText = ({ text, quiet }) => {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const ink = quiet ? 'quiet' : 'answer';
  const color = quiet ? 'var(--text-secondary)' : 'var(--text-primary)';
  const blocks = [];
  for (const line of lines) {
    if (POINT.test(line)) {
      const last = blocks[blocks.length - 1];
      if (last && last.points) last.points.push(line.replace(POINT, ''));
      else blocks.push({ points: [line.replace(POINT, '')] });
    } else {
      blocks.push({ line });
    }
  }
  return (
    <>
      {blocks.map((b, i) => (b.points ? (
        <ul key={i} style={{ margin: i === 0 ? 0 : '8px 0 0', paddingLeft: '18px' }}>
          {b.points.map((p, j) => (
            <li
              key={j}
              data-ink={ink}
              style={{ fontSize: 'var(--t-label)', color, margin: j === 0 ? 0 : '4px 0 0', lineHeight: 1.5 }}
            >
              {p}
            </li>
          ))}
        </ul>
      ) : (
        <p
          key={i}
          data-ink={ink}
          data-lead={i === 0 && !quiet ? 'true' : undefined}
          style={{
            fontSize: 'var(--t-label)',
            color,
            fontWeight: i === 0 && !quiet && lines.length > 1 ? 600 : 400,
            margin: i === 0 ? 0 : '8px 0 0',
            lineHeight: 1.55,
          }}
        >
          {b.line}
        </p>
      )))}
    </>
  );
};

const PENDING_CHIP = 'Reading your numbers…';
const PENDING_TYPED = 'Working on it…';

const AVATAR_SIZE = 44;

const NEXT_MAX = 2;
const NEXT_MAX_CHARS = 80;
export const nextSteps = (followUps, { offered, labelFor, typedOk }) => {
  if (!Array.isArray(followUps)) return [];
  const out = [];
  for (const f of followUps) {
    if (out.length >= NEXT_MAX || !f || typeof f !== 'object') continue;
    if (f.kind === 'intent' && typeof f.id === 'string' && offered.has(f.id)) {
      out.push({ kind: 'intent', id: f.id, label: labelFor(f.id) || String(f.label || '') });
    } else if (f.kind === 'question' && typedOk && typeof f.text === 'string'
        && f.text.trim() && f.text.length <= NEXT_MAX_CHARS) {
      out.push({ kind: 'question', text: f.text.trim() });
    }
  }
  return out.filter((f) => (f.kind === 'intent' ? f.label : f.text));
};

// The last answer with context. A refusal, a greeting, a pending or a failed turn is passed over.
export const followOnFrom = (thread) => {
  const turns = Array.isArray(thread) ? thread : [];
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const turn = turns[i];
    if (turn && turn.status === 'done' && turn.answer) {
      const c = turn.answer.context;
      return c && typeof c === 'object' && !Array.isArray(c) && typeof c.question === 'string' ? c : null;
    }
  }
  return null;
};

const ThreadTurn =({ turn, first, navy, navyBg, onRetry, next = [], onNext }) => {
  const pending = turn.status === 'pending';
  return (
    <div
      style={{
        padding: first ? '0 0 16px' : '16px 0',
        borderTop: first ? 'none' : '1px solid var(--border-light)',
        animation: 'fadeSlideIn 0.25s ease-out',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <p
          className="selectable"
          style={{
            maxWidth: '85%',
            margin: 0,
            padding: '9px 12px',
            borderRadius: 'var(--r-md)',
            borderBottomRightRadius: '4px',
            backgroundColor: navyBg,
            color: 'white',
            fontSize: 'var(--t-meta)',
            fontWeight: '500',
            lineHeight: 1.45,
            textAlign: 'left',
            whiteSpace: 'pre-wrap',
            overflowWrap: 'anywhere',
          }}
        >
          {turn.question}
        </p>
      </div>
      <div data-roost-answer="" style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', margin: `${ANSWER_GAP_PX}px 0 0` }}>
        <span
          /* The two classes are the only difference between a turn in flight and one resolved. */
          className={pending ? 'roost-pop' : undefined}
          data-roost="avatar"
          aria-hidden="true"
          style={{ display: 'block', flexShrink: 0 }}
        >
          <span className={pending ? 'roost-bob' : undefined} style={{ display: 'block' }}>
            <BirdieStill bird={ROOST_BIRD} size={AVATAR_SIZE} eager />
          </span>
        </span>
        <div style={{ flex: 1, minWidth: 0 }}>
          {pending && (
            <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-tertiary)', margin: 0, lineHeight: 1.55 }}>
              {turn.typed ? PENDING_TYPED : PENDING_CHIP}
            </p>
          )}
          {turn.status === 'error' && (
            <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.55 }}>
              That did not go through.{' '}
              <button
                type="button"
                onClick={onRetry}
                style={{ background: 'none', border: 'none', padding: 0, font: 'inherit', color: navy, textDecoration: 'underline', cursor: 'pointer' }}
              >
                Try again
              </button>
            </p>
          )}
          {turn.status === 'done' && (
            <>
              {/* A refusal wears the same chrome as an answer: no lock icon, no upsell. */}
              {/* The answer selects and copies: an owner pastes it into a message to staff. */}
              <div className="selectable">
                <AnswerText text={turn.answer.text} quiet={turn.answer.mode === 'refusal'} />
                {sourcesLine(turn.answer.sources) && (
                  <p style={{ fontSize: 'var(--t-micro)', color: 'var(--text-tertiary)', margin: '8px 0 0' }}>
                    {sourcesLine(turn.answer.sources)}
                  </p>
                )}
              </div>
              {next.length > 0 && typeof onNext === 'function' && (
                <div data-roost="next" role="group" aria-label="Ask next" style={{ margin: '10px 0 0' }}>
                  {next.map((f) => (
                    <button
                      key={f.kind === 'intent' ? `i-${f.id}` : `q-${f.text}`}
                      type="button"
                      onClick={() => onNext(f)}
                      style={CHIP_STYLE}
                    >
                      {f.kind === 'intent' ? f.label : f.text}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};

// The server rejects anything longer.
const QUESTION_MAX_CHARS = 280;
const COUNTER_FROM = 220;

const COMPOSER_MIN_HEIGHT = 44;
const COMPOSER_MAX_HEIGHT = 132;

const THREAD_MAX_HEIGHT = 340;

const ANSWER_GAP_PX = 10;

const PLACEHOLDER_TEXT = 'Your numbers, prices, or how to fill the room';
const PLACEHOLDER_OFF = 'Typed questions are off right now';

// Module scope, because the dashboard unmounts this card on every tab change.
const EMPTY_STORE = { key: null, turns: [], draft: '' };
let threadStore = EMPTY_STORE;

// The questions still out, and the card that hears an answer asked for by one since closed.
const waiting = new Set();
let onScreen = null;

// `NO_SESSION` is nobody signed in.
const NO_SESSION = 'anon';
const UNREADABLE_SESSION = 'storage-unreadable';

// signInKey survives a token renewal and changes with the account.
const sessionKey = () => {
  try {
    const token = window.localStorage.getItem('flockToken') || '';
    return signInKey(token) || token.slice(-32) || NO_SESSION;
  } catch (e) {
    return UNREADABLE_SESSION;
  }
};

// `flockToken` is a SHARED localStorage key.
const IDENTITY_POLL_MS = 400;

const restoreThread = () => {
  // Read under a different session, the store starts empty.
  if (threadStore.key !== sessionKey()) {
    threadStore = EMPTY_STORE;
    return [];
  }
  return threadStore.turns.map((t) => (t.status === 'pending' && !waiting.has(t.key) ? { ...t, status: 'error' } : t));
};
const restoreDraft = () => (threadStore.key === sessionKey() ? threadStore.draft : '');

// For the suite, so one conversation cannot leak into the next test.
export const clearAdvisorThread = () => { threadStore = EMPTY_STORE; waiting.clear(); };

// `unverifiedNote`: the greeter's words while the venue is not verified.
const VenueAdvisorChat = ({ fetchQuestions, ask, askQuestion, grantConsent, withdrawConsent, colors, unverifiedNote = null }) => {
  const navy = colors?.navy || 'var(--text-primary)';
  const navyBg = colors?.navyBg || navy;
  const [state, setState] = useState('loading');
  const [name, setName] = useState(ADVISOR_NAME);
  const [lead, setLead] = useState([]);
  const [groups, setGroups] = useState([]);
  const [freeText, setFreeText] = useState(false);
  // Asked before the first typed question (App Store Guideline 5.1.2(i)).
  const [aiConsent, setAiConsent] = useState(false);
  const [consentDeclined, setConsentDeclined] = useState(false);
  const [consentBusy, setConsentBusy] = useState(false);
  const [consentError, setConsentError] = useState('');
  // The server's one sentence for a venue it will not answer yet.
  const [offReason, setOffReason] = useState('');
  const [showMore, setShowMore] = useState(false);
  const [showChips, setShowChips] = useState(false);
  const [draft, setDraft] = useState(restoreDraft);
  const [focused, setFocused] = useState(false);
  const [lockedReason, setLockedReason] = useState(null);
  const [thread, setThread] = useState(restoreThread);
  // Read at mount with restoreThread, so the two agree about whose card this is.
  const [ownerKey, setOwnerKey] = useState(sessionKey);
  // The same value, reachable from a callback created under an older render.
  const ownerKeyRef = useRef(ownerKey);
  const [busy, setBusy] = useState(() => thread.some((turn) => turn.status === 'pending'));
  const alive = useRef(true);
  const boxRef = useRef(null);
  const scrollRef = useRef(null);
  const landedRef = useRef({ box: null, key: null, status: null });
  const autoTopRef = useRef(null);
  const readerAwayRef = useRef(false);
  // Re-arm on mount, not just disarm on unmount.
  useEffect(() => {
    alive.current = true;
    const hear = (change, words) => {
      setThread(change);
      setBusy(false);
      if (words) setDraft((typed) => typed || words);
    };
    onScreen = hear;
    return () => {
      alive.current = false;
      if (onScreen === hear) onScreen = null;
    };
  }, []);

  // The ref is written first, so a turn resolving in this tick reads the new identity.
  const forgetOwner = useCallback((nextKey) => {
    ownerKeyRef.current = nextKey;
    threadStore = EMPTY_STORE;
    setOwnerKey(nextKey);
    setThread([]);
    setDraft('');
    setBusy(false);
    setState('loading');
    setName(ADVISOR_NAME);
    setLead([]);
    setGroups([]);
    setFreeText(false);
    setAiConsent(false);
    setConsentDeclined(false);
    setConsentBusy(false);
    setConsentError('');
    setLockedReason(null);
    setShowMore(false);
    setShowChips(false);
    setFocused(false);
  }, []);

  // Who is signed in NOW. Returned, so a request can be stamped with the read it just checked.
  const checkOwner = useCallback(() => {
    const live = sessionKey();
    if (live !== ownerKeyRef.current) forgetOwner(live);
    return live;
  }, [forgetOwner]);

  // No single signal catches every session change, so several are watched.
  useEffect(() => {
    if (typeof window === 'undefined' || !window.addEventListener) return undefined;
    const onStorage = (e) => {
      // A storage event with no key is a clear, which is a sign-out.
      if (e && e.key && e.key !== 'flockToken') return;
      checkOwner();
    };
    const doc = typeof document !== 'undefined' && document.addEventListener ? document : null;
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', checkOwner);
    if (doc) doc.addEventListener('visibilitychange', checkOwner);
    const tick = setInterval(checkOwner, IDENTITY_POLL_MS);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', checkOwner);
      if (doc) doc.removeEventListener('visibilitychange', checkOwner);
      clearInterval(tick);
    };
  }, [checkOwner]);

  // No dependency array, so this runs after every commit of this card.
  useEffect(() => { checkOwner(); });

  useEffect(() => {
    if (sessionKey() !== ownerKey) {
      threadStore = EMPTY_STORE;
      return;
    }
    threadStore = { key: ownerKey, turns: thread, draft };
  }, [thread, draft, ownerKey]);

  // Only the newest read for the account signed in now may draw.
  const loadSeqRef = useRef(0);
  const load = useCallback(async () => {
    if (typeof fetchQuestions !== 'function') return;
    const mine = ++loadSeqRef.current;
    const issuedUnder = ownerKeyRef.current;
    const current = () => alive.current && mine === loadSeqRef.current && ownerKeyRef.current === issuedUnder;
    setState('loading');
    try {
      const data = await fetchQuestions();
      if (!current()) return;
      setName(data?.name || ADVISOR_NAME);
      const grouped = Array.isArray(data?.groups) ? data.groups : [];
      const flat = grouped.flatMap((g) => (Array.isArray(g.questions) ? g.questions : []));
      setLead(Array.isArray(data?.lead) && data.lead.length ? data.lead : flat.slice(0, 4));
      setGroups(Array.isArray(data?.lead) ? grouped : []);
      setFreeText(!!data?.freeText && typeof askQuestion === 'function');
      setAiConsent(data?.aiConsent === true);
      setOffReason(typeof data?.reason === 'string' ? data.reason : '');
      setState('ready');
    } catch (err) {
      if (!current()) return;
      // A 403 that says the plan could not be CHECKED is retryable; the locked state has no retry.
      if (err?.status === 403 && err?.data?.reason !== 'ENTITLEMENT_UNAVAILABLE') {
        // A build that does not sell on the web names no plan, the server's wording included; nor
        // does a web build inside the app (lib/nativeShell.js).
        setLockedReason(process.env.REACT_APP_PURCHASES !== 'off' && process.env.REACT_APP_PURCHASES !== 'iap' && !isNativeShell()
          ? (err?.data?.error || 'This is part of Roost.')
          : 'This is not turned on for your venue.');
        setState('locked');
      } else {
        setState('error');
      }
    }
  }, [fetchQuestions, askQuestion]);

  // `ownerKey` is a real input to this, not a spare dependency.
  useEffect(() => { if (ownerKey) load(); }, [load, ownerKey]);

  const fitBox = useCallback(() => {
    const el = boxRef.current;
    if (!el || !el.style || typeof el.scrollHeight !== 'number') return;
    el.style.height = 'auto';
    let content = el.scrollHeight;
    if (!el.value) {
      el.value = el.placeholder || '';
      content = el.scrollHeight;
      el.value = '';
    }
    const wanted = Math.max(COMPOSER_MIN_HEIGHT, Math.min(content, COMPOSER_MAX_HEIGHT));
    el.style.height = `${wanted}px`;
    el.style.overflowY = content > COMPOSER_MAX_HEIGHT ? 'auto' : 'hidden';
  }, []);

  useLayoutEffect(fitBox, [fitBox, draft, state, freeText]);

  // A new width changes where the words wrap.
  useEffect(() => {
    if (typeof window === 'undefined' || !window.addEventListener) return undefined;
    window.addEventListener('resize', fitBox);
    return () => window.removeEventListener('resize', fitBox);
  }, [fitBox]);

  useLayoutEffect(() => {
    const box = scrollRef.current;
    if (!box || typeof box.scrollHeight !== 'number') return;
    const last = thread.length > 0 ? thread[thread.length - 1] : null;
    const seen = landedRef.current;
    landedRef.current = { box, key: last ? last.key : null, status: last ? last.status : null };
    // A scroller that was not there last time starts at the top.
    const reopened = seen.box !== box;
    const asked = !!last && last.status === 'pending' && last.key !== seen.key;
    const answered = !!last && last.status !== 'pending' && last.key === seen.key && seen.status === 'pending';
    if (asked || reopened) readerAwayRef.current = false;
    if (!asked && !answered && !reopened) return;
    if (!asked && readerAwayRef.current) return;
    const rows = asked ? [] : box.querySelectorAll('[data-roost-answer]');
    const top = landingTop(box, rows[rows.length - 1], ANSWER_GAP_PX);
    autoTopRef.current = top;
    box.scrollTop = top != null ? top : box.scrollHeight;
  }, [thread, state]);

  const onThreadScroll = useCallback((e) => {
    const box = e.currentTarget;
    const auto = autoTopRef.current;
    if (auto != null && Math.abs(box.scrollTop - auto) <= 2) return;
    autoTopRef.current = null;
    readerAwayRef.current = awayFromEnd(box);
  }, []);

  // `run` is the call that produces the answer.
  const runTurn = useCallback(async (key, question, run, typed = false, previous = null) => {
    // Who is asking, read at the moment the request is issued rather than at mount.
    const askedUnder = ownerKeyRef.current;
    const issuedUnder = sessionKey();
    if (issuedUnder !== askedUnder) {
      forgetOwner(issuedUnder);
      return;
    }
    waiting.add(key);
    setBusy(true);
    setThread((t) => [...t, { key, question, typed, status: 'pending', answer: null, ...(previous ? { previous } : {}) }]);
    // The session can move while a request is in flight, and the answer carries the other account's
    // business.
    const stillMine = () => sessionKey() === issuedUnder;
    // Into this card, the one opened since, or the store when the owner is on another tab.
    const land = (change, words = '') => {
      if (alive.current) {
        setThread(change);
        if (words) setDraft(words);
      } else if (onScreen) {
        onScreen(change, words);
      } else if (threadStore.key === issuedUnder) {
        threadStore = { ...threadStore, turns: change(threadStore.turns), draft: threadStore.draft || words };
      }
    };
    try {
      const answer = await run();
      waiting.delete(key);
      if (!stillMine()) return;
      land((t) => t.map((turn) => (turn.key === key ? { ...turn, status: 'done', answer } : turn)));
    } catch (err) {
      waiting.delete(key);
      if (!stillMine()) return;
      // The words go back in the box and the consent question takes the composer's place.
      if (Number(err?.status) === 403 && err?.data?.code === 'ROOST_CONSENT_REQUIRED') {
        land((t) => t.filter((turn) => turn.key !== key), typed ? question : '');
        if (!alive.current) return;
        setAiConsent(false);
        setConsentDeclined(false);
        return;
      }
      // A plan refusal is reworded where the build or the app does not sell Roost, like the locked
      // state.
      const planRefusal = Number(err?.status) === 403 && err?.data?.code === 'UPGRADE_REQUIRED';
      const said = planRefusal && (process.env.REACT_APP_PURCHASES === 'off' || process.env.REACT_APP_PURCHASES === 'iap' || isNativeShell())
        ? 'This is not turned on for your venue.'
        : [400, 403, 429].includes(Number(err?.status)) && typeof err?.message === 'string' && err.message.trim().length > 12
          ? err.message.trim()
          : null;
      land((t) => t.map((turn) => (turn.key === key
        ? (said ? { ...turn, status: 'done', answer: { mode: 'refusal', text: said } } : { ...turn, status: 'error' })
        : turn)));
    } finally {
      if (alive.current && stillMine()) setBusy(false);
    }
  }, [forgetOwner]);

  const askIntent = useCallback((id, label) => {
    if (busy || typeof ask !== 'function') return;
    runTurn(`${id}-${Date.now()}`, label, () => ask(id));
  }, [ask, busy, runTurn]);

  // A follow-up chip is drawn only when it is one of these.
  const offeredChips = useMemo(() => {
    const all = [...lead, ...groups.flatMap((g) => (Array.isArray(g.questions) ? g.questions : []))];
    return new Map(all.map((q) => [q.id, q.label]));
  }, [lead, groups]);

  // The second argument tags the analytics event as a tapped follow-up.
  const askNext = useCallback((f) => {
    if (busy || !f) return;
    if (f.kind === 'intent' && typeof ask === 'function') {
      runTurn(`${f.id}-${Date.now()}`, f.label, () => ask(f.id, { via: 'follow_up' }));
      return;
    }
    if (f.kind === 'question' && typeof askQuestion === 'function') {
      const previous = followOnFrom(thread);
      runTurn(`typed-${Date.now()}`, f.text,
        () => askQuestion(f.text, previous ? { via: 'follow_up', previous } : { via: 'follow_up' }), true, previous);
    }
  }, [ask, askQuestion, busy, runTurn, thread]);

  // A typed question carries the last answer's context, so "what else" is read against it.
  const submitQuestion = useCallback((e) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    const text = draft.trim();
    if (busy || !text || typeof askQuestion !== 'function') return;
    setDraft('');
    const previous = followOnFrom(thread);
    runTurn(`typed-${Date.now()}`, text, () => askQuestion(text, previous ? { previous } : undefined), true, previous);
  }, [askQuestion, busy, draft, runTurn, thread]);

  const onKeyDown = useCallback((e) => {
    if (e.key !== 'Enter' || e.shiftKey) return;
    if (e.nativeEvent && e.nativeEvent.isComposing) return;
    e.preventDefault();
    submitQuestion();
  }, [submitQuestion]);

  const canAsk = !busy && freeText && draft.trim().length > 0;

  // Drawn until the owner says yes or chooses Not now.
  const canRecordConsent = typeof grantConsent === 'function';
  const askingConsent = freeText && !aiConsent && canRecordConsent;

  const saveConsent = async (send, allowed) => {
    if (consentBusy) return;
    setConsentBusy(true);
    setConsentError('');
    // An answer for the account that was signed in when the button was pressed.
    const issuedUnder = ownerKeyRef.current;
    const current = () => alive.current && ownerKeyRef.current === issuedUnder;
    try {
      const res = await send();
      if (!current()) return;
      if (allowed && res && res.consented === false) throw new Error('not recorded');
      setAiConsent(allowed);
      setConsentDeclined(false);
    } catch (err) {
      if (!current()) return;
      setConsentError('That did not save. Try again.');
    } finally {
      if (current()) setConsentBusy(false);
    }
  };

  const retry = useCallback((turn) => {
    if (busy) return;
    setThread((t) => t.filter((x) => x.key !== turn.key));
    if (turn.key.startsWith('typed-')) {
      const previous = turn.previous || null;
      if (typeof askQuestion === 'function') {
        runTurn(`typed-${Date.now()}`, turn.question, () => askQuestion(turn.question, previous ? { previous } : undefined), true, previous);
      }
      return;
    }
    askIntent(turn.key.slice(0, turn.key.lastIndexOf('-')), turn.question);
  }, [askIntent, askQuestion, busy, runTurn]);

  if (state === 'locked') {
    return (
      <div style={CARD_STYLE}>
        <p style={{ fontSize: 'var(--t-meta)', fontWeight: '600', color: navy, margin: '0 0 8px' }}>{ADVISOR_NAME}</p>
        <BirdNote layout="row" bird={ROOST_BIRD} size={48} body={lockedReason} />
      </div>
    );
  }

  if (state === 'error') {
    return (
      <div style={CARD_STYLE}>
        <p style={{ fontSize: 'var(--t-meta)', fontWeight: '600', color: navy, margin: '0 0 8px' }}>{ADVISOR_NAME}</p>
        <BirdNote
          layout="row"
          bird={ROOST_BIRD}
          size={48}
          body="Could not load right now."
          action={(
            <button
              type="button"
              onClick={load}
              style={{ background: 'none', border: 'none', padding: 0, font: 'inherit', fontSize: 'var(--t-meta)', color: navy, textDecoration: 'underline', cursor: 'pointer' }}
            >
              Try again
            </button>
          )}
        />
      </div>
    );
  }

  // The card's name line and a line under it, in the global skeleton (the sweep and its
  // reduced-motion rule live in index.css).
  if (state === 'loading') {
    return (
      <div style={CARD_STYLE}>
        <span className="sr-only" role="status">{`Loading ${ADVISOR_NAME}`}</span>
        <div aria-busy="true">
          <SkeletonBar width={90} height={14} />
          <SkeletonBar width="70%" height={12} style={{ marginTop: '10px' }} />
        </div>
      </div>
    );
  }

  const started = thread.length > 0;

  const chip = (q) => (
    <button
      key={q.id}
      type="button"
      onClick={() => askIntent(q.id, q.label)}
      disabled={busy}
      style={{ ...CHIP_STYLE, opacity: busy ? 0.5 : 1, cursor: busy ? 'default' : 'pointer' }}
    >
      {q.label}
    </button>
  );

  const chipBlock = (
    <>
      <div>
        {lead.map(chip)}
      </div>
      {groups.length > 0 && (
        <div>
          <button
            type="button"
            className="hit44"
            onClick={() => setShowMore((v) => !v)}
            aria-expanded={showMore}
            style={QUIET_TOGGLE_STYLE}
          >
            {showMore ? 'Fewer questions' : 'More questions'}
          </button>
          {showMore && groups.map((g) => (
            <div key={g.id} style={{ marginTop: '8px' }}>
              <p style={{ fontSize: 'var(--t-micro)', color: 'var(--text-tertiary)', margin: '0 0 5px', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{g.label}</p>
              <div>
                {g.questions.map(chip)}
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );

  return (
    <div style={CARD_STYLE}>
      <p style={{ fontSize: 'var(--t-meta)', fontWeight: '600', color: navy, margin: 0 }}>{BLOCK_TITLE}</p>

      {!started && (
        <div data-roost="greeter" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', padding: '14px 0 2px' }}>
          <BirdieStill bird={ROOST_BIRD} size={88} eager />
          {offReason && (
            <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '10px 0 0', lineHeight: 1.5, maxWidth: '300px' }}>
              {unverifiedNote || offReason}
            </p>
          )}
        </div>
      )}

      {/* The opacity is a token (index.css --roost-whisper), which differs in dark. */}
      {started && (
        <div style={{ position: 'relative', margin: '12px 0 2px' }}>
          <div
            data-roost="whisper"
            aria-hidden="true"
            style={{ position: 'absolute', inset: 0, overflow: 'hidden', opacity: 'var(--roost-whisper, 0.09)', pointerEvents: 'none' }}
          >
            <BirdieStill bird={WARM_BIRD} size={200} style={{ position: 'absolute', left: 0, right: 0, bottom: 0, width: '100%', height: '100%', maxHeight: '200px' }} />
          </div>
          <div
            ref={scrollRef}
            onScroll={onThreadScroll}
            data-roost="thread"
            style={{ position: 'relative', maxHeight: `${THREAD_MAX_HEIGHT}px`, overflowY: 'auto' }}
          >
            {thread.map((turn, i) => (
              <ThreadTurn
                key={turn.key}
                turn={turn}
                first={i === 0}
                navy={navy}
                navyBg={navyBg}
                onRetry={() => retry(turn)}
                next={i === thread.length - 1 && !busy && turn.status === 'done'
                  ? nextSteps(turn.answer && turn.answer.followUps, {
                    offered: offeredChips,
                    labelFor: (id) => offeredChips.get(id),
                    typedOk: freeText && aiConsent,
                  })
                  : []}
                onNext={askNext}
              />
            ))}
          </div>
        </div>
      )}

      <div style={{ marginTop: started ? '6px' : '10px' }}>
        {started ? (
          <>
            <button
              type="button"
              className="hit44"
              onClick={() => setShowChips((v) => !v)}
              aria-expanded={showChips}
              style={QUIET_TOGGLE_STYLE}
            >
              {showChips ? 'Hide suggested questions' : 'Suggested questions'}
            </button>
            {showChips && <div style={{ marginTop: '8px' }}>{chipBlock}</div>}
          </>
        ) : chipBlock}
      </div>

      {askingConsent && !consentDeclined && (
        <div
          role="group"
          aria-labelledby="roost-consent-title"
          data-roost="consent"
          style={{ marginTop: '12px', padding: '12px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-subtle)', backgroundColor: 'var(--bg-hover)' }}
        >
          <p id="roost-consent-title" style={{ fontSize: 'var(--t-meta)', fontWeight: '600', color: navy, margin: 0 }}>
            Before {name} answers typed questions
          </p>
          <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '6px 0 0', lineHeight: 1.5 }}>
            {name} writes its answers with Google's Gemini. To answer a question you type, {name} sends Google your question, your venue's name and numbers, and the venue details you filled in, including your notes.
          </p>
          <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '6px 0 0', lineHeight: 1.5 }}>
            Your name and your email are not sent. Answers are generated and can be wrong. The suggested questions work either way, and you can turn this off later, under the question box.
          </p>
          {consentError && (
            <p role="alert" style={{ fontSize: 'var(--t-meta)', color: 'var(--accent-red-text)', fontWeight: '600', margin: '8px 0 0' }}>{consentError}</p>
          )}
          <div style={{ display: 'flex', gap: '8px', marginTop: '10px' }}>
            <button
              type="button"
              className="hit44"
              onClick={() => { setConsentDeclined(true); setConsentError(''); }}
              disabled={consentBusy}
              style={{ flex: 1, padding: '10px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-default)', background: 'var(--bg-card-solid)', color: 'var(--text-primary)', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: consentBusy ? 'default' : 'pointer' }}
            >
              Not now
            </button>
            <button
              type="button"
              className="hit44"
              onClick={() => saveConsent(grantConsent, true)}
              disabled={consentBusy}
              style={{ flex: 1, padding: '10px', borderRadius: 'var(--r-sm)', border: 'none', background: navyBg, color: 'white', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: consentBusy ? 'wait' : 'pointer', opacity: consentBusy ? 0.6 : 1 }}
            >
              {consentBusy ? 'Saving…' : 'Allow'}
            </button>
          </div>
        </div>
      )}
      {askingConsent && consentDeclined && (
        <p style={{ fontSize: 'var(--t-micro)', color: 'var(--text-tertiary)', margin: '12px 0 0', lineHeight: 1.5 }}>
          Typed questions are off until you say yes.{' '}
          <button type="button" onClick={() => setConsentDeclined(false)} style={QUIET_LINK_STYLE}>Ask a typed question</button>
        </p>
      )}
      {!askingConsent && (
      <form onSubmit={submitQuestion} style={{ marginTop: '12px' }}>
        <div
          data-kb-keep=""
          style={{
            display: 'flex',
            alignItems: 'flex-end',
            gap: '8px',
            padding: '5px 5px 5px 12px',
            borderRadius: 'var(--r-lg)',
            backgroundColor: 'var(--bg-hover)',
            border: '1.5px solid',
            borderColor: focused ? 'rgba(30,58,92,0.30)' : 'var(--border-subtle)',
            boxShadow: focused ? '0 0 0 1px rgba(45,90,135,0.15)' : 'none',
            transition: 'border-color 0.2s ease, box-shadow 0.2s ease',
            opacity: freeText ? 1 : 0.6,
          }}
        >
          <textarea
            ref={boxRef}
            /* The box around it shows focus, so it gives up the app-wide ring (index.css). */
            className="roost-composer"
            rows={1}
            value={draft}
            maxLength={QUESTION_MAX_CHARS}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            disabled={busy || !freeText}
            placeholder={freeText ? PLACEHOLDER_TEXT : PLACEHOLDER_OFF}
            aria-label={`Ask ${name} a question`}
            autoComplete="off"
            enterKeyHint="send"
            style={{
              flex: 1,
              minWidth: 0,
              minHeight: `${COMPOSER_MIN_HEIGHT}px`,
              maxHeight: `${COMPOSER_MAX_HEIGHT}px`,
              padding: '12px 0',
              fontFamily: 'inherit',
              fontSize: 'var(--t-label)',
              lineHeight: 1.45,
              color: 'var(--text-primary)',
              backgroundColor: 'transparent',
              border: 'none',
              outline: 'none',
              resize: 'none',
              overflowY: 'hidden',
            }}
          />
          {/* Drawn at 34 with a transparent 44 point target over it (index.css). */}
          <button
            className="hit44"
            type="submit"
            disabled={!canAsk}
            aria-label={`Send your question to ${name}`}
            style={{
              width: '34px',
              height: '34px',
              minWidth: '34px',
              marginBottom: '3px',
              borderRadius: 'var(--r-pill)',
              border: 'none',
              backgroundColor: canAsk ? navy : 'transparent',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: canAsk ? 'pointer' : 'default',
              transition: 'background-color 0.2s ease',
            }}
          >
            {Icons.send(canAsk ? 'white' : 'var(--text-tertiary)', 16)}
          </button>
        </div>

        {freeText && draft.length > COUNTER_FROM && (
          <p style={{ fontSize: 'var(--t-micro)', color: 'var(--text-tertiary)', margin: '4px 0 0', textAlign: 'right' }}>
            {QUESTION_MAX_CHARS - draft.length} characters left
          </p>
        )}
        {/* The way back out of the yes, where the consent card said it would be. */}
        {freeText && aiConsent && typeof withdrawConsent === 'function' && (
          <p style={{ fontSize: 'var(--t-micro)', color: 'var(--text-tertiary)', margin: '5px 0 0', lineHeight: 1.5 }}>
            Typed questions go to Google's Gemini.{' '}
            <button type="button" onClick={() => saveConsent(withdrawConsent, false)} disabled={consentBusy} style={QUIET_LINK_STYLE}>Turn off</button>
            {consentError && <span role="alert" style={{ color: 'var(--accent-red-text)', fontWeight: '600' }}>{` ${consentError}`}</span>}
          </p>
        )}
      </form>
      )}
    </div>
  );
};

export default VenueAdvisorChat;
