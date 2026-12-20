/**
 * Sign up offers "Continue for now, confirm later", and that door led to a Nest whose
 * only two buttons, Start a flock and Add friends, are both on that list.
 */
import React from 'react';
// The support address in a sentence, as a link and text that copies.
import { withSupportAddress } from './ui/SupportAddress';

const textButton = (enabled) => ({
  padding: '8px 0',
  border: 'none',
  background: 'none',
  color: enabled ? 'var(--text-primary)' : 'var(--text-tertiary)',
  fontSize: 'var(--t-meta)',
  fontWeight: '600',
  textDecoration: enabled ? 'underline' : 'none',
  textUnderlineOffset: '3px',
  cursor: enabled ? 'pointer' : 'default',
});

export default function EmailConfirmLine({
  email,
  onResend,
  onCheck,
  cooldown,
  refused,
  checking,
  note,
  style,
}) {
  const canResend = !(cooldown > 0) && !refused;
  return (
    <section
      aria-label="Confirm your email"
      data-testid="email-confirm-line"
      style={{
        borderTop: '1px solid var(--border-default)',
        borderBottom: '1px solid var(--border-default)',
        padding: '10px 2px 4px',
        ...style,
      }}
    >
      <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-primary)', margin: 0, lineHeight: 1.45, overflowWrap: 'anywhere' }}>
        Confirm your email to start a flock or add friends.
        {email ? <> The link goes to <strong style={{ fontWeight: '600' }}>{email}</strong>.</> : null}
      </p>
      {note && (
        <p role="status" style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '6px 0 0', lineHeight: 1.45 }}>{withSupportAddress(note)}</p>
      )}
      <div style={{ display: 'flex', flexWrap: 'wrap', columnGap: '20px' }}>
        <button type="button" className="hit44" onClick={onResend} disabled={!canResend} style={textButton(canResend)}>
          {/* Same three states as the sheet's button. A suppressed address
              cannot be helped by asking again, and the note above says why. */}
          {refused ? 'We cannot mail that address' : cooldown > 0 ? `Send it again in ${cooldown}s` : 'Send the link'}
        </button>
        <button type="button" className="hit44" onClick={onCheck} disabled={checking} style={textButton(!checking)}>
          {checking ? 'Checking' : "I've confirmed"}
        </button>
      </div>
    </section>
  );
}
