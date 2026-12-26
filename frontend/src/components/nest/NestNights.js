/**
 * What's on near you: trivia, karaoke, live music and other nights at places around the person in
 * the coming week, each opening its place. For the Nest while there is no plan on it.
 */
import React, { useState } from 'react';
import Icons from '../ui/Icons';
import { choiceOfClock } from '../../lib/planTime';
import { eventDayLabel } from '../../lib/venueEvents';
import { nightIcon, nightRows } from '../../lib/nightsNear';
import { BAND_HEAD, BAND_GAP } from './nestBand';

export const NIGHT_ROWS = 3;
export const MORE_NIGHTS = 12;

const ROW = {
  width: '100%', minHeight: '64px', padding: '8px 12px 8px 8px', marginBottom: '8px',
  display: 'flex', alignItems: 'center', gap: '12px',
  border: 'none', borderRadius: 'var(--r-md)', backgroundColor: 'var(--bg-card-solid)',
  textAlign: 'left', cursor: 'pointer',
};
const CUT = { display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 'var(--t-label)' };
const UNDER = { ...CUT, marginTop: '2px', color: 'var(--text-secondary)' };

export default function NestNights({ nights, now, onOpen }) {
  const [more, setMore] = useState(false);
  const rows = nightRows(nights, now);
  if (rows.length === 0) return null;
  return (
    <section data-nest-band="nights" aria-labelledby="nest-nights-title" style={{ marginBottom: BAND_GAP }}>
      <h2 id="nest-nights-title" style={BAND_HEAD}>What's on near you</h2>
      {rows.slice(0, more ? MORE_NIGHTS : NIGHT_ROWS).map((e) => (
        <button type="button" key={e.place_id} onClick={() => onOpen(e)} style={ROW}>
          <span aria-hidden="true" style={{ width: '48px', height: '48px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--pill-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            {Icons[nightIcon(e.title)]('var(--text-secondary)', 20)}
          </span>
          <span style={{ flex: 1, minWidth: 0 }}>
            <span style={{ ...CUT, fontSize: 'var(--t-body)', fontWeight: '600', color: 'var(--text-primary)' }}>{e.title}</span>
            <span style={UNDER}>{[e.name, e.town].filter(Boolean).join(', ')}</span>
          </span>
          <span style={{ flexShrink: 0, maxWidth: '96px', textAlign: 'right' }}>
            <span style={{ ...CUT, fontWeight: '600', color: 'var(--text-primary)' }}>{eventDayLabel(e.event_date, now, { at: choiceOfClock(e.starts_at) })}</span>
            <span style={UNDER}>{choiceOfClock(e.starts_at) || e.event_time}</span>
          </span>
        </button>
      ))}
      {!more && rows.length > NIGHT_ROWS && (
        <button type="button" className="hit44" onClick={() => setMore(true)} style={{ display: 'inline-flex', alignItems: 'center', minHeight: '36px', padding: 0, border: 'none', background: 'none', color: 'var(--accent-purple-text)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}>See more nights</button>
      )}
    </section>
  );
}
