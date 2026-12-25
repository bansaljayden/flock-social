import React, { useState, useEffect } from 'react';
import { signup, trackAuthScreen } from '../../services/api';
import useGoogleAuth, { GOOGLE_BLOCKED_HINT, isGoogleSignInAvailable } from './useGoogleAuth';
import { inAppBrowser } from '../../lib/inAppBrowser';
import AppleSignInButton, { isAppleSignInAvailable } from './AppleSignInButton';
import AppleYearStep, { AppleStepContinue, useAppleYearStep } from './AppleYearStep';
import AuthShell, {
  AuthConsent, AuthError, AuthRule, dobLooksReal, GoogleG, PasswordEye, passwordPasses, PasswordRules, returnGoesOn,
  StartWithoutAccount,
} from './AuthShell';
import BirthYearField, { birthYearToDob } from './BirthYearField';
import useConfirmEmail from './useConfirmEmail';
import { asksForAge } from '../../lib/nativeShell';
import { forgetGuestName, pendingGuestName, pendingInvite } from '../../services/inviteHandoff';

const RULE_MISSING = 'Your password is missing a requirement listed below it.';

const SignupScreen = ({ onSignupSuccess, onSwitchToLogin, onSwitchToVenueSignup, initialEmail }) => {
  const [name, setName] = useState(pendingGuestName);
  const [invite] = useState(pendingInvite);
  const joining = invite?.flockName || null;
  const verb = invite?.keep ? 'keep' : 'join';
  useEffect(() => { forgetGuestName(); }, []);
  const [email, setEmail] = useState(() => (typeof initialEmail === 'string' ? initialEmail : ''));
  const [password, setPassword] = useState('');
  const [birthYear, setBirthYear] = useState('');
  // See BirthYearField for the December 31 derivation.
  const dob = birthYearToDob(birthYear);
  const askAge = asksForAge();
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);

  // Where Apple is offered the providers come first, Apple on top, as on the sign-in screen and the
  // venue portal.
  const providersFirst = isAppleSignInAvailable();
  // Drawn beside the providers when they come first.
  const [providerError, setProviderError] = useState('');
  const [googleHint, setGoogleHint] = useState(false);
  const clearErrors = () => { setError(''); setProviderError(''); setGoogleHint(false); };
  const showProviderError = (message) => {
    if (providersFirst) { setProviderError(message); setError(''); } else setError(message);
  };
  const apple = useAppleYearStep({ fieldId: 'signup-apple-year', onSuccess: onSignupSuccess });
  const google = useAppleYearStep({ fieldId: 'signup-google-year', provider: 'Google', onSuccess: onSignupSuccess });
  const stepOpen = Boolean(apple.step || google.step);
  const leaveSteps = () => { apple.leave(); google.leave(); };
  // Into that provider's step while it is open, otherwise beside the providers.
  const showAppleError = (message) => (apple.step ? apple.setError(message) : showProviderError(message));
  const showGoogleError = (message) => (google.step ? google.setError(message) : showProviderError(message));

  useEffect(() => { trackAuthScreen('signup'); }, []);
  const confirmEmail = useConfirmEmail({
    email,
    goal: joining ? ` to ${verb} ${joining}` : '',
    onConfirmed: onSignupSuccess,
    onSignIn: () => onSwitchToLogin(email),
  });

  // The date is passed through and the server decides on it.
  const startGoogle = useGoogleAuth({
    intent: 'create',
    onSlowDismiss: () => setGoogleHint(true),
    onSuccess: (user) => { google.leave(); onSignupSuccess(user); },
    onError: (msg, err, resume) => {
      if (err?.data?.needsDob && err.data.dobGranularity === 'year') {
        // The step makes the server's "tap Google again" unnecessary, so it is not shown.
        clearErrors();
        apple.leave();
        if (resume) google.hold(resume);
        // Nothing held means nothing to send again, so the step opens on the Google button.
        else google.retap('Add the year you were born, then tap Continue with Google again.');
        return;
      }
      if (err?.data?.needsDob && !google.step && !dob) {
        showProviderError('This Google account already has a Flock account. Tap Sign in below and continue with Google there.');
        return;
      }
      showGoogleError(msg || 'Google sign-in failed');
    },
    setBusy: setGoogleBusy,
  });

  const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  // In screen order, as [field id, what to say].
  const firstProblem = () => {
    if (!name.trim()) return ['signup-name', 'Add the name your friends know you by.'];
    if (!email.trim()) return ['signup-email', 'Add your email address.'];
    if (!EMAIL_SHAPE.test(email.trim())) return ['signup-email', 'That email address does not look right. Check it and try again.'];
    if (askAge) {
      if (!birthYear) return ['signup-dob', 'Add the year you were born.'];
      if (!dob) return ['signup-dob', 'Write the year in full, like 2004.'];
      if (!dobLooksReal(dob)) return ['signup-dob', 'That year does not look right. Check it and try again.'];
    }
    if (!password) return ['signup-password', 'Choose a password.'];
    if (!passwordPasses(password)) return ['signup-password', RULE_MISSING];
    return null;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    clearErrors();

    // The form's only validation: it carries `noValidate`.
    const problem = firstProblem();
    if (problem) {
      const [fieldId, message] = problem;
      setError(message);
      document.getElementById(fieldId)?.focus();
      return;
    }

    setLoading(true);

    try {
      const data = await signup(name, email, password, askAge ? dob : undefined);
      if (data?.emailVerificationRequired) {
        confirmEmail.start(data);
        return;
      }
      onSignupSuccess(data.user);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const hero = (
    <>
      <img className="auth-mark" src="/logo192.png" alt="" aria-hidden="true" />
      <h1 className="auth-h1">Create your account</h1>
    </>
  );

  if (confirmEmail.screen) return confirmEmail.screen;

  const form = (
    <>
      {/* noValidate, or iOS refuses an incomplete form and draws nothing. */}
      <form
        id="signup-form"
        onSubmit={handleSubmit}
        onKeyDown={(e) => returnGoesOn(e, ['signup-name', 'signup-email', 'signup-dob', 'signup-password'])}
        noValidate
      >
        <AuthError>{error}</AuthError>

        <div className="auth-field-row">
          <label className="auth-label" htmlFor="signup-name">Name</label>
          <input
            id="signup-name"
            className="auth-field"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="What your friends call you"
            autoComplete="name"
            enterKeyHint="next"
            required
          />
        </div>

        <div className="auth-field-row">
          <label className="auth-label" htmlFor="signup-email">Email</label>
          <input
            id="signup-email"
            name="username"
            className="auth-field"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            autoComplete="email"
            enterKeyHint="next"
            autoCapitalize="none"
            spellCheck="false"
            required
          />
        </div>

        {/* Not in the iPhone app (askAge above). */}
        {askAge && (
          <BirthYearField
            id="signup-dob"
            hintId="signup-dob-hint"
            value={birthYear}
            onChange={setBirthYear}
          />
        )}

        <div className="auth-field-row">
          <label className="auth-label" htmlFor="signup-password">Password</label>
          <div className="auth-pw-wrap">
            <input
              id="signup-password"
              name="new-password"
              className="auth-field"
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (error === RULE_MISSING && passwordPasses(e.target.value)) setError('');
              }}
              placeholder="At least 8 characters"
              autoComplete="new-password"
              enterKeyHint="go"
              minLength={8}
              aria-describedby="signup-pw-rules"
              required
            />
            <PasswordEye shown={showPassword} onToggle={() => setShowPassword(!showPassword)} />
          </div>
          <PasswordRules id="signup-pw-rules" password={password} />
        </div>

        {!providersFirst && <AuthConsent />}
      </form>
    </>
  );

  // Hidden only when a native build carries no iOS Google client id.
  const googleButton = isGoogleSignInAvailable() && (
        <button
          type="button"
          className="auth-provider"
          disabled={loading || googleBusy}
          onClick={() => {
            clearErrors();
            google.setError('');
            // The iPhone app has no year field, and inside another app's browser the tap only says
            // why Google cannot open.
            if (!askAge || inAppBrowser()) {
              startGoogle();
              return;
            }
            if (!dob) {
              if (!providersFirst) {
                showProviderError('Add the year you were born above first, then continue with Google.');
                return;
              }
              if (birthYear) {
                showGoogleError('Write the year in full, like 2004.');
                return;
              }
              startGoogle();
              return;
            }
            if (!dobLooksReal(dob)) {
              showGoogleError('That year does not look right. Check it and try again.');
              return;
            }
            startGoogle({ dob, dobGranularity: 'year' });
          }}
        >
          <GoogleG /> {googleBusy ? 'Signing in…' : 'Continue with Google'}
        </button>
  );

  const googleBlock = googleButton && (
    <>
      {google.step && (
        <AppleYearStep
          idPrefix="signup"
          provider="google"
          error={google.error}
          value={birthYear}
          onChange={(v) => { setBirthYear(v); google.setError(''); }}
        />
      )}
      {google.step !== 'resume' && googleButton}
    </>
  );

  // Apple guideline 4.8 parity with the Google button.
  const appleButton = (
      <AppleSignInButton
        onSuccess={(user) => { leaveSteps(); onSignupSuccess(user); }}
        onError={(m, err, resume) => {
          if (err?.data?.needsDob && err.data.dobGranularity === 'year') {
            clearErrors();
            google.leave();
            if (resume) apple.hold(resume);
            // Nothing held means nothing to send again, so the step opens on the Apple button.
            else apple.retap('Add the year you were born, then tap Continue with Apple again.');
            return;
          }
          if (err?.data?.needsDob && !apple.step && !dob) {
            // This screen has neither, so it says where to go.
            showProviderError('This Apple ID already has a Flock account. Tap Sign in below and continue with Apple there.');
            return;
          }
          // The server's own words, under 13 among them.
          showAppleError(m);
        }}
        dob={askAge ? dob : undefined}
        dobGranularity={askAge ? 'year' : undefined}
        intent="create"
        beforeAuthorize={() => {
          clearErrors();
          apple.setError('');
          if (birthYear && !dob) {
            showAppleError('Write the year in full, like 2004.');
            return false;
          }
          if (dob && !dobLooksReal(dob)) {
            showAppleError('That year does not look right. Check it and try again.');
            return false;
          }
          return true;
        }}
      />
  );

  // The Apple step takes the button's place while the server waits on a year for a sheet already
  // done.
  const appleBlock = (
    <>
      {apple.step && (
        <AppleYearStep
          idPrefix="signup"
          error={apple.error}
          value={birthYear}
          onChange={(v) => { setBirthYear(v); apple.setError(''); }}
        />
      )}
      {apple.step !== 'resume' && appleButton}
    </>
  );

  // Not red: nothing is known to have failed.
  const googleHintLine = googleHint && (
    <p className="auth-hint" role="status" style={{ textAlign: 'center', marginTop: '12px' }}>
      {GOOGLE_BLOCKED_HINT}
    </p>
  );

  const foot = (
    <>
      <p className="auth-foot">
        Already have an account?
        <button type="button" className="auth-textbtn" onClick={() => onSwitchToLogin(email)}>Sign in</button>
      </p>
      {!stepOpen && <StartWithoutAccount />}
      <button type="button" className="auth-venue" onClick={onSwitchToVenueSignup}>
        Run a venue? <span>Start here</span>
      </button>
    </>
  );

  // The email form steps aside while either step is open: one year field on screen.
  const emailInstead = (
    <button
      type="button"
      className="auth-textbtn"
      onClick={() => { leaveSteps(); clearErrors(); }}
      style={{ display: 'block', margin: '16px auto 0' }}
    >
      Sign up with email instead
    </button>
  );

  // A held step's Continue, otherwise Create account, which submits the form by its id.
  let actions = null;
  if (apple.step === 'resume') {
    actions = <AppleStepContinue busy={apple.busy} busyLabel="Creating account…" onClick={() => apple.continueWith(birthYear)} />;
  } else if (google.step === 'resume') {
    actions = <AppleStepContinue busy={google.busy} busyLabel="Creating account…" onClick={() => google.continueWith(birthYear)} />;
  } else if (!stepOpen) {
    actions = (
      <button type="submit" form="signup-form" className="auth-primary" disabled={loading || googleBusy}>
        {loading ? 'Creating account…' : 'Create account'}
      </button>
    );
  }

  if (providersFirst) {
    return (
      <AuthShell hero={hero} actions={actions}>
        {/* The legal line's own margin is for sitting under a button. */}
        <div style={{ marginBottom: '16px' }}><AuthConsent /></div>
        <AuthError>{providerError}</AuthError>
        {appleBlock}
        {/* Wrapped for its gap: .auth-provider + .auth-provider needs siblings. */}
        {googleBlock && <div style={{ marginTop: '10px' }}>{googleBlock}</div>}
        {googleHintLine}
        {stepOpen ? emailInstead : (
          <>
            <AuthRule label="or sign up with email" />
            {form}
          </>
        )}
        {foot}
      </AuthShell>
    );
  }

  // The form first, where Apple is not offered.
  return (
    <AuthShell hero={hero} actions={actions}>
      {!stepOpen && (
        <>
          {form}
          <AuthRule label="or sign up with" />
        </>
      )}
      {stepOpen && <AuthError>{error}</AuthError>}

      {googleBlock}
      {appleBlock}
      {googleHintLine}

      {stepOpen && <AuthConsent />}
      {stepOpen && emailInstead}
      {foot}
    </AuthShell>
  );
};

export default SignupScreen;
