import React, { useCallback, useEffect, useRef, useState } from 'react';
import Icons from '../ui/Icons';
import { isNativeShell } from '../../lib/nativeShell';
import { pendingInvite } from '../../services/inviteHandoff';
import { listenForKeyboard } from '../../hooks/useKeyboardInset';
import { isTextField, keyboardHeightNow, prefersReducedMotion } from '../../hooks/useScrollBoxKeyboard';
import { KEYBOARD_EASE, KEYBOARD_SHOW_MS } from '../../lib/keyboardMotion';
import { cameAfterOpening, openingIsOver } from './AuthOpening';
import './authFrame.css';

/* Auth shell — the shared surface behind Login and Signup. */

export const AUTH = {
  cream: '#f4efe3',      // 16.3:1 on the sheet
  cream2: '#c8c3b2',     // 10.6:1 on the sheet — every secondary line
  sheet: '#0b1220',
  navy: '#0f172a',
  steel: '#6d9ac3',      // focus rings and links: 6.3:1 on the sheet
  red: '#fca5a5',        // 8.9:1 on the error surface
  green: '#34d399',      // 9.7:1 on the sheet
};

/* The backdrop: the launch navy, painted by CSS. It stays an element so the
   screens' structure (and the hero's stacking above it) is unchanged. */
const AuthBackdrop = () => <div className="auth-bg" aria-hidden="true" />;

/* Eye toggle for password fields. */
export const PasswordEye = ({ shown, onToggle }) => (
  <button
    type="button"
    className="auth-eye hit44"
    onClick={onToggle}
    aria-label="Show password"
    aria-pressed={shown}
  >
    {/* eyeOff || eye: Icons.js is shared surface; if eyeOff is ever dropped
        the toggle degrades to a static eye rather than a crash. */}
    {((shown && Icons.eyeOff) || Icons.eye)('currentColor', 20)}
  </button>
);

// Google's official light button mark. Custom button, official artwork.
export const GoogleG = () => (
  <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
  </svg>
);

/* A labelled rule, not a floating "or". */
export const AuthRule = ({ label }) => (
  <div className="auth-rule"><span>{label}</span></div>
);

/* The way in for somebody who has no account and wants none yet. The page is the website's, so the
   iPhone app opens it in the browser. Somebody on their way into a plan is not sent to start another. */
