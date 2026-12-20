/**
 * Failures are listed too, since the point of the section is that the owner can see every
 * time the shutter opened.
 */
import React from 'react';
import TablesSection, { SectionLine, SectionSkeleton } from './TablesSection';
import { cameraLookRows, clockIn } from '../../../lib/venueTables';

const TITLE = 'Camera looks today';

export default function TablesCameraLooks({ looks, colors, timeZone }) {
  if (looks === undefined) return <SectionSkeleton height={120} testId="tables-camera-looks-loading" />;
  if (looks === null) {
    return (
      <TablesSection title={TITLE} colors={colors}>
        <SectionLine>Camera looks couldn't load.</SectionLine>
      </TablesSection>
    );
  }
  const clock = clockIn(looks.timeZone || timeZone);
  const rows = cameraLookRows(looks, clock);
  const count = Number.isFinite(looks.count) ? looks.count : rows.length;
  // With no zone on the listing the server's "today" is a UTC day.
  return (
    <TablesSection title={`${TITLE}${looks.timeZone ? '' : ' (UTC)'}: ${count}`} colors={colors}>
      {rows.length === 0 ? (
        <SectionLine>The camera hasn't looked yet today.</SectionLine>
      ) : (
        <ul aria-label="Camera looks" data-testid="tables-camera-looks" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {rows.map((r, i) => (
            <li key={r.key} style={{ display: 'flex', gap: '10px', padding: '6px 0', borderTop: i === 0 ? 'none' : '1px solid var(--border-light)', fontSize: 'var(--t-meta)', lineHeight: 1.45, minWidth: 0 }}>
              <span style={{ flexShrink: 0, minWidth: '64px', color: 'var(--text-secondary)' }}>{r.time}</span>
              <span style={{ flexShrink: 0, minWidth: '84px', fontWeight: '600', color: 'var(--text-primary)' }}>{r.target}</span>
              <span style={{ color: 'var(--text-primary)', minWidth: 0, overflowWrap: 'anywhere' }}>{r.result}</span>
            </li>
          ))}
        </ul>
      )}
      {rows.length < count && (
        <SectionLine>{`Showing the latest ${rows.length}.`}</SectionLine>
      )}
    </TablesSection>
  );
}
