import React from 'react';
import './authFrame.css';
import OPENINGS from './authOpenings.json';

/* The sign-in screen an address opens for somebody with no session. */
export function firstAuthScreen(pathname, search) {
  if (pathname === '/signup') return 'signup';
  const asked = new URLSearchParams(search || '');
  if (asked.get('venue') !== 'true') return 'login';
  return asked.get('setup') === '1' ? 'setup' : 'venue';
}

/* A screen that takes an opening's place is drawn at once: the title is already there. */
let waited = false;
const openingIsShown = (el) => { if (el) waited = true; };
export const cameAfterOpening = () => waited;
export const openingIsOver = () => { waited = false; };

/* What a sign-in screen shows until its own file is there: its title where it will stay, and the
   places of its buttons. scripts/build-cloudflare.js writes the same into /app and /signup, so a
   slow phone has it before any script has run. "app" is the iPhone app's sign-in. The logo is lazy
   so that somebody signed in, whose copy of the page hides all of this, does not download it. */
export default function AuthOpening({ screen }) {
  const { title, line, terms, rest } = OPENINGS[screen];
  return (
    <div className="auth-root auth-opening" ref={openingIsShown}>
      <div className="auth-col">
        <header className="auth-hero">
          <div className="auth-bg" aria-hidden="true" />
          <img className="auth-mark" src="/logo192.png" alt="" loading="lazy" aria-hidden="true" />
          <h1 className="auth-h1">{title}</h1>
          {line && <p className="auth-sub">{line}</p>}
        </header>
        <div className="auth-sheet" aria-hidden="true">
          {terms && <div className="auth-wait-terms" />}
          <div className="auth-wait" />
          <div className="auth-wait" />
          <div style={{ height: `${rest}px` }} />
        </div>
        <div className="auth-wait-bar" aria-hidden="true"><div className="auth-wait" /></div>
      </div>
      <p className="sr-only" role="status">Loading Flock.</p>
    </div>
  );
}
