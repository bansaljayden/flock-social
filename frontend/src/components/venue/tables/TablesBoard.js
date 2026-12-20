// The Tables tab's first section: one tile per table, with its state in words.
import React from 'react';
import TablesSection, { STALE_OPACITY } from './TablesSection';
import {
  TABLE_STATE_WORDS,
  clockIn,
  freeSummary,
  nextFreeLine,
  peopleText,
  refreshLines,
  seatsLine,
  staleLines,
  tableAlerts,
  tablesFrom,
  tileClockSpoken,
  tileTimeText,
  timeMs,
} from '../../../lib/venueTables';

// A theme token would turn cream after dark and sink into the amber.
const ON_AMBER_INK = '#1e293b';

// `faint` is the muted tier, for the seats-so-far line: the page's tertiary
// ink, except on the amber tile, where every word is the one dark ink.
function tileLook(state, colors) {
  if (state === 'waiting') {
    return {
      background: colors.amber,
      border: '2px solid var(--accent-amber-text)',
      word: ON_AMBER_INK,
      ink: ON_AMBER_INK,
      sub: ON_AMBER_INK,
      faint: ON_AMBER_INK,
    };
  }
  if (state === 'needs_clearing') {
    return {
      background: 'var(--accent-amber-bg)',
      border: '2px dashed var(--accent-amber-text)',
      word: 'var(--accent-amber-text)',
      ink: 'var(--text-primary)',
      sub: 'var(--text-secondary)',
      faint: 'var(--text-tertiary)',
    };
  }
  if (state === 'seated') {
    return {
      background: 'var(--accent-red-bg)',
      border: '2px solid transparent',
      word: 'var(--accent-red-text)',
      ink: 'var(--text-primary)',
      sub: 'var(--text-secondary)',
      faint: 'var(--text-tertiary)',
    };
  }
  return {
    background: 'var(--accent-green-bg)',
    border: '2px solid transparent',
    word: 'var(--accent-green-text)',
    ink: 'var(--text-primary)',
    sub: 'var(--text-secondary)',
    faint: 'var(--text-tertiary)',
  };
}

// The small square before an alert, drawn like the tile it points at.
function alertMarker(state, colors) {
  const waiting = state === 'waiting';
  return {
    flexShrink: 0,
    width: '10px',
    height: '10px',
    marginTop: '3px',
    borderRadius: '2px',
    boxSizing: 'border-box',
    backgroundColor: waiting ? colors.amber : 'var(--accent-amber-bg)',
    border: `2px ${waiting ? 'solid' : 'dashed'} var(--accent-amber-text)`,
  };
}

function TableTile({ table, clockAt, colors }) {
  const stale = table.stale === true;
  const tileClockAt = stale ? timeMs(table.updated_at) : clockAt;
  // An old state should remain legible without the live state's green/red
  // signal. A dashed neutral tile and explicit words distinguish it.
  const look = stale ? {
    background: 'var(--bg-card-solid)',
    border: '2px dashed var(--text-tertiary)',
    word: 'var(--text-secondary)',
    ink: 'var(--text-primary)',
    sub: 'var(--text-secondary)',
    faint: 'var(--text-tertiary)',
  } : tileLook(table.state, colors);
  const counting = table.state === 'seated' || table.state === 'waiting';
  const timeLine = tileTimeText(table, tileClockAt);
  const people = counting ? peopleText(table.people) : null;
  const seats = seatsLine(table);
  return (
    <li
      data-state={table.state}
      style={{ minWidth: 0, boxSizing: 'border-box', padding: '10px', borderRadius: 'var(--r-sm)', backgroundColor: look.background, border: look.border, overflowWrap: 'anywhere' }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', columnGap: '6px' }}>
        <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: look.ink, margin: 0 }}>Table {table.number}</p>
        {seats && <p data-seats={seats.seen ? 'seen' : 'known'} style={{ fontSize: 'var(--t-meta)', color: seats.seen ? look.faint : look.sub, margin: 0 }}>{seats.text}</p>}
      </div>
      <p data-testid="table-state" style={{ fontSize: 'var(--t-meta)', fontWeight: '700', color: look.word, margin: '2px 0 0' }}>{TABLE_STATE_WORDS[table.state]}</p>
      {stale && <p style={{ fontSize: 'var(--t-meta)', fontWeight: '600', color: look.sub, margin: '4px 0 0' }}>Last reading; not live</p>}
      {counting && timeLine && (
        <p style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: look.ink, margin: '4px 0 0', lineHeight: 1.1, fontVariantNumeric: 'tabular-nums' }}>
          <span aria-hidden="true">{timeLine}</span>
          <span className="sr-only">{tileClockSpoken(table, tileClockAt)}</span>
        </p>
      )}
      {people && (
        <p style={{ fontSize: 'var(--t-meta)', color: look.sub, margin: '2px 0 0' }}>{people}</p>
      )}
      {!counting && timeLine && (
        <p style={{ fontSize: 'var(--t-meta)', color: look.sub, margin: '4px 0 0', lineHeight: 1.4 }}>{timeLine}</p>
      )}
    </li>
  );
}

