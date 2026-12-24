import React, { useEffect, useRef, useState } from 'react';
import { START_DAYS_AHEAD } from '../lib/planLink';
import { nightOf, onNightOf } from '../lib/planTime';

const two = (n) => String(n).padStart(2, '0');
const dayOf = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const clockOf = (d) => `${two(d.getHours())}:${two(d.getMinutes())}`;

// What the host of a plan started on the website changes from its link (website/GuestInvite.js).
// `onSave` is given what differs: { eventTime, place }, with a null place for a vote left open.
export default function PlanChanges({ id, eventDate, day: dayIs, places, pick, weekly, busy, onSave, onSkip, onCancel, onProblem, children }) {
  const [day, setDay] = useState(() => dayOf(nightOf(eventDate)));
  const [clock, setClock] = useState(() => clockOf(eventDate));
  const [place, setPlace] = useState(pick);
  // Locked in or opened again from the vote while this is open: a save must not undo it.
  const [pickWas, setPickWas] = useState(pick);
  if (pickWas !== pick) {
    setPickWas(pick);
    setPlace(pick);
  }
  // 'skip' or 'off' while that one is being asked about.
  const [asking, setAsking] = useState(null);
  const asked = useRef(null);
  const keepRef = useRef(null);
  const skipRef = useRef(null);
  const cancelRef = useRef(null);

  // The button that was tapped goes with the question, so focus moves to the one that takes its place.
  useEffect(() => {
    const next = asking ? keepRef : asked.current && (asked.current === 'skip' ? skipRef : cancelRef);
    asked.current = asking;
    if (next && next.current) next.current.focus();
  }, [asking]);

  const now = new Date();
  const last = new Date(now.getFullYear(), now.getMonth(), now.getDate() + START_DAYS_AHEAD);

  const save = (e) => {
    e.preventDefault();
    if (busy) return;
    const [y, m, d] = day.split('-').map(Number);
    const [h, min] = clock.split(':').map(Number);
    const moved = day !== dayOf(nightOf(eventDate)) || clock !== clockOf(eventDate);
    const at = onNightOf(new Date(y, m - 1, d), h, min);
    if (!day || !clock || Number.isNaN(at.getTime())) { onProblem('Pick a day and a time.'); return; }
    if (moved && at <= now) { onProblem('That time has already passed. Pick a later one.'); return; }
    if (moved && day > dayOf(last)) {
      onProblem(`Pick a day by ${last.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })}.`);
      return;
    }
    onSave({ ...(moved ? { eventTime: at.toISOString() } : {}), ...(place !== pick ? { place: place || null } : {}) });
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
      {places.length > 0 && (
        <p className="gi-field">
          <label className="gi-label" htmlFor="gi-where">Where</label>
          <span className="gi-select">
            <select id="gi-where" className="gi-input" value={place} onChange={(e) => setPlace(e.target.value)}>
              <option value="">Still voting</option>
              {places.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </span>
        </p>
      )}
      {!asking ? (
        <p className="gi-row">
          <button type="submit" className="gi-btn gi-btn-strong" aria-disabled={busy}>Save</button>
          {weekly && (
            <button type="button" ref={skipRef} className="gi-btn-quiet" onClick={() => setAsking('skip')}>Skip this week</button>
          )}
          <button type="button" ref={cancelRef} className="gi-btn-quiet" onClick={() => setAsking('off')}>Cancel plan</button>
        </p>
      ) : (
        <div role="group" aria-labelledby="gi-sure">
          <p id="gi-sure">
            <strong>
              {asking === 'skip'
                ? `Skip ${dayIs}? Everybody answers again for the week after.`
                : "Cancel this plan? It can't be opened again."}
            </strong>
          </p>
          <p className="gi-row">
            <button type="button" ref={keepRef} className="gi-btn" onClick={() => setAsking(null)}>Keep it</button>
            {asking === 'skip'
              ? <button type="button" className="gi-btn" aria-disabled={busy} onClick={onSkip}>Skip it</button>
              : <button type="button" className="gi-btn gi-btn-bad" aria-disabled={busy} onClick={onCancel}>Cancel plan</button>}
          </p>
        </div>
      )}
      {children}
    </form>
  );
}
