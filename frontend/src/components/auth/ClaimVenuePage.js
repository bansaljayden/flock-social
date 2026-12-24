import React, { useCallback, useEffect, useState } from 'react';
import { openVenueInvite, signup, userMessage } from '../../services/api';
import { rememberVenueIntent } from '../../services/venueIntent';
import { eventWhenLine, weeklyWhenLine } from '../../lib/venueEvents';
import AuthOpening from './AuthOpening';
import AuthShell, { ageFromDob, AUTH, AuthError, AuthLabelRow, PasswordEye, returnGoesOn } from './AuthShell';
import BirthYearField, { birthYearToDob } from './BirthYearField';
import { withSupportAddress } from '../ui/SupportAddress';
import Icons from '../ui/Icons';

/* A venue's own link, /claim#<token>, from the email Flock sent it (backend/services/venueInvites.js).
   Everything the set-up would ask is already known, so this asks for a person and a password. The
   token stays behind the #, which a browser sends to no server. */

// What the server mints. Found inside whatever a mail program made of the link's end.
const TOKEN = /[1-9A-HJ-NP-Za-km-z]{22}/;
const tokenHere = () => (TOKEN.exec(window.location.hash) || [''])[0];

const PASSWORD_RULES = [
  ['8 characters', (v) => v.length >= 8],
  ['One uppercase letter', (v) => /[A-Z]/.test(v)],
  ['One number', (v) => /[0-9]/.test(v)],
];

const NIGHTS_SHOWN = 4;

// What the account starts with, from its listed nights (backend/services/listedNights.js).
const StartsWith = ({ nights }) => (
  <section aria-labelledby="claim-nights" style={{ marginBottom: '22px' }}>
    <h2 id="claim-nights" className="auth-label" style={{ margin: 0 }}>Already on your Flock page</h2>
    <ul style={{ listStyle: 'none', margin: '8px 0 0', padding: 0, display: 'grid', gap: '8px' }}>
      {nights.slice(0, NIGHTS_SHOWN).map((night) => (
        <li key={`${night.title} ${night.event_date} ${night.starts_at}`} style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: '16px', fontSize: 'var(--t-body)' }}>
          <span style={{ color: AUTH.cream, fontWeight: '600' }}>{night.title}</span>
          <span style={{ color: AUTH.cream2 }}>{(night.repeats_weekly === true ? weeklyWhenLine : eventWhenLine)(night.event_date, night.event_time)}</span>
        </li>
      ))}
      {nights.length > NIGHTS_SHOWN && <li style={{ fontSize: 'var(--t-body)', color: AUTH.cream2 }}>{`and ${nights.length - NIGHTS_SHOWN} more`}</li>}
    </ul>
  </section>
);

// The set-up with its search filled in, for an address the link was not sent to.
const setUpPath = (invite, asked = '&setup=1') => `/app?venue=true${asked}${invite
  ? `&find=${encodeURIComponent(`${invite.name} ${String(invite.town || '').split(',')[0]}`.trim().slice(0, 80))}` : ''}`;

