import React, { useState } from 'react';
import { login, signup } from '../../services/api';
import { rememberVenueIntent, venueClaimWaits } from '../../services/venueIntent';
import useGoogleAuth, { isGoogleSignInAvailable } from './useGoogleAuth';
import { inAppBrowser } from '../../lib/inAppBrowser';
import AppleSignInButton, { isAppleSignInAvailable } from './AppleSignInButton';
import AppleYearStep, { AppleStepContinue, useAppleYearStep } from './AppleYearStep';
import AuthShell, {
  ageFromDob, AuthConsent, AuthError, AuthFieldError, AuthLabelRow, AuthNotice, AuthRule, DobCheck, dobLooksReal,
  GoogleG, MIN_AGE, PasswordEye, passwordPasses, PasswordRules, returnGoesOn, useFormError,
} from './AuthShell';
import BirthYearField, { birthYearToDob } from './BirthYearField';
import useConfirmEmail from './useConfirmEmail';
import useAfterReset from './useAfterReset';
import { ForgotPasswordScreen } from './PasswordReset';
import { asksForAge } from '../../lib/nativeShell';

// No minimum age is named or enforced on the signup half (SignupScreen.js says why).

// `invited` is the venue whose own link this is drawn for (ClaimVenuePage.js).
const VenueLoginScreen = ({ onLoginSuccess, onSwitchToUserLogin, startOnRegister, initialEmail = '', invited = null }) => {
  // Only the REQUEST half hangs off this screen.
  const [view, setView] = useState('form');
  const [isSignup, setIsSignup] = useState(() => startOnRegister === true);
  const [email, setEmail] = useState(initialEmail);
  const afterReset = useAfterReset(setEmail);
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  // Signing in still asks for the full date.
  const [birthYear, setBirthYear] = useState('');
  const [backfillDob, setBackfillDob] = useState('');
  // The backfill 403 carries no flag, so an unflagged answer gets the full date.
  const [dobGranularity, setDobGranularity] = useState(null);
  const askYearOnly = isSignup || dobGranularity === 'year';
  const dob = askYearOnly ? birthYearToDob(birthYear) : backfillDob;
  // The iPhone app asks for no date of birth, on either half (App Review 5.1.1(v);
  // lib/nativeShell.js).
  const askAge = asksForAge();
  const providersFirst = isAppleSignInAvailable();
  const dobCheckWhere = providersFirst ? 'below' : 'above';
  const [showPassword, setShowPassword] = useState(false);
  const { error, setError, fail, problemAt, onChange: onFormChange } = useFormError();
  const [loading, setLoading] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  // Accounts with no DOB on file get 403 {needsDob: true} at login.
  const [needsDob, setNeedsDob] = useState(false);
  const [dobConfirmed, setDobConfirmed] = useState('');
  const confirmEmail = useConfirmEmail({
    email,
    refusedLabel: 'We cannot mail that address',
    onConfirmed: onLoginSuccess,
    onSignIn: () => setIsSignup(false),
  });

  // See AppleYearStep.js: Continue finishes the account with the same sign-in.
  const apple = useAppleYearStep({ fieldId: 'venue-apple-year', onSuccess: onLoginSuccess });
  const appleStep = apple.step;
  // The same for Google, whose 403 comes with the proof held (makeResume in useGoogleAuth.js).
  const google = useAppleYearStep({ fieldId: 'venue-google-year', provider: 'Google', onSuccess: onLoginSuccess });
  const stepOpen = Boolean(appleStep || google.step);
  const leaveSteps = () => { apple.leave(); google.leave(); };
  // Into the step while it is open, otherwise the form's box.
  const showAppleError = (message) => (appleStep ? apple.setError(message) : setError(message));
  // Beside whichever year field is on screen.
  const showYearError = (message) => (appleStep
    ? apple.setError(message)
    : google.step ? google.setError(message) : setError(message));
  const yearFieldId = appleStep ? 'venue-apple-year' : google.step ? 'venue-google-year' : 'venue-dob';

  // Google's own SDK on iOS, the GIS browser flow elsewhere.
  const startGoogle = useGoogleAuth({
    onSuccess: (user) => { leaveSteps(); onLoginSuccess(user); },
    onError: (msg, err, resume) => {
      if (err?.data?.needsDob) {
        const granularity = err.data.dobGranularity || null;
        setNeedsDob(true);
        setDobGranularity(granularity);
        // The step makes the server's "tap Continue with Google again" unnecessary.
        if (granularity === 'year' && resume) {
          setError('');
          apple.leave();
          google.hold(resume);
          return;
        }
        // Nothing held, or the full date a backfill needs: the field goes back up to the form.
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

  const venueDobAge = ageFromDob(dob);
  // Gated on the FULL-DATE field being the one on screen.
  const dobNeedsCheck = !isSignup && !askYearOnly && needsDob
    && venueDobAge !== null && venueDobAge < MIN_AGE && dobConfirmed !== dob;

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    // The form carries noValidate, so every empty field has to be caught here.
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
      if (!passwordPasses(password)) {
        return fail('venue-password', 'Your password is missing a requirement listed below it.');
      }
      if (askAge && !dobLooksReal(dob)) {
        return fail(yearFieldId, 'That year does not look right. Check it and try again.');
      }
    }

    setLoading(true);
    try {
      // signup's declared order is (name, email, password, dateOfBirth).
      if (isSignup) {
        const data = await signup(name, email, password, askAge ? dob : undefined, { venue: true, claim: invited?.token });
        if (data?.emailVerificationRequired) {
          // The email's link loads the app afresh, and this tells that load the account runs a
          // venue.
          venueClaimWaits();
          rememberVenueIntent();
          confirmEmail.start(data);
          return;
        }
        onLoginSuccess(data.user);
      } else {
        // The typed date only, never the derived one: a rounded date written to a backfill is
        // permanent.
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
    // A password typed under the login rules is not carried into a signup form that grades it.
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

  if (confirmEmail.screen) return confirmEmail.screen;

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
          <DobCheck idPrefix="venue" dob={dob} onChange={() => setError('')} onConfirm={() => { setError(''); setDobConfirmed(dob); }} />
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
            // "username" when signing in: it asks for the saved credential, not an address.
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
          {/* Only on the sign-in half: a new account has no password to have forgotten. */}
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
          {isSignup && <PasswordRules id="venue-pw-rules" password={password} />}
        </div>

        {!providersFirst && (isSignup || needsDob || !askAge) && <AuthConsent />}
      </form>
    </>
  );

  const googleBlock = isGoogleSignInAvailable() && (
    <>
      {/* Hidden only when a native build carries no iOS Google client id. */}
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
            // The iPhone app has no year field, and inside another app's browser the tap only says
            // why Google cannot open.
            if (!askAge || inAppBrowser()) {
              startGoogle();
              return;
            }
            if (isSignup) {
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
      {/* Apple guideline 4.8: this offers Google, so it must offer Sign in with Apple too. */}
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
            // Off the answer: screen state is the previous render's.
            const granularity = err.data.dobGranularity || null;
            setNeedsDob(true);
            setDobGranularity(granularity);
            // The sheet's credentials are held: finish in place.
            if (granularity === 'year' && resume) {
              setError('');
              google.leave();
              apple.hold(resume);
              return;
            }
            // Nothing held, or the full date a backfill needs.
            leaveSteps();
            setError(needsDob && dob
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
        dob={askAge ? dob : undefined}
        dobGranularity={askAge && askYearOnly ? 'year' : undefined}
        beforeAuthorize={() => {
          if (dobNeedsCheck) {
            setError(`Check the date of birth ${dobCheckWhere} before you continue.`);
            document.getElementById('venue-dob-check')?.focus();
            return false;
          }
          // An empty year goes through on both halves.
          if (askYearOnly && birthYear && !dob) {
            showAppleError('Write the year in full, like 2004.');
            return false;
          }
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

  // A held step's Continue, otherwise the form's own button, submitted by its id.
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
      {!providersFirst && !stepOpen && (
        <>
          {form}
          <AuthRule label={isSignup ? 'or sign up with' : 'or continue with'} />
        </>
      )}

      {!providersFirst && stepOpen && <AuthError>{error}</AuthError>}

      {providersFirst && (isSignup || !askAge) && <div style={{ marginBottom: '16px' }}><AuthConsent /></div>}

      {providersFirst ? (
        <>
          {appleBlock}
          {/* Wrapped for its gap: the stylesheet's provider-to-provider rule needs siblings. */}
          {googleBlock && <div style={{ marginTop: '10px' }}>{googleBlock}</div>}
        </>
      ) : (
        <>
          {googleBlock}
          {appleBlock}
        </>
      )}

      {providersFirst && !isSignup && askAge && needsDob && <AuthConsent />}
      {!providersFirst && stepOpen && <AuthConsent />}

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
          {/* Under the Apple button: at the foot it sat below the Sign in bar. */}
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
