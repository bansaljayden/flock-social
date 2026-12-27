import React, { useCallback, useEffect, useState } from 'react';
import {
  acceptVenueInvite, getCurrentUser, isLoggedIn, openVenueInvite, ownVenueProfile, replaceSessionAtSignIn, signup, userMessage,
} from '../../services/api';
import { forgetVenueClaim, keepVenueClaim, rememberVenueIntent, venueClaimWaits } from '../../services/venueIntent';
import { eventWhenLine, weeklyWhenLine } from '../../lib/venueEvents';
import WhenLoaded from '../../lib/whenLoaded';
import useRestoredPage from '../../hooks/useRestoredPage';
import AuthOpening from './AuthOpening';
import AuthShell, {
  ageFromDob, AUTH, AuthError, AuthFieldError, AuthLabelRow, PasswordEye, returnGoesOn, useFormError,
} from './AuthShell';
import BirthYearField, { birthYearToDob } from './BirthYearField';
import { withSupportAddress } from '../ui/SupportAddress';
import Icons from '../ui/Icons';

/* A venue's own link, /claim#<token> (backend/services/venueInvites.js). A browser sends
   nothing after the # to a server. */

const loadSignIn = () => import(/* webpackChunkName: "claimsignin" */ './ClaimSignIn');

// What the server mints, whatever a mail program made of the link's end.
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

const FREE = [
  'See the groups with you in their vote',
  'Put a deal on your page',
  'Answer your reviews',
  'Get a QR code customers plan a visit from',
];

const FreeWithIt = ({ nights }) => (
  <section aria-labelledby="claim-free" style={{ marginBottom: '22px' }}>
    <h2 id="claim-free" className="auth-label" style={{ margin: 0 }}>Free with your account</h2>
    <ul style={{ listStyle: 'none', margin: '8px 0 0', padding: 0, display: 'grid', gap: '8px' }}>
      {[nights ? 'Change your nights, or take them off' : 'Post your events', ...FREE].map((line) => (
        <li key={line} style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: 'var(--t-body)', color: AUTH.cream }}>
          <span aria-hidden="true" style={{ display: 'inline-flex', flexShrink: 0, color: AUTH.green }}>{Icons.check('currentColor', 16)}</span>
          {line}
        </li>
      ))}
    </ul>
  </section>
);

const PROVIDERS = { google: 'Google', apple: 'Apple' };
const hasAccount = ({ email, signInWith }) => `${email} already has a Flock account${
  PROVIDERS[signInWith] ? ` that signs in with ${PROVIDERS[signInWith]}` : ''}.`;

const placeOf = (invite) => [invite.name, invite.town].filter(Boolean).join(', ');

// The set-up with its search filled in, for an account the venue could not be given to here.
const setUpPath = (invite, asked = '') => `/app?venue=true${asked}${invite
  ? `&find=${encodeURIComponent(`${invite.name} ${String(invite.town || '').split(',')[0]}`.trim().slice(0, 80))}` : ''}`;

// One mailbox however it is written, as the server has it (canonicalEmail in backend/routes/auth.js):
// Gmail reads no dots, and nothing from a +.
const mailbox = (address) => {
  const [local, domain] = String(address || '').trim().toLowerCase().split('@');
  return /^(gmail|googlemail)\.com$/.test(domain) ? `${local.split('+')[0].replace(/\./g, '')}@gmail.com` : `${local}@${domain}`;
};
const signedInAs = async (email) => {
  if (!isLoggedIn()) return false;
  const me = await getCurrentUser().catch(() => null);
  return mailbox((me?.user || me)?.email) === mailbox(email);
};
// Whether the account signed in here has this venue already, waiting for a person.
const hasThisVenue = async (placeId) => {
  if (!placeId || !isLoggedIn()) return false;
  const theirs = await ownVenueProfile().catch(() => null);
  return theirs?.google_place_id === placeId;
};

