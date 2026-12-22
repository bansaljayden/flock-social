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

// "5 PM" stays on one line when the deal wraps.
const keepTimesWhole = (s) => s.replace(/(\d)\s+([AaPp]\.?[Mm]\b\.?)/g, '$1\u00a0$2');

export default function VenueDealLine({ deal, iconColor = 'currentColor', style, className }) {
  const d = dealOf(deal);
  if (!d) return null;
  const when = keepTimesWhole(dealWhen(d));
  // Two lines at most, so the days it runs still show beside a long title.
  return (
    <span
      data-deal-line=""
      className={className}
      title={dealLineText(d)}
      style={{
        display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical',
        overflow: 'hidden',
        overflowWrap: 'anywhere',
        minWidth: 0,
        margin: 0,
        fontSize: 'var(--t-meta)',
        lineHeight: 1.3,
        ...style,
      }}
    >
      <span style={{ display: 'inline-flex', verticalAlign: '-2px', marginRight: '4px' }}>{Icons.gift(iconColor, 12, 'Deal')}</span>
      <span style={{ fontWeight: 500, color: 'var(--text-primary)' }}>{d.title}</span>
      {when && <span style={{ color: 'var(--text-tertiary)' }}>{` · ${when}`}</span>}
    </span>
  );
}