export const StartWithoutAccount = () => {
  const [invited] = useState(() => !!pendingInvite());
  if (invited) return null;
  const native = isNativeShell();
  return (
    <a
      className="auth-secondary auth-start"
      href={native ? 'https://www.flockcorp.com/start' : '/start'}
      {...(native ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
    >
      Start a plan without an account
    </a>
  );
};

/* role="alert" announces the message the moment it renders. */
export const AuthError = ({ children }) => {
  const ref = useRef(null);
  useEffect(() => {
    if (children && ref.current) ref.current.focus();
  }, [children]);
  return children
    ? <div className="auth-error" role="alert" tabIndex={-1} ref={ref}>{children}</div>
    : null;
};

/* A form's one message: beside the field it is about when it is about one (AuthFieldError), until
   that field changes, else in the box on top. `onChange` goes on the form. */
export const useFormError = () => {
  const [said, setSaid] = useState({ text: '', field: '' });
  const setError = useCallback((text) => setSaid({ text: text || '', field: '' }), []);
  const fail = useCallback((field, text) => {
    setSaid({ text, field });
    document.getElementById(field)?.focus();
  }, []);
  const onChange = useCallback((e) => {
    const { id } = e.target;
    setSaid((was) => (was.field && was.field === id ? { text: '', field: '' } : was));
  }, []);
  return { error: said.field ? '' : said.text, setError, fail, problemAt: (id) => (said.field === id ? said.text : ''), onChange };
};

export const AuthFieldError = ({ id, children }) => (
  children ? <p className="auth-field-error" id={id} role="alert">{children}</p> : null
);

/* The good-news counterpart to AuthError. */
export const AuthNotice = ({ children }) => (
  children ? <div className="auth-notice" role="status">{children}</div> : null
);

/* `backend/utils/age.js` is the only authority: it recomputes the age from the stored
   date on every path, and no client can talk it out of an answer. */
export const MIN_AGE = 13;

export const ageFromDob = (value) => {
  if (!value) return null;
  const b = new Date(value);
  if (isNaN(b.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - b.getFullYear();
  const m = now.getMonth() - b.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < b.getDate())) age -= 1;
  return age;
};

/* Present, and a date a living person could have been born on. */
export const dobLooksReal = (value) => {
  const years = ageFromDob(value);
  return years !== null && years >= 0;
};

/* On a panel whose whole job is "check this date", showing a different date than the
   field holds is the one failure it cannot have. */
export const formatDob = (value) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
  if (!m) return String(value || '');
  const months = ['January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'];
  const month = months[Number(m[2]) - 1];
  if (!month) return String(value);
  return `${month} ${Number(m[3])}, ${m[1]}`;
};

/* The last look at a full date that says under 13: the server ends the account it is saved to.
   `idPrefix` names the date field, `<idPrefix>-dob`. */
export const DobCheck = ({ idPrefix, dob, onChange, onConfirm }) => (
  <div
    className="auth-check"
    role="group"
    aria-labelledby={`${idPrefix}-dob-check-title`}
    id={`${idPrefix}-dob-check`}
    tabIndex={-1}
  >
    <h2 id={`${idPrefix}-dob-check-title`}>Check this date</h2>
    <p>You entered {formatDob(dob)}.</p>
    <p>
      If that is right, Flock cannot keep an account for you and you will not be able to
      sign in again. That cannot be undone. If it is a typo, change it now.
    </p>
    <div className="auth-check-actions">
      <button type="button" onClick={() => { onChange(); document.getElementById(`${idPrefix}-dob`)?.focus(); }}>
        Change the date
      </button>
      <button type="button" onClick={onConfirm}>
        That date is right
      </button>
    </div>
  </div>
);

/* Guideline 1.2 / EULA consent. */
export const AuthConsent = () => (
  <p className="auth-legal">
    Creating an account means you agree to the{' '}
    <a href="https://www.flockcorp.com/terms" target="_blank" rel="noopener noreferrer">Terms</a>,{' '}
    <a href="https://www.flockcorp.com/privacy" target="_blank" rel="noopener noreferrer">Privacy Policy</a>, and{' '}
    <a href="https://www.flockcorp.com/guidelines" target="_blank" rel="noopener noreferrer">Community Guidelines</a>, including the product analytics they describe.
  </p>
);

export const passwordChecks = (password) => [
  { label: '8 characters', ok: password.length >= 8 },
  { label: 'One uppercase letter', ok: /[A-Z]/.test(password) },
  { label: 'One number', ok: /[0-9]/.test(password) },
];
export const passwordPasses = (password) => passwordChecks(password).every((c) => c.ok);

/* Every rule from the start, each in its not-yet state, so it is read before it is broken. The
   state is said by the sr-only text and shown by glyph and colour together. */
export const PasswordRules = ({ id, password }) => (
  <>
    <p className="sr-only" id={id}>
      Password must be at least 8 characters, with one uppercase letter and one number.
    </p>
    <ul aria-label="Password requirements" style={{ listStyle: 'none', margin: '12px 0 0', padding: 0, display: 'grid', gap: '7px' }}>
      {passwordChecks(password).map(({ label, ok }) => (
        <li
          key={label}
          style={{
            display: 'flex', alignItems: 'center', gap: '8px',
            fontSize: 'var(--t-meta)', fontWeight: '500',
            color: ok ? AUTH.green : AUTH.cream2,
          }}
        >
          <span aria-hidden="true" style={{ display: 'inline-flex', flexShrink: 0 }}>
            {(ok ? Icons.check : Icons.minus)('currentColor', 14)}
          </span>
          {label}
          <span className="sr-only">{ok ? ', met' : ', not met yet'}</span>
        </li>
      ))}
    </ul>
  </>
);

/* The link is the smaller, quieter half: it is a way out of the screen, not the thing the
   screen is for. */
export const AuthLabelRow = ({ children }) => (
  <div className="auth-label-row">{children}</div>
);

/* Return on a field with an empty one after it goes to that field, so only a filled form is sent
   from the keyboard. `ids` are the fields in screen order; one not on screen is passed over. */
export const returnGoesOn = (e, ids) => {
  if (e.key !== 'Enter' || e.nativeEvent?.isComposing) return;
  const at = ids.indexOf(e.target?.id);
  if (at < 0 || !String(e.target.value || '').trim()) return;
  const next = ids.slice(at + 1)
    .map((id) => document.getElementById(id))
    .find((el) => el && !el.disabled && !el.value);
  if (!next) return;
  e.preventDefault();
  next.focus();
};

/* What stands on the frame (authFrame.css), one stylesheet for every screen. */
/* .auth-field[type="date"]: an empty required date is :invalid, so its mm/dd/yyyy can be dimmed to
   the placeholder colour instead of reading as already answered. */
const AUTH_CSS = `
.auth-actions {
  position: sticky;
  bottom: calc(var(--cb-height, 0px) + var(--kb-pad, 0px));
  z-index: 2;
  padding: 12px 22px max(calc(var(--safe-bottom) + 16px), calc(var(--kb-slack, 0px) + 12px));
  background: ${AUTH.sheet};
  transition: bottom ${KEYBOARD_SHOW_MS}ms ${KEYBOARD_EASE};
}
.auth-actions::before {
  content: ''; position: absolute; left: 0; right: 0; bottom: 100%; height: 16px;
  background: linear-gradient(to top, ${AUTH.sheet}, rgba(11,18,32,0));
  pointer-events: none;
}

.auth-field-row { margin-bottom: 16px; }
.auth-label {
  display: block; margin: 0 0 7px 2px;
  font-size: 13px; font-weight: 600; color: ${AUTH.cream2};
}
.auth-field {
  width: 100%; box-sizing: border-box;
  height: 50px; padding: 0 14px;
  border-radius: 12px;
  border: 1px solid rgba(244,239,227,0.34);
  background-color: #181f2c !important;
  color: ${AUTH.cream} !important;
  caret-color: ${AUTH.steel} !important;
  font-size: 16px; font-weight: 500; font-family: inherit;
  outline: none;
  transition: border-color 0.18s ease, box-shadow 0.18s ease;
}
.auth-field::placeholder { color: #9a978a; opacity: 1; }
.auth-field:focus {
  border-color: ${AUTH.steel};
  box-shadow: 0 0 0 3px rgba(109,154,195,0.22);
}
.auth-root button:focus-visible,
.auth-root a:focus-visible {
  outline: 2px solid ${AUTH.steel};
  outline-offset: 2px;
}
.auth-field[type="date"] { color-scheme: dark; }
.auth-field[type="date"]:invalid { color: #9a978a !important; }
.auth-field[aria-invalid="true"] { border-color: ${AUTH.red}; }
.auth-field-error { margin: 7px 2px 0; font-size: 13.5px; font-weight: 600; line-height: 1.4; color: ${AUTH.red}; }
.auth-hint { margin: 7px 2px 0; font-size: 12.5px; line-height: 1.45; color: ${AUTH.cream2}; }

.auth-pw-wrap { position: relative; }
.auth-pw-wrap .auth-field { padding-right: 52px; }
.auth-eye {
  position: absolute; right: 3px; top: 50%;
  transform: translateY(-50%);
  width: 44px; height: 44px;
  display: flex; align-items: center; justify-content: center;
  background: none; border: none; border-radius: 11px;
  color: ${AUTH.cream2}; cursor: pointer;
  transition: color 0.15s ease;
}
.auth-eye:hover { color: ${AUTH.cream}; }
.auth-eye:active { transform: translateY(-50%) scale(0.92); }

.auth-primary {
  width: 100%; height: 54px;
  border: none; border-radius: 14px;
  background: ${AUTH.cream}; color: ${AUTH.navy};
  font-size: 16px; font-weight: 800; letter-spacing: 0.2px; font-family: inherit;
  cursor: pointer;
  box-shadow: 0 10px 28px rgba(0,0,0,0.38);
  transition: filter 0.15s ease, transform 0.12s ease;
}
.auth-primary:hover:not(:disabled) { filter: brightness(1.03); }
.auth-primary:active:not(:disabled) { transform: scale(0.985); }
.auth-primary:disabled { opacity: 0.6; cursor: progress; box-shadow: none; }

.auth-provider {
  width: 100%; height: 48px;
  display: flex; align-items: center; justify-content: center; gap: 10px;
  border: 1px solid #747775; border-radius: 12px;
  background: #ffffff; color: #1f1f1f;
  font-size: 15px; font-weight: 500; font-family: inherit;
  cursor: pointer;
  transition: filter 0.15s ease, transform 0.12s ease;
}
.auth-provider + .auth-provider { margin-top: 10px; }
.auth-provider:hover:not(:disabled) { filter: brightness(0.96); }
.auth-provider:active:not(:disabled) { transform: scale(0.985); }
.auth-provider:disabled { opacity: 0.6; cursor: progress; }

.auth-secondary {
  width: 100%; min-height: 48px; padding: 0 16px;
  border: 1px solid rgba(244,239,227,0.38); border-radius: 12px;
  background: none; color: ${AUTH.cream};
  font-size: 15px; font-weight: 600; font-family: inherit;
  cursor: pointer;
  transition: background 0.15s ease, transform 0.12s ease;
}
.auth-secondary:hover:not(:disabled) { background: rgba(244,239,227,0.08); }
.auth-secondary:active:not(:disabled) { transform: scale(0.985); }
.auth-secondary:disabled { opacity: 0.5; cursor: not-allowed; }

.auth-start {
  display: flex; align-items: center; justify-content: center;
  margin-top: 10px; text-decoration: none;
}

.auth-rule { display: flex; align-items: center; gap: 12px; margin: 24px 0 14px; }
.auth-rule::before, .auth-rule::after {
  content: ''; flex: 1; height: 1px; background: rgba(244,239,227,0.18);
}
.auth-rule span { font-size: 12.5px; font-weight: 600; color: ${AUTH.cream2}; }

.auth-error {
  border-radius: 12px; padding: 11px 14px; margin-bottom: 18px;
  background: rgba(239,68,68,0.12);
  border: 1px solid rgba(239,68,68,0.34);
  color: ${AUTH.red}; font-size: 13.5px; font-weight: 500; line-height: 1.45;
}
.auth-notice {
  border-radius: 12px; padding: 11px 14px; margin-bottom: 18px;
  background: rgba(52,211,153,0.10);
  border: 1px solid rgba(52,211,153,0.30);
  color: ${AUTH.green}; font-size: 13.5px; font-weight: 500; line-height: 1.45;
}

.auth-check {
  border-radius: 12px; padding: 13px 14px; margin-bottom: 18px;
  background: rgba(244,239,227,0.06);
  border: 1px solid rgba(244,239,227,0.24);
  color: ${AUTH.cream}; font-size: 13.5px; line-height: 1.5;
}
.auth-check h2 {
  margin: 0 0 6px; font-size: 14px; font-weight: 700; font-family: inherit;
  color: ${AUTH.cream};
}
.auth-check p { margin: 0 0 6px; color: ${AUTH.cream2}; }
.auth-check p:last-of-type { margin-bottom: 12px; }
.auth-check-actions { display: flex; gap: 10px; flex-wrap: wrap; }
.auth-check-actions button {
  flex: 1 1 140px; min-height: 44px; padding: 10px 12px;
  border-radius: 11px; border: 1px solid rgba(244,239,227,0.38);
  background: none; color: ${AUTH.cream};
  font-family: inherit; font-size: 14px; font-weight: 600; cursor: pointer;
  transition: background 0.15s ease;
}
.auth-check-actions button:hover { background: rgba(244,239,227,0.10); }
.auth-check-actions button:active { transform: scale(0.985); }
.auth-check-actions .auth-check-primary {
  background: ${AUTH.cream}; color: ${AUTH.navy}; border-color: ${AUTH.cream};
}
.auth-check-actions .auth-check-primary:hover { background: ${AUTH.cream}; filter: brightness(1.03); }
.auth-check-actions button:disabled { opacity: 0.6; cursor: progress; }

.auth-label-row {
  display: flex; align-items: baseline; justify-content: space-between; gap: 12px;
}
.auth-label-row .auth-label { margin-bottom: 7px; }
.auth-link {
  background: none; border: none; padding: 0; margin: 0 2px 7px 0;
  color: ${AUTH.cream}; font-size: 13px; font-weight: 600; font-family: inherit;
  cursor: pointer;
  text-decoration: underline; text-underline-offset: 3px;
  text-decoration-color: rgba(244,239,227,0.5);
}
.auth-link:hover { text-decoration-color: ${AUTH.cream}; }

.auth-apple-step { margin-top: 18px; }
.auth-step-line {
  margin: 0 0 12px 2px;
  font-size: 15px; font-weight: 600; line-height: 1.4; color: ${AUTH.cream};
}

.auth-legal {
  margin: 14px 0 0; font-size: 12.5px; line-height: 1.6;
  color: ${AUTH.cream2}; text-align: center;
}
.auth-legal a {
  color: ${AUTH.cream}; font-weight: 600; white-space: nowrap;
  text-decoration: underline; text-underline-offset: 2px;
  text-decoration-color: rgba(244,239,227,0.5);
}

.auth-foot {
  display: flex; align-items: center; justify-content: center; gap: 4px;
  margin-top: 22px; padding-top: 16px;
  border-top: 1px solid rgba(244,239,227,0.12);
  font-size: 14.5px; color: ${AUTH.cream2};
}
.auth-foot-early { margin-top: 8px; padding-top: 0; border-top: none; }
.auth-textbtn {
  min-height: 44px; padding: 0 8px;
  display: inline-flex; align-items: center;
  background: none; border: none;
  color: ${AUTH.cream}; font-size: 14.5px; font-weight: 700; font-family: inherit;
  cursor: pointer;
  text-decoration: underline; text-underline-offset: 3px; text-decoration-thickness: 1.5px;
  text-decoration-color: rgba(244,239,227,0.5);
}
.auth-textbtn:hover { text-decoration-color: ${AUTH.cream}; }

.auth-venue {
  display: flex; align-items: center; justify-content: center; gap: 5px;
  width: 100%; min-height: 48px; margin: 4px 0 0;
  background: none; border: none;
  color: ${AUTH.cream2}; font-size: 13.5px; font-family: inherit; cursor: pointer;
}
.auth-venue span {
  font-weight: 600;
  text-decoration: underline; text-underline-offset: 3px;
  text-decoration-color: rgba(200,195,178,0.55);
}
.auth-venue:hover span { text-decoration-color: ${AUTH.cream2}; }

/* The form and the button rise when one screen opens from another. The frame stays put, and a form
   that takes the opening's place is just there. */
@keyframes authRise { from { opacity: 0.01; transform: translateY(10px); } to { opacity: 1; transform: none; } }
.auth-form, .auth-actions > * { animation: authRise 0.45s cubic-bezier(0.16, 1, 0.3, 1) backwards; }
.auth-still .auth-form, .auth-still .auth-actions > * { animation: none; }
`;

/* In a browser the measurement comes from the visual viewport, which is the one number that
   reflects what is actually covering the page. */
const KB_STEP = 80;

const useKeyboardPad = () => {
  const [pad, setPad] = useState(0);
  useEffect(() => {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!vv) return undefined;
    let frame = 0;
    const read = () => {
      frame = 0;
      const covered = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      const stepped = covered < KB_STEP ? 0 : Math.floor(covered / KB_STEP) * KB_STEP;
      setPad((prev) => (prev === stepped ? prev : stepped));
    };
    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(read);
    };
    vv.addEventListener('resize', schedule);
    vv.addEventListener('scroll', schedule);
    read();
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      vv.removeEventListener('resize', schedule);
      vv.removeEventListener('scroll', schedule);
    };
  }, []);
  return pad;
};

