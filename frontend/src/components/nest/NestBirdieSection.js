// Birdie on the Nest: what it is, a question box and the answer.
import React from 'react';
import Icons from '../ui/Icons';
import { liftNestField, dropNestField } from '../../lib/nestKeyboard';
import { birdieBackText } from '../../lib/meterResets';
import { BAND_HEAD, BAND_GAP } from './nestBand';

// The Terms' own words (BirdiePanel.js's empty state carries the same
// sentence; birdieDisclosurePinned.test.js holds the two to it).
export const BIRDIE_STANDFIRST = "Birdie is an assistant built on Google's Gemini. Its answers are generated and can be wrong.";
export const BIRDIE_GEMINI_LINE = "Birdie is an assistant built on Google's Gemini.";

const textLink = {
  minHeight: '44px',
  padding: 0,
  border: 'none',
  background: 'none',
  color: 'var(--accent-purple-text)',
  fontSize: 'var(--t-label)',
  fontWeight: '600',
  cursor: 'pointer',
};

export default function NestBirdieSection({
  sectionRef,
  consented = true,
  onAskConsent,
  outOfChirps = false,
  dailyLimit = null,
  resetsAt = null,
  onGetPro = null,
  isDark,
  inline,
  hasThread,
  showLastAnswer,
  onShowLastAnswer,
  onNewChat,
  newChatDisabled,
  chips,
  onChip,
  inputRef,
  inputValueRef,
  inputHasText,
  inputHasTextRef,
  setInputHasText,
  maxChars,
  onFocusField,
  onSend,
  canSend,
}) {
  return (
    <section ref={sectionRef} data-nest-band="birdie" aria-labelledby="nest-birdie-title" style={{ marginBottom: BAND_GAP }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
        <h2 id="nest-birdie-title" style={{ ...BAND_HEAD, margin: 0 }}>Ask Birdie</h2>
        {hasThread && (
          <button type="button" className="hit44" onClick={onNewChat} disabled={newChatDisabled} style={{ ...textLink, minHeight: '32px', opacity: newChatDisabled ? 0.5 : 1 }}>New chat</button>
        )}
      </div>
      <p data-birdie-standfirst="" style={{ margin: '4px 0 10px', fontSize: 'var(--t-label)', fontWeight: '500', lineHeight: 1.45, color: 'var(--text-secondary)' }}>{inline ? BIRDIE_GEMINI_LINE : BIRDIE_STANDFIRST}</p>

      {inline || (
        <>
          {/* Done kept the thread; this brings it back where it was. */}
          {showLastAnswer && (
            <button type="button" onClick={onShowLastAnswer} style={{ ...textLink, display: 'block', margin: '-6px 0 2px' }}>Show the last answer</button>
          )}
          <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', overflow: 'hidden' }}>
            <div data-nest-birdie-field="" className="nest-birdie-field" style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: '10px', minHeight: '52px', padding: '0 12px' }}>
              <img src={isDark ? '/birdie-avatar.png' : '/birdie-avatar-light.png'} alt="" style={{ width: '28px', height: '28px', borderRadius: 'var(--r-pill)', objectFit: 'cover', flexShrink: 0, background: isDark ? '#162046' : '#e8eaf0' }} />
              {/* Uncontrolled, seeded from the ref: aiInputValueRef holds the typed text
                  of record, the same as Birdie's own box. */}
              {/* The send circle sits over the field's end rather than taking
                  room beside it, so the whole placeholder fits at 320. */}
              <input
                ref={inputRef}
                className="nest-birdie-input"
                type="text"
                aria-label="Ask Birdie"
                aria-describedby={outOfChirps ? 'nest-birdie-spent' : undefined}
                enterKeyHint="send"
                placeholder="Ask about a place or a night out"
                autoComplete="off"
                maxLength={maxChars}
                readOnly={!consented}
                disabled={outOfChirps}
                defaultValue={inputValueRef.current || ''}
                // The question opens on the click, the tap's last event, so nothing is left to land on its buttons.
                onPointerDown={consented ? undefined : (e) => e.preventDefault()}
                onClick={consented ? undefined : () => { if (onAskConsent) onAskConsent(); }}
                onFocus={consented ? (e) => { liftNestField(e); onFocusField(); } : undefined}
                onBlur={consented ? dropNestField : undefined}
                onInput={(e) => {
                  inputValueRef.current = e.target.value;
                  const has = !!e.target.value;
                  if (has !== inputHasTextRef.current) { inputHasTextRef.current = has; setInputHasText(has); }
                }}
                onKeyDown={(e) => {
                  if (!consented) {
                    if ((e.key === 'Enter' || e.key === ' ') && onAskConsent) { e.preventDefault(); onAskConsent(); }
                    return;
                  }
                  if (e.key === 'Enter') onSend();
                }}
                style={{ flex: 1, minWidth: 0, height: '44px', padding: inputHasText ? '0 40px 0 0' : 0, border: 'none', outline: 'none', background: 'transparent', color: 'var(--text-primary)', fontSize: 'var(--t-body)', fontWeight: '500' }}
              />
              <button
                type="button"
                aria-label="Send"
                className="hit44"
                onClick={onSend}
                disabled={!canSend}
                tabIndex={inputHasText ? undefined : -1}
                aria-hidden={inputHasText ? undefined : 'true'}
                style={{ position: 'absolute', right: '10px', top: '10px', width: '32px', height: '32px', borderRadius: 'var(--r-pill)', border: 'none', backgroundColor: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: canSend ? 'pointer' : 'default', opacity: inputHasText ? 1 : 0, transition: 'opacity 150ms ease', pointerEvents: inputHasText ? 'auto' : 'none' }}
              >
                {Icons.send('currentColor', 15)}
              </button>
            </div>
            {outOfChirps && (
              <div role="status" id="nest-birdie-spent" style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 14px 12px 16px' }}>
                <span aria-hidden="true" style={{ position: 'absolute', top: 0, left: '16px', right: 0, height: '1px', backgroundColor: 'var(--divider)' }} />
                <p style={{ flex: 1, minWidth: 0, margin: 0, fontSize: 'var(--t-label)', fontWeight: '500', lineHeight: 1.4, color: 'var(--text-secondary)' }}>
                  {Number.isFinite(dailyLimit) ? `You've used today's ${dailyLimit} messages.` : "You've used today's messages."} They come back {birdieBackText(resetsAt)}.
                </p>
                {onGetPro && (
                  <button type="button" className="hit44" onClick={onGetPro} style={{ flexShrink: 0, minHeight: '36px', padding: '0 14px', border: 'none', borderRadius: 'var(--r-md)', backgroundColor: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer', whiteSpace: 'nowrap' }}>Get Flock Pro</button>
                )}
              </div>
            )}
            {chips.map((text) => (
              <button
                type="button"
                key={text}
                className="nest-row-btn"
                onClick={() => onChip(text)}
                style={{ position: 'relative', width: '100%', minHeight: '44px', padding: '11px 14px 11px 18px', border: 'none', background: 'none', display: 'flex', alignItems: 'center', gap: '14px', textAlign: 'left', cursor: 'pointer', color: 'var(--text-primary)', fontSize: 'var(--t-body)', fontWeight: '500', lineHeight: 1.35 }}
              >
                <span aria-hidden="true" style={{ position: 'absolute', top: 0, left: '50px', right: 0, height: '1px', backgroundColor: 'var(--divider)' }} />
                <span aria-hidden="true" style={{ display: 'flex', flexShrink: 0 }}>{Icons.search('var(--accent-purple-text)', 16)}</span>
                <span style={{ minWidth: 0 }}>{text}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
