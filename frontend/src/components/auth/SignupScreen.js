import React, { useState, useEffect } from 'react';
import { signup, resendVerificationEmail, trackAuthScreen, userMessage } from '../../services/api';
import useGoogleAuth, { GOOGLE_BLOCKED_HINT, isGoogleSignInAvailable } from './useGoogleAuth';
import { inAppBrowser } from '../../lib/inAppBrowser';
import AppleSignInButton, { isAppleSignInAvailable } from './AppleSignInButton';
import AppleYearStep, { AppleStepContinue, useAppleYearStep } from './AppleYearStep';
import AuthShell, { AUTH, AuthError, AuthRule, GoogleG, PasswordEye, returnGoesOn, StartWithoutAccount } from './AuthShell';
import BirthYearField, { birthYearToDob } from './BirthYearField';
import useConfirmWait from './useConfirmWait';
import Icons from '../ui/Icons';
import { asksForAge } from '../../lib/nativeShell';
import { forgetGuestName, pendingGuestName, pendingInvite } from '../../services/inviteHandoff';
// The support address in a sentence, as a link and text that copies.
import { withSupportAddress } from '../ui/SupportAddress';

// Same live pages the in-app Settings screen and the paywall sheet link to.
const TERMS_URL = 'https://www.flockcorp.com/terms';
const PRIVACY_URL = 'https://www.flockcorp.com/privacy';
const GUIDELINES_URL = 'https://www.flockcorp.com/guidelines';

