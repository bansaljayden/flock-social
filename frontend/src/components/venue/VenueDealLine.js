/**
 * A drink deal never arrives for an account the server does not know is 21, so this file
 * draws what it is handed.
 */
import React from 'react';
import Icons from '../ui/Icons';

const words = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

// { title, time_slot, days } from whatever a payload carried, or null.
export function dealOf(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const title = words(raw.title);
  if (!title) return null;
  return { title, time_slot: words(raw.time_slot), days: words(raw.days) };
}

// When it runs, the way the venue page prints it: "Happy Hour · Weekdays".
export function dealWhen(deal) {
  const d = dealOf(deal);
  return d ? [d.time_slot, d.days].filter(Boolean).join(' · ') : '';
}

// The whole line as text: "Half-price wings · Happy Hour · Weekdays".
export function dealLineText(deal) {
  const d = dealOf(deal);
  if (!d) return '';
  const when = dealWhen(d);
  return when ? `${d.title} · ${when}` : d.title;
}

// The words for a control whose aria-label replaces its content, so a screen
// reader hears the deal there too: "Deal: Half-price wings, Happy Hour, Weekdays".
export function dealSpokenText(deal) {
  const d = dealOf(deal);
  return d ? `Deal: ${[d.title, d.time_slot, d.days].filter(Boolean).join(', ')}` : '';
}

export default function VenueDealLine({ deal, iconColor = 'currentColor', style, className }) {
  const d = dealOf(deal);
  if (!d) return null;
  const when = dealWhen(d);
  return (
    <span
      data-deal-line=""
      className={className}
      title={dealLineText(d)}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '4px',
        minWidth: 0,
        margin: 0,
        fontSize: 'var(--t-meta)',
        lineHeight: 1.3,
        ...style,
      }}
    >
      <span style={{ display: 'inline-flex', flexShrink: 0 }}>{Icons.gift(iconColor, 12, 'Deal')}</span>
      <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        <span style={{ fontWeight: 500, color: 'var(--text-primary)' }}>{d.title}</span>
        {when && <span style={{ color: 'var(--text-tertiary)' }}>{` · ${when}`}</span>}
      </span>
    </span>
  );
}
