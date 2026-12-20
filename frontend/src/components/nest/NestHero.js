/**
 * The one filled card on the Nest, so it is the first thing found and the thing
 * remembered.
 */
import React, { useEffect, useState } from 'react';
import Icons from '../ui/Icons';
import { FaceRow } from './Face';
import NestChip from './NestChip';
import { takeLockMoment } from '../../lib/nestHero';
import { lsGet, lsSet } from '../../lib/storage';
import { HERO_GAP } from './nestBand';

const LOCK_STORE = { get: lsGet, set: lsSet };

// The heading keeps the type it had as a span; the button inside it inherits
// all of it (index.css .nest-stretch resets the button's own).
const headingReset = { margin: 0, padding: 0 };

// The Locked in pill. Its 3px above and below is given back by the same
// negative margin, so the row keeps its height and the time beside it and the
// name under it sit where they sit without the pill.
const LOCKED_PILL = {
  backgroundColor: 'var(--accent-blush)',
  color: 'var(--on-accent-blush)',
  borderRadius: 'var(--r-pill)',
  padding: '3px 10px 3px 8px',
  margin: '-3px 0',
};

export default function NestHero({
  flock,
  when,
  status,
  place,
  faces,
  total,
  names,
  action,
  onOpen,
  onAction,
  sameNight = [],
  onLockMoment,
}) {
  // Under Reduce Motion only the fade.
  const lockId = flock && status && status.key === 'locked' ? flock.id : null;
  const lockedAt = flock ? flock.confirmedAt || null : null;
  const [settle, setSettle] = useState(false);
  useEffect(() => {
    if (lockId == null || !takeLockMoment(lockId, LOCK_STORE, { lockedAt })) return;
    setSettle(true);
    if (onLockMoment) onLockMoment();
  }, [lockId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!flock) return null;
  const locked = Boolean(status && status.key === 'locked');
  const base = `nest-hero-${flock.id}`;
  const ids = {
    title: base,
    when: `${base}-when`,
    status: `${base}-status`,
    place: `${base}-place`,
    names: `${base}-names`,
  };
  // What the open button says after its name, in the order the card shows it.
  const described = [ids.when, status && ids.status, ids.place, ids.names].filter(Boolean).join(' ');
  return (
    <div data-nest-band="hero" style={{ marginBottom: HERO_GAP }}>
      <section
        data-nest-plan={flock.id}
        aria-labelledby={ids.title}
        style={{
          position: 'relative',
          isolation: 'isolate',
          backgroundColor: 'var(--nest-hero-bg)',
          color: 'var(--nest-hero-ink)',
          borderRadius: 'var(--r-lg)',
          padding: '18px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '12px' }}>
          <span id={ids.when} style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: 'var(--nest-hero-ink)', minWidth: 0 }}>{when}</span>
          {status && (
            <span
              id={ids.status}
              data-nest-hero-status={status.key}
              className={settle ? 'nest-lock-fade' : undefined}
              style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flexShrink: 0, fontSize: 'var(--t-label)', fontWeight: '500', color: 'var(--nest-hero-meta)', whiteSpace: 'nowrap', ...(locked ? LOCKED_PILL : null) }}
            >
              {locked && Icons.check('var(--on-accent-blush)', 13)}
              {status.label}
            </span>
          )}
        </div>
        <h2
          id={ids.title}
          style={{
            ...headingReset,
            marginTop: '6px',
            fontFamily: 'var(--font-display)',
            fontSize: 'var(--t-display)',
            fontWeight: '600',
            lineHeight: 1.15,
            letterSpacing: '-0.01em',
            color: 'var(--nest-hero-ink)',
            overflowWrap: 'anywhere',
          }}
        >
          <button type="button" className="nest-stretch nest-stretch--hero" onClick={onOpen} aria-describedby={described}>
            {/* The settle moves this span, never an ancestor of the button: a transform
                on one would shrink the stretched tap area to it. */}
            <span className={settle ? 'nest-lock-settle' : undefined} style={{ display: 'inline-block' }}>{flock.name}</span>
          </button>
        </h2>
        <p id={ids.place} style={{ margin: '3px 0 0', fontSize: 'var(--t-body)', fontWeight: '400', color: 'var(--nest-hero-meta)' }}>{place}</p>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginTop: '14px', minWidth: 0 }}>
          <FaceRow people={faces} total={total} size={28} ring="var(--nest-hero-bg)" faceRing="var(--accent-blush)" bg="var(--nest-hero-face)" ink="var(--nest-hero-ink)" />
          <span id={ids.names} style={{ fontSize: 'var(--t-label)', fontWeight: '500', color: 'var(--nest-hero-meta)', minWidth: 0 }}>{names}</span>
        </div>
        {action && (
          <button
            type="button"
            className="nest-raise nest-on-navy"
            onClick={onAction}
            style={{
              marginTop: '16px',
              width: '100%',
              minHeight: '44px',
              padding: '0 14px 0 16px',
              border: 'none',
              borderRadius: 'var(--r-md)',
              backgroundColor: 'var(--nest-hero-action-bg)',
              color: 'var(--nest-hero-action-fg)',
              fontSize: 'var(--t-body)',
              fontWeight: '600',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '10px',
              textAlign: 'left',
              cursor: 'pointer',
            }}
          >
            <span style={{ minWidth: 0 }}>{action.label}</span>
            {Icons.chevronRight('var(--nest-hero-action-fg)', 16)}
          </button>
        )}
      </section>
      {sameNight.length > 0 && (
        <ul style={{ listStyle: 'none', margin: '8px 0 0', padding: 0, backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', overflow: 'hidden' }}>
          {sameNight.map((row, i) => {
            const rowId = `nest-same-${row.id}`;
            return (
              <li
                key={row.id}
                data-nest-plan={row.id}
                style={{
                  position: 'relative',
                  isolation: 'isolate',
                  minHeight: '60px',
                  boxSizing: 'border-box',
                  padding: '11px 14px 11px 16px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '12px',
                }}
              >
                {i > 0 && <span aria-hidden="true" style={{ position: 'absolute', top: 0, left: '16px', right: 0, height: '1px', backgroundColor: 'var(--divider)' }} />}
                <span style={{ flex: 1, minWidth: 0 }}>
                  <h3 style={{ ...headingReset, fontSize: 'var(--t-body)', fontWeight: '600', color: 'var(--text-primary)', overflowWrap: 'anywhere' }}>
                    <button type="button" className="nest-stretch nest-stretch--row" onClick={row.onClick} aria-describedby={`${rowId}-line${row.chip ? ` ${rowId}-chip` : ''}`}>{row.name}</button>
                  </h3>
                  <span id={`${rowId}-line`} style={{ display: 'block', marginTop: '2px', fontSize: 'var(--t-label)', fontWeight: '500', color: 'var(--text-secondary)' }}>{row.line}</span>
                </span>
                <NestChip chip={row.chip} id={`${rowId}-chip`} />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