const SignupScreen = ({ onSignupSuccess, onSwitchToLogin, onSwitchToVenueSignup, initialEmail }) => {
  const [name, setName] = useState(pendingGuestName);
  // The plan an invite is being kept for, which the app joins once the account is confirmed.
  const [invite] = useState(pendingInvite);
  const joining = invite?.flockName || null;
  // The plan's starter keeps it; anybody invited joins it.
  const verb = invite?.keep ? 'keep' : 'join';
  useEffect(() => { forgetGuestName(); }, []);
  const [email, setEmail] = useState(() => (typeof initialEmail === 'string' ? initialEmail : ''));
  const [password, setPassword] = useState('');
  const [birthYear, setBirthYear] = useState('');
  // The field, the December-31 derivation and the reasoning for both live in
  // BirthYearField.
  const dob = birthYearToDob(birthYear);
  // lib/nativeShell.js says how the app is recognised.
  const askAge = asksForAge();
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  // Google's round trip, kept apart from the form's, so each button shows only its own progress.
  const [googleBusy, setGoogleBusy] = useState(false);

  // Continue with Apple is the fastest way in, and its address is already confirmed, so wherever it
  // is offered the provider buttons come first, Apple on top, with the email form under them. The
  // sign-in screen and the venue portal use the same order. A host without it (a preview deploy)
  // keeps the form first.
  const providersFirst = isAppleSignInAvailable();
  // A provider's message is drawn beside the providers when they come first.
  const [providerError, setProviderError] = useState('');
  // A new tap clears it with the errors.
  const [googleHint, setGoogleHint] = useState(false);
  const clearErrors = () => { setError(''); setProviderError(''); setGoogleHint(false); };
  const showProviderError = (message) => {
    if (providersFirst) { setProviderError(message); setError(''); } else setError(message);
  };
  const apple = useAppleYearStep({ fieldId: 'signup-apple-year', onSuccess: onSignupSuccess });
  const google = useAppleYearStep({ fieldId: 'signup-google-year', provider: 'Google', onSuccess: onSignupSuccess });
  const stepOpen = Boolean(apple.step || google.step);
  const leaveSteps = () => { apple.leave(); google.leave(); };
  // Messages about a provider tap go where the person is looking: into that
  // provider's step while it is open, otherwise beside the providers.
  const showAppleError = (message) => (apple.step ? apple.setError(message) : showProviderError(message));
  const showGoogleError = (message) => (google.step ? google.setError(message) : showProviderError(message));

  // The arrival event for the signup form.
  useEffect(() => { trackAuthScreen('signup'); }, []);
  // Signup now sends a confirmation link, and the account cannot do much until it is
  // clicked.
  const [awaitingVerification, setAwaitingVerification] = useState(false);
  const [pendingUser, setPendingUser] = useState(null);
  // Did the mail actually go out.
  const [linkSent, setLinkSent] = useState(true);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [resendNote, setResendNote] = useState('');
  // The address is on the do-not-mail list (a bounce or a spam report on an
  // earlier account). Asking again cannot help.
  const [mailRefused, setMailRefused] = useState(false);
  // On iOS the confirmation link opens in Safari, not in the app, so nothing
  // here ever hears about it. Without this button the screen stayed on
  // "Confirm your email" after they had, with only "Send the link again".
  const confirm = useConfirmWait({
    waiting: awaitingVerification,
    accountId: pendingUser?.id,
    onConfirmed: onSignupSuccess,
    setNote: setResendNote,
  });
  const confirmChecking = confirm.checking;
  const handleConfirmed = confirm.check;

  React.useEffect(() => {
    if (resendCooldown <= 0) return undefined;
    const t = setTimeout(() => setResendCooldown((n) => n - 1), 1000);
    return () => clearTimeout(t);
  }, [resendCooldown]);

  const handleResend = async () => {
    if (resendCooldown > 0) return;
    setResendNote('');
    // Start the cooldown before the request, so a double tap cannot get through.
    setResendCooldown(60);
    try {
      const data = await resendVerificationEmail();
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

  // The date entered above is passed through and the server decides on it, the same as
  // the form does.
  const startGoogle = useGoogleAuth({
    intent: 'create',
    onSlowDismiss: () => setGoogleHint(true),
    onSuccess: (user) => { google.leave(); onSignupSuccess(user); },
    onError: (msg, err, resume) => {
      if (err?.data?.needsDob && err.data.dobGranularity === 'year') {
        // The server's own sentence says to tap Google again, which is exactly what the
        // step makes unnecessary, so it is not shown.
        clearErrors();
        apple.leave();
        if (resume) google.hold(resume);
        // Nothing held means nothing to send again, so the step opens on the
        // Google button, which carries the year.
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

  // Read this before putting either back.

  // Shown from the start, every rule in its not-yet state, so the rule is read before it
  // is broken (error prevention) instead of learned from a refusal.
  const pwChecks = [
    { label: '8 characters', ok: password.length >= 8 },
    { label: 'One uppercase letter', ok: /[A-Z]/.test(password) },
    { label: 'One number', ok: /[0-9]/.test(password) },
  ];

  const ageFromDob = (value) => {
    if (!value) return null;
    const b = new Date(value);
    if (isNaN(b.getTime())) return null;
    const now = new Date();
    let age = now.getFullYear() - b.getFullYear();
    const m = now.getMonth() - b.getMonth();
    if (m < 0 || (m === 0 && now.getDate() < b.getDate())) age -= 1;
    return age;
  };
  // Present, and a date a living person could have been born on.
  const dobLooksReal = (value) => {
    const years = ageFromDob(value);
    return years !== null && years >= 0;
  };

  const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  // The first thing wrong with the form, in the order the fields appear on screen, as
  // [field id, what to say].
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
    if (!pwChecks.every((c) => c.ok)) return ['signup-password', 'Your password is missing a requirement listed below it.'];
    return null;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    clearErrors();

    // This is the form's only validation, and it has to be, because the form carries
    // `noValidate`.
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
        // Absent is treated as sent, because that is what an older backend that does not
        // report the field means.
        setLinkSent(data.verificationSent !== false);
        if (data.mailRefused) {
          setMailRefused(true);
          setResendNote('We cannot mail this address: mail to it bounced or was reported as spam before. Email social@flockcorp.com from it and we will clear that.');
        }
        setPendingUser(data.user || null);
        setAwaitingVerification(true);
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

  if (awaitingVerification) {
    return (
      <AuthShell
        hero={(
          <>
            <img className="auth-mark" src="/logo192.png" alt="" aria-hidden="true" />
            <h1 className="auth-h1">Confirm your email</h1>
            {linkSent
              ? <p className="auth-sub" style={{ maxWidth: 'none' }}>We sent a link to {email}. {joining ? `Open it to ${verb} ${joining}.` : 'Open it and you are in.'}</p>
              : <p className="auth-sub" style={{ maxWidth: 'none' }}>The link to {email} did not go out. {joining ? `Ask for it below to ${verb} ${joining}.` : 'Ask for it below.'}</p>}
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
            {resendCooldown > 0 ? `Try again in ${resendCooldown}s` : 'Send the link'}
          </button>
        )}
      >
        {resendNote && <p role="status" className="auth-hint" style={{ margin: '0 0 12px' }}>{withSupportAddress(resendNote)}</p>}
        {/* The second thing this screen offers, outlined. The filled button
            in the actions bar is the way forward, I opened the link. */}
        {linkSent && (
          <button
            type="button"
            onClick={handleResend}
            disabled={resendCooldown > 0 || mailRefused}
            className="auth-secondary"
          >
            {resendCooldown > 0 ? `Try again in ${resendCooldown}s` : 'Send the link again'}
          </button>
        )}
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
          <button type="button" className="auth-textbtn" onClick={() => onSwitchToLogin(email)}>Sign in</button>
        </p>
      </AuthShell>
    );
  }

  // Guideline 1.2 / EULA consent.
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
      {/* noValidate, and this is the most load-bearing attribute on the screen. */}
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

        {/* BirthYearField draws its own auth-field-row, so it is not wrapped
            in a second one. Not in the iPhone app (askAge above). */}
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
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 8 characters"
              autoComplete="new-password"
              enterKeyHint="go"
              minLength={8}
              aria-describedby="signup-pw-rules"
              required
            />
            <PasswordEye shown={showPassword} onToggle={() => setShowPassword(!showPassword)} />
          </div>
          {/* sr-only, because the checklist already shows the same rules. */}
          <p className="sr-only" id="signup-pw-rules">
            Password must be at least 8 characters, with one uppercase letter and one number.
          </p>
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
                {/* Decorative: the state is announced by the sr-only text below, and
                    shown visually by glyph shape plus colour, so neither channel is
                    colour-only (1.4.1). */}
                <span aria-hidden="true" style={{ display: 'inline-flex', flexShrink: 0 }}>
                  {(c.ok ? Icons.check : Icons.minus)('currentColor', 14)}
                </span>
                {c.label}
                <span className="sr-only">{c.ok ? ', met' : ', not met yet'}</span>
              </li>
            ))}
          </ul>
        </div>

        {/* The consent paragraph, here on the web; see `consent` above. */}
        {!providersFirst && consent}
      </form>
    </>
  );

  // Hidden only when a native build carries no iOS Google client id, i.e. when the button
  // could not work by any route.
  const googleButton = isGoogleSignInAvailable() && (
        <button
          type="button"
          className="auth-provider"
          disabled={loading || googleBusy}
          onClick={() => {
            clearErrors();
            google.setError('');
            // The iPhone app has no year field to read or to wait for, and inside another app's
            // browser the tap only says why Google cannot open.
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

  // The same step as Apple's, with its own field id.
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

  // Apple guideline 4.8 parity with the Google button; native iOS only (AppleSignInButton
  // returns null on web).
  const appleButton = (
      <AppleSignInButton
        onSuccess={(user) => { leaveSteps(); onSignupSuccess(user); }}
        onError={(m, err, resume) => {
          if (err?.data?.needsDob && err.data.dobGranularity === 'year') {
            clearErrors();
            google.leave();
            if (resume) apple.hold(resume);
            // No credentials held means nothing to send again, so the step
            // opens on the Apple button instead of Continue.
            else apple.retap('Add the year you were born, then tap Continue with Apple again.');
            return;
          }
          if (err?.data?.needsDob && !apple.step && !dob) {
            // This screen has neither, so it says where to go.
            showProviderError('This Apple ID already has a Flock account. Tap Sign in below and continue with Apple there.');
            return;
          }
          // Anything else is the server's answer in its own words: under 13
          // among them, into the step if it is open.
          showAppleError(m);
        }}
        dob={askAge ? dob : undefined}
        dobGranularity={askAge ? 'year' : undefined}
        /* 'create', as Google's above. */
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

  // The Apple step in the Apple button's place while the server is waiting on a year for
  // a sheet already done, its Continue in the actions bar; otherwise the button.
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

  // Quiet, not red, under the buttons: nothing is known to have failed. The
  // sign-in screen draws the same line; LoginScreen.js has why.
  const googleHintLine = googleHint && (
    <p className="auth-hint" role="status" style={{ textAlign: 'center', marginTop: '12px' }}>
      {GOOGLE_BLOCKED_HINT}
    </p>
  );

  // An account made here is a guest's, so an owner is shown the venue form before making one.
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

  // While either step is open the email form steps aside, in either order: one year field
  // on screen and one thing to tap, the same rule the sign-in screen's step keeps.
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

  // The one filled button, in AuthShell's actions bar: a held step's Continue, otherwise
  // Create account, which submits the form by its id.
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
        {/* The legal line's own margin is for sitting under a button; here
            it sits over one, so the gap goes below it instead. */}
        <div style={{ marginBottom: '16px' }}>{consent}</div>
        <AuthError>{providerError}</AuthError>
        {appleBlock}
        {/* Wrapped for its gap: the stylesheet's .auth-provider + .auth-provider rule
            needs the two buttons to be siblings, and the Apple step puts its field
            between them. */}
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

  // The form first, where Apple is not offered (a preview deploy, a laptop).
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

      {stepOpen && consent}
      {stepOpen && emailInstead}
      {foot}
    </AuthShell>
  );
};

export default SignupScreen;
