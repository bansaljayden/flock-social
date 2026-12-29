import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BirdNote, ROOST_BIRD } from './ui/BirdieBird';
import { hourlyTypicalWords } from '../lib/crowd';
import { signInKey } from '../lib/sessionIdentity';
import { isNativeShell } from '../lib/nativeShell';

const FEATURE_NAME = 'Roost';

export const CARD_STYLE = {
  backgroundColor: 'var(--bg-card-solid)',
  borderRadius: 'var(--r-md)',
  padding: '12px',
  marginBottom: '12px',
  boxShadow: 'var(--card-shadow-sm)',
};

// The strip draws a score of 100 at 40px, so 40 is the smallest well no hour can overflow.
const HOUR_BAR_WELL_PX = 40;

const isRefusal = (entry) => !!entry && entry.status === 'refused';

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

// Conservative: a row that does not parse contributes nothing, and with none parsed nothing says
// open or closed.

const DAY_TOKENS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const dayIndex = (tok) => DAY_TOKENS.findIndex((d) => tok.toLowerCase().startsWith(d));

const parseDays = (text) => {
  if (typeof text !== 'string' || !text.trim()) return null;
  // Owners paste dashes of every width.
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

// From the clock: nothing here assumes the night.
const daypartTitle = (h) => (h >= 5 && h < 11 ? 'This morning' : h >= 11 && h < 17 ? 'Today' : 'Tonight');

const hourFromLabel = (label) => {
  const m = String(label).trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i);
  if (!m) return null;
  let h = Number(m[1]);
  if (/pm/i.test(m[3]) && h < 12) h += 12;
  if (/am/i.test(m[3]) && h === 12) h = 0;
  return h;
};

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
  // No label and no primitive value: nothing honest to print.
  const main = entry.label || ((typeof entry.value === 'string' || typeof entry.value === 'number') ? String(entry.value) : null);
  if (!main) return null;
  return (
    <div style={border}>
      <p style={{ fontSize: 'var(--t-meta)', fontWeight: '600', color: navy, margin: 0, lineHeight: 1.45 }}>{main}</p>
    </div>
  );
};

// Facts carry their date in value.date, per-day refusals in the id suffix.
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

// Memory only: nothing about the venue is written to disk.
let cardsStore = { key: null, at: 0, payload: null };

// A second tab signing in as another owner overwrites the shared `flockToken`.
const sessionKey = () => {
  try {
    const token = window.localStorage.getItem('flockToken') || '';
    return signInKey(token) || token.slice(-32) || null;
  } catch (e) {
    return null;
  }
};

const CARDS_HOLD_MS = 60 * 1000;

// Called between tests, so one venue's facts cannot leak into the next.
export const clearAdvisorCards = () => { cardsStore = { key: null, at: 0, payload: null }; };

// Null when the store is empty, past the window, or another account's.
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

const holdCards = (issuedUnder, payload) => {
  const holdable = !!issuedUnder && issuedUnder === sessionKey()
    && !!payload && payload.available !== false
    && Array.isArray(payload.cards) && payload.cards.length;
  cardsStore = holdable
    ? { key: issuedUnder, at: Date.now(), payload }
    : { key: null, at: 0, payload: null };
};

// The why and the button are on the intel card at the top of the tab.
const UNVERIFIED_NOTE = "Roost's cards open once your venue is verified.";