const ClaimVenuePage = () => {
  const [token, setToken] = useState(tokenHere);
  const [invite, setInvite] = useState(null);
  // reading, then the server's word for the link (open, account, taken), over, or unreached.
  const [view, setView] = useState('reading');
  const [name, setName] = useState('');
  const [birthYear, setBirthYear] = useState('');
  const [password, setPassword] = useState('');
  const [shown, setShown] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => { document.title = 'Your venue on Flock'; }, []);

  // A second link opened in this tab changes only what is after the #.
  useEffect(() => {
    const follow = () => setToken(tokenHere());
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, []);

  const read = useCallback(() => {
    let left = false;
    setView(token ? 'reading' : 'over');
    if (!token) return undefined;
    openVenueInvite(token).then(
      (found) => { if (!left) { setInvite(found); setView(found.state); } },
      (err) => { if (!left) setView(err?.status === 410 ? 'over' : 'unreached'); },
    );
    return () => { left = true; };
  }, [token]);
  useEffect(() => read(), [read]);

  const fail = (id, message) => {
    setError(message);
    document.getElementById(id)?.focus();
  };

  const submit = async (e) => {
    e.preventDefault();
    if (saving) return;
    setError('');
    if (!name.trim()) { fail('claim-name', 'Add your name.'); return; }
    if (!birthYear) { fail('claim-year', 'Add the year you were born.'); return; }
    const dob = birthYearToDob(birthYear);
    if (!dob) { fail('claim-year', 'Write the year in full, like 1984.'); return; }
    if (!(ageFromDob(dob) >= 0)) { fail('claim-year', 'That year does not look right. Check it and try again.'); return; }
    if (!password) { fail('claim-password', 'Choose a password.'); return; }
    if (!PASSWORD_RULES.every(([, met]) => met(password))) {
      fail('claim-password', 'Your password is missing a requirement listed below it.');
      return;
    }
    setSaving(true);
    try {
      const { user } = await signup(name.trim(), invite.email, password, dob, { venue: true, venueInvite: token });
      if (user?.role === 'venue_owner') {
        window.location.assign('/app?venue=true');
      } else {
        // The account was made and its listing was not, so the set-up asks for it.
        rememberVenueIntent();
        window.location.assign(setUpPath(invite, ''));
      }
    } catch (err) {
      setError(userMessage(err, 'That did not save. Try again in a moment.'));
      setSaving(false);
      // An answer that got lost may have made the account, and then the way on is signing in.
      openVenueInvite(token).then(
        (found) => { if (found.state !== 'open') { setInvite(found); setView(found.state); } },
        (gone) => { if (gone?.status === 410) setView('over'); },
      );
    }
  };

  if (view === 'reading') return <AuthOpening screen="claim" />;

  const hero = (
    <>
      <img className="auth-mark" src="/logo192.png" alt="" aria-hidden="true" />
      <h1 className="auth-h1">Your venue on Flock</h1>
      {invite && <p className="auth-sub" style={{ maxWidth: 'none' }}>{[invite.name, invite.town].filter(Boolean).join(', ')}</p>}
    </>
  );

  if (view !== 'open') {
    const [words, label, go] = {
      account: [`${invite?.email} already has a Flock account.`, 'Sign in', () => window.location.assign(setUpPath(invite, ''))],
      taken: [`${invite?.name} is already on Flock under another account. If it is yours, email social@flockcorp.com and we will sort it out.`,
        'Sign in', () => window.location.assign('/app?venue=true')],
      over: ['This link has expired, or part of it is missing.', 'Set up your venue', () => window.location.assign(setUpPath(null))],
      unreached: ['Flock could not be reached.', 'Try again', read],
    }[view] || [];
    return (
      <AuthShell hero={hero} actions={<button type="button" className="auth-primary" onClick={go}>{label}</button>}>
        <p className="auth-step-line" role="status">{withSupportAddress(words)}</p>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      hero={hero}
      actions={(
        <button type="submit" form="claim-form" className="auth-primary" disabled={saving} aria-busy={saving || undefined}>
          {saving ? 'Setting up…' : 'Put us on Flock'}
        </button>
      )}
    >
      <form
        id="claim-form"
        onSubmit={submit}
        onKeyDown={(e) => returnGoesOn(e, ['claim-name', 'claim-year', 'claim-password'])}
        noValidate
      >
        {invite.nights?.length > 0 && <StartsWith nights={invite.nights} />}
        <AuthError>{error}</AuthError>
        <div className="auth-field-row">
          <AuthLabelRow>
            <label className="auth-label" htmlFor="claim-email">Email</label>
            <a className="auth-link hit44" href={setUpPath(invite)}>Use another one</a>
          </AuthLabelRow>
          <input
            id="claim-email"
            name="username"
            className="auth-field"
            type="email"
            value={invite.email}
            readOnly
            autoComplete="username"
          />
        </div>
        <div className="auth-field-row">
          <label className="auth-label" htmlFor="claim-name">Your name</label>
          <input
            id="claim-name"
            className="auth-field"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Who we should ask for"
            autoComplete="name"
            enterKeyHint="next"
            maxLength={255}
            required
          />
        </div>
        <BirthYearField
          id="claim-year"
          hintId="claim-year-hint"
          value={birthYear}
          onChange={setBirthYear}
          hint="Yours, not the venue's. We use it to check your age."
        />
        <div className="auth-field-row">
          <label className="auth-label" htmlFor="claim-password">Choose a password</label>
          <div className="auth-pw-wrap">
            <input
              id="claim-password"
              name="password"
              className="auth-field"
              type={shown ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 8 characters"
              autoComplete="new-password"
              enterKeyHint="go"
              aria-describedby="claim-password-rules"
              required
            />
            <PasswordEye shown={shown} onToggle={() => setShown(!shown)} />
          </div>
          <ul id="claim-password-rules" aria-label="Password requirements" style={{ listStyle: 'none', margin: '12px 0 0', padding: 0, display: 'grid', gap: '7px' }}>
            {PASSWORD_RULES.map(([label, met]) => {
              const ok = met(password);
              return (
                <li key={label} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: 'var(--t-meta)', fontWeight: '500', color: ok ? AUTH.green : AUTH.cream2 }}>
                  <span aria-hidden="true" style={{ display: 'inline-flex', flexShrink: 0 }}>{(ok ? Icons.check : Icons.minus)('currentColor', 14)}</span>
                  {label}
                  <span className="sr-only">{ok ? ', met' : ', not met yet'}</span>
                </li>
              );
            })}
          </ul>
        </div>
        <p className="auth-legal">
          Creating an account means you agree to the{' '}
          <a href="/terms" target="_blank" rel="noopener noreferrer">Terms</a>,{' '}
          <a href="/privacy" target="_blank" rel="noopener noreferrer">Privacy Policy</a>, and{' '}
          <a href="/guidelines" target="_blank" rel="noopener noreferrer">Community Guidelines</a>, including the product analytics they describe.
        </p>
      </form>
    </AuthShell>
  );
};

export default ClaimVenuePage;
