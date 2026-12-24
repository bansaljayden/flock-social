import React, { useState, useEffect, useRef } from 'react';
import { reportContent, blockUser, userMessage } from '../services/api';
import Icons from './ui/Icons';
import useSheetDrag from '../hooks/useSheetDrag';

// Apple Guideline 1.2.
const REASONS = [
  { value: 'harassment', label: 'Harassment or bullying' },
  { value: 'spam', label: 'Spam' },
  { value: 'hate', label: 'Hate speech' },
  { value: 'sexual', label: 'Nudity or sexual content' },
  { value: 'violence', label: 'Violence or threats' },
  { value: 'self_harm', label: 'Self-harm' },
  { value: 'other', label: 'Something else' },
];

// One entry per value in VALID_CONTENT_TYPES.
const NOUNS = {
  flock_message: 'this message',
  dm: 'this message',
  story: 'this story',
  venue_review: 'this review',
  venue_reply: 'this reply',
  venue_promotion: 'this promotion',
  venue_event: 'this event',
  guest_rsvp: 'this guest name',
  profile: 'this user',
};

const FONT = "'Hanken Grotesk', -apple-system, BlinkMacSystemFont, sans-serif";

const ROW_ICON = 17;
const RowIcon = ({ glyph, color }) => (
  <span aria-hidden="true" style={{ display: 'inline-flex', flexShrink: 0 }}>{glyph(color, ROW_ICON)}</span>
);

