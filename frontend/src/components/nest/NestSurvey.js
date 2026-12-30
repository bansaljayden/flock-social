import React, { useEffect, useRef, useState } from 'react';
import { answerOutingSurvey, getOutingSurvey, putOffOutingSurvey, userMessage } from '../../services/api';
import { BAND_GAP } from './nestBand';

export const SURVEY_BEFORE = 'In the month before you got Flock, how many times did your friend group go out?';
export const SURVEY_LAST_MONTH = 'In the last month, how many times did your friend group go out?';

// ?survey=preview shows the survey and saves nothing. ?survey=true opens it for someone who may
// answer it, and offers to change an answer their account already has.
export function surveyLinkMode(search) {
  const v = new URLSearchParams(search || '').get('survey');
  return v === 'preview' || v === 'true' ? v : null;
}

// One read for each account while the app is open: the Nest mounts again on every tab change.
const reads = new Map();
const done = new Set();
export function forgetSurveyReads() { reads.clear(); done.clear(); }
function readFor(userId) {
  if (!reads.has(userId)) {
    reads.set(userId, getOutingSurvey().catch(() => { reads.delete(userId); return null; }));
  }
  return reads.get(userId);
}

const CARD = { position: 'relative', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-lg)', padding: '16px 18px', marginBottom: BAND_GAP };
const TITLE = { margin: 0, fontSize: 'var(--t-body)', fontWeight: '600', lineHeight: 1.35, color: 'var(--text-primary)' };
const MAIN = { padding: '0 18px', minHeight: '44px', borderRadius: 'var(--r-md)', border: 'none', background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' };
const QUIET = { padding: '0 12px', minHeight: '44px', border: 'none', background: 'none', color: 'var(--accent-purple-text)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' };
const FIELD = { width: '72px', height: '44px', flexShrink: 0, boxSizing: 'border-box', textAlign: 'center', borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)', backgroundColor: 'var(--bg-primary)', color: 'var(--text-primary)', fontSize: '16px', fontWeight: '600', fontFamily: 'inherit' };

function Question({ id, label, value, onChange, disabled }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '14px', marginBottom: '14px' }}>
      <label htmlFor={id} style={{ flex: 1, minWidth: 0, fontSize: 'var(--t-body)', lineHeight: 1.4, color: 'var(--text-primary)' }}>{label}</label>
      <input id={id} type="text" inputMode="numeric" autoComplete="off" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 2))} style={FIELD} />
    </div>
  );
}

export default function NestSurvey({ userId, link = null, onLinkUsed }) {
  // The link is read once: the address is tidied while the survey is still up.
  const linkRef = useRef(link);
  const preview = linkRef.current === 'preview';
  const [view, setView] = useState(preview ? 'form' : 'none');
  const [again, setAgain] = useState(false);
  const [note, setNote] = useState('');
  const [before, setBefore] = useState('');
  const [lastMonth, setLastMonth] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (linkRef.current && onLinkUsed) onLinkUsed();
    if (preview || userId == null || done.has(userId)) return undefined;
    let here = true;
    readFor(userId).then((r) => {
      if (!here || !r) return;
      if (linkRef.current === 'true') {
        if (r.state === 'open') setView('form');
        else if (r.state === 'answered') { setAgain(true); setView('banner'); }
      } else if (r.ask) setView('banner');
    });
    return () => { here = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  if (view === 'none') return null;

  const close = () => setView('none');
  const later = () => {
    close();
    if (preview || again) return;
    done.add(userId);
    putOffOutingSurvey().catch(() => {});
  };
  const send = async (e) => {
    e.preventDefault();
    if (sending) return;
    if (before === '' || lastMonth === '') { setError('Type a number for both. Zero counts.'); return; }
    setError('');
    if (!preview) {
      setSending(true);
      try {
        await answerOutingSurvey({ before: Number(before), lastMonth: Number(lastMonth), ...(again ? { again } : {}) });
        done.add(userId);
      } catch (err) {
        setSending(false);
        setError(userMessage(err, 'That did not send. Try again.'));
        return;
      }
      setSending(false);
    }
    setNote(preview ? 'Thank you. This was a preview, so nothing was saved.' : 'Thank you. That helps.');
    setView('note');
  };

  if (view === 'note') {
    return (
      <section data-nest-band="survey" aria-label="Survey" style={{ ...CARD, display: 'flex', alignItems: 'center', gap: '12px' }}>
        <p role="status" style={{ ...TITLE, flex: 1, minWidth: 0 }}>{note}</p>
        <button type="button" onClick={close} style={QUIET}>Close</button>
      </section>
    );
  }
  if (view === 'banner') {
    return (
      <section data-nest-band="survey" aria-label="Survey" style={CARD}>
        <p style={TITLE}>{again ? 'Your account already has an answer to this survey.' : 'Two quick questions about your friend group'}</p>
        <div style={{ display: 'flex', gap: '8px', marginTop: '12px' }}>
          <button type="button" onClick={() => setView('form')} style={MAIN}>{again ? 'Change it' : 'Answer'}</button>
          <button type="button" onClick={later} style={QUIET}>{again ? 'Close' : 'Not now'}</button>
        </div>
      </section>
    );
  }
  return (
    <section data-nest-band="survey" aria-label="Survey" style={CARD}>
      <form onSubmit={send} noValidate>
        <Question id="survey-before" label={SURVEY_BEFORE} value={before} onChange={setBefore} disabled={sending} />
        <Question id="survey-last-month" label={SURVEY_LAST_MONTH} value={lastMonth} onChange={setLastMonth} disabled={sending} />
        {error && <p role="alert" style={{ margin: '0 0 12px', fontSize: 'var(--t-label)', lineHeight: 1.4, color: 'var(--text-primary)' }}>{error}</p>}
        <div style={{ display: 'flex', gap: '8px' }}>
          <button type="submit" disabled={sending} style={MAIN}>{sending ? 'Sending' : 'Send'}</button>
          <button type="button" onClick={later} disabled={sending} style={QUIET}>Not now</button>
        </div>
      </form>
    </section>
  );
}