const VenueInsightCards = ({ fetchCards, colors, intel, liveReading, operatingHours, onOpenSettings, now }) => {
  const navy = colors?.navy || 'var(--text-primary)';
  // Drawn on this very render: no skeleton, no request.
  const [held] = useState(restoreCards);
  const [state, setState] = useState(held ? 'ready' : 'loading');
  const [payload, setPayload] = useState(held);
  const [lockedReason, setLockedReason] = useState(null);
  const [selectedDate, setSelectedDate] = useState(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const load = useCallback(async () => {
    if (typeof fetchCards !== 'function') return;
    setState('loading');
    // Compared again when the answer lands.
    const issuedUnder = sessionKey();
    try {
      const data = await fetchCards();
      holdCards(issuedUnder, data || null);
      if (!alive.current) return;
      setPayload(data || null);
      setState('ready');
    } catch (err) {
      if (!alive.current) return;
      // Nothing older is left standing behind the server's newest word.
      clearAdvisorCards();
      if (err?.status === 403) {
        // A build that does not sell on the web names no plan, the server's wording included; nor
        // does a web build inside the app (lib/nativeShell.js).
        setLockedReason(process.env.REACT_APP_PURCHASES !== 'off' && process.env.REACT_APP_PURCHASES !== 'iap' && !isNativeShell()
          ? (err?.data?.error || `${FEATURE_NAME} is the paid venue plan.`)
          : 'Not turned on for your venue.');
        setState('locked');
      } else {
        setState('error');
      }
    }
  }, [fetchCards]);

  // None at all on a mount that inherited a payload.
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

  const openSettings = () => {
    clearAdvisorCards();
    if (typeof onOpenSettings === 'function') onOpenSettings();
  };

  if (typeof fetchCards !== 'function') return null;

  if (state === 'loading') {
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
          bird={ROOST_BIRD}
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

  // No linked listing or unverified is an answer, not an error: the server's words.
  if (payload && payload.available === false) {
    return (
      <div style={CARD_STYLE}>
        <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: navy, margin: '0 0 8px' }}>{FEATURE_NAME}</h3>
        <BirdNote layout="row" bird={ROOST_BIRD} size={48} body={payload.unverified ? UNVERIFIED_NOTE : (payload.reason || 'Nothing to show yet.')} style={{ marginBottom: '10px' }} />
      </div>
    );
  }

  if (!cards.length) return null;

  // Open now, or hours unknown: today's facts under a daypart title. Otherwise the next opening.
  const openNow = windows.length ? isOpenAt(windows, clock) : null;
  const upNext = openNow === false ? nextOpening(windows, clock) : null;
  const heroDate = upNext ? upNext.date : todayStr;
  const heroTitle = upNext ? `When you open next: ${WEEKDAY_LONG[upNext.dow]}` : daypartTitle(clock.getHours());

  const heroDay = weekDays.find((d) => d.date === heroDate) || null;
  const heroEvent = aroundByDate.events[heroDate] || null;
  const heroWeather = aroundByDate.weather[heroDate] || null;
  const hasLive = !!liveReading && Number.isFinite(Number(liveReading.percent));
  const showHero = !!(heroDay || heroEvent || heroWeather || hasLive);
  // The scrubber leaves out the lines the lead card already printed for this day.
  const heroPrintedDayRows = !!(heroDay || heroEvent || heroWeather);

  const liveRowEl = (first) => (
    <div style={{ padding: '8px 0', borderTop: first ? 'none' : '1px solid var(--border-light)' }}>
      <p style={{ fontSize: 'var(--t-meta)', fontWeight: '600', color: navy, margin: 0, lineHeight: 1.45 }}>
        Users currently see {Number(liveReading?.percent)}% full, set by you.
      </p>
    </div>
  );

  const scrubberReaches = !!byId.week_ahead && byId.week_ahead.status !== 'locked' && weekDays.length >= 2;
  const weekDateSet = new Set(weekDays.map((d) => d.date));
  const aroundEntries = (Array.isArray(byId.around_you?.facts) ? byId.around_you.facts : []).filter(
    (e) => !(scrubberReaches && !isRefusal(e) && e.value && typeof e.value.date === 'string' && weekDateSet.has(e.value.date))
  );

  const activeDay = weekDays.find((d) => d.date === activeDate) || null;
  const activeEvent = activeDate ? aroundByDate.events[activeDate] : null;
  const activeWeather = activeDate ? aroundByDate.weather[activeDate] : null;
  const activeDayClosed = windows.length > 0 && activeDate
    ? !windows.some((w) => w.days.has(dowOf(activeDate)))
    : false;
  const heroCoversActiveDay = showHero && heroPrintedDayRows && activeDate === heroDate;

  // Narrowed to the venue's own hours, an hour of shoulder either side, when those hours parse.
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
      <p style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: navy, margin: '4px 2px 8px' }}>{FEATURE_NAME}</p>

      {showHero && (
        <div style={CARD_STYLE}>
          <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: navy, margin: '0 0 4px' }}>{heroTitle}</h3>
          {hasLive && liveRowEl(true)}
          {heroDay && <EntryRow entry={heroDay.entry} first={!hasLive} navy={navy} />}
          {heroEvent && <EntryRow entry={heroEvent} first={!hasLive && !heroDay} navy={navy} />}
          {heroWeather && <EntryRow entry={heroWeather} first={!hasLive && !heroDay && !heroEvent} navy={navy} />}
        </div>
      )}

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
                {/* Read off the bars drawn: projected, or typical for the venue's category. */}
                <p style={{ fontSize: 'var(--t-meta)', fontWeight: '600', color: 'var(--text-secondary)', margin: '0 0 6px' }}>
                  {`Today hour by hour (${hourlyTypicalWords(hourly, intel?.model) || 'projected'})`}
                </p>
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

      {byId.around_you && (byId.around_you.status === 'locked' || aroundEntries.length > 0)
        ? renderPlainCard({ ...byId.around_you, facts: aroundEntries })
        : null}

      {byId.listing_read_back && renderPlainCard(byId.listing_read_back)}

      {/* A live reading shows up the moment the owner sets one. */}
      {byId.readings_vs_estimates && renderPlainCard(byId.readings_vs_estimates, hasLive ? liveRowEl(true) : null)}

      {/* The server may grow a card this file does not name yet. */}
      {cards.filter((c) => !['last_night_verdict', 'week_ahead', 'around_you', 'listing_read_back', 'readings_vs_estimates'].includes(c.id)).map((c) => renderPlainCard(c))}
    </>
  );
};

export default VenueInsightCards;