const ClaimVenuePage = () => {
  const [token, setToken] = useState(tokenHere);
  const [invite, setInvite] = useState(null);
  // reading, then the server's word for the link (open, account, taken), other (for another
  // address), signin (the account that holds it), busy (this account has a venue already), over, or
  // unreached.
  const [view, setView] = useState('reading');
  const [name, setName] = useState('');
  const [birthYear, setBirthYear] = useState('');
  const [password, setPassword] = useState('');
  const [shown, setShown] = useState(false);
  const { error, setError, fail, problemAt, onChange } = useFormError();
  const [saving, setSaving] = useState(false);

  useEffect(() => { document.title = 'Your venue on Flock'; }, []);
  useEffect(() => {
    replaceSessionAtSignIn(true);
    return () => replaceSessionAtSignIn(false);
  }, []);

  // A second link opened in this tab changes only what is after the #.
  useEffect(() => {
    const follow = () => setToken(tokenHere());
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, []);

  // For somebody signed in. When the venue cannot be theirs yet, the link stays with them until
  // their address is confirmed.
  const takeUp = useCallback((found) => {
    const say = (what) => { setInvite(found); setView(what); };
    keepVenueClaim(token);
    return acceptVenueInvite(token).then(
      ({ opened }) => {
        forgetVenueClaim();
        if (opened) window.location.assign('/app?venue=true');
        else say('busy');
      },
      (err) => {
        if (err?.status === 409) { forgetVenueClaim(); say('taken'); return; }
        if (err?.data?.emailVerificationRequired) venueClaimWaits();
        rememberVenueIntent();
        window.location.assign(setUpPath(found));
      },
    );
  }, [token]);

  const read = useCallback(() => {
    let left = false;
    setView(token ? 'reading' : 'over');
    if (!token) return undefined;
    openVenueInvite(token).then(
      async (found) => {
        const theirs = found.state === 'taken' ? isLoggedIn() : found.state === 'account' && await signedInAs(found.email);
        const waiting = found.state === 'open' && await hasThisVenue(found.placeId);
        if (left) return;
        if (waiting) { window.location.assign('/app?venue=true'); return; }
        if (theirs) { takeUp(found); return; }
        // Kept, so the tab an emailed link opens ends on the venue too.
        if (found.state !== 'taken') keepVenueClaim(token);
        setInvite(found);
        setView(found.state);
      },
      (err) => { if (!left) setView(err?.status === 410 ? 'over' : 'unreached'); },
    );
    return () => { left = true; };
  }, [token, takeUp]);
  useEffect(() => read(), [read]);
  // Back from the app: the link is read again, so an account it already made goes on.
  useRestoredPage(() => { setSaving(false); read(); });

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
        forgetVenueClaim();
        window.location.assign('/app?venue=true');
      } else {
        // The account was made and its listing was not, so the set-up asks for it.
        rememberVenueIntent();
        window.location.assign(setUpPath(invite));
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

  if (view === 'account' || view === 'other' || view === 'signin') {
    const another = view === 'other';
    return (
      <React.Suspense fallback={<AuthOpening screen="claim" />}>
        <WhenLoaded key={view} load={loadSignIn} fallback={<AuthOpening screen="claim" />}>
          {(SignIn) => (
            <SignIn
              startOnRegister={another}
              initialEmail={view === 'account' ? invite.email : ''}
              onLoginSuccess={() => takeUp(invite)}
              invited={another
                ? { token, place: placeOf(invite), back: invite.state === 'open' && `Use ${invite.email}`, onBack: () => setView('open') }
                : { token, place: placeOf(invite), note: view === 'account' && hasAccount(invite) }}
            />
          )}
        </WhenLoaded>
      </React.Suspense>
    );
  }

  const hero = (
    <>
      <img className="auth-mark" src="/logo192.png" alt="" aria-hidden="true" />
      <h1 className="auth-h1">Your venue on Flock</h1>
      {invite && <p className="auth-sub" style={{ maxWidth: 'none' }}>{placeOf(invite)}</p>}
    </>
  );

  if (view !== 'open') {
    const [words, label, go] = {
      taken: [`${invite?.name} is already on Flock under another account. If it is yours, email social@flockcorp.com and we will sort it out.`,
        'Sign in', () => (isLoggedIn() ? setView('signin') : window.location.assign('/app?venue=true'))],
      busy: [`This account already has a venue on Flock, so ${invite?.name} needs one of its own.`, 'Use another email', () => { keepVenueClaim(token); setView('other'); }],
      over: ['This link has expired, or part of it is missing.', 'Set up your venue', () => window.location.assign(setUpPath(null, '&setup=1'))],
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
          {saving ? 'Setting up…' : 'Claim our page'}
        </button>
      )}
    >
      <form
        id="claim-form"
        onSubmit={submit}
        onChange={onChange}
        onKeyDown={(e) => returnGoesOn(e, ['claim-name', 'claim-year', 'claim-password'])}
        noValidate
      >
        {invite.nights?.length > 0 && <StartsWith nights={invite.nights} />}
        <FreeWithIt nights={invite.nights?.length > 0} />
        <AuthError>{error}</AuthError>
        <div className="auth-field-row">
          <AuthLabelRow>
            <label className="auth-label" htmlFor="claim-email">Email</label>
            <button type="button" className="auth-link hit44" onClick={() => setView('other')}>Use another one</button>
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
            aria-invalid={problemAt('claim-name') ? true : undefined}
            aria-describedby={problemAt('claim-name') ? 'claim-name-problem' : undefined}
            required
          />
          <AuthFieldError id="claim-name-problem">{problemAt('claim-name')}</AuthFieldError>
        </div>
        <BirthYearField
          id="claim-year"
          hintId="claim-year-hint"
          value={birthYear}
          onChange={setBirthYear}
          hint="Yours, not the venue's. We use it to check your age."
          problem={problemAt('claim-year')}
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
              aria-invalid={problemAt('claim-password') ? true : undefined}
              aria-describedby={problemAt('claim-password') ? 'claim-password-problem claim-password-rules' : 'claim-password-rules'}
              required
            />
            <PasswordEye shown={shown} onToggle={() => setShown(!shown)} />
          </div>
          <AuthFieldError id="claim-password-problem">{problemAt('claim-password')}</AuthFieldError>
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
