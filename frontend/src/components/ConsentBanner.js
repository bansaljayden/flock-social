import React from 'react';
import { readConsent, setConsent, consentUnanswered, onConsentChange, onAskAgain } from '../services/analyticsConsent';
import { consentBarHeld, onConsentBarHold } from '../lib/consentBarHold';
import { isNativeShell } from '../lib/nativeShell';

/** Both answers are the same size, the same weight and the same distance from the thumb. */
/* This bar is the website's. */
const WEB_COPY = 'Can we count anonymous page views to see what people read? No cookies, '
  + 'no advertising, no sharing. Saying no changes nothing about the site.';

const HEIGHT_VAR = '--cb-height';
const MAIN_NAV = 'nav[aria-label="Main"]';

function visibleNavHeight() {
  if (typeof document === 'undefined') return 0;
  let best = 0;
  for (const nav of document.querySelectorAll(MAIN_NAV)) {
    const rect = nav.getBoundingClientRect();
    if (rect.height > best && rect.width > 0) best = rect.height;
  }
  return Math.round(best);
}

export default function ConsentBanner({ onAnswer }) {
  const [open, setOpen] = React.useState(() => consentUnanswered());
  const [clearance, setClearance] = React.useState(() => visibleNavHeight());
  const [asked, setAsked] = React.useState(0);
  const wrapRef = React.useRef(null);
  // The button that opened the bar again. Safari never focuses a clicked button, so it is
  // handed over, not read from the page.
  const openerRef = React.useRef(null);
  // Read once per mount: the shell is decided at boot and does not change.
  // Inside the native app the bar never renders. See the note above WEB_COPY.
  const [inApp] = React.useState(() => isNativeShell());
  // A page that is holding the bar back (lib/consentBarHold.js).
  const [held, setHeld] = React.useState(() => consentBarHeld());
  React.useEffect(() => {
    setHeld(consentBarHeld());
    return onConsentBarHold(setHeld);
  }, []);

  // Reopened with no clearance, so it is measured afresh.
  React.useEffect(() => onConsentChange(() => {
    const unanswered = consentUnanswered();
    if (unanswered) setClearance(0);
    setOpen(unanswered);
  }), []);

  React.useEffect(() => onAskAgain((button) => {
    openerRef.current = button || null;
    setClearance(0);
    setOpen(true);
    setAsked((n) => n + 1);
  }), []);

  React.useEffect(() => {
    if (!open || inApp || held) return undefined;
    let frame = 0;
    let observer = null;
    const measure = () => {
      frame = 0;
      const h = visibleNavHeight();
      // A measured tab bar is the question answered, and resize still re-measures after
      // it.
      if (h > 0 && observer) { observer.disconnect(); observer = null; }
      setClearance((prev) => (prev === h ? prev : h));
      // The bar's own footprint: its height plus the 12px it floats above whatever is
      // under it.
      const el = wrapRef.current;
      const own = el ? Math.round(el.getBoundingClientRect().height) : 0;
      document.documentElement.style.setProperty(HEIGHT_VAR, `${own + 12 + h}px`);
    };
    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(measure);
    };
    // The tab bar mounts after sign-in, while the bar can already be showing, so watch
    // for it rather than measuring once.
    if (typeof MutationObserver === 'function') {
      observer = new MutationObserver(schedule);
      observer.observe(document.getElementById('root') || document.body, { childList: true, subtree: true });
    }
    measure();
    window.addEventListener('resize', schedule);
    return () => {
      window.removeEventListener('resize', schedule);
      if (observer) observer.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
      // Closing, or unmounting: nothing is under the bar any more, so nothing
      // should keep padding for it.
      document.documentElement.style.removeProperty(HEIGHT_VAR);
    };
  }, [open, inApp, held]);

  // The bar is the last thing in the page, far from the button that asked for it. A frame
  // later, because Safari can drop a focus given while the page is still making room for it.
  React.useEffect(() => {
    if (!asked) return undefined;
    const frame = window.requestAnimationFrame(() => {
      if (wrapRef.current) wrapRef.current.querySelector('button').focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [asked]);

  if (!open || inApp || held) return null;
  const answer = (value) => {
    const before = readConsent();
    setConsent(value);
    setOpen(false);
    if (onAnswer) onAnswer(value, before);
    if (openerRef.current) openerRef.current.focus();
    openerRef.current = null;
  };
  return (
    <div
      ref={wrapRef}
      className="cb-wrap"
      role="dialog"
      aria-label="Analytics choice"
      style={{ '--cb-clearance': `${clearance}px` }}
    >
      <style>{CSS}</style>
      <p className="cb-copy">{WEB_COPY}</p>
      <div className="cb-actions">
        <button type="button" className="cb-btn" onClick={() => answer('no')}>No thanks</button>
        <button type="button" className="cb-btn" onClick={() => answer('yes')}>That's fine</button>
      </div>
    </div>
  );
}

// scroll-margin, not scroll-padding on the root: LandingPage.css says why (root padding
// makes Chrome re-centre the sticky header's own controls on every focus).
const CSS = `
#root:has(.lp, .pp, .gi, .tap, .rs, .tn) { padding-bottom: var(--cb-height, 0px); }
.lp main *, .lp footer *, .pp *, .gi *, .tap *, .rs *, .tn * {
  scroll-margin-bottom: calc(var(--cb-height, 0px) + 8px);
}
@media (min-width: 960px) {
  .pp-toc-inner { max-height: calc(100vh - 80px - var(--cb-height, 0px)); }
}
.cb-wrap {
  position: fixed;
  left: 12px;
  right: 12px;
  bottom: calc(12px + var(--cb-clearance, 0px) + env(safe-area-inset-bottom, 0px));
  z-index: 2147483000;
  max-width: 560px;
  margin: 0 auto;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 14px;
  padding: 14px 16px;
  border-radius: 14px;
  background: #fbf9f3;
  color: #33475e;
  /* Flat, with a firmer edge instead of a soft drop shadow: a card floating
     on a blur is the stock look the marketing pages dropped on 2026-10-03,
     and this bar sits on top of all of them. */
  border: 1px solid rgba(22, 40, 61, 0.28);
  font-family: 'Hanken Grotesk', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  font-size: 14px;
  line-height: 1.5;
}
@media (prefers-color-scheme: dark) {
  .cb-wrap {
    background: #1d293d;
    color: #c8c3b2;
    border-color: rgba(244, 239, 227, 0.18);
  }
}
/* On a phone the bar was 168px tall at 320, over the bottom of the home
   page's "Start a plan" and everything under it (2026-11-06). Tighter there;
   the buttons keep their 44px. */
@media (max-width: 480px) {
  .cb-wrap { padding: 10px 12px; font-size: 13.5px; }
}
.cb-copy { margin: 0; flex: 1 1 260px; min-width: 0; }
.cb-actions { display: flex; gap: 8px; flex: 0 0 auto; }
/* Both answers identical on purpose. Neither is the quiet one. */
.cb-btn {
  font: inherit;
  font-weight: 600;
  padding: 9px 14px;
  min-height: 44px;
  border-radius: 10px;
  border: 1px solid currentColor;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
`;