const ModerationSheet = ({ target, onClose, showToast, onBlocked, onReported }) => {
  // 'menu' | 'report' | 'block' | 'reported'. 'reported' follows a successful report and offers the
  // block.
  const [mode, setMode] = useState('menu');
  const [reason, setReason] = useState('');
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const sheetRef = useRef(null);
  // So the dialog effect reads the current values without depending on them.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  // Back to the menu for each new target.
  useEffect(() => {
    if (target) { setMode('menu'); setReason(''); setDetails(''); setBusy(false); }
  }, [target]);

  useEffect(() => {
    if (!target) return undefined;
    const onKeyDown = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!busyRef.current) onCloseRef.current?.();
    };
    document.addEventListener('keydown', onKeyDown, true);
    const t = setTimeout(() => {
      const node = sheetRef.current;
      if (!node) return;
      // Not when focus is already inside the sheet.
      if (node.contains(document.activeElement) && document.activeElement !== document.body) return;
      const first = node.querySelector('button');
      try { first?.focus({ preventScroll: true }); } catch { /* detached */ }
    }, 0);
    return () => { document.removeEventListener('keydown', onKeyDown, true); clearTimeout(t); };
  }, [target]);

  // Like the backdrop and Escape: never mid-request.
  const { handleProps: grabProps } = useSheetDrag(onClose, { enabled: !busy, sheetRef });

  if (!target) return null;

  const { userId, userName, contentType = 'profile', contentId } = target;
  const who = userName || 'this user';
  const noun = NOUNS[contentType] || 'this content';
  const reportingContent = !!contentId;

  const submitReport = async () => {
    if (!reason) { showToast?.('Pick a reason first', 'error'); return; }
    setBusy(true);
    try {
      await reportContent({ contentType, contentId, reportedUserId: userId, reason, details });
      // The confirmation carries the block as its primary action.
      if (contentId) onReported?.({ contentType, contentId, flockId: target.flockId ?? null });
      if (userId) {
        setMode('reported');
      } else {
        showToast?.('Report received. Our team will review it.', 'success');
        onClose?.();
      }
    } catch (err) {
      showToast?.(userMessage(err, "That report didn't send. Try again."), 'error');
    } finally {
      setBusy(false);
    }
  };

  const confirmBlock = async () => {
    if (!userId) { showToast?.('Cannot block this user', 'error'); return; }
    setBusy(true);
    try {
      await blockUser(userId);
      showToast?.(`${who} blocked`, 'success');
      onBlocked?.(userId);
      onClose?.();
    } catch (err) {
      showToast?.(userMessage(err, 'Could not block them. Try again.'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const sheetBtn = {
    width: '100%', padding: '15px 16px', textAlign: 'left', border: 'none',
    backgroundColor: 'var(--bg-card-solid)', cursor: 'pointer', fontSize: 'var(--t-body)',
    fontWeight: '600', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '10px',
    borderBottom: '1px solid var(--border-subtle)', fontFamily: FONT,
  };
  const ghostBtn = {
    flex: 1, padding: '13px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)',
    backgroundColor: 'transparent', color: 'var(--text-secondary)', fontSize: 'var(--t-body)',
    fontWeight: '600', cursor: 'pointer', fontFamily: FONT,
  };
  const dangerBtn = (disabled) => ({
    flex: 2, padding: '13px', borderRadius: 'var(--r-md)', border: 'none', backgroundColor: '#EF4444',
    color: 'white', fontSize: 'var(--t-body)', fontWeight: '700', fontFamily: FONT,
    cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.6 : 1,
  });

  return (
    <div
      onClick={() => { if (!busy) onClose?.(); }}
      // The lift is the keyboard's height less the home indicator strip, so the sheet pads by
      // var(--safe-bottom), or Submit would end under the keys.
      className="kb-lift"
      // Above the venue sheet (9998): a report can be raised from inside it.
      style={{ position: 'absolute', inset: 0, zIndex: 10000, backgroundColor: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}
    >
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        // Only what the sheet offers.
        aria-label={userId ? `Report or block ${who}` : `Report ${who}`}
        onClick={(e) => e.stopPropagation()}
        style={{ width: '100%', maxWidth: '440px', backgroundColor: 'var(--bg-card-solid)', borderTopLeftRadius: '20px', borderTopRightRadius: '20px', overflow: 'hidden', boxShadow: '0 -8px 30px rgba(0,0,0,0.25)', animation: 'sheetRise 280ms cubic-bezier(0.2, 0.8, 0.2, 1)', fontFamily: FONT, paddingBottom: 'var(--safe-bottom)' }}
      >
        <div aria-hidden="true" className="sheet-grab" {...grabProps} style={{ padding: '10px 0' }}>
          <div style={{ width: '38px', height: '4px', borderRadius: '2px', backgroundColor: 'var(--border-default)', margin: '0 auto' }} />
        </div>

        {mode === 'menu' && (
          <div>
            <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)', textAlign: 'center', margin: '8px 0 12px' }}>{who}</p>
            <button style={sheetBtn} onClick={() => setMode('report')}>
              <RowIcon glyph={Icons.flag} color="var(--text-primary)" /> Report {reportingContent ? noun : who}
            </button>
            {userId && (
              <button style={{ ...sheetBtn, color: 'var(--accent-red-text)' }} onClick={() => setMode('block')}>
                <RowIcon glyph={Icons.ban} color="var(--accent-red-text)" /> Block {who}
              </button>
            )}
            <button style={{ ...sheetBtn, borderBottom: 'none', justifyContent: 'center', color: 'var(--text-secondary)' }} onClick={onClose}>Cancel</button>
          </div>
        )}

        {mode === 'report' && (
          <div style={{ padding: '4px 16px 20px' }}>
            <h3 style={{ fontSize: 'var(--t-body)', fontWeight: '700', color: 'var(--text-primary)', margin: '6px 0 14px' }}>Why are you reporting this?</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '14px' }}>
              {REASONS.map(r => (
                <button key={r.value} aria-pressed={reason === r.value} onClick={() => setReason(r.value)} style={{ width: '100%', padding: '12px 14px', textAlign: 'left', borderRadius: 'var(--r-md)', border: reason === r.value ? '2px solid var(--text-primary)' : '1px solid var(--border-default)', backgroundColor: reason === r.value ? 'var(--bg-hover)' : 'transparent', color: 'var(--text-primary)', fontSize: 'var(--t-body)', fontWeight: '600', cursor: 'pointer', fontFamily: FONT }}>{r.label}</button>
              ))}
            </div>
            {/* 16px, or iOS zooms the page on focus. */}
            <textarea value={details} onChange={(e) => setDetails(e.target.value)} maxLength={1000} aria-label="Add details (optional)" placeholder="Add details (optional)" rows={3} style={{ width: '100%', boxSizing: 'border-box', padding: '12px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)', backgroundColor: 'var(--bg-hover)', color: 'var(--text-primary)', fontSize: '16px', resize: 'none', outline: 'none', marginBottom: '14px', fontFamily: 'inherit' }} />
            <div style={{ display: 'flex', gap: '10px' }}>
              <button onClick={() => setMode('menu')} disabled={busy} style={ghostBtn}>Back</button>
              <button onClick={submitReport} disabled={busy || !reason} style={dangerBtn(busy || !reason)}>{busy ? 'Submitting…' : 'Submit report'}</button>
            </div>
          </div>
        )}

        {mode === 'reported' && (
          <div style={{ padding: '4px 16px 20px' }}>
            <h3 style={{ fontSize: 'var(--t-body)', fontWeight: '700', color: 'var(--text-primary)', margin: '6px 0 6px' }}>Report sent</h3>
            <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-secondary)', margin: '0 0 16px', lineHeight: 1.5 }}>Our team will review it. Do you also want to block {who}? They won't be able to message you or see your activity, and you won't see theirs.</p>
            <div style={{ display: 'flex', gap: '10px' }}>
              <button onClick={onClose} disabled={busy} style={ghostBtn}>Done</button>
              <button onClick={confirmBlock} disabled={busy} style={dangerBtn(busy)}>{busy ? 'Blocking…' : `Block ${who}`}</button>
            </div>
          </div>
        )}

        {mode === 'block' && (
          <div style={{ padding: '4px 16px 20px' }}>
            <h3 style={{ fontSize: 'var(--t-body)', fontWeight: '700', color: 'var(--text-primary)', margin: '6px 0 6px' }}>Block {who}?</h3>
            <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-secondary)', margin: '0 0 16px', lineHeight: 1.5 }}>{/* That it can be undone is said on the Blocked accounts screen, not here:
                somebody is getting away from a person who is harassing them. */}
              They won't be able to message you or see your activity, and you won't see theirs. Blocking is mutual.</p>
            <div style={{ display: 'flex', gap: '10px' }}>
              <button onClick={() => setMode('menu')} disabled={busy} style={ghostBtn}>Cancel</button>
              <button onClick={confirmBlock} disabled={busy} style={dangerBtn(busy)}>{busy ? 'Blocking…' : `Block ${who}`}</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default ModerationSheet;
