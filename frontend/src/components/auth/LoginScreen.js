import React, { useState, useEffect, useRef } from 'react';
import { login, trackAuthScreen, userMessage, RESET_DONE_KEY } from '../../services/api';
import useGoogleAuth, { GOOGLE_BLOCKED_HINT, isGoogleSignInAvailable } from './useGoogleAuth';
import AppleSignInButton, { isAppleSignInAvailable } from './AppleSignInButton';
import AppleYearStep, { AppleStepContinue, useAppleYearStep } from './AppleYearStep';
import AuthShell, {
  ageFromDob, AuthError, AuthLabelRow, AuthNotice, AuthRule, formatDob, GoogleG, MIN_AGE, PasswordEye,
} from './AuthShell';
import BirthYearField, { birthYearToDob } from './BirthYearField';
import {
  ForgotPasswordScreen, ResetPasswordScreen, isPasswordResetRoute,
} from './PasswordReset';
import { asksForAge } from '../../lib/nativeShell';

// The same three pages SignupScreen links, for the consent line below.
const TERMS_URL = 'https://www.flockcorp.com/terms';
const PRIVACY_URL = 'https://www.flockcorp.com/privacy';
const GUIDELINES_URL = 'https://www.flockcorp.com/guidelines';

const PROVIDER_LABEL = { apple: 'Apple', google: 'Google' };
const NO_ACCOUNT_TEXT = {
  apple: 'No account uses this Apple ID. Make a new one, or sign in the way you made your account.',
  google: 'No account uses this Google account. Make a new one, or sign in the way you made your account.',
};

// The panel that NO FLOCK ACCOUNT YET (below) draws in the error line's place.
const NoAccountPanel = ({ provider, busy, error, onCreate, onNotNow }) => {
  const ref = useRef(null);
  useEffect(() => {
    const panel = ref.current;
    if (!panel) return;
    panel.focus();
    if (typeof panel.scrollIntoView === 'function') panel.scrollIntoView({ block: 'center' });
  }, [provider]);
  return (
    <div
      className="auth-check"
      role="group"
      aria-labelledby="login-no-account-title"
      aria-describedby="login-no-account-text"
      id="login-no-account"
      tabIndex={-1}
      ref={ref}
    >
      <h2 id="login-no-account-title">No Flock account yet</h2>
      <p id="login-no-account-text">{NO_ACCOUNT_TEXT[provider]}</p>
      <AuthError>{error}</AuthError>
      <div className="auth-check-actions">
        <button type="button" className="auth-check-primary" disabled={busy} onClick={onCreate}>
          {busy ? 'Creating account…' : 'Create account'}
        </button>
        <button type="button" disabled={busy} onClick={onNotNow}>Not now</button>
      </div>
    </div>
  );
};

