import React, { useState } from 'react';
import { login, signup, resendVerificationEmail, userMessage } from '../../services/api';
import { rememberVenueIntent } from '../../services/venueIntent';
import useGoogleAuth, { isGoogleSignInAvailable } from './useGoogleAuth';
import { inAppBrowser } from '../../lib/inAppBrowser';
import AppleSignInButton, { isAppleSignInAvailable } from './AppleSignInButton';
import AppleYearStep, { AppleStepContinue, useAppleYearStep } from './AppleYearStep';
import AuthShell, {
  ageFromDob, AUTH, AuthError, AuthFieldError, AuthLabelRow, AuthNotice, AuthRule, formatDob, GoogleG, MIN_AGE,
  PasswordEye, returnGoesOn, useFormError,
} from './AuthShell';
import BirthYearField, { birthYearToDob } from './BirthYearField';
import useConfirmWait from './useConfirmWait';
import useAfterReset from './useAfterReset';
import { ForgotPasswordScreen } from './PasswordReset';
import Icons from '../ui/Icons';
import { asksForAge } from '../../lib/nativeShell';
// The support address in a sentence, as a link and text that copies.
import { withSupportAddress } from '../ui/SupportAddress';

/* Venue portal — the operator's front door. */

const TERMS_URL = 'https://www.flockcorp.com/terms';
const PRIVACY_URL = 'https://www.flockcorp.com/privacy';
const GUIDELINES_URL = 'https://www.flockcorp.com/guidelines';

// The signup half of this form names no minimum age and enforces none, for the reasons
// written out at length in SignupScreen.js.

