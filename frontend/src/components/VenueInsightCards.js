import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BirdNote, WARM_BIRD } from './ui/BirdieBird';
import { hourlySourcePhrase, hourlyTypicalOnly } from '../lib/crowd';
import { signInKey } from '../lib/sessionIdentity';
import { isNativeShell } from '../lib/nativeShell';

// No LLM anywhere near this file.

// The advisor surface's name, decided 2026-08-19. Title only; body copy stays
// unbranded. Every user-facing use goes through this constant.
const FEATURE_NAME = 'Roost';

const CARD_STYLE = {
  backgroundColor: 'var(--bg-card-solid)',
  borderRadius: 'var(--r-md)',
  padding: '12px',
  marginBottom: '12px',
  boxShadow: 'var(--card-shadow-sm)',
};

// The scrubber's hourly strip draws a score of 100 at 40px, so 40 is the smallest well no
// hour can overflow.
const HOUR_BAR_WELL_PX = 40;

// Whether the hourly strip's bars are this venue's, for its title: null for the venue's
// own estimates (titled projected), else what is typical for its category.
const hourlyTypicalWords = (bars, modelVersion) => {
  const phrase = hourlySourcePhrase(bars);
  if (phrase === null) return modelVersion ? null : 'typical for your category';
  if (hourlyTypicalOnly(bars)) return 'typical for your category';
  return /what is typical/.test(phrase) ? 'some hours typical for your category' : null;
};

const isRefusal = (entry) => !!entry && entry.status === 'refused';

// A refusal that says "add it in venue settings" and leaves the owner to find venue
// settings is half an answer.
const SETTINGS_PATH = /venue settings/i;
const pointsAtSettings = (entries) => entries.some(
  (e) => isRefusal(e) && SETTINGS_PATH.test(String(e.whatWouldUnlock || ''))
);

