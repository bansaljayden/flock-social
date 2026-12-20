import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AuthError, ageFromDob } from './AuthShell';
import BirthYearField, { birthYearToDob } from './BirthYearField';

// A brand-new Apple account is answered 403 {needsDob, dobGranularity:'year'}, because
// Apple never sends a birth year.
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

  // The creation 403 arrived with credentials that can be sent again.
  const hold = useCallback((resume) => {
    resumeRef.current = resume;
    setError('');
    setStep('resume');
  }, []);

  // The creation 403 arrived with nothing held, so there is nothing to send
  // again: the step opens with the Apple button, which carries the year.
  const retap = useCallback((message) => {
    resumeRef.current = null;
    setError(message || '');
    setStep('retap');
  }, []);

  useEffect(() => {
    if (step !== 'resume') return;
    const field = document.getElementById(fieldId);
    if (!field) return;
    // preventScroll off on purpose: focusing is also what brings the field into view on a
    // short screen.
    field.focus();
    if (typeof field.scrollIntoView === 'function') field.scrollIntoView({ block: 'center' });
  }, [step, fieldId]);

  // Continue on the Apple step: the same credentials, now with the year.
  const continueWith = async (birthYear) => {
    if (busy) return;
    setError('');
    const sendDob = birthYearToDob(birthYear);
    // Two local checks, the same two the sign-up form makes: an empty field, and a year
    // nobody alive can have.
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
      // Closed while this was in flight: the screen has moved on, so the
      // refusal changes nothing on it, and nothing held is put back.
      if (leftRef.current !== visit) return;
      // Provably never reached Flock (offline, or a captive portal answered): the same
      // credentials are still good, so Continue stays and can be tapped again.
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
      // Otherwise the credentials are gone. Put the provider's button back;
      // it carries the year now, so one more sheet finishes the account.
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

// The step itself: what is being asked, and the field to answer it in.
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

// Continue, the screen's one filled button while the step holds a sign-in.
export function AppleStepContinue({ busy, busyLabel, onClick }) {
  return (
    <button type="button" className="auth-primary" disabled={busy} onClick={onClick}>
      {busy ? busyLabel : 'Continue'}
    </button>
  );
}
