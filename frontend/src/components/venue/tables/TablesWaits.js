/** The second section of the Tables tab, under the board. */
import React from 'react';
import TablesSection, { STALE_OPACITY, SectionLine, SectionNotice, SectionSkeleton } from './TablesSection';
import { refreshLines, timeMs, waitRows, waitsStaleLines } from '../../../lib/venueTables';

export default function TablesWaits({ waits, colors, now }) {
  if (waits === undefined) return <SectionSkeleton height={150} testId="tables-waits-loading" />;
  if (waits === null) {
    return (
      <TablesSection title="Walk-in waits" colors={colors}>
        <SectionLine>Walk-in waits couldn't load.</SectionLine>
      </TablesSection>
    );
  }
  const rows = waitRows(waits);
  const stale = waits.stale === true;
  const unrefreshed = waits.unrefreshed === true && Number.isFinite(waits.readAt);
  const lines = unrefreshed ? refreshLines(waits.readAt, now) : stale ? waitsStaleLines(timeMs(waits.updated_at), now) : null;
  return (
    <TablesSection title="Walk-in waits" colors={colors}>
      {lines && <SectionNotice lines={lines} />}
      {rows.length > 0 ? (
        <ul aria-label="Walk-in waits" data-testid="tables-waits-live" style={{ listStyle: 'none', margin: 0, padding: 0, opacity: lines ? STALE_OPACITY : 1 }}>
          {rows.map((r, i) => (
            <li
              key={r.party}
              data-party={r.party}
              data-open={r.open ? 'true' : undefined}
              style={{ padding: '6px 0', borderTop: i === 0 ? 'none' : '1px solid var(--border-light)', fontSize: 'var(--t-meta)', fontWeight: r.open ? '700' : '500', color: 'var(--text-primary)', lineHeight: 1.45, minWidth: 0, overflowWrap: 'anywhere' }}
            >
              {r.text}
            </li>
          ))}
        </ul>
      ) : (
        <SectionLine>No wait estimates yet.</SectionLine>
      )}
    </TablesSection>
  );
}
