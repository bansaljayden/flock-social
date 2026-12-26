import React, { useEffect, useId, useRef, useState } from 'react';
import { START_DAYS_AHEAD } from '../lib/planLink';
import { nightOf, onNightOf } from '../lib/planTime';

// The longest place somebody can put in (WEB_PLAN_PLACE_MAX in backend/routes/guest.js).
export const PLACE_MAX = 80;
// The choice of a place that is not on the list. No place is called this.
const ELSEWHERE = ' ';

const two = (n) => String(n).padStart(2, '0');
const dayOf = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const timeOf = (day, clock) => {
  const [y, m, d] = day.split('-').map(Number);
  const [h, min] = clock.split(':').map(Number);
  return onNightOf(new Date(y, m - 1, d), h, min);
};
const clockOf = (d) => `${two(d.getHours())}:${two(d.getMinutes())}`;

// A question in place of the button that asks it, which goes, so focus moves to the way out.
function Sure({ question, yes, bad, busy, onYes, onKeep }) {
  const id = useId();
  const keepRef = useRef(null);
  useEffect(() => { keepRef.current.focus(); }, []);
  return (
    <div role="group" aria-labelledby={id}>
      <p id={id}><strong>{question}</strong></p>
      <p className="gi-row">
        <button type="button" ref={keepRef} className="gi-btn" aria-disabled={busy} onClick={() => { if (!busy) onKeep(); }}>Keep it</button>
        <button type="button" className={bad ? 'gi-btn gi-btn-bad' : 'gi-btn'} aria-disabled={busy} onClick={onYes}>{yes}</button>
      </p>
    </div>
  );
}

/** Under a place in the vote: its host takes it off, with the votes for it. */
export function RemovePlace({ name, votes, busy, onRemove }) {
  const [asking, setAsking] = useState(false);
  const asked = useRef(false);
  const removeRef = useRef(null);
  useEffect(() => {
    if (asked.current && !asking) removeRef.current.focus();
    asked.current = asking;
  }, [asking]);

  if (!asking) {
    return (
      <button type="button" ref={removeRef} className="gi-btn-quiet gi-remove" aria-label={`Remove ${name}`} onClick={() => setAsking(true)}>
        Remove
      </button>
    );
  }
  const too = votes > 1 ? ` Its ${votes} votes go too.` : votes === 1 ? ' Its vote goes too.' : '';
  return <Sure question={`Remove ${name}?${too}`} yes="Remove" bad busy={busy} onYes={() => onRemove(name)} onKeep={() => setAsking(false)} />;
}

