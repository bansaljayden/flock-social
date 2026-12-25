/**
 * A drink deal never arrives for an account the server does not know is 21, so this file
 * draws what it is handed.
 */
import React from 'react';
import Icons from '../ui/Icons';
import { dealOf, dealWhen } from '../../lib/venueDeal';

export { dealOf, dealWhen };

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

// When the deal wraps, "5 PM" and "5 to 7" stay on one line and a dot stays with the words before it.
export const wrapsWell = (s) => s.replace(/(\d)\s+([AaPp]\.?[Mm]\b\.?)/g, '$1\u00a0$2').replace(/(\d) to (?=\d)/g, '$1\u00a0to\u00a0').replace(/ · /g, '\u00a0· ');

export default function VenueDealLine({ deal, iconColor = 'currentColor', style, className }) {
  const d = dealOf(deal);
  if (!d) return null;
  const when = wrapsWell(dealWhen(d));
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
      {when && <span style={{ color: 'var(--text-tertiary)' }}>{`\u00a0· ${when}`}</span>}
    </span>
  );
}
