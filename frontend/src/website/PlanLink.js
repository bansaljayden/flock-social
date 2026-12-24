// A venue's /plan/<place id> link in a browser: a phone without Flock, a laptop, Android,
// and an iPhone with Flock until /plan/* is claimed in the association file.
import React, { useEffect, useMemo, useState } from 'react';
import { BirdieStill, WARM_BIRD } from '../components/ui/BirdieBird';
import { planFromPath, keepPlanPlace } from '../lib/planLink';
import { publicVenue } from '../lib/publicVenue';
import { lsGet } from '../lib/storage';
import './PlanLink.css';

// The app's own session key (services/api.js), read directly so this page
// does not pull the REST client into a chunk shipped to strangers.
const SESSION_KEY = 'flockToken';
// How long the page waits for the venue's name before it shows the plain headline.
const NAME_WAIT_MS = 700;

const pathPlace = () => {
  try { return (planFromPath(window.location.pathname) || {}).placeId || null; } catch { return null; }
};

export default function PlanLink() {
  const placeId = useMemo(pathPlace, []);
  const signedIn = useMemo(() => Boolean(lsGet(SESSION_KEY)), []);
  const [name, setName] = useState(null);
  const [ready, setReady] = useState(false);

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
  // below it never move. A name that comes back after that is not used.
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
    const timer = setTimeout(() => { settle(null); controller.abort(); }, NAME_WAIT_MS);
    publicVenue(placeId, controller.signal).then((venue) => settle(venue && venue.name));
    return () => { settled = true; clearTimeout(timer); controller.abort(); };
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