// What the host of a plan started on the website changes from its link (website/GuestInvite.js).
// `at` is where the plan is, typed over when `typed`, and else picked from `places`, with `pick` the
// one locked in. `onSave` is given what differs: { eventTime }, and { place } (null for a vote left
// open), { newPlace } or { remove }.
export default function PlanChanges({
  id, eventDate, day: dayIs, places, pick, at, typed: typedNow, about, weekly, busy, onSave, onClose, onSkip, onCancel, onProblem, children,
}) {
  const [day, setDay] = useState(() => dayOf(nightOf(eventDate)));
  const [clock, setClock] = useState(() => clockOf(eventDate));
  // Moved elsewhere while this is open: a field nobody has changed follows it, so a save of something
  // else does not move the plan back.
  const [filledFrom, setFilledFrom] = useState(eventDate);
  if (filledFrom.getTime() !== eventDate.getTime()) {
    setFilledFrom(eventDate);
    if (day === dayOf(nightOf(filledFrom))) setDay(dayOf(nightOf(eventDate)));
    if (clock === clockOf(filledFrom)) setClock(clockOf(eventDate));
  }
  // It stays the kind it opened as, under whoever is typing in it.
  const [typed] = useState(typedNow);
  const is = typed ? at : pick;
  const [place, setPlace] = useState(is);
  const [elsewhere, setElsewhere] = useState('');
  // Changed elsewhere while this is open, or from the vote below it: a save must not undo that.
  const [was, setWas] = useState(is);
  if (was !== is) {
    setWas(is);
    if (!typed || place === was) setPlace(is);
  }
  if (!typed && place && place !== is && place !== ELSEWHERE && !places.includes(place)) setPlace(is);
  // 'skip' or 'off' while that one is being asked about.
  const [asking, setAsking] = useState(null);
  const asked = useRef(null);
  const skipRef = useRef(null);
  const cancelRef = useRef(null);
  const whereRef = useRef(null);
  const elsewhereRef = useRef(null);

  useEffect(() => {
    const back = asked.current === 'skip' ? skipRef : cancelRef;
    if (asked.current && !asking && back.current) back.current.focus();
    asked.current = asking;
  }, [asking]);

  useEffect(() => { if (about === 'where') whereRef.current.focus(); }, [about]);

  const now = new Date();
  const last = new Date(now.getFullYear(), now.getMonth(), now.getDate() + START_DAYS_AHEAD);

  // An hour past midnight is on the date after the day picked, so that date is shown.
  const lands = timeOf(day, clock);
  const lateDate = day && clock && dayOf(lands) !== day
    ? lands.toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';

  const save = (e) => {
    e.preventDefault();
    if (busy) return;
    const moved = day !== dayOf(nightOf(eventDate)) || clock !== clockOf(eventDate);
    const to = timeOf(day, clock);
    if (!day || !clock || Number.isNaN(to.getTime())) { onProblem('Pick a day and a time.'); return; }
    if (moved && to <= now) { onProblem('That time has already passed. Pick a later one.'); return; }
    if (moved && day > dayOf(last)) {
      onProblem(`Pick a day by ${last.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })}.`);
      return;
    }
    let where = {};
    if (typed) {
      const name = place.trim();
      if (name !== is) where = name ? { newPlace: name } : { remove: is };
    } else if (place === ELSEWHERE) {
      where = { newPlace: elsewhere.trim() };
      if (!where.newPlace) { onProblem('Type the place, or pick another.'); elsewhereRef.current.focus(); return; }
    } else if (place !== is) {
      where = { place: place || null };
    }
    onSave({ ...(moved ? { eventTime: to.toISOString() } : {}), ...where });
  };

  return (
    <form className="gi-change" id={id} aria-label="Change the plan" onSubmit={save} noValidate>
      <div className="gi-change-when">
        <p className="gi-field">
          <label className="gi-label" htmlFor="gi-day">Day</label>
          <input
            id="gi-day" className="gi-input" type="date" value={day}
            min={dayOf(nightOf(now))} max={dayOf(last)} onChange={(e) => setDay(e.target.value)}
          />
        </p>
        <p className="gi-field">
          <label className="gi-label" htmlFor="gi-clock">Time</label>
          <input id="gi-clock" className="gi-input" type="time" value={clock} onChange={(e) => setClock(e.target.value)} />
        </p>
      </div>
      <p className="gi-msg gi-change-late" aria-live="polite">{lateDate}</p>
      <p className="gi-field">
        <label className="gi-label" htmlFor="gi-where">Where</label>
        {typed ? (
          <input
            id="gi-where" ref={whereRef} className="gi-input" type="text" value={place}
            maxLength={PLACE_MAX} autoComplete="off" onChange={(e) => setPlace(e.target.value)}
          />
        ) : (
          <span className="gi-select">
            <select id="gi-where" ref={whereRef} className="gi-input" value={place} onChange={(e) => setPlace(e.target.value)}>
              <option value="">Still voting</option>
              {places.map((p) => <option key={p} value={p}>{p}</option>)}
              <option value={ELSEWHERE}>Somewhere else</option>
            </select>
          </span>
        )}
      </p>
      {!typed && place === ELSEWHERE && (
        <p className="gi-field">
          <label className="gi-label" htmlFor="gi-elsewhere">Name of the place</label>
          <input
            id="gi-elsewhere" ref={elsewhereRef} className="gi-input" type="text" value={elsewhere}
            maxLength={PLACE_MAX} autoComplete="off" onChange={(e) => setElsewhere(e.target.value)}
          />
        </p>
      )}
      {!asking ? (
        <>
          <p className="gi-row">
            <button type="submit" className="gi-btn gi-btn-strong" aria-disabled={busy}>Save</button>
            <button type="button" className="gi-btn gi-btn-close" aria-disabled={busy} onClick={() => { if (!busy) onClose(); }}>Close</button>
          </p>
          <p className="gi-change-off">
            {weekly && (
              <button type="button" ref={skipRef} className="gi-btn-quiet" onClick={() => setAsking('skip')}>Skip this week</button>
            )}
            <button type="button" ref={cancelRef} className="gi-btn-quiet" onClick={() => setAsking('off')}>Cancel plan</button>
          </p>
        </>
      ) : asking === 'skip' ? (
        <Sure
          question={`Skip ${dayIs}? Everybody answers again for the week after.`} yes="Skip it" busy={busy}
          onYes={onSkip} onKeep={() => setAsking(null)}
        />
      ) : (
        <Sure
          question="Cancel this plan? You can't undo it." yes="Cancel plan" bad busy={busy}
          onYes={onCancel} onKeep={() => setAsking(null)}
        />
      )}
      {children}
    </form>
  );
}