export default function TablesBoard({ data, colors, now, timeZone }) {
  const tables = tablesFrom(data);
  const hasTables = tables.length > 0;

  // Roughly the card's height with a small floor in it.
  if (data === undefined) {
    return <div aria-hidden="true" data-testid="tables-board-loading" className="skeleton" style={{ height: '220px', borderRadius: 'var(--r-md)', marginBottom: '12px' }} />;
  }

  if (!hasTables) {
    return (
      <TablesSection title="Right now" colors={colors}>
        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>
          {data && Array.isArray(data.tables)
            ? 'Your sensor is not reporting any tables right now.'
            : "Your tables couldn't load just now."}
        </p>
      </TablesSection>
    );
  }

  const stale = data.stale === true;
  const updatedAtMs = timeMs(data.updated_at);
  // The last read failed and this is the reading before it (nextTablesState
  // in lib/venueTablesReading.js), stamped with when it arrived.
  const unrefreshed = data.unrefreshed === true && Number.isFinite(data.readAt);
  const clockAt = stale ? updatedAtMs : unrefreshed ? data.readAt : now;
  const frozen = stale || unrefreshed;
  const liveTables = tables.filter((t) => t.stale !== true);
  const alerts = tableAlerts(stale ? tables : liveTables, clockAt);
  const clock = clockIn(timeZone);
  const nextFree = nextFreeLine(data, stale ? tables : liveTables, clockAt, clock);
  // One line in place of the summary while the board is not live.
  const lines = unrefreshed ? refreshLines(data.readAt, now) : stale ? staleLines(tables, updatedAtMs, now) : null;

  return (
    <TablesSection title="Right now" colors={colors}>
      {lines ? (
        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 10px', lineHeight: 1.45 }}>
          <span style={{ fontWeight: '700', color: 'var(--accent-amber-text)' }}>{lines.lead}</span>
          {' '}{lines.detail}
        </p>
      ) : (
        <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)', margin: '0 0 10px' }}>{freeSummary(liveTables)}{liveTables.length < tables.length ? ` · ${tables.length - liveTables.length} without recent readings` : ''}</p>
      )}

      <div data-testid="tables-live" style={{ opacity: frozen ? STALE_OPACITY : 1 }}>
        {alerts.length > 0 && (
          <ul aria-label="Needs attention" style={{ listStyle: 'none', margin: '0 0 10px', padding: 0 }}>
            {alerts.map((a, i) => (
              <li
                key={`${a.number}-${a.state}-${i}`}
                data-state={a.state}
                style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', padding: '6px 0', borderTop: i === 0 ? 'none' : '1px solid var(--border-light)' }}
              >
                <span aria-hidden="true" style={alertMarker(a.state, colors)} />
                <span style={{ fontSize: 'var(--t-meta)', fontWeight: a.state === 'waiting' ? '700' : '600', color: 'var(--text-primary)', lineHeight: 1.45, minWidth: 0, overflowWrap: 'anywhere' }}>{a.text}</span>
              </li>
            ))}
          </ul>
        )}

        {nextFree && (
          <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 10px', lineHeight: 1.45 }}>{nextFree.text}</p>
        )}

        <ul aria-label="All tables" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(112px, 1fr))', gap: '8px' }}>
          {tables.map((t, i) => (
            <TableTile key={`${t.number}-${i}`} table={t} clockAt={clockAt} colors={colors} />
          ))}
        </ul>
      </div>
    </TablesSection>
  );
}
