import React, { useState, useEffect, useRef } from 'react';
import { login, trackAuthScreen, userMessage, RESET_DONE_KEY, RESET_EMAIL_KEY } from '../../services/api';
import useGoogleAuth, { GOOGLE_BLOCKED_HINT, isGoogleSignInAvailable } from './useGoogleAuth';
import AppleSignInButton, { isAppleSignInAvailable } from './AppleSignInButton';
import AppleYearStep, { AppleStepContinue, useAppleYearStep } from './AppleYearStep';
import AuthShell, {
  ageFromDob, AuthConsent, AuthError, AuthLabelRow, AuthNotice, AuthRule, DobCheck, GoogleG, MIN_AGE, PasswordEye,
  returnGoesOn, StartWithoutAccount,
} from './AuthShell';
import BirthYearField, { birthYearToDob } from './BirthYearField';
import {
  ForgotPasswordScreen, ResetPasswordScreen, isPasswordResetRoute,
} from './PasswordReset';
import { asksForAge } from '../../lib/nativeShell';

const PROVIDER_LABEL = { apple: 'Apple', google: 'Google' };
const NO_ACCOUNT_TEXT = {
  apple: 'No account uses this Apple ID. Make a new one, or sign in the way you made your account.',
  google: 'No account uses this Google account. Make a new one, or sign in the way you made your account.',
};

// Drawn in the error line's place when the server says there is no Flock account.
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

