/**
 * Out tonight?: the reader's own answer, then the friends who said down.
 *
 * Add friends is a steel text link at the end of the heading, so a returning
 * person with friends has it on the first screen and not only in the footer:
 * friends are what make the rest of the page work.
 */
import React from 'react';
import Icons from '../ui/Icons';
import { FaceRow } from './Face';
import { BAND_HEAD, BAND_GAP } from './nestBand';
import { useNow } from '../../lib/nestTime';
import { pulseHeading } from '../../lib/pulse';
import { PRESS_TRANSITION } from '../../lib/press';

// Each answer with the fill and ink it takes once chosen.
export const PULSE_OPTIONS = [
  { key: 'down', label: 'Down', bg: 'var(--accent-blush)', ink: 'var(--on-accent-blush)' },
  { key: 'maybe', label: 'Maybe', bg: 'var(--pulse-maybe-bg)', ink: 'var(--pulse-maybe-ink)' },
  { key: 'not', label: 'Not', bg: 'var(--pulse-not-bg)', ink: 'var(--pulse-not-ink)' },
];

const textLink = {
  display: 'inline-flex',
  alignItems: 'center',
  flexShrink: 0,
  minHeight: '36px',
  padding: 0,
  border: 'none',
  background: 'none',
  color: 'var(--accent-purple-text)',
  fontSize: 'var(--t-label)',
  fontWeight: '600',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};

const PLAN_PILL = {
  gap: '2px',
  backgroundColor: 'var(--accent-blush)',
  color: 'var(--on-accent-blush)',
  borderRadius: 'var(--r-pill)',
  padding: '0 9px 0 11px',
  minHeight: '32px',
  margin: '0 -9px 0 -11px',
};

export default function NestPulse({ active, saving, onSet, friends, onPlanWith, onAddFriends }) {
  const heading = useNow(60000, pulseHeading);
  return (
    <div data-nest-band="out-tonight" style={{ marginBottom: BAND_GAP }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', margin: '0 0 8px', minHeight: '20px' }}>
        <h2 style={{ ...BAND_HEAD, margin: 0 }}>{heading}</h2>
        {onAddFriends && (
          <button type="button" className="hit44" onClick={onAddFriends} style={{ ...textLink, gap: '6px', minHeight: '32px', margin: '-6px 0' }}>
            {Icons.userPlus('var(--accent-purple-text)', 14)} Add friends
          </button>
        )}
      </div>
      <div data-nest-pulse-track="" style={{ display: 'flex', gap: '2px', padding: '2px', minHeight: '48px', boxSizing: 'border-box', borderRadius: 'var(--r-md)', backgroundColor: 'var(--bg-card-solid)' }}>
        {PULSE_OPTIONS.map((opt, i) => {
          const on = active === opt.key;
          // A hairline between two segments neither of which is chosen.
          const rule = i > 0 && !on && active !== PULSE_OPTIONS[i - 1].key;
          return (
            <button
              type="button"
              key={opt.key}
              onClick={() => onSet(opt.key)}
              disabled={saving}
              aria-label={`Tonight: ${opt.label}`}
              aria-pressed={on}
              style={{
                position: 'relative',
                flex: 1,
                // 44pt minimum tappable height (Apple HIG): the most tapped
                // control in the app.
                minHeight: '44px',
                padding: 0,
                border: 'none',
                borderRadius: 'var(--r-sm)',
                backgroundColor: on ? opt.bg : 'transparent',
                color: on ? opt.ink : 'var(--text-primary)',
                fontSize: 'var(--t-body)',
                fontWeight: '600',
                cursor: saving ? 'wait' : 'pointer',
                opacity: saving ? 0.6 : 1,
                // Its own colour change, and the shared press's release
                // (an inline transition replaces index.css's whole list).
                transition: `background-color 160ms var(--ease-out), color 160ms var(--ease-out), ${PRESS_TRANSITION}`,
              }}
            >
              {rule && <span aria-hidden="true" data-nest-pulse-rule="" style={{ position: 'absolute', left: '-2px', top: '12px', bottom: '12px', width: '1px', backgroundColor: 'var(--nest-edge)' }} />}
              {opt.label}
            </button>
          );
        })}
      </div>
      {friends && (
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', marginTop: '10px' }}>
          <span style={{ display: 'flex', alignItems: 'center', minHeight: '36px', flexShrink: 0 }}>
            <FaceRow people={friends.people.slice(0, 3).map((p) => ({ key: p.id, name: p.name, image: p.profile_image_url }))} total={Math.min(3, friends.people.length)} size={28} max={3} ring="var(--bg-primary)" />
          </span>
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: '10px', minHeight: '36px' }}>
            <span style={{ flex: '1 1 150px', minWidth: 0, fontSize: 'var(--t-label)', fontWeight: '500', lineHeight: 1.4, color: 'var(--text-secondary)' }}>{friends.text}</span>
            <button type="button" className="hit44" onClick={onPlanWith} style={{ ...textLink, ...PLAN_PILL }}>
              {friends.planLabel} {Icons.chevronRight('var(--on-accent-blush)', 14)}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
