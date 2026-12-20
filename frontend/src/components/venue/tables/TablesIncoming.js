/** The third section of the Tables tab. */
import React from 'react';
import TablesSection, { STALE_OPACITY, SectionLine, SectionNotice } from './TablesSection';
import { clockIn, incomingRows, refreshLines } from '../../../lib/venueTables';

export default function TablesIncoming({ incoming, colors, now, timeZone }) {
  if (incoming === undefined) return null;
  if (incoming === null) {
    return (
      <TablesSection title="Coming up" colors={colors}>
        <SectionLine>Coming up couldn't load.</SectionLine>
      </TablesSection>
    );
  }
  const clock = clockIn(timeZone);
  const rows = incomingRows(incoming, clock, now);
  if (!rows.length) return null;
  const unrefreshed = incoming.unrefreshed === true && Number.isFinite(incoming.readAt);
  const lines = unrefreshed ? refreshLines(incoming.readAt, now, 'the last list') : null;
  return (
    <TablesSection title="Coming up" colors={colors}>
      {lines && <SectionNotice lines={lines} />}
      <ul aria-label="Coming up" data-testid="tables-incoming-live" style={{ listStyle: 'none', margin: 0, padding: 0, opacity: lines ? STALE_OPACITY : 1 }}>
        {rows.map((r, i) => (
          <li key={r.key} data-confirmed={r.confirmed ? 'true' : undefined} style={{ padding: '6px 0', borderTop: i === 0 ? 'none' : '1px solid var(--border-light)', minWidth: 0, overflowWrap: 'anywhere' }}>
            <p style={{ fontSize: 'var(--t-meta)', fontWeight: '600', color: 'var(--text-primary)', margin: 0, lineHeight: 1.45 }}>{r.text}</p>
            <p data-testid="incoming-fit" style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '2px 0 0', lineHeight: 1.45 }}>{r.fit}</p>
          </li>
        ))}
      </ul>
    </TablesSection>
  );
}