const LoginScreen = ({onLoginSuccess, onSwitchToSignup, onSwitchToVenueLogin }) => {
  // Nothing in App.js needs to know.
  const [view, setView] = useState(() => (isPasswordResetRoute() ? 'reset' : 'login'));
  // Carried back from the reset flow, e.g. "Your password is set. Sign in."
  const [notice, setNotice] = useState('');
  // Drives the heading only. See the hero below for why it exists.
  const [hasSignedInHere] = useState(() => {
    try { return Boolean(window.localStorage.getItem('flockToken')); } catch (e) { return false; }
  });

  // Fires whenever the login view is the one actually on screen.
  useEffect(() => { if (view === 'login') trackAuthScreen('login'); }, [view]);

  // The standalone /reset-password page finishes with a full navigation to /app, which
  // cannot carry the onSignIn({ updated: true }) the in-app flow passes.
  useEffect(() => {
    let flagged = false;
    try {
      flagged = sessionStorage.getItem(RESET_DONE_KEY) === '1';
      if (flagged) sessionStorage.removeItem(RESET_DONE_KEY);
    } catch { /* private mode */ }
    if (flagged) setNotice('Password updated. Sign in with the new one.');
  }, []);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  // Google's round trip, kept apart from the email form's. The two shared
  // `loading`, so a Google tap drew "Signing in…" on the email button while the
  // Google button went on saying Continue with Google.
  const [googleBusy, setGoogleBusy] = useState(false);
  // Legacy accounts created before the age gate have no DOB on file. The
  // backend answers 403 {needsDob: true}; we collect a date and retry.
  const [needsDob, setNeedsDob] = useState(false);
  const [dob, setDob] = useState('');
  // The exact date the user has confirmed is not a typo.
  const [dobConfirmed, setDobConfirmed] = useState('');

  // Which ask this is, decided by the server rather than guessed here.
  const [dobGranularity, setDobGranularity] = useState(null);
  const [birthYear, setBirthYear] = useState('');
  const askYearOnly = dobGranularity === 'year';
  const askAge = asksForAge();
  // What actually gets sent, whichever field is on screen.
  const dobToSend = askYearOnly ? birthYearToDob(birthYear) : dob;
  // Apple, google, email, wherever Apple is one of the ways in: the iPhone app and
  // flockcorp.com.
  const providersFirst = isAppleSignInAvailable();
  // Where the date read-back sits, seen from the provider buttons.
  const dobCheckWhere = providersFirst ? 'below' : 'above';

  // The step's states and its Continue live in AppleYearStep.js, shared with the sign-up
  // screen; this screen decides only when to open it and what to show around it.
  const apple = useAppleYearStep({ fieldId: 'login-apple-year', onSuccess: onLoginSuccess });
  const appleStep = apple.step;
  // THE GOOGLE STEP, the same step for a new Google account. Its creation 403
  // comes with the proof from Google's sheet held (makeResume in
  // useGoogleAuth.js), and the sign-up screen already finishes with it. This
  // screen used to drop it and say "tap Continue with Google again", which
  // cost a brand-new account a second Google sheet. Now the year is asked in
  // the Google button's place and Continue posts the same proof with it.
  const google = useAppleYearStep({ fieldId: 'login-google-year', provider: 'Google', onSuccess: onLoginSuccess });
  // One step open at a time, so there is only ever one year field on screen.
  const stepOpen = Boolean(appleStep || google.step);
  const leaveSteps = () => { apple.leave(); google.leave(); };

  // NO FLOCK ACCOUNT YET. This screen's Apple and Google taps send intent
  // 'signin' (services/api.js, opts.intent), and the server answers a
  // credential with no account behind it 409 {noAccount, canCreate} instead
  // of making one. It used to make one. Somebody whose account was made with
  // Google tapped Continue with Apple with Hide My Email, got a second, empty
  // account, and the app opened it as if it were theirs, with no word that it
  // was new: no friends, no plans, and no way to tell why.
  //
  // `createFor` is the provider whose button a Create account has just sent
  // the person back to, to finish the account they asked for: the website's
  // Google button after its hold ran out ("Tap Continue with Google to make
  // your account."), a year step's button after a lost hold, and the server's
  // warning about an unconfirmed account, which ends "tap Continue with Google
  // again". The year ask sets it wherever it lands: on Create account, and on
  // the button's own 'create', the tap the first line sends the person to.
  const [offer, setOffer] = useState(null);
  const offerRef = useRef(null);
  const offerVisit = useRef(0);
  const [offerBusy, setOfferBusy] = useState(false);
  const [offerError, setOfferError] = useState('');
  const [createFor, setCreateFor] = useState(null);
  const [googleHint, setGoogleHint] = useState(false);

  const closeOffer = () => {
    offerVisit.current += 1;
    offerRef.current = null;
    setOffer(null);
    setOfferError('');
  };
  const openOffer = (provider, resume) => {
    closeOffer();
    leaveSteps();
    setError('');
    offerRef.current = resume;
    setOffer(provider);
  };
  // And it closes the OTHER provider's year step, with the proof it holds,
  // as it closes the panel. A year step is only ever a 'create' (a year ask
  // answers nothing else), and what kept its button a 'create' is the
  // createFor this tap has just spent. It used to stay open, so on the
  // website Google's step outlived an Apple popup the person closed, its
  // Continue met the unconfirmed-account warning ("tap Continue with Google
  // again"), and that tap sent 'signin' and reopened the no-account panel; a
  // lost hold sent the person to the same tap. The tapped provider's own step
  // stays, because that tap is the one its line asks for.
  const freshAttempt = (provider) => {
    setError('');
    closeOffer();
    setGoogleHint(false);
    setCreateFor(null);
    (provider === 'apple' ? google : apple).leave();
  };

  // This field is not a signup question.
  const dobAge = ageFromDob(dob);
  const dobUnderMin = dobAge !== null && dobAge < MIN_AGE;
  const dobNeedsCheck = needsDob && dobUnderMin && dobConfirmed !== dob;

  // The hook picks the path: native Google Sign-In on iOS, the GIS browser flow
  // everywhere else.
  const startGoogle = useGoogleAuth({
    intent: 'signin',
    onSlowDismiss: () => setGoogleHint(true),
    onSuccess: (user) => { leaveSteps(); onLoginSuccess(user); },
    onError: (msg, err, resume) => {
      if (err?.data?.noAccount && resume) {
        openOffer('google', resume);
        return;
      }
      // Only a 'create' gets it (a 'signin' is told noAccount first), so this
      // is a tap a line sent the person back to: after a hold that ran out, or
      // after an earlier warning the server has since forgotten. Its sentence
      // ends "tap Continue with Google again", and that next tap has to do
      // what it says, as it does when the warning answers Create account
      // (createFor above). It used to send 'signin' and open the no-account
      // panel instead. Shown where any other refusal is, below.
      if (err?.data?.unconfirmedAccount) setCreateFor('google');
      if (err?.data?.needsDob) {
        const granularity = err.data.dobGranularity || null;
        setNeedsDob(true);
        setDobGranularity(granularity);
        if (granularity === 'year') setCreateFor('google');
        // The server's sentence says to tap Google again, which is what the step makes
        // unnecessary, so it is not shown.
        if (granularity === 'year' && resume) {
          setError('');
          apple.leave();
          google.hold(resume);
          return;
        }
        // Nothing held, or the full date a backfill needs: the field goes
        // up to the form, as it always did.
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

  // Create account, in the panel: the held proof again, with intent 'create'.
  const createAccount = async () => {
    if (offerBusy || !offer) return;
    const provider = offer;
    const name = PROVIDER_LABEL[provider];
    const resume = offerRef.current;
    // Used once, whatever happens next.
    offerRef.current = null;
    const visit = offerVisit.current;
    // createFor is not set here.
    setOfferError('');
    setOfferBusy(true);
    try {
      if (!resume) throw Object.assign(new Error(`${name} sign-in timed out`), { expired: true });
      const data = await resume();
      // An account made is followed even if the panel was closed meanwhile:
      // the server has made it and handed over a session.
      closeOffer();
      leaveSteps();
      onLoginSuccess(data.user);
    } catch (err) {
      if (offerVisit.current !== visit) return;
      // The same handle is still good, so the panel stays and Create account works again.
      if (err?.cancelled || ((err?.isOffline || err?.isCaptivePortal) && !err?.expired)) {
        offerRef.current = resume;
        if (!err?.cancelled) setOfferError(err.message);
        return;
      }
      closeOffer();
      // The year step takes over exactly as it does for any other new account.
      if (err?.data?.needsDob && err.data.dobGranularity === 'year') {
        const step = provider === 'apple' ? apple : google;
        setNeedsDob(true);
        setDobGranularity('year');
        // The step's button after a lost hold, or the line below, is the
        // provider's button, and its next tap finishes this account.
        setCreateFor(provider);
        if (err.resume) {
          step.hold(err.resume);
        } else {
          setError(`Add the year you were born below, then tap Continue with ${name} again.`);
        }
        return;
      }
      // The proof ran out where there is no sheet to reopen: the website's Google popup,
      // which a Continue must not wait on (useGoogleAuth.js says why).
      if (err?.expired) {
        setCreateFor(provider);
        setError(`Tap Continue with ${name} to make your account.`);
        return;
      }
      // The server's warning about an unconfirmed account that holds something
      // (warnBeforeEvictingUsedAccount in backend/routes/auth.js).
      if (err?.data?.unconfirmedAccount) {
        setCreateFor(provider);
        setError(userMessage(err, `${name} sign-in didn't finish. Try again, or use email.`));
        return;
      }
      // Anything else is the server's own sentence when it wrote one: an address that
      // belongs to another account says which way to sign in.
      setError(userMessage(err, `${name} sign-in didn't finish. Try again, or use email.`));
    } finally {
      setOfferBusy(false);
    }
  };

  const notNow = () => {
    closeOffer();
    setCreateFor(null);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    closeOffer();
    setCreateFor(null);

    // The form carries noValidate, so these checks are the only thing standing between an
    // incomplete form and a request.
    if (needsDob && !askYearOnly && !dob) {
      setError('Add your date of birth to continue.');
      document.getElementById('login-dob')?.focus();
      return;
    }
    // Nothing leaves this screen while the date on it is unconfirmed. The
    // block above the declaration says what sending it would do.
    if (dobNeedsCheck) {
      setError('Check the date of birth below before you continue.');
      document.getElementById('login-dob-check')?.focus();
      return;
    }
    if (!email.trim()) {
      setError('Add the email address you signed up with.');
      document.getElementById('login-email')?.focus();
      return;
    }
    if (!password) {
      setError('Add your password.');
      document.getElementById('login-password')?.focus();
      return;
    }

    setLoading(true);
    try {
      // Never dobToSend here: a derived December 31 must not reach a backfill.
      const data = await login(email, password, needsDob && !askYearOnly && dob ? dob : undefined);
      onLoginSuccess(data.user);
    } catch (err) {
      if (err.data?.needsDob) {
        setNeedsDob(true);
        // The full-date field is the only one this path may show.
        setDobGranularity(null);
        leaveSteps();
        setError(needsDob && !askYearOnly && dob
          ? err.message
          : 'One more thing: add your date of birth below to continue.');
      } else if (/email and password do not match/i.test(err.message || '')) {
        setError(`${err.message} Signed up with Google${isAppleSignInAvailable() ? ' or Apple' : ''}? Use that button.`);
      } else {
        setError(err.message);
      }
    } finally {
      setLoading(false);
    }
  };

  // A stored token, valid or expired, is the evidence that somebody has signed in on this
  // device before.
  const hero = (
    <>
      <img className="auth-mark" src="/logo192.png" alt="" aria-hidden="true" />
      <h1 className="auth-h1">{hasSignedInHere ? 'Welcome back' : 'Plan the night'}</h1>
      <p className="auth-sub">Nurturing friendship, one flock at a time.</p>
    </>
  );

  // Guideline 1.2 / EULA consent, worded exactly as SignupScreen words it.
  // Drawn in one of two places, never both: see where it is used below.
  const consent = (
    <p className="auth-legal">
      Creating an account means you agree to the{' '}
      <a href={TERMS_URL} target="_blank" rel="noopener noreferrer">Terms</a>,{' '}
      <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer">Privacy Policy</a>, and{' '}
      <a href={GUIDELINES_URL} target="_blank" rel="noopener noreferrer">Community Guidelines</a>, including the product analytics they describe.
    </p>
  );

  if (view === 'reset') {
    return (
      <ResetPasswordScreen
        // Only the "password updated" screen reports a change.
        onSignIn={(result) => {
          setNotice(result?.updated ? 'Password updated. Sign in with the new one.' : '');
          setView('login');
        }}
        onRequestNew={() => setView('forgot')}
      />
    );
  }

  if (view === 'forgot') {
    return (
      <ForgotPasswordScreen
        initialEmail={email}
        onBack={() => setView('login')}
      />
    );
  }

  const form = (
    <>
      {/* noValidate, for the reason written out at length on the signup form. */}
      <form id="login-form" onSubmit={handleSubmit} noValidate>
        {/* NO FLOCK ACCOUNT YET takes the error line's place while it asks;
            openOffer clears the line, so the two never stand together. */}
        {offer ? (
          <NoAccountPanel
            provider={offer}
            busy={offerBusy}
            error={offerError}
            onCreate={createAccount}
            onNotNow={notNow}
          />
        ) : (
          <AuthError>{error}</AuthError>
        )}
        <AuthNotice>{notice}</AuthNotice>

        {/* The retry field the error message points at. */}
        {needsDob && !stepOpen && (
          askYearOnly ? (
            <BirthYearField
              id="login-dob"
              hintId="login-dob-hint"
              value={birthYear}
              onChange={setBirthYear}
            />
          ) : (
          <div className="auth-field-row">
            <label className="auth-label" htmlFor="login-dob">Date of birth</label>
            <input
              id="login-dob"
              className="auth-field"
              type="date"
              value={dob}
              onChange={(e) => setDob(e.target.value)}
              autoComplete="bday"
              aria-describedby="login-dob-hint"
              required
            />
            {/* The warning that costs nothing and arrives before the mistake. */}
            <p className="auth-hint" id="login-dob-hint">
              This is saved to your account and cannot be changed later, so check the year.
            </p>
          </div>
          )
        )}

        {dobNeedsCheck && (
          /* role="group", not "alert": nothing has failed and nothing has been sent. */
          <div
            className="auth-check"
            role="group"
            aria-labelledby="login-dob-check-title"
            id="login-dob-check"
            tabIndex={-1}
          >
            <h2 id="login-dob-check-title">Check this date</h2>
            <p>You entered {formatDob(dob)}.</p>
            <p>
              If that is right, Flock cannot keep an account for you and you will not be able to
              sign in again. That cannot be undone. If it is a typo, change it now.
            </p>
            <div className="auth-check-actions">
              <button
                type="button"
                onClick={() => { setError(''); document.getElementById('login-dob')?.focus(); }}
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
          <label className="auth-label" htmlFor="login-email">Email</label>
          {/* "email" autofills an address but does not reliably bind the saved credential
              to it. */}
          <input
            id="login-email"
            name="username"
            className="auth-field"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck="false"
            required
          />
        </div>

        <div className="auth-field-row">
          {/* The way back in for anyone who cannot remember it. */}
          <AuthLabelRow>
            <label className="auth-label" htmlFor="login-password">Password</label>
            <button
              type="button"
              className="auth-link hit44"
              /* Forgets createFor for the reason handleSubmit does: this screen stays
                 mounted under the forgot-password one, and its way back lands here with
                 the line gone. */
              onClick={() => { setError(''); setNotice(''); setCreateFor(null); setView('forgot'); }}
            >
              Forgot password?
            </button>
          </AuthLabelRow>
          <div className="auth-pw-wrap">
            <input
              id="login-password"
              name="password"
              className="auth-field"
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Your password"
              autoComplete="current-password"
              required
            />
            <PasswordEye shown={showPassword} onToggle={() => setShowPassword(!showPassword)} />
          </div>
        </div>
      </form>
    </>
  );

  const googleBlock = isGoogleSignInAvailable() && (
    <>
      {/* Hidden only when a native build carries no iOS Google client id, i.e. when the
          button could not work by any route. */}
      {google.step && (
        <AppleYearStep
          idPrefix="login"
          provider="google"
          error={google.error}
          value={birthYear}
          onChange={(v) => { setBirthYear(v); google.setError(''); }}
        />
      )}
      {google.step !== 'resume' && (
        <button
          type="button"
          className="auth-provider"
          onClick={() => {
            if (dobNeedsCheck) {
              setError(`Check the date of birth ${dobCheckWhere} before you continue.`);
              document.getElementById('login-dob-check')?.focus();
              return;
            }
            const create = createFor === 'google';
            freshAttempt('google');
            google.setError('');
            startGoogle({
              dob: needsDob && dobToSend ? dobToSend : undefined,
              dobGranularity: askYearOnly ? 'year' : undefined,
              ...(create ? { intent: 'create' } : {}),
            });
          }}
          disabled={loading || googleBusy}
        >
          <GoogleG /> {googleBusy ? 'Signing in…' : 'Continue with Google'}
        </button>
      )}
    </>
  );

  const appleBlock = (
    <>
      {/*
         Apple guideline 4.8: Google login is offered, so the native iOS app must offer
         Sign in with Apple too.

          `dob` and the needsDob branch are not decoration. Apple never sends a
          date of birth, so the server refuses to CREATE an account without one
          and answers 403 {needsDob:true}. Someone whose first ever tap is
          Continue with Apple on this screen — a reviewer, say — used to get a
          message pointing at a field that was not on the page and a button
          that could never send it, which is a dead end on the first screen of
          the app.
      */}
      {appleStep && (
        <AppleYearStep
          idPrefix="login"
          error={apple.error}
          value={birthYear}
          onChange={(v) => { setBirthYear(v); apple.setError(''); }}
        />
      )}

      {appleStep !== 'resume' && (
      <AppleSignInButton
        onSuccess={(user) => { leaveSteps(); onLoginSuccess(user); }}
        dob={needsDob && dobToSend ? dobToSend : undefined}
        dobGranularity={askYearOnly ? 'year' : undefined}
        /* 'signin' unless a Create account has just sent the person back to this button
           to finish their account (createFor, NO FLOCK ACCOUNT YET above). */
        intent={createFor === 'apple' ? 'create' : 'signin'}
        /* Returning false stops the native sheet before it opens. */
        beforeAuthorize={() => {
          if (dobNeedsCheck) {
            setError(`Check the date of birth ${dobCheckWhere} before you continue.`);
            document.getElementById('login-dob-check')?.focus();
            return false;
          }
          freshAttempt('apple');
          apple.setError('');
          return true;
        }}
        onError={(m, err, resume) => {
          if (err?.data?.noAccount && resume) {
            openOffer('apple', resume);
            return;
          }
          if (err?.data?.unconfirmedAccount) setCreateFor('apple');
          if (err?.data?.needsDob) {
            // Read off the answer, not off screen state: askYearOnly is the
            // PREVIOUS render's value, which is how the first message used to
            // say "date of birth" over a field labelled "Year of birth".
            const granularity = err.data.dobGranularity || null;
            setNeedsDob(true);
            setDobGranularity(granularity);
            // A year ask answers only a 'create', so the button's next tap finishes the
            // account, for the reason the Google button's handler gives.
            if (granularity === 'year') setCreateFor('apple');
            if (granularity === 'year' && resume) {
              setError('');
              google.leave();
              apple.hold(resume);
              return;
            }
            leaveSteps();
            setError(needsDob && dobToSend
              ? m
              : granularity === 'year'
                ? 'Add the year you were born below, then tap Continue with Apple again.'
                : 'Add your date of birth below, then tap Continue with Apple again.');
          } else if (appleStep) {
            apple.setError(m);
          } else {
            setError(m);
          }
        }}
      />
      )}
    </>
  );

  // The one filled button, in AuthShell's actions bar, where it is on every auth screen.
  let actions = null;
  if (appleStep === 'resume') {
    actions = <AppleStepContinue busy={apple.busy} busyLabel="Signing in…" onClick={() => apple.continueWith(birthYear)} />;
  } else if (google.step === 'resume') {
    actions = <AppleStepContinue busy={google.busy} busyLabel="Signing in…" onClick={() => google.continueWith(birthYear)} />;
  } else if (!stepOpen) {
    actions = (
      <button type="submit" form="login-form" className="auth-primary" disabled={loading || googleBusy}>
        {loading ? 'Signing in…' : 'Sign in'}
      </button>
    );
  }

  return (
    <AuthShell hero={hero} actions={actions}>
      {/* The order (providersFirst above): Apple, Google, then the email form wherever
          Apple is offered; the form on top and the providers under it where it is not. */}
      {!providersFirst && !stepOpen && (
        <>
          {form}
          <AuthRule label="or continue with" />
        </>
      )}

      {/* The agreement therefore has to be on screen before those buttons are, from the
          start, rather than after a needsDob as on the website (see the consent line
          below). */}
      {!askAge && <div style={{ marginBottom: '16px' }}>{consent}</div>}

      {providersFirst ? (
        <>
          {appleBlock}
          {/* Wrapped for its gap: the stylesheet's .auth-provider + .auth-provider rule
              needs the two buttons to be siblings, and the Apple step puts its field
              between them. */}
          {googleBlock && <div style={{ marginTop: '10px' }}>{googleBlock}</div>}
        </>
      ) : (
        <>
          {googleBlock}
          {appleBlock}
        </>
      )}

      {/* Quiet, not red: nothing is known to have failed, only that Google's sheet stayed
          open a while and closed without an answer. */}
      {googleHint && (
        <p className="auth-hint" role="status" style={{ textAlign: 'center', marginTop: '12px' }}>
          {GOOGLE_BLOCKED_HINT}
        </p>
      )}

      {/* Guideline 1.2 / EULA consent, worded exactly as SignupScreen words it. */}
      {/* The no-account panel's Create account makes the account too, so the
          agreement is on screen while it asks. */}
      {askAge && (needsDob || offer) && consent}

      {/* Leaving drops the held sign-in, and a later provider tap opens a new sheet. */}
      {stepOpen ? (
        <button
          type="button"
          className="auth-textbtn"
          onClick={() => { leaveSteps(); setError(''); setCreateFor(null); }}
          style={{ display: 'block', margin: '16px auto 0' }}
        >
          Sign in with email instead
        </button>
      ) : providersFirst && (
        <>
          <AuthRule label="or sign in with email" />
          {form}
        </>
      )}

      <p className="auth-foot">
        New here?
        <button type="button" className="auth-textbtn" onClick={onSwitchToSignup}>Create an account</button>
      </p>

      <button type="button" className="auth-venue" onClick={onSwitchToVenueLogin}>
        Run a venue? <span>Sign in here</span>
      </button>
    </AuthShell>
  );
};

export default LoginScreen;
