import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AuthError, ageFromDob } from './AuthShell';
import BirthYearField, { birthYearToDob } from './BirthYearField';

// Apple never sends a birth year, so a new account is answered 403 {needsDob,
// dobGranularity:'year'}.
export function useAppleYearStep({ fieldId, onSuccess, provider = 'Apple' }) {
  const [step, setStep] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const resumeRef = useRef(null);
  // Counts the times the screen has closed the step.
  const leftRef = useRef(0);

  const leave = useCallback(() => {
    leftRef.current += 1;
    resumeRef.current = null;
    setStep(null);
    setError('');
  }, []);

  const hold = useCallback((resume) => {
    resumeRef.current = resume;
    setError('');
    setStep('resume');
  }, []);

  // Nothing held: the step opens with the Apple button, which carries the year.
  const retap = useCallback((message) => {
    resumeRef.current = null;
    setError(message || '');
    setStep('retap');
  }, []);

  useEffect(() => {
    if (step !== 'resume') return;
    const field = document.getElementById(fieldId);
    if (!field) return;
    // Focusing also brings the field into view on a short screen.
    field.focus();
    if (typeof field.scrollIntoView === 'function') field.scrollIntoView({ block: 'center' });
  }, [step, fieldId]);

  const continueWith = async (birthYear) => {
    if (busy) return;
    setError('');
    const sendDob = birthYearToDob(birthYear);
    // An empty field, and a year nobody alive can have.
    if (!sendDob) {
      setError('Add the year you were born.');
      document.getElementById(fieldId)?.focus();
      return;
    }
    const years = ageFromDob(sendDob);
    if (years === null || years < 0) {
      setError('That year does not look right. Check it and try again.');
      document.getElementById(fieldId)?.focus();
      return;
    }
    const resume = resumeRef.current;
    // Used once, whatever happens next.
    resumeRef.current = null;
    const visit = leftRef.current;
    setBusy(true);
    try {
      if (!resume) throw Object.assign(new Error(`${provider} sign-in timed out`), { expired: true });
      const data = await resume(sendDob, 'year');
      leave();
      onSuccess(data.user);
    } catch (err) {
      // Closed while in flight: the screen has moved on.
      if (leftRef.current !== visit) return;
      // Never reached Flock, so the same credentials are still good.
      if ((err?.isOffline || err?.isCaptivePortal) && !err?.expired) {
        resumeRef.current = resume;
        setError(err.message);
        return;
      }
      // The sentence says why the provider asked twice.
      if (err?.cancelled) {
        resumeRef.current = resume;
        setError(`${provider} sign-in timed out, so ${provider} needs to check it is you again. Tap Continue to open it. Your year is still filled in.`);
        return;
      }
      // The credentials are gone. The provider's button carries the year now.
      setStep('retap');
      const status = err?.status;
      const timedOut = err?.expired || err?.isTimeout || status === 401 || status === 503 || !status;
      setError(timedOut
        ? `${provider} sign-in did not finish in time. Tap Continue with ${provider} to try again. Your year is still filled in.`
        : (err?.message || `${provider} sign-in failed`));
    } finally {
      setBusy(false);
    }
  };

  return { step, error, setError, busy, hold, retap, leave, continueWith };
}

export default function AppleYearStep({ idPrefix, provider = 'apple', error, value, onChange, hint }) {
  const id = `${idPrefix}-${provider}`;
  return (
    <div className="auth-apple-step" id={`${id}-step`}>
      <AuthError>{error}</AuthError>
      <p className="auth-step-line" id={`${id}-step-line`}>
        One more step to finish your account: the year you were born.
      </p>
      <BirthYearField
        id={`${id}-year`}
        hintId={`${id}-year-hint`}
        value={value}
        onChange={onChange}
        hint={hint}
      />
    </div>
  );
}

export function AppleStepContinue({ busy, busyLabel, onClick }) {
  return (
    <button type="button" className="auth-primary" disabled={busy} onClick={onClick}>
      {busy ? busyLabel : 'Continue'}
    </button>
  );
}
