import React, { useEffect, useRef, useState } from 'react';
import { START_DAYS_AHEAD } from '../lib/planLink';
import { nightOf, onNightOf } from '../lib/planTime';

const two = (n) => String(n).padStart(2, '0');
const dayOf = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const clockOf = (d) => `${two(d.getHours())}:${two(d.getMinutes())}`;

// What the host of a plan started on the website changes from its link (website/GuestInvite.js).
// `onSave` is given what differs: { eventTime, place }, with a null place for a vote left open.
export default function PlanChanges({ id, eventDate, places, pick, weekly, busy, onSave, onSkip, onCancel, onProblem, children }) {
  const [day, setDay] = useState(() => dayOf(nightOf(eventDate)));
  const [clock, setClock] = useState(() => clockOf(eventDate));
  const [place, setPlace] = useState(pick);
  const [sure, setSure] = useState(null);
  const keepRef = useRef(null);
  const cancelRef = useRef(null);

  // The button that was tapped goes with the question, so focus moves to the one that takes its place.
  useEffect(() => {
    const next = sure === null ? null : sure ? keepRef.current : cancelRef.current;
    if (next) next.focus();
  }, [sure]);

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
      {!sure ? (
        <p className="gi-row">
          <button type="submit" className="gi-btn gi-btn-strong" aria-disabled={busy}>Save</button>
          {weekly && (
            <button type="button" className="gi-btn-quiet" aria-disabled={busy} onClick={onSkip}>Skip this week</button>
          )}
          <button type="button" ref={cancelRef} className="gi-btn-quiet" onClick={() => setSure(true)}>Cancel plan</button>
        </p>
      ) : (
        <div role="group" aria-labelledby="gi-sure">
          <p id="gi-sure"><strong>Cancel this plan? It can't be opened again.</strong></p>
          <p className="gi-row">
            <button type="button" ref={keepRef} className="gi-btn" onClick={() => setSure(false)}>Keep it</button>
            <button type="button" className="gi-btn gi-btn-bad" aria-disabled={busy} onClick={onCancel}>Cancel plan</button>
          </p>
        </div>
      )}
      {children}
    </form>
  );
}