const LoginScreen = ({onLoginSuccess, onSwitchToSignup, onSwitchToVenueLogin, initialEmail }) => {
  const [view, setView] = useState(() => (isPasswordResetRoute() ? 'reset' : 'login'));
  const [notice, setNotice] = useState('');
  // Drives the heading only.
  const [hasSignedInHere] = useState(() => {
    try { return Boolean(window.localStorage.getItem('flockToken')); } catch (e) { return false; }
  });

  useEffect(() => { if (view === 'login') trackAuthScreen('login'); }, [view]);

  // The standalone /reset-password page ends in a full navigation, which cannot carry onSignIn({
  // updated: true }).
  useEffect(() => {
    let flagged = false;
    try {
      flagged = sessionStorage.getItem(RESET_DONE_KEY) === '1';
      if (flagged) sessionStorage.removeItem(RESET_DONE_KEY);
    } catch { /* private mode */ }
    if (flagged) setNotice('Password updated. Sign in with the new one.');
  }, []);
  const [email, setEmail] = useState(() => (typeof initialEmail === 'string' ? initialEmail : ''));
  // Or with the one a reset on the standalone page was for.
  useEffect(() => {
    let kept = '';
    try {
      kept = sessionStorage.getItem(RESET_EMAIL_KEY) || '';
      if (kept) sessionStorage.removeItem(RESET_EMAIL_KEY);
    } catch { /* private mode */ }
    if (kept) setEmail((typed) => typed || kept);
  }, []);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  // Accounts from before the age gate have no DOB: the backend answers 403 {needsDob: true} and we
  // retry with a date.
  const [needsDob, setNeedsDob] = useState(false);
  const [dob, setDob] = useState('');
  // The exact date the user has confirmed is not a typo.
  const [dobConfirmed, setDobConfirmed] = useState('');

  // Which ask this is, decided by the server rather than guessed here.
  const [dobGranularity, setDobGranularity] = useState(null);
  const [birthYear, setBirthYear] = useState('');
  const askYearOnly = dobGranularity === 'year';
  const askAge = asksForAge();
  const dobToSend = askYearOnly ? birthYearToDob(birthYear) : dob;
  // Apple, Google, email, wherever Apple is offered.
  const providersFirst = isAppleSignInAvailable();
  const dobCheckWhere = providersFirst ? 'below' : 'above';

  // The states and Continue live in AppleYearStep.js.
  const apple = useAppleYearStep({ fieldId: 'login-apple-year', onSuccess: onLoginSuccess });
  const appleStep = apple.step;
  // Its 403 comes with Google's proof held (makeResume in useGoogleAuth.js), so Continue posts the
  // same proof with the year.
  const google = useAppleYearStep({ fieldId: 'login-google-year', provider: 'Google', onSuccess: onLoginSuccess });
  const stepOpen = Boolean(appleStep || google.step);
  const leaveSteps = () => { apple.leave(); google.leave(); };

  // Provider taps here send intent 'signin', and the server answers 409 {noAccount, canCreate}
  // instead of making an account: Hide My Email would otherwise make a second, empty one.
  // `createFor` is the provider whose next tap may create.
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
  // Also closes the other provider's year step, whose createFor this tap has spent.
  const freshAttempt = (provider) => {
    setError('');
    closeOffer();
    setGoogleHint(false);
    setCreateFor(null);
    (provider === 'apple' ? google : apple).leave();
  };

  const dobAge = ageFromDob(dob);
  const dobUnderMin = dobAge !== null && dobAge < MIN_AGE;
  const dobNeedsCheck = needsDob && dobUnderMin && dobConfirmed !== dob;

  // Native Google Sign-In on iOS, the GIS browser flow elsewhere.
  const startGoogle = useGoogleAuth({
    intent: 'signin',
    onSlowDismiss: () => setGoogleHint(true),
    onSuccess: (user) => { leaveSteps(); onLoginSuccess(user); },
    onError: (msg, err, resume) => {
      if (err?.data?.noAccount && resume) {
        openOffer('google', resume);
        return;
      }
      // Only a 'create' gets this. Its sentence ends "tap Continue with Google again", so that next
      // tap creates too.
      if (err?.data?.unconfirmedAccount) setCreateFor('google');
      if (err?.data?.needsDob) {
        const granularity = err.data.dobGranularity || null;
        setNeedsDob(true);
        setDobGranularity(granularity);
        if (granularity === 'year') setCreateFor('google');
        // The step makes the server's "tap Google again" unnecessary, so it is not shown.
        if (granularity === 'year' && resume) {
          setError('');
          apple.leave();
          google.hold(resume);
          return;
        }
        // Nothing held, or the full date a backfill needs: the field goes up to the form.
        leaveSteps();
        setError(granularity === 'year'
          ? 'Add the year you were born below, then tap Continue with Google again.'
          : 'Add your date of birth below, then tap Continue with Google again.');
      } else if (google.step) {
        google.setError(msg || 'Google sign-in failed');
      } else {
        setError(msg || 'Google sign-in failed');
      }
    },
    setBusy: setGoogleBusy,
  });

  const createAccount = async () => {
    if (offerBusy || !offer) return;
    const provider = offer;
    const name = PROVIDER_LABEL[provider];
    const resume = offerRef.current;
    // Used once, whatever happens next.
    offerRef.current = null;
    const visit = offerVisit.current;
    setOfferError('');
    setOfferBusy(true);
    try {
      if (!resume) throw Object.assign(new Error(`${name} sign-in timed out`), { expired: true });
      const data = await resume();
      // Followed even if the panel was closed meanwhile: the server has made the account.
      closeOffer();
      leaveSteps();
      onLoginSuccess(data.user);
    } catch (err) {
      if (offerVisit.current !== visit) return;
      // The same handle is still good, so Create account works again.
      if (err?.cancelled || ((err?.isOffline || err?.isCaptivePortal) && !err?.expired)) {
        offerRef.current = resume;
        if (!err?.cancelled) setOfferError(err.message);
        return;
      }
      closeOffer();
      // The year step takes over as for any other new account.
      if (err?.data?.needsDob && err.data.dobGranularity === 'year') {
        const step = provider === 'apple' ? apple : google;
        setNeedsDob(true);
        setDobGranularity('year');
        // The next tap on the provider's button finishes this account.
        setCreateFor(provider);
        if (err.resume) {
          step.hold(err.resume);
        } else {
          setError(`Add the year you were born below, then tap Continue with ${name} again.`);
        }
        return;
      }
      // The proof ran out with no sheet to reopen: the website's Google popup must not wait on a
      // Continue (useGoogleAuth.js).
      if (err?.expired) {
        setCreateFor(provider);
        setError(`Tap Continue with ${name} to make your account.`);
        return;
      }
      // warnBeforeEvictingUsedAccount in backend/routes/auth.js.
      if (err?.data?.unconfirmedAccount) {
        setCreateFor(provider);
        setError(userMessage(err, `${name} sign-in didn't finish. Try again, or use email.`));
        return;
      }
      // The server's own sentence when it wrote one: it can say which way to sign in.
      setError(userMessage(err, `${name} sign-in didn't finish. Try again, or use email.`));
    } finally {
      setOfferBusy(false);
    }
  };

  // The year belongs to the account being made, so giving that up takes the field off the form.
  const dropYearAsk = () => {
    if (!askYearOnly) return;
    setNeedsDob(false);
    setDobGranularity(null);
    setBirthYear('');
  };

  const notNow = () => {
    closeOffer();
    dropYearAsk();
    setCreateFor(null);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    closeOffer();
    setCreateFor(null);

    // The form carries noValidate, so these checks are all there is.
    if (needsDob && !askYearOnly && !dob) {
      setError('Add your date of birth to continue.');
      document.getElementById('login-dob')?.focus();
      return;
    }
    // Nothing leaves this screen while the date on it is unconfirmed.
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

  const hero = (
    <>
      <img className="auth-mark" src="/logo192.png" alt="" aria-hidden="true" />
      <h1 className="auth-h1">{hasSignedInHere ? 'Welcome back' : 'Plan the night'}</h1>
      <p className="auth-sub">Nurturing friendship, one flock at a time.</p>
    </>
  );

  if (view === 'reset') {
    return (
      <ResetPasswordScreen
        // Only the "password updated" screen reports a change.
        onSignIn={(result) => {
          setNotice(result?.updated ? 'Password updated. Sign in with the new one.' : '');
          if (result?.updated) {
            if (result.email) setEmail(result.email);
            setPassword('');
          }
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
      {/* noValidate: see the signup form. */}
      <form
        id="login-form"
        onSubmit={handleSubmit}
        onKeyDown={(e) => returnGoesOn(e, ['login-dob', 'login-email', 'login-password'])}
        noValidate
      >
        {/* The offer takes the error line's place; openOffer clears the line. */}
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
            <p className="auth-hint" id="login-dob-hint">
              This is saved to your account and cannot be changed later, so check the year.
            </p>
          </div>
          )
        )}

        {dobNeedsCheck && (
          <DobCheck idPrefix="login" dob={dob} onChange={() => setError('')} onConfirm={() => { setError(''); setDobConfirmed(dob); }} />
        )}

        <div className="auth-field-row">
          <label className="auth-label" htmlFor="login-email">Email</label>
          {/* "email" autofills an address but does not reliably bind the saved credential. */}
          <input
            id="login-email"
            name="username"
            className="auth-field"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            autoComplete="username"
            enterKeyHint="next"
            autoCapitalize="none"
            spellCheck="false"
            required
          />
        </div>

        <div className="auth-field-row">
          <AuthLabelRow>
            <label className="auth-label" htmlFor="login-password">Password</label>
            <button
              type="button"
              className="auth-link hit44"
              /* This screen stays mounted under the forgot-password one, so createFor is
                 forgotten here. */
              onClick={() => { setError(''); setNotice(''); setCreateFor(null); setPassword(''); setShowPassword(false); setView('forgot'); }}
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
              enterKeyHint="go"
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
      {/* Apple guideline 4.8: Google login is offered, so Sign in with Apple must be too. Apple
          never sends a date of birth, so a new account is answered 403 {needsDob:true}. */}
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
        /* 'signin' unless Create account has just sent the person back to this button. */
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
            // Off the answer: askYearOnly is still the previous render's value here.
            const granularity = err.data.dobGranularity || null;
            setNeedsDob(true);
            setDobGranularity(granularity);
            // A year ask answers only a 'create', so the button's next tap finishes the account.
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

  const newHere = (className) => (
    <p className={className}>
      New here?
      <button type="button" className="auth-textbtn" onClick={() => onSwitchToSignup(email)}>Create an account</button>
    </p>
  );

  return (
    <AuthShell hero={hero} actions={actions}>
      {/* See providersFirst above for the order. */}
      {!providersFirst && !stepOpen && (
        <>
          {form}
          <AuthRule label="or continue with" />
        </>
      )}

      {/* The agreement has to be on screen before those buttons are. */}
      {!askAge && <div style={{ marginBottom: '16px' }}><AuthConsent /></div>}

      {providersFirst ? (
        <>
          {appleBlock}
          {/* Wrapped for its gap: .auth-provider + .auth-provider needs siblings. */}
          {googleBlock && <div style={{ marginTop: '10px' }}>{googleBlock}</div>}
        </>
      ) : (
        <>
          {googleBlock}
          {appleBlock}
        </>
      )}

      {/* Not red: nothing is known to have failed. */}
      {googleHint && (
        <p className="auth-hint" role="status" style={{ textAlign: 'center', marginTop: '12px' }}>
          {GOOGLE_BLOCKED_HINT}
        </p>
      )}

      {/* Guideline 1.2 / EULA consent. */}
      {/* Create account in the panel makes the account too, so the agreement shows with it. */}
      {askAge && (needsDob || offer) && <AuthConsent />}

      {/* Leaving drops the held sign-in. */}
      {stepOpen ? (
        <button
          type="button"
          className="auth-textbtn"
          onClick={() => { leaveSteps(); dropYearAsk(); setError(''); setCreateFor(null); }}
          style={{ display: 'block', margin: '16px auto 0' }}
        >
          Sign in with email instead
        </button>
      ) : providersFirst && (
        <>
          {/* Under the Apple button: at the foot it sat behind the Sign in bar. */}
          {newHere('auth-foot auth-foot-early')}
          <AuthRule label="or sign in with email" />
          {form}
        </>
      )}

      {!(providersFirst && !stepOpen) && newHere('auth-foot')}
      {!stepOpen && <StartWithoutAccount />}

      <button type="button" className="auth-venue" onClick={onSwitchToVenueLogin}>
        Run a venue? <span>Start here</span>
      </button>
    </AuthShell>
  );
};

export default LoginScreen;
