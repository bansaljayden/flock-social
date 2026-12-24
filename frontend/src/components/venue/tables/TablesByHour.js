/** The title says the bars are a 7-day average. */
import React from 'react';
import TablesSection from './TablesSection';
import { busiestText, hourLabel, hourOfIn, tableHoursChart } from '../../../lib/venueTables';

const TITLE = 'Tables in use by hour (7-day average)';

const DEFAULT_WELL_PX = 50;

// Keeps "12 PM" clear of its neighbours with 24 bars at 320px.
const MAX_HOUR_LABELS = 5;

// Roughly the card's height at 320px, so the chart arriving barely moves the page.
const LOADING_HEIGHT_PX = 170;

export default function TablesByHour({ hours, colors, wellPx, timeZone }) {
  if (hours === undefined) {
    return <div aria-hidden="true" data-testid="tables-hours-loading" className="skeleton" style={{ height: `${LOADING_HEIGHT_PX}px`, borderRadius: 'var(--r-md)', marginBottom: '12px' }} />;
  }
  if (hours === null) {
    return (
      <TablesSection title={TITLE} colors={colors}>
        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>Tables by hour couldn't load.</p>
      </TablesSection>
    );
  }
  // The device's own clock when the venue's zone is not known (hourOfIn).
  const hourOf = hourOfIn(timeZone);
  const chart = tableHoursChart(hours, hourOf);
  if (!chart) return null;
  const well = Number.isFinite(wellPx) && wellPx > 0 ? wellPx : DEFAULT_WELL_PX;
  // From zero to the venue's table count, so a full bar is every table in use.
  const top = Math.max(chart.tables, chart.peak.avg) || 1;
  const count = chart.bars.length;
  const step = Math.max(1, Math.ceil(count / MAX_HOUR_LABELS));
  const busiest = busiestText(chart);
  return (
    <TablesSection title={TITLE} colors={colors}>
      {/* So neither end label hangs past the card. */}
      <div aria-hidden="true" data-testid="tables-hours-chart" style={{ display: 'flex', gap: '2px', alignItems: 'flex-start', marginTop: '8px' }}>
        {chart.bars.map((slot, i) => {
          const busy = chart.busy.has(slot.hour);
          const height = slot.avg === null
            ? 0
            : Math.min(well, Math.max(2, Math.round((slot.avg / top) * well)));
          const align = i === 0 ? 'flex-start' : i === count - 1 ? 'flex-end' : 'center';
          return (
            <div
              key={slot.hour}
              data-hour={slot.hour}
              data-busy={busy ? 'true' : undefined}
              style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: align }}
            >
              <div style={{ width: '100%', height: `${well}px`, display: 'flex', alignItems: 'flex-end' }}>
                {slot.avg !== null && (
                  <div style={{ width: '100%', height: `${height}px`, borderRadius: '2px', backgroundColor: busy ? colors.steel : 'var(--text-tertiary)' }} />
                )}
              </div>
              {i % step === 0 && (
                <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', marginTop: '4px', whiteSpace: 'nowrap' }}>{hourLabel(slot.hour)}</span>
              )}
            </div>
          );
        })}
      </div>
      {busiest && (
        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '8px 0 0', lineHeight: 1.45 }}>{busiest}</p>
      )}
    </TablesSection>
  );
}