// `invited` is the venue whose own link this is drawn for (ClaimVenuePage.js): its name and town, a
// line about its account, and the way back to its form.
const VenueLoginScreen = ({ onLoginSuccess, onSwitchToUserLogin, startOnRegister, initialEmail = '', invited = null }) => {
  // Only the REQUEST half hangs off this screen.
  const [view, setView] = useState('form');
  const [isSignup, setIsSignup] = useState(() => startOnRegister === true);
  const [email, setEmail] = useState(initialEmail);
  const afterReset = useAfterReset(setEmail);
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  // Signing in still asks for the full date, and that asymmetry is the whole point.
  const [birthYear, setBirthYear] = useState('');
  const [backfillDob, setBackfillDob] = useState('');
  // The backfill 403 carries no flag, so an unflagged answer still gets the full date,
  // which is the safe default.
  const [dobGranularity, setDobGranularity] = useState(null);
  const askYearOnly = isSignup || dobGranularity === 'year';
  const dob = askYearOnly ? birthYearToDob(birthYear) : backfillDob;
  // The iphone app asks for no date of birth, on either half (App Review, guideline
  // 5.1.1(v); lib/nativeShell.js).
  const askAge = asksForAge();
  const providersFirst = isAppleSignInAvailable();
  // Where the date read-back sits, seen from the provider buttons.
  const dobCheckWhere = providersFirst ? 'below' : 'above';
  const [showPassword, setShowPassword] = useState(false);
  const { error, setError, fail, problemAt, onChange: onFormChange } = useFormError();
  const [loading, setLoading] = useState(false);
  // Google's round trip, kept apart from the form's, so its "Signing in…" is
  // drawn on the Google button and not on the form's button.
  const [googleBusy, setGoogleBusy] = useState(false);
  // Legacy accounts with no DOB on file get 403 {needsDob: true} at login.
  const [needsDob, setNeedsDob] = useState(false);
  // This form is the venue portal, so the account it would end is a customer's.
  const [dobConfirmed, setDobConfirmed] = useState('');
  // Signup sends a confirmation link and the account cannot do much until it is clicked.
  const [awaitingVerification, setAwaitingVerification] = useState(false);
  // The account that sign-up made, when the server named it.
  const [pendingUser, setPendingUser] = useState(null);
  // Did the mail actually go out.
  const [linkSent, setLinkSent] = useState(true);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [resendNote, setResendNote] = useState('');
  const [mailRefused, setMailRefused] = useState(false);

  React.useEffect(() => {
    if (resendCooldown <= 0) return undefined;
    const t = setTimeout(() => setResendCooldown((n) => n - 1), 1000);
    return () => clearTimeout(t);
  }, [resendCooldown]);

  const confirm = useConfirmWait({
    waiting: awaitingVerification,
    accountId: pendingUser?.id ?? null,
    onConfirmed: onLoginSuccess,
    setNote: setResendNote,
  });
  const confirmChecking = confirm.checking;
  const handleConfirmed = confirm.check;

  const handleResend = async () => {
    if (resendCooldown > 0) return;
    setResendNote('');
    setResendCooldown(60);
    try {
      // The resend route answers with the same `verificationSent` flag, so a
      // send that was accepted but not made is not reported as one that was.
      const data = await resendVerificationEmail();
      // Already confirmed (the link was opened somewhere else): the server
      // sends nothing and says so, and the account goes on in.
      if (data?.email_verified === true) {
        setResendCooldown(0);
        await handleConfirmed();
        return;
      }
      const sent = data?.verificationSent !== false;
      setLinkSent((was) => was || sent);
      if (data?.mailRefused) setMailRefused(true);
      setResendNote(data?.mailRefused
        ? 'We cannot mail this address: mail to it bounced or was reported as spam before. Email social@flockcorp.com from it and we will clear that.'
        : sent
          ? 'Sent. Check your inbox, and your spam folder.'
          : 'That one did not go out either. Nothing is wrong with your account, and the link is still worth asking for.');
    } catch (err) {
      // Most likely never sent; if it was, the server's own one-a-minute limit answers the next tap.
      if (err?.isNetworkError && !err.isTimeout && !err.isBadReply) setResendCooldown(0);
      // Render it rather than a hardcoded guess; fall back to generic copy only when the
      // body carried no sentence.
      if (err?.status === 429) setResendNote(userMessage(err, 'That is a lot of emails. Try again later.'));
      else setResendNote(userMessage(err, 'Could not send it just now. Try again shortly.'));
    }
  };

  const pwChecks = [
    { label: '8 characters', ok: password.length >= 8 },
    { label: 'One uppercase letter', ok: /[A-Z]/.test(password) },
    { label: 'One number', ok: /[0-9]/.test(password) },
  ];

  // Present, and a date a living person could have been born on.
  const dobLooksReal = (value) => {
    const years = ageFromDob(value);
    return years !== null && years >= 0;
  };

  // The same Apple step as the consumer screens (see AppleYearStep.js): a brand new Apple ID
  // is asked for a year, and Continue finishes the account with the same sign-in.
  const apple = useAppleYearStep({ fieldId: 'venue-apple-year', onSuccess: onLoginSuccess });
  const appleStep = apple.step;
  // And the same step for a new Google account, whose creation 403 comes with the proof
  // from Google's sheet held (makeResume in useGoogleAuth.js).
  const google = useAppleYearStep({ fieldId: 'venue-google-year', provider: 'Google', onSuccess: onLoginSuccess });
  // One step open at a time, so there is only ever one year field on screen.
  const stepOpen = Boolean(appleStep || google.step);
  const leaveSteps = () => { apple.leave(); google.leave(); };
  // A message about an Apple tap goes where the person is looking: into the
  // step while it is open, otherwise the form's box.
  const showAppleError = (message) => (appleStep ? apple.setError(message) : setError(message));
  // A message about the year itself goes beside whichever year field is on
  // screen: a step's while one is open, otherwise the form's box.
  const showYearError = (message) => (appleStep
    ? apple.setError(message)
    : google.step ? google.setError(message) : setError(message));
  // The year field on screen.
  const yearFieldId = appleStep ? 'venue-apple-year' : google.step ? 'venue-google-year' : 'venue-dob';

  // Native iOS runs Google's own SDK, everything else the GIS browser flow;
  // one hook, one backend route, and the needsDob 403 handled the same on both.
  const startGoogle = useGoogleAuth({
    onSuccess: (user) => { leaveSteps(); onLoginSuccess(user); },
    onError: (msg, err, resume) => {
      if (err?.data?.needsDob) {
        const granularity = err.data.dobGranularity || null;
        setNeedsDob(true);
        setDobGranularity(granularity);
        // A new account asked for its year, with Google's proof held: the
        // Google step, in the Google button's place. The server's "tap
        // Continue with Google again" is what the step makes unnecessary.
        if (granularity === 'year' && resume) {
          setError('');
          apple.leave();
          google.hold(resume);
          return;
        }
        // Nothing held, or the full date a backfill needs: the field goes
        // back up to the form.
        leaveSteps();
        setError(granularity === 'year'
          ? 'Add the year you were born below, then tap Continue with Google again.'
          : 'Add your date of birth below, then tap Continue with Google again.');
      } else if (google.step) {
        // The retap after a timeout, answered: beside the button tapped.
        google.setError(msg || 'Google sign-in failed');
      } else {
        setError(msg || 'Google sign-in failed');
      }
    },
    setBusy: setGoogleBusy,
  });

  const venueDobAge = ageFromDob(dob);
  // Gated on the FULL-DATE field being the one on screen.
  const dobNeedsCheck = !isSignup && !askYearOnly && needsDob
    && venueDobAge !== null && venueDobAge < MIN_AGE && dobConfirmed !== dob;

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    // The form carries noValidate, so every empty-field case has to be caught here or the
    // button does nothing at all on iOS.
    if (isSignup && !name.trim()) return fail('venue-name', 'Add your name.');
    if (isSignup && askAge && !birthYear) return fail(yearFieldId, 'Add the year you were born.');
    if (isSignup && askAge && !dob) return fail(yearFieldId, 'Write the year in full, like 2004.');
    if (dobNeedsCheck) {
      setError('Check the date of birth below before you continue.');
      document.getElementById('venue-dob-check')?.focus();
      return undefined;
    }
    if (!email.trim()) return fail('venue-email', 'Add your email address.');
    if (!password) return fail('venue-password', isSignup ? 'Choose a password.' : 'Add your password.');

    if (isSignup) {
      if (!pwChecks.every((c) => c.ok)) {
        return fail('venue-password', 'Your password is missing a requirement listed below it.');
      }
      // Shape only. What the date says about age is the server's call.
      if (askAge && !dobLooksReal(dob)) {
        return fail(yearFieldId, 'That year does not look right. Check it and try again.');
      }
    }

    setLoading(true);
    try {
      // signup's declared order is (name, email, password, dateOfBirth) — the
      // old call passed (email, password, name), mapping every field wrong.
      if (isSignup) {
        const data = await signup(name, email, password, askAge ? dob : undefined, { venue: true });
        if (data?.emailVerificationRequired) {
          // Absent means an older backend that does not report the field, and
          // that is treated as sent. Only an explicit false is a failed send.
          setLinkSent(data.verificationSent !== false);
          if (data.mailRefused) setMailRefused(true);
          setPendingUser(data.user || null);
          // The link in that email loads the app afresh, already signed in.
          // This is what tells that load the account came to run a venue.
          rememberVenueIntent();
          setAwaitingVerification(true);
          return;
        }
        onLoginSuccess(data.user);
      } else {
        // The typed date only, never the derived one: this is a backfill on
        // a row that exists, and a rounded date written there is permanent.
        const data = await login(email, password, needsDob && !askYearOnly && backfillDob ? backfillDob : undefined);
        onLoginSuccess(data.user);
      }
    } catch (err) {
      if (err.data?.needsDob) {
        setNeedsDob(true);
        // The date field is the only one this path may show.
        setDobGranularity(null);
        leaveSteps();
        setError(needsDob && !askYearOnly && backfillDob
          ? err.message
          : 'One more thing: add your date of birth below to continue.');
      } else {
        setError(err.message);
      }
    } finally {
      setLoading(false);
    }
  };

  const switchMode = () => {
    setIsSignup((v) => !v);
    setError('');
    setNeedsDob(false);
    setDobGranularity(null);
    setDobConfirmed('');
    setBirthYear('');
    setBackfillDob('');
    // A held Apple or Google sign-in belongs to the half it was asked on too.
    leaveSteps();
    // A password typed under the login rules is not carried into a signup form
    // that is about to grade it against a checklist.
    setPassword('');
  };

  const hero = (
    <>
      <img className="auth-mark" src="/logo192.png" alt="" aria-hidden="true" />
      <h1 className="auth-h1">{invited ? 'Your venue on Flock' : isSignup ? 'Register your venue' : 'Venue portal'}</h1>
      {invited && <p className="auth-sub" style={{ maxWidth: 'none' }}>{invited.place}</p>}
    </>
  );

  if (view === 'forgot') {
    return (
      <ForgotPasswordScreen
        initialEmail={email}
        onSent={rememberVenueIntent}
        onBack={() => setView('form')}
      />
    );
  }

  if (awaitingVerification) {
    return (
      <AuthShell
        hero={(
          <>
            <img className="auth-mark" src="/logo192.png" alt="" aria-hidden="true" />
            <h1 className="auth-h1">Confirm your email</h1>
            {linkSent
              ? <p className="auth-sub" style={{ maxWidth: 'none' }}>We sent a link to {email}. Open it and you are in.</p>
              : <p className="auth-sub" style={{ maxWidth: 'none' }}>The link to {email} did not go out. Ask for it below.</p>}
          </>
        )}
        /* The way forward is the filled button, in the actions bar with every other auth
           screen's. Until a link has gone out, that is asking for one. */
        actions={linkSent ? (
          <button type="button" onClick={() => handleConfirmed()} disabled={confirmChecking} className="auth-primary">
            {confirmChecking ? 'Checking' : 'I opened the link, continue'}
          </button>
        ) : (
          <button type="button" onClick={handleResend} disabled={resendCooldown > 0 || mailRefused} className="auth-primary">
            {mailRefused
              ? 'We cannot mail that address'
              : resendCooldown > 0 ? `Try again in ${resendCooldown}s` : 'Send the link'}
          </button>
        )}
      >
        {mailRefused && !resendNote && (
          <p role="status" className="auth-hint" style={{ margin: '0 0 12px' }}>{withSupportAddress('We cannot mail this address: mail to it bounced or was reported as spam before. Email social@flockcorp.com from it and we will clear that.')}</p>
        )}
        {resendNote && <p role="status" className="auth-hint" style={{ margin: '0 0 12px' }}>{withSupportAddress(resendNote)}</p>}
        {/* "again" is a claim too, so this one is drawn only once a link has gone out. */}
        {linkSent && (
          <button
            type="button"
            onClick={handleResend}
            disabled={resendCooldown > 0 || mailRefused}
            className="auth-secondary"
          >
            {mailRefused
              ? 'We cannot mail that address'
              : resendCooldown > 0 ? `Try again in ${resendCooldown}s` : 'Send the link again'}
          </button>
        )}
        {/* The set-up asks for the confirmed address only at its last step. */}
        {pendingUser && (
          <button
            type="button"
            onClick={() => confirm.finish(pendingUser)}
            className="auth-textbtn"
            style={{ display: 'block', margin: '14px auto 0' }}
          >
            Continue for now, confirm later
          </button>
        )}
        <p className="auth-foot">
          Signed up before?
          <button type="button" className="auth-textbtn" onClick={() => { setAwaitingVerification(false); setIsSignup(false); }}>Sign in</button>
        </p>
      </AuthShell>
    );
  }

  const consent = (
    <p className="auth-legal">
      Creating an account means you agree to the{' '}
      <a href={TERMS_URL} target="_blank" rel="noopener noreferrer">Terms</a>,{' '}
      <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer">Privacy Policy</a>, and{' '}
      <a href={GUIDELINES_URL} target="_blank" rel="noopener noreferrer">Community Guidelines</a>, including the product analytics they describe.
    </p>
  );

  const form = (
    <>
      {/* noValidate: see the signup screen. */}
      <form
        id="venue-form"
        onSubmit={handleSubmit}
        onChange={onFormChange}
        onKeyDown={(e) => returnGoesOn(e, ['venue-name', 'venue-dob', 'venue-email', 'venue-password'])}
        noValidate
      >
        <AuthNotice>{!isSignup && !error && afterReset}</AuthNotice>
        {invited?.note && !isSignup && <p className="auth-step-line">{invited.note}</p>}
        <AuthError>{error}</AuthError>

        {isSignup && (
          <div className="auth-field-row">
            <label className="auth-label" htmlFor="venue-name">Your name</label>
            <input
              id="venue-name"
              className="auth-field"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Who we should ask for"
              autoComplete="name"
              enterKeyHint="next"
              aria-invalid={problemAt('venue-name') ? true : undefined}
              aria-describedby={problemAt('venue-name') ? 'venue-name-problem' : undefined}
              required
            />
            <AuthFieldError id="venue-name-problem">{problemAt('venue-name')}</AuthFieldError>
          </div>
        )}

        {((isSignup && askAge) || needsDob) && !stepOpen && (
          askYearOnly ? (
            /* One field, shared with SignupScreen and LoginScreen, so the three cannot
               drift apart again. */
            <BirthYearField
              id="venue-dob"
              hintId="venue-dob-hint"
              value={birthYear}
              onChange={setBirthYear}
              hint="Yours, not the venue's. We use it to check your age."
              problem={problemAt('venue-dob')}
            />
          ) : (
          <div className="auth-field-row">
            <label className="auth-label" htmlFor="venue-dob">Date of birth</label>
            {/* See the state comment above, which names no threshold either. */}
            <input
              id="venue-dob"
              className="auth-field"
              type="date"
              value={backfillDob}
              onChange={(e) => setBackfillDob(e.target.value)}
              autoComplete="bday"
              aria-describedby="venue-dob-hint"
              required
            />
            <p className="auth-hint" id="venue-dob-hint">
              This is saved to your account and cannot be changed later, so check the date.
            </p>
          </div>
          )
        )}

        {dobNeedsCheck && (
          <div
            className="auth-check"
            role="group"
            aria-labelledby="venue-dob-check-title"
            id="venue-dob-check"
            tabIndex={-1}
          >
            <h2 id="venue-dob-check-title">Check this date</h2>
            {/* dobNeedsCheck is gated on !isSignup AND !askYearOnly, so `dob` here is
                always the date typed into the date field, never a derived December 31. */}
            <p>You entered {formatDob(dob)}.</p>
            <p>
              If that is right, Flock cannot keep an account for you and you will not be able to
              sign in again. That cannot be undone. If it is a typo, change it now.
            </p>
            <div className="auth-check-actions">
              <button
                type="button"
                onClick={() => { setError(''); document.getElementById('venue-dob')?.focus(); }}
              >
                Change the date
              </button>
              <button
                type="button"
                onClick={() => { setError(''); setDobConfirmed(dob); }}
              >
                That date is right
              </button>
            </div>
          </div>
        )}

        <div className="auth-field-row">
          <label className="auth-label" htmlFor="venue-email">Email</label>
          <input
            id="venue-email"
            name="username"
            className="auth-field"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            // "email" is right when creating an account and wrong when signing in: it
            // asks the manager for an address to fill, not for the saved credential whose
            // username this is.
            autoComplete={isSignup ? 'email' : 'username'}
            enterKeyHint="next"
            autoCapitalize="none"
            spellCheck="false"
            aria-invalid={problemAt('venue-email') ? true : undefined}
            aria-describedby={problemAt('venue-email') ? 'venue-email-problem' : undefined}
            required
          />
          <AuthFieldError id="venue-email-problem">{problemAt('venue-email')}</AuthFieldError>
        </div>

        <div className="auth-field-row">
          {/* Beside the password label, which is where people look for it, and only on
              the sign-in half: an account being created has no password to have
              forgotten. */}
          <AuthLabelRow>
            <label className="auth-label" htmlFor="venue-password">Password</label>
            {!isSignup && (
              <button
                type="button"
                className="auth-link hit44"
                onClick={() => { setError(''); setPassword(''); setView('forgot'); }}
              >
                Forgot password?
              </button>
            )}
          </AuthLabelRow>
          <div className="auth-pw-wrap">
            <input
              id="venue-password"
              name="password"
              className="auth-field"
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={isSignup ? 'At least 8 characters' : 'Your password'}
              autoComplete={isSignup ? 'new-password' : 'current-password'}
              enterKeyHint="go"
              minLength={isSignup ? 8 : undefined}
              aria-invalid={problemAt('venue-password') ? true : undefined}
              aria-describedby={[problemAt('venue-password') && 'venue-password-problem', isSignup && 'venue-pw-rules'].filter(Boolean).join(' ') || undefined}
              required
            />
            <PasswordEye shown={showPassword} onToggle={() => setShowPassword(!showPassword)} />
          </div>
          <AuthFieldError id="venue-password-problem">{problemAt('venue-password')}</AuthFieldError>
          {isSignup && (
            <p className="sr-only" id="venue-pw-rules">
              Password must be at least 8 characters, with one uppercase letter and one number.
            </p>
          )}
          {isSignup && (
            <ul aria-label="Password requirements" style={{ listStyle: 'none', margin: '12px 0 0', padding: 0, display: 'grid', gap: '7px' }}>
              {pwChecks.map((c) => (
                <li
                  key={c.label}
                  style={{
                    display: 'flex', alignItems: 'center', gap: '8px',
                    fontSize: 'var(--t-meta)', fontWeight: '500',
                    color: c.ok ? AUTH.green : AUTH.cream2,
                  }}
                >
                  {/* System glyphs, not a local <svg>. */}
                  <span aria-hidden="true" style={{ display: 'inline-flex', flexShrink: 0 }}>
                    {(c.ok ? Icons.check : Icons.minus)('currentColor', 14)}
                  </span>
                  {c.label}
                  <span className="sr-only">{c.ok ? ', met' : ', not met yet'}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Guideline 1.2 / EULA consent. */}
        {!providersFirst && (isSignup || needsDob || !askAge) && consent}
      </form>
    </>
  );

  const googleBlock = isGoogleSignInAvailable() && (
    <>
      {/* Hidden only when a native build carries no iOS Google client id, i.e. when the
          button could not work by any route. */}
      {google.step && (
        <AppleYearStep
          idPrefix="venue"
          provider="google"
          error={google.error}
          value={birthYear}
          onChange={(v) => { setBirthYear(v); google.setError(''); }}
          hint="Yours, not the venue's. We use it to check your age."
        />
      )}
      {google.step !== 'resume' && (
        <button
          type="button"
          className="auth-provider"
          disabled={loading || googleBusy}
          onClick={() => {
            if (dobNeedsCheck) {
              setError(`Check the date of birth ${dobCheckWhere} before you continue.`);
              document.getElementById('venue-dob-check')?.focus();
              return;
            }
            setError('');
            google.setError('');
            // The iPhone app has no year field to read or to wait for, and inside another app's
            // browser the tap only says why Google cannot open.
            if (!askAge || inAppBrowser()) {
              startGoogle();
              return;
            }
            if (isSignup) {
              // The server needs a year to create an account on this path.
              if (!dob) {
                if (!providersFirst) {
                  setError('Add the year you were born above first, then continue with Google.');
                  return;
                }
                if (birthYear) {
                  showYearError('Write the year in full, like 2004.');
                  return;
                }
                startGoogle();
                return;
              }
              if (!dobLooksReal(dob)) {
                showYearError('That year does not look right. Check it and try again.');
                return;
              }
            }
            startGoogle({ dob: dob || undefined, dobGranularity: askYearOnly ? 'year' : undefined });
          }}
        >
          <GoogleG /> {googleBusy ? 'Signing in…' : 'Continue with Google'}
        </button>
      )}
    </>
  );

  const appleBlock = (
    <>
      {/* Apple guideline 4.8: the venue portal ships inside the same iOS binary and
          offers Google, so it must offer Sign in with Apple too. */}
      {appleStep && (
        <AppleYearStep
          idPrefix="venue"
          error={apple.error}
          value={birthYear}
          onChange={(v) => { setBirthYear(v); apple.setError(''); }}
          hint="Yours, not the venue's. We use it to check your age."
        />
      )}

      {appleStep !== 'resume' && (
      <AppleSignInButton
        onSuccess={(user) => { leaveSteps(); onLoginSuccess(user); }}
        onError={(m, err, resume) => {
          if (err?.data?.needsDob) {
            // Read off the answer, not off screen state, which is the
            // previous render's.
            const granularity = err.data.dobGranularity || null;
            setNeedsDob(true);
            setDobGranularity(granularity);
            // The year ask with the sheet's credentials held: finish in place.
            if (granularity === 'year' && resume) {
              setError('');
              google.leave();
              apple.hold(resume);
              return;
            }
            // Nothing held, or the full date a backfill needs: the same transition the
            // Google path above makes, the field up in the form and a sentence saying so.
            leaveSteps();
            setError(needsDob && dob
              ? m
              : granularity === 'year'
                ? 'Add the year you were born below, then tap Continue with Apple again.'
                : 'Add your date of birth below, then tap Continue with Apple again.');
          } else if (appleStep) {
            // The retap after a timeout, answered by the server: shown next
            // to the button that was tapped, under 13 in the server's words.
            apple.setError(m);
          } else {
            setError(m);
          }
        }}
        dob={askAge ? dob : undefined}
        dobGranularity={askAge && askYearOnly ? 'year' : undefined}
        beforeAuthorize={() => {
          if (dobNeedsCheck) {
            setError(`Check the date of birth ${dobCheckWhere} before you continue.`);
            document.getElementById('venue-dob-check')?.focus();
            return false;
          }
          // An empty year goes through on both halves, as it does on the consumer
          // screens.
          if (askYearOnly && birthYear && !dob) {
            showAppleError('Write the year in full, like 2004.');
            return false;
          }
          // The impossible date, stopped for the reason on dobLooksReal.
          if (dob && !dobLooksReal(dob)) {
            showAppleError(askYearOnly
              ? 'That year does not look right. Check it and try again.'
              : 'That date of birth does not look right. Check it and try again.');
            return false;
          }
          return true;
        }}
      />
      )}
    </>
  );

  // The one filled button, in AuthShell's actions bar with every auth screen's: a held
  // step's Continue, otherwise the form's own button, which submits it by its id.
  const busyLabel = isSignup ? 'Creating account…' : 'Signing in…';
  let actions = null;
  if (appleStep === 'resume') {
    actions = <AppleStepContinue busy={apple.busy} busyLabel={busyLabel} onClick={() => apple.continueWith(birthYear)} />;
  } else if (google.step === 'resume') {
    actions = <AppleStepContinue busy={google.busy} busyLabel={busyLabel} onClick={() => google.continueWith(birthYear)} />;
  } else if (!stepOpen) {
    actions = (
      <button type="submit" form="venue-form" className="auth-primary" disabled={loading || googleBusy}>
        {loading ? busyLabel : (isSignup ? 'Create account' : 'Sign in')}
      </button>
    );
  }

  const switchLine = (className) => (
    <p className={className}>
      {isSignup ? 'Already registered?' : 'New venue?'}
      <button type="button" className="auth-textbtn" onClick={switchMode}>
        {isSignup ? 'Sign in' : 'Create an account'}
      </button>
    </p>
  );

  return (
    <AuthShell hero={hero} actions={actions}>
      {/* The order (providersFirst above): Apple, Google, then the email form wherever
          Apple is offered; the form on top where it is not. */}
      {!providersFirst && !stepOpen && (
        <>
          {form}
          <AuthRule label={isSignup ? 'or sign up with' : 'or continue with'} />
        </>
      )}

      {!providersFirst && stepOpen && <AuthError>{error}</AuthError>}

      {providersFirst && (isSignup || !askAge) && <div style={{ marginBottom: '16px' }}>{consent}</div>}

      {providersFirst ? (
        <>
          {appleBlock}
          {/* Wrapped for its gap: the stylesheet's provider-to-provider rule needs the
              two buttons to be siblings, and the Apple step puts its field between them. */}
          {googleBlock && <div style={{ marginTop: '10px' }}>{googleBlock}</div>}
        </>
      ) : (
        <>
          {googleBlock}
          {appleBlock}
        </>
      )}

      {providersFirst && !isSignup && askAge && needsDob && consent}
      {!providersFirst && stepOpen && consent}

      {stepOpen ? (
        <button
          type="button"
          className="auth-textbtn"
          onClick={() => { leaveSteps(); setError(''); }}
          style={{ display: 'block', margin: '16px auto 0' }}
        >
          {isSignup ? 'Sign up with email instead' : 'Sign in with email instead'}
        </button>
      ) : providersFirst && (
        <>
          {/* Under the Apple button, as on the user sign-in: at the foot it sat below the
              Sign in bar, so a new venue saw only Sign in. */}
          {switchLine('auth-foot auth-foot-early')}
          <AuthRule label={isSignup ? 'or sign up with email' : 'or sign in with email'} />
          {form}
        </>
      )}

      {!(providersFirst && !stepOpen) && switchLine('auth-foot')}

      {invited ? invited.back && (
        <button type="button" className="auth-venue" onClick={invited.onBack}><span>{invited.back}</span></button>
      ) : (
        <button type="button" className="auth-venue" onClick={onSwitchToUserLogin}>
          Not a venue? <span>Back to user login</span>
        </button>
      )}
    </AuthShell>
  );
};

export default VenueLoginScreen;