/* The app's web view never shrinks for the keys (capacitor.config.ts), so there the keyboard's own
   events are the measure. The tallest height is kept until they go: the suggestions row on top of
   the keys comes and goes with every letter, and moving the form with it made the row flicker. */
const useAppKeys = () => {
  const [keys, setKeys] = useState(0);
  useEffect(() => {
    const stop = listenForKeyboard((height) => setKeys((was) => Math.max(was, height)), () => setKeys(0));
    setKeys(keyboardHeightNow()); // already up, when one sign-in screen opens from another
    return stop;
  }, []);
  return keys;
};

/* `actions` is the screen's one filled button, drawn in the bar at the bottom
   (.auth-actions in the notes above AUTH_CSS). */
const AuthShell = ({ hero, children, actions }) => {
  const rootRef = useRef(null);
  const keyboardPad = useKeyboardPad();
  const appKeys = useAppKeys();
  const [still] = useState(cameAfterOpening);
  useEffect(() => { openingIsOver(); }, []);

  // A browser scrolls the field being typed in above the keys. The app's web view does not know they are up.
  useEffect(() => {
    const root = rootRef.current;
    if (!appKeys || !root) return undefined;
    const reveal = () => {
      const field = document.activeElement;
      if (!isTextField(field) || !root.contains(field) || typeof field.scrollIntoView !== 'function') return;
      field.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    };
    reveal();
    root.addEventListener('focusin', reveal);
    return () => root.removeEventListener('focusin', reveal);
  }, [appKeys]);

  return (
  <div
    ref={rootRef}
    className={still ? 'auth-root auth-still' : 'auth-root'}
    style={appKeys
      ? { '--kb-pad': `max(0px, calc(${appKeys}px - var(--safe-bottom)))`, '--kb-slack': '0px' }
      : { '--kb-pad': `${keyboardPad}px`, '--kb-slack': keyboardPad ? `${KB_STEP}px` : '0px' }}
  >
    <div className="auth-col">
      {/* The picture is sized to the hero, not to the window. */}
      <header className="auth-hero">
        <AuthBackdrop />
        {hero}
      </header>
      <main className="auth-main">
        <div className="auth-sheet"><div className="auth-form">{children}</div></div>
        {actions ? <div className="auth-actions">{actions}</div> : null}
      </main>
    </div>
    <style>{AUTH_CSS}</style>
  </div>
  );
};

export default AuthShell;