const localDateStr = (d) => {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const dowOf = (dateStr) => new Date(`${dateStr}T12:00:00Z`).getUTCDay();
const dayChipLabel = (dateStr) => {
  const d = new Date(`${dateStr}T12:00:00Z`);
  return { weekday: WEEKDAY_SHORT[d.getUTCDay()], dayNum: String(d.getUTCDate()) };
};

// Parsing is deliberately conservative: a row that does not parse contributes nothing,
// and no parsed rows at all means the screen makes no open or closed claims.

const DAY_TOKENS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const dayIndex = (tok) => DAY_TOKENS.findIndex((d) => tok.toLowerCase().startsWith(d));

const parseDays = (text) => {
  if (typeof text !== 'string' || !text.trim()) return null;
  // Owners paste dashes of every width; normalize en and em dashes (by code
  // point, so no literal dash character lives in this file) before matching.
  const s = text.toLowerCase().replace(/[\u2013\u2014]/g, '-');
  if (/(daily|every ?day|all week|7 days)/.test(s)) return new Set([0, 1, 2, 3, 4, 5, 6]);
  const out = new Set();
  if (/weekend/.test(s)) { out.add(0); out.add(6); }
  if (/weekday/.test(s)) [1, 2, 3, 4, 5].forEach((d) => out.add(d));
  const range = s.match(/\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*\s*(?:-|to|through|thru)\s*(sun|mon|tue|wed|thu|fri|sat)[a-z]*/);
  if (range) {
    let a = dayIndex(range[1]);
    const b = dayIndex(range[2]);
    out.add(a);
    let guard = 0;
    while (a !== b && guard < 7) { a = (a + 1) % 7; out.add(a); guard += 1; }
  } else {
    for (const tok of s.match(/\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*/g) || []) out.add(dayIndex(tok));
  }
  out.delete(-1);
  return out.size ? out : null;
};

const parseClockHour = (text) => {
  if (typeof text !== 'string') return null;
  const m = text.trim().toLowerCase().match(/^(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  if (h > 24 || min > 59) return null;
  if (m[3] && m[3].startsWith('p') && h < 12) h += 12;
  if (m[3] && m[3].startsWith('a') && h === 12) h = 0;
  return h + min / 60;
};

const parseOperatingWindows = (rows) => {
  if (!Array.isArray(rows)) return [];
  const windows = [];
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const days = parseDays(r.days);
    const open = parseClockHour(r.open);
    const close = parseClockHour(r.close);
    if (!days || open == null || close == null || open === close) continue;
    // close < open is an overnight window (a bar's 8pm to 2am), handled below.
    windows.push({ days, open, close });
  }
  return windows;
};

const isOpenAt = (windows, d) => {
  const day = d.getDay();
  const h = d.getHours() + d.getMinutes() / 60;
  return windows.some((w) => {
    if (w.close > w.open) return w.days.has(day) && h >= w.open && h < w.close;
    // Overnight: today's late half, or yesterday's spill past midnight.
    return (w.days.has(day) && h >= w.open) || (w.days.has((day + 6) % 7) && h < w.close);
  });
};

const nextOpening = (windows, from) => {
  const nowH = from.getHours() + from.getMinutes() / 60;
  for (let d = 0; d <= 7; d++) {
    const day = new Date(from);
    day.setDate(day.getDate() + d);
    const dow = day.getDay();
    const opens = windows.filter((w) => w.days.has(dow)).map((w) => w.open).sort((a, b) => a - b);
    for (const open of opens) {
      if (d === 0 && open <= nowH) continue;
      return { date: localDateStr(day), dow };
    }
  }
  return null;
};

// The lead card's title, from the clock. A breakfast cafe gets its morning, a
// lunch spot gets its day, and nothing here assumes the night.
const daypartTitle = (h) => (h >= 5 && h < 11 ? 'This morning' : h >= 11 && h < 17 ? 'Today' : 'Tonight');

// todayHourly entries label their hour as "6 AM" / "11 PM" strings.
const hourFromLabel = (label) => {
  const m = String(label).trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i);
  if (!m) return null;
  let h = Number(m[1]);
  if (/pm/i.test(m[3]) && h < 12) h += 12;
  if (/am/i.test(m[3]) && h === 12) h = 0;
  return h;
};

// One fact or refusal, as a row.
const EntryRow = ({ entry, first, navy }) => {
  const border = { padding: '8px 0', borderTop: first ? 'none' : '1px solid var(--border-light)' };
  if (isRefusal(entry)) {
    return (
      <div style={border}>
        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>{entry.reason}</p>
        {entry.whatWouldUnlock && (
          <p style={{ fontSize: 'var(--t-micro)', color: 'var(--text-tertiary)', margin: '4px 0 0', lineHeight: 1.5 }}>{entry.whatWouldUnlock}</p>
        )}
      </div>
    );
  }
  // A fact without a label and without a primitive value has nothing honest
  // to print, so it prints nothing (defensive; the server always labels).
  const main = entry.label || ((typeof entry.value === 'string' || typeof entry.value === 'number') ? String(entry.value) : null);
  if (!main) return null;
  return (
    <div style={border}>
      <p style={{ fontSize: 'var(--t-meta)', fontWeight: '600', color: navy, margin: 0, lineHeight: 1.45 }}>{main}</p>
    </div>
  );
};

// Pull the per-day structure out of the week-ahead card. Facts carry their
// date in value.date; per-day refusals carry it in the id suffix.
const parseWeekDays = (entries) => {
  const days = [];
  for (const e of entries) {
    if (isRefusal(e)) {
      if (typeof e.id === 'string' && e.id.startsWith('refuse_peak_')) {
        days.push({ date: e.id.slice('refuse_peak_'.length), entry: e });
      }
    } else if (e.value && typeof e.value.date === 'string') {
      days.push({ date: e.value.date, entry: e });
    }
  }
  days.sort((a, b) => (a.date < b.date ? -1 : 1));
  return days;
};

// Memory, not storage: a reload starts clean and nothing about the venue is written to
// disk.
let cardsStore = { key: null, at: 0, payload: null };

// `flockToken` is a shared localStorage key: a second tab signing in as another owner
// overwrites it under this one's feet.
const sessionKey = () => {
  try {
    const token = window.localStorage.getItem('flockToken') || '';
    return signInKey(token) || token.slice(-32) || null;
  } catch (e) {
    return null;
  }
};

// The window is sized for the trip to another tab and back, which takes seconds.
const CARDS_HOLD_MS = 60 * 1000;

// The suite can call it between tests so one venue's facts cannot leak into the next,
// which is the job clearAdvisorThread does for the conversation below this card.
export const clearAdvisorCards = () => { cardsStore = { key: null, at: 0, payload: null }; };

// What a fresh mount may draw before it asks for anything: null whenever the
// store is empty, past the window, or another account's.
const restoreCards = () => {
  if (!cardsStore.payload) return null;
  if (cardsStore.key !== sessionKey()) {
    clearAdvisorCards();
    return null;
  }
  if (Date.now() - cardsStore.at > CARDS_HOLD_MS) {
    clearAdvisorCards();
    return null;
  }
  return cardsStore.payload;
};

// Hands one payload to the next mount.
const holdCards = (issuedUnder, payload) => {
  const holdable = !!issuedUnder && issuedUnder === sessionKey()
    && !!payload && payload.available !== false
    && Array.isArray(payload.cards) && payload.cards.length;
  cardsStore = holdable
    ? { key: issuedUnder, at: Date.now(), payload }
    : { key: null, at: 0, payload: null };
};

// What this card says while the venue is not verified. The why and the button
// are on the intel card at the top of the same tab (see the unavailable branch).
const UNVERIFIED_NOTE = "Roost's cards open once your venue is verified.";

const VenueInsightCards = ({ fetchCards, colors, intel, liveReading, operatingHours, onOpenSettings, now }) => {
  const navy = colors?.navy || 'var(--text-primary)';
  // A payload still inside the window is drawn on this very render: no skeleton, no
  // request.
  const [held] = useState(restoreCards);
  // 'loading' | 'ready' | 'locked' | 'error'
  const [state, setState] = useState(held ? 'ready' : 'loading');
  const [payload, setPayload] = useState(held);
  const [lockedReason, setLockedReason] = useState(null);
  const [selectedDate, setSelectedDate] = useState(null);
  const alive = useRef(true);
  // Re-arm on mount, not just disarm on unmount.
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const load = useCallback(async () => {
    if (typeof fetchCards !== 'function') return;
    setState('loading');
    // Read who is asking before the request leaves, and compare it again when
    // the answer lands. See holdCards.
    const issuedUnder = sessionKey();
    try {
      const data = await fetchCards();
      // Held BEFORE the alive check on purpose.
      holdCards(issuedUnder, data || null);
      if (!alive.current) return;
      setPayload(data || null);
      setState('ready');
    } catch (err) {
      if (!alive.current) return;
      // A plan refusal or a failed read is the server's newest word about this
      // account, so nothing older is left standing behind it.
      clearAdvisorCards();
      if (err?.status === 403) {
        // A build that does not sell on the web (off, and iap, the App Store
        // one) names no plan (lib/purchasesBuild.js), including the server's
        // own wording. Nor does a web build inside the app: that wording asks
        // for a venue plan upgrade, and Roost is sold on the website only
        // (lib/nativeShell.js).
        setLockedReason(process.env.REACT_APP_PURCHASES !== 'off' && process.env.REACT_APP_PURCHASES !== 'iap' && !isNativeShell()
          ? (err?.data?.error || `${FEATURE_NAME} is the paid venue plan.`)
          : 'Not turned on for your venue.');
        setState('locked');
      } else {
        setState('error');
      }
    }
  }, [fetchCards]);

  // One read per mount, and none at all on a mount that inherited a payload.
  useEffect(() => { if (!held) load(); }, [held, load]);

  const clock = now instanceof Date ? now : new Date();

  const cards = useMemo(
    () => (Array.isArray(payload?.cards) ? payload.cards : []),
    [payload]
  );
  const byId = useMemo(() => {
    const m = {};
    for (const c of cards) m[c.id] = c;
    return m;
  }, [cards]);

  const weekDays = useMemo(
    () => parseWeekDays(Array.isArray(byId.week_ahead?.facts) ? byId.week_ahead.facts : []),
    [byId]
  );
  const lastEvening = localDateStr(new Date(clock.getFullYear(), clock.getMonth(), clock.getDate() - 1));
  const todayStr = clock.getHours() < 5 && weekDays.some((d) => d.date === lastEvening)
    ? lastEvening
    : localDateStr(clock);
  const aroundByDate = useMemo(() => {
    const m = { events: {}, weather: {} };
    const entries = Array.isArray(byId.around_you?.facts) ? byId.around_you.facts : [];
    for (const e of entries) {
      if (isRefusal(e) || !e.value || typeof e.value.date !== 'string') continue;
      if (typeof e.id === 'string' && e.id.startsWith('event_')) m.events[e.value.date] = e;
      if (typeof e.id === 'string' && e.id.startsWith('weather_')) m.weather[e.value.date] = e;
    }
    return m;
  }, [byId]);

  const windows = useMemo(() => parseOperatingWindows(operatingHours), [operatingHours]);

  const activeDate = selectedDate || (weekDays.some((d) => d.date === todayStr) ? todayStr : weekDays[0]?.date) || null;

  // The door to Settings is also notice that these facts are about to change.
  const openSettings = () => {
    clearAdvisorCards();
    if (typeof onOpenSettings === 'function') onOpenSettings();
  };

  if (typeof fetchCards !== 'function') return null;

  if (state === 'loading') {
    // One skeleton card standing in for the stack (.skeleton is the global
    // shimmer App.js defines; house rule 10, skeletons for page loads).
    return (
      <div style={CARD_STYLE} aria-hidden="true">
        <div className="skeleton" style={{ width: '45%', height: '14px', borderRadius: '4px', marginBottom: '10px' }} />
        <div className="skeleton" style={{ width: '85%', height: '11px', borderRadius: '4px', marginBottom: '8px' }} />
        <div className="skeleton" style={{ width: '60%', height: '11px', borderRadius: '4px' }} />
      </div>
    );
  }

  if (state === 'locked') {
    return (
      <div style={CARD_STYLE}>
        <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: navy, margin: '0 0 4px' }}>{FEATURE_NAME}</h3>
        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0 }}>{lockedReason}</p>
      </div>
    );
  }

  if (state === 'error') {
    return (
      <div style={CARD_STYLE}>
        <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: navy, margin: '0 0 8px' }}>{FEATURE_NAME}</h3>
        <BirdNote
          layout="row"
          bird={WARM_BIRD}
          size={48}
          role="alert"
          body="These didn't load."
          action={(
            <button
              className="hit44"
              onClick={load}
              style={{ padding: '8px 14px', borderRadius: 'var(--r-sm)', border: '1.5px solid var(--border-default)', backgroundColor: 'transparent', color: 'var(--text-secondary)', fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer' }}
            >
              Try again
            </button>
          )}
        />
      </div>
    );
  }

  // The route's own unavailable states (no linked listing, unverified) are a designed
  // answer, not an error: say the reason in the server's words.
  if (payload && payload.available === false) {
    return (
      <div style={CARD_STYLE}>
        <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: navy, margin: '0 0 8px' }}>{FEATURE_NAME}</h3>
        <BirdNote layout="row" bird={WARM_BIRD} size={48} body={payload.unverified ? UNVERIFIED_NOTE : (payload.reason || 'Nothing to show yet.')} style={{ marginBottom: '10px' }} />
      </div>
    );
  }

  if (!cards.length) return null;

  // The lead card: the venue's active daypart, or its next opening Open now (or hours
  // unknown): today's facts under a daypart title.
  const openNow = windows.length ? isOpenAt(windows, clock) : null;
  const upNext = openNow === false ? nextOpening(windows, clock) : null;
  const heroDate = upNext ? upNext.date : todayStr;
  // The day it leads with is in the title, since every line under it is that
  // day's.
  const heroTitle = upNext ? `When you open next: ${WEEKDAY_LONG[upNext.dow]}` : daypartTitle(clock.getHours());

  const heroDay = weekDays.find((d) => d.date === heroDate) || null;
  const heroEvent = aroundByDate.events[heroDate] || null;
  const heroWeather = aroundByDate.weather[heroDate] || null;
  const hasLive = !!liveReading && Number.isFinite(Number(liveReading.percent));
  const showHero = !!(heroDay || heroEvent || heroWeather || hasLive);
  // The lead card is the one that leads, so when the selected day IS the day it already
  // printed, the scrubber leaves those lines to it.
  const heroPrintedDayRows = !!(heroDay || heroEvent || heroWeather);

  const liveRowEl = (first) => (
    <div style={{ padding: '8px 0', borderTop: first ? 'none' : '1px solid var(--border-light)' }}>
      <p style={{ fontSize: 'var(--t-meta)', fontWeight: '600', color: navy, margin: 0, lineHeight: 1.45 }}>
        Users currently see {Number(liveReading?.percent)}% full, set by you.
      </p>
    </div>
  );

  // Density and repetition, which is the thing this product's copy rules exist to stop.
  const scrubberReaches = !!byId.week_ahead && byId.week_ahead.status !== 'locked' && weekDays.length >= 2;
  const weekDateSet = new Set(weekDays.map((d) => d.date));
  const aroundEntries = (Array.isArray(byId.around_you?.facts) ? byId.around_you.facts : []).filter(
    (e) => !(scrubberReaches && !isRefusal(e) && e.value && typeof e.value.date === 'string' && weekDateSet.has(e.value.date))
  );

  // ── The selected scrubber day ─────────────────────────────────────────────
  const activeDay = weekDays.find((d) => d.date === activeDate) || null;
  const activeEvent = activeDate ? aroundByDate.events[activeDate] : null;
  const activeWeather = activeDate ? aroundByDate.weather[activeDate] : null;
  const activeDayClosed = windows.length > 0 && activeDate
    ? !windows.some((w) => w.days.has(dowOf(activeDate)))
    : false;
  const heroCoversActiveDay = showHero && heroPrintedDayRows && activeDate === heroDate;

  // Today's hourly bars, narrowed to the venue's own listed hours (with an hour of
  // shoulder either side) when those hours parse.
  let hourly = activeDate === todayStr && Array.isArray(intel?.todayHourly) && intel.todayHourly.length > 0
    ? intel.todayHourly
    : null;
  if (hourly && windows.length) {
    const todayWins = windows.filter((w) => w.days.has(clock.getDay()));
    if (todayWins.length) {
      const inWindow = (h) => todayWins.some((w) => (
        w.close > w.open
          ? h >= Math.floor(w.open) - 1 && h < Math.ceil(w.close) + 1
          : h >= Math.floor(w.open) - 1 || h < Math.ceil(w.close) + 1
      ));
      const cut = hourly.filter((e) => {
        const h = hourFromLabel(e.hour);
        return h == null ? true : inWindow(h);
      });
      if (cut.length >= 4 && cut.length < hourly.length) hourly = cut;
    }
  }

  const renderCardShell = (card, children) => (
    <div key={card.id} style={CARD_STYLE}>
      <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: navy, margin: '0 0 4px' }}>{card.title}</h3>
      {children}
    </div>
  );

  const renderPlainCard = (card, extraFirstRow) => {
    if (card.status === 'locked') {
      // Roost is the one paid venue plan, so a locked card can only be waiting on Roost.
      return renderCardShell(card, (
        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0 }}>
          {(process.env.REACT_APP_PURCHASES !== 'off' && process.env.REACT_APP_PURCHASES !== 'iap') ? 'Part of Roost.' : 'Not turned on for your venue.'}
        </p>
      ));
    }
    const entries = Array.isArray(card.facts) ? card.facts : [];
    return renderCardShell(card, (
      <>
        {extraFirstRow}
        {entries.map((e, i) => (
          <EntryRow key={e.id || i} entry={e} first={i === 0 && !extraFirstRow} navy={navy} />
        ))}
        {typeof onOpenSettings === 'function' && pointsAtSettings(entries) && (
          <button
            className="hit44"
            onClick={openSettings}
            style={{ marginTop: '10px', padding: '8px 14px', borderRadius: 'var(--r-sm)', border: '1.5px solid var(--border-default)', backgroundColor: 'transparent', color: 'var(--text-secondary)', fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer' }}
          >
            Open venue settings
          </button>
        )}
      </>
    ));
  };

  return (
    <>
      {/* Section header: the surface's name. */}
      <p style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: navy, margin: '4px 2px 8px' }}>{FEATURE_NAME}</p>

      {/* The venue's own daypart in progress, or its next opening. */}
      {showHero && (
        <div style={CARD_STYLE}>
          <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: navy, margin: '0 0 4px' }}>{heroTitle}</h3>
          {hasLive && liveRowEl(true)}
          {heroDay && <EntryRow entry={heroDay.entry} first={!hasLive} navy={navy} />}
          {heroEvent && <EntryRow entry={heroEvent} first={!hasLive && !heroDay} navy={navy} />}
          {heroWeather && <EntryRow entry={heroWeather} first={!hasLive && !heroDay && !heroEvent} navy={navy} />}
        </div>
      )}

      {/* The verdict, first of the server's cards. */}
      {byId.last_night_verdict && renderPlainCard(byId.last_night_verdict)}

      {/* Week ahead with the day scrubber. */}
      {byId.week_ahead && (byId.week_ahead.status === 'locked' || weekDays.length < 2
        ? renderPlainCard(byId.week_ahead)
        : renderCardShell(byId.week_ahead, (
          <>
            <div style={{ display: 'flex', gap: '4px', margin: '6px 0 4px' }} role="group" aria-label="Pick a day">
              {weekDays.map((d) => {
                const { weekday, dayNum } = dayChipLabel(d.date);
                const selected = d.date === activeDate;
                return (
                  <button
                    key={d.date}
                    className="hit44"
                    onClick={() => setSelectedDate(d.date)}
                    aria-pressed={selected}
                    style={{
                      flex: 1, padding: '6px 2px', border: 'none', cursor: 'pointer',
                      backgroundColor: 'transparent',
                      borderBottom: selected ? `2px solid ${navy}` : '2px solid transparent',
                      display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '1px',
                    }}
                  >
                    <span style={{ fontSize: 'var(--t-micro)', fontWeight: selected ? '700' : '500', color: selected ? navy : 'var(--text-tertiary)' }}>{weekday}</span>
                    <span style={{ fontSize: 'var(--t-micro)', color: selected ? navy : 'var(--text-tertiary)' }}>{dayNum}</span>
                  </button>
                );
              })}
            </div>
            {!heroCoversActiveDay && activeDay && <EntryRow entry={activeDay.entry} first navy={navy} />}
            {activeDayClosed && (
              <p style={{ fontSize: 'var(--t-micro)', color: 'var(--text-tertiary)', margin: '2px 0 0' }}>Your listed hours say you're closed this day.</p>
            )}
            {hourly && (
              <div style={{ padding: '8px 0', borderTop: '1px solid var(--border-light)' }}>
                {/* The strip's title carries its one qualifier, read off the bars drawn
                    (hourlyTypicalWords): projected, or what is typical for the venue's
                    category. */}
                <p style={{ fontSize: 'var(--t-meta)', fontWeight: '600', color: 'var(--text-secondary)', margin: '0 0 6px' }}>
                  {`Today hour by hour (${hourlyTypicalWords(hourly, intel?.model) || 'projected'})`}
                </p>
                {/* The bar lives in a fixed well and the hour label sits under it in
                    flow. */}
                <div style={{ display: 'flex', gap: '3px', alignItems: 'flex-start' }}>
                  {hourly.map((h, i) => (
                    <div key={i} style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                      <div style={{ width: '100%', height: `${HOUR_BAR_WELL_PX}px`, display: 'flex', alignItems: 'flex-end' }}>
                        <div style={{ width: '100%', height: `${Math.min(HOUR_BAR_WELL_PX, Math.max(2, (Number(h.score) || 0) * 0.4))}px`, backgroundColor: navy, opacity: 0.85, borderRadius: '2px' }} />
                      </div>
                      {i % 3 === 0 && <span style={{ fontSize: 'var(--t-micro)', color: 'var(--text-tertiary)', marginTop: '3px', whiteSpace: 'nowrap' }}>{h.hour}</span>}
                    </div>
                  ))}
                </div>
              </div>
            )}
            {!heroCoversActiveDay && activeEvent && <EntryRow entry={activeEvent} navy={navy} />}
            {!heroCoversActiveDay && activeWeather && <EntryRow entry={activeWeather} navy={navy} />}
          </>
        )))}

      {/* Whatever the scrubber above could not reach. */}
      {byId.around_you && (byId.around_you.status === 'locked' || aroundEntries.length > 0)
        ? renderPlainCard({ ...byId.around_you, facts: aroundEntries })
        : null}

      {/* YOUR LISTING, READ BACK: intake facts, arithmetic joins, and prompts
          for the blanks. */}
      {byId.listing_read_back && renderPlainCard(byId.listing_read_back)}

      {/* A live reading shows up here the moment the owner sets one, so playing with the
          slider visibly does something. */}
      {byId.readings_vs_estimates && renderPlainCard(byId.readings_vs_estimates, hasLive ? liveRowEl(true) : null)}

      {/* Any card this file does not know by id still renders, generically:
          the server may grow a fifth card before this file learns its name. */}
      {cards.filter((c) => !['last_night_verdict', 'week_ahead', 'around_you', 'listing_read_back', 'readings_vs_estimates'].includes(c.id)).map((c) => renderPlainCard(c))}
    </>
  );
};

export default VenueInsightCards;
