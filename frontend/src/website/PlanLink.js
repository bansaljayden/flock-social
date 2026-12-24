// A venue's /plan/<place id> link in a browser: a phone without Flock, a laptop, Android,
// and an iPhone with Flock until /plan/* is claimed in the association file.
import React, { useEffect, useMemo, useState } from 'react';
import { BirdieStill, WARM_BIRD } from '../components/ui/BirdieBird';
import { planFromPath, keepPlanPlace } from '../lib/planLink';
import { lsGet } from '../lib/storage';

// The app's own session key (services/api.js), read directly so this page
// does not pull the REST client into a chunk shipped to strangers.
const SESSION_KEY = 'flockToken';
const API = process.env.REACT_APP_API_URL || 'https://api.flockcorp.com';
// How long the page waits for the venue's name before it shows the plain headline.
const NAME_WAIT_MS = 700;

const CSS = `
.pl {
  --pl-paper: #f1ede0;
  --pl-ink: #16283d;
  --pl-ink-2: #33475e;
  --pl-accent: #1e293b;
  --pl-accent-ink: #ffffff;
  --pl-rule: rgba(22, 40, 61, 0.16);
  font-family: 'Hanken Grotesk', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  background: var(--pl-paper);
  color: var(--pl-ink-2);
  -webkit-font-smoothing: antialiased;
  line-height: 1.55;
  min-height: 100vh;
  box-sizing: border-box;
  padding: clamp(24px, 6vw, 56px) 16px 56px;
}
@supports (min-height: 100dvh) { .pl { min-height: 100dvh; } }
@media (prefers-color-scheme: dark) {
  .pl {
    --pl-paper: #0f172a;
    --pl-ink: #f4efe3;
    --pl-ink-2: #c8c3b2;
    --pl-accent: #f1ede0;
    --pl-accent-ink: #1e293b;
    --pl-rule: rgba(244, 239, 227, 0.18);
    color-scheme: dark;
  }
}
.pl *, .pl *::before, .pl *::after { box-sizing: border-box; }
.pl-wrap { max-width: 30rem; margin: 0 auto; }
.pl-mark {
  display: inline-block;
  font-size: 15px;
  font-weight: 800;
  letter-spacing: -0.02em;
  color: var(--pl-ink);
  text-decoration: none;
  margin: 0 0 clamp(20px, 5vw, 32px);
}
.pl h1 {
  font-family: 'Fraunces', Georgia, serif;
  font-weight: 600;
  font-size: clamp(26px, 6vw, 34px);
  line-height: 1.15;
  letter-spacing: -0.01em;
  color: var(--pl-ink);
  margin: 12px 0 24px;
}
.pl-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  min-height: 48px;
  padding: 10px 16px;
  border-radius: 12px;
  font: inherit;
  font-size: 16px;
  font-weight: 600;
  cursor: pointer;
  text-decoration: none;
}
.pl-btn-primary { background: var(--pl-accent); color: var(--pl-accent-ink); border: 1px solid var(--pl-accent); }
.pl-btn-quiet { background: transparent; color: var(--pl-ink); border: 1px solid var(--pl-rule); margin-top: 10px; }
.pl-title { height: calc(3 * 1.15em); overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; opacity: 0; }
.pl-title.is-ready { opacity: 1; transition: opacity 160ms ease; }
@media (prefers-reduced-motion: reduce) { .pl-title.is-ready { transition: none; } }
`;

// What Flock's own server says of a verified venue: its name, and whether it is a daytime or an
// afternoon place. Null for any other place, or when the answer fails.
export async function publicVenue(placeId, signal) {
  try {
    const res = await fetch(`${API}/api/venues/public-name/${encodeURIComponent(placeId)}`, { signal, credentials: 'omit' });
    if (!res.ok) return null;
    const body = await res.json();
    const name = typeof body?.name === 'string' ? body.name.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
    return name ? { name, daytime: body.daytime === true, afternoon: body.afternoon === true } : null;
  } catch {
    return null;
  }
}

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
        <style>{CSS}</style>
        <p className="sr-only" role="status">Opening Flock.</p>
      </main>
    );
  }

  return (
    <main className="pl">
      <style>{CSS}</style>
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
