// A venue's /plan/<place id> link in a browser: a phone without Flock, a laptop, Android,
// and an iPhone with Flock until /plan/* is claimed in the association file.
import React, { useEffect, useMemo, useState } from 'react';
import { BirdieStill, WARM_BIRD } from '../components/ui/BirdieBird';
import { START_DAYS_AHEAD, planFromPath, keepPlanPlace } from '../lib/planLink';
import { publicVenue } from '../lib/publicVenue';
import { dealWhen } from '../lib/venueDeal';
import { clockOfChoice } from '../lib/planTime';
import { eventPlanWhen, eventWhenLine, parseEventDay } from '../lib/venueEvents';
import { lsGet } from '../lib/storage';
import './PlanLink.css';

// The app's own session key (services/api.js), read directly so this page
// does not pull the REST client into a chunk shipped to strangers.
const SESSION_KEY = 'flockToken';
// How long the page waits for the venue's name before it shows the plain headline, and for what is
// on there, which goes under everything else and can come later.
const NAME_WAIT_MS = 700;
const EVENTS_WAIT_MS = 10000;

const pathPlace = () => {
  try { return (planFromPath(window.location.pathname) || {}).placeId || null; } catch { return null; }
};

// The start form filled in from one of the venue's events: its name, and the day and hour it is on.
const startFrom = (e, when) => {
  const q = new URLSearchParams({ plan: e.title.trim(), on: when.day });
  if (when.time) q.set('at', clockOfChoice(when.time));
  return `/start#${q}`;
};
// Each thing there to start a plan for: its name, when it is, and the start form for it. A deal on
// one weekday ("Tuesdays") is planned for the next one, and for any other the form asks.
const ONE_WEEKDAY = /^(?:mon|tues|wednes|thurs|fri|satur|sun)days?$/i;
const eventRow = ({ e, when }) => ({
  title: e.title,
  when: eventWhenLine(e.event_date, e.event_time, undefined, { weekly: e.repeats_weekly === true }),
  start: startFrom(e, when),
});
const dealRow = (deal) => {
  const q = new URLSearchParams({ plan: deal.title });
  if (ONE_WEEKDAY.test(deal.days || '')) q.set('on', deal.days.slice(0, 3).toLowerCase());
  return { title: deal.title, when: dealWhen(deal), start: `/start#${q}` };
};
// The events a plan can still be made for.
const plannable = (events, now = new Date()) => {
  const last = new Date(now.getFullYear(), now.getMonth(), now.getDate() + START_DAYS_AHEAD);
  return events
    .map((e) => ({ e, when: eventPlanWhen(e, now) }))
    .filter(({ when }) => when && parseEventDay(when.day) <= last);
};

export default function PlanLink() {
  const placeId = useMemo(pathPlace, []);
  const signedIn = useMemo(() => Boolean(lsGet(SESSION_KEY)), []);
  const [name, setName] = useState(null);
  const [ready, setReady] = useState(false);
  const [rows, setRows] = useState([]);

  useEffect(() => {
    document.title = placeId ? 'Plan a meetup | Flock' : 'Place not found | Flock';
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex';
    document.head.appendChild(meta);
    return () => { meta.remove(); };
  }, [placeId]);

  // Signed in on this browser already: straight to Start a flock.
  useEffect(() => {
    if (!placeId || !signedIn) return;
    keepPlanPlace(placeId);
    window.location.replace('/app');
  }, [placeId, signedIn]);

  // The headline appears once, with the name or without it, in a three-line box, so the buttons
  // below it never move. A name that comes back after that is not used; the events still are.
  useEffect(() => {
    if (!placeId || signedIn) return undefined;
    const controller = new AbortController();
    let settled = false;
    const settle = (found) => {
      if (settled) return;
      settled = true;
      if (found) setName(found);
      setReady(true);
    };
    const timer = setTimeout(() => settle(null), NAME_WAIT_MS);
    const giveUp = setTimeout(() => controller.abort(), EVENTS_WAIT_MS);
    publicVenue(placeId, controller.signal).then((venue) => {
      if (controller.signal.aborted) return;
      settle(venue && venue.name);
      if (venue) setRows([...plannable(venue.events).map(eventRow), ...(venue.deal ? [dealRow(venue.deal)] : [])]);
    });
    return () => { settled = true; clearTimeout(timer); clearTimeout(giveUp); controller.abort(); };
  }, [placeId, signedIn]);

  // Keep the place, then hand the browser to the start form or the app's door. A real
  // navigation rather than a link, because the write has to land first.
  const go = (where) => {
    keepPlanPlace(placeId);
    window.location.assign(where);
  };

  if (placeId && signedIn) {
    return (
      <main className="pl">
        <div className="pl-wrap">
          <a className="pl-mark hit44" href="/">Flock</a>
          <p className="sr-only" role="status">Opening Flock.</p>
        </div>
      </main>
    );
  }

  return (
    <main className="pl">
      <div className="pl-wrap">
        <a className="pl-mark hit44" href="/">Flock</a>
        <BirdieStill bird={WARM_BIRD} size={72} eager />
        {placeId ? (
          <>
            <h1 className={ready ? 'pl-title is-ready' : 'pl-title'}>{name ? `Plan a meetup at ${name} with your friends` : 'Plan a meetup here with your friends'}</h1>
            <button type="button" className="pl-btn pl-btn-primary" onClick={() => go('/start')}>Start a plan here</button>
            <button type="button" className="pl-btn pl-btn-quiet" onClick={() => go('/app')}>I already have an account</button>
            {rows.length > 0 && (
              <section className="pl-events" aria-labelledby="pl-events-heading">
                <h2 id="pl-events-heading">Happening here</h2>
                <ul>
                  {rows.map(({ title, when, start }, i) => (
                    <li key={i}>
                      <button type="button" className="pl-event" onClick={() => go(start)}>
                        <span className="pl-event-words">
                          <span className="pl-event-title">{title}</span>
                          {when && <span className="pl-event-when">{when}</span>}
                        </span>
                        <span className="pl-event-go">Start a plan</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        ) : (
          <>
            <h1>We couldn't find that place</h1>
            <a className="pl-btn pl-btn-primary" href="/app">Open Flock</a>
          </>
        )}
      </div>
    </main>
  );
}
