import React from 'react';
import { hapticSelection } from '../../services/haptics';
import { PRESS_TRANSITION } from '../../lib/press';
import { choiceOfClock, clockOfChoice } from '../../lib/planTime';

/** The settings-form primitives, and the two plan-time choice lists. */

export const FLOCK_DAY_CHOICES = ['Tonight', 'Tomorrow', 'This Weekend', 'Next Week'];
export const FLOCK_HOUR_CHOICES = ['7 PM', '8 PM', '9 PM', '10 PM', '11 PM'];

export const FormGroup = ({ label, children, style }) => (
  <section style={{ marginBottom: '18px', ...style }}>
    {label && (
      <p style={{ fontSize: 'var(--t-micro)', fontWeight: '700', color: 'var(--text-tertiary)', margin: '0 0 6px 4px', textTransform: 'uppercase', letterSpacing: '0.6px' }}>{label}</p>
    )}
    <div style={{ backgroundColor: 'var(--bg-card-solid)', border: '1px solid var(--border-default)', borderRadius: 'var(--r-md)', boxShadow: 'var(--card-shadow-sm)' }}>
      {children}
    </div>
  </section>
);

export const FormRow = ({ children, divided = false, style }) => (
  <div style={{ padding: '12px', borderTop: divided ? '1px solid var(--divider)' : 'none', ...style }}>{children}</div>
);

// Selected is a filled steel chip with white type: one channel of colour, one of weight,
// no shadow.
export const ChoiceChip = ({ selected, onClick, children, style, disabled, ...rest }) => (
  <button
    type="button"
    className="hit44"
    aria-pressed={selected}
    disabled={disabled}
    onClick={(e) => {
      // The selection tick when a chip becomes the choice (services/haptics.js).
      if (!selected) hapticSelection();
      if (onClick) onClick(e);
    }}
    style={{
      padding: '9px 14px',
      borderRadius: 'var(--r-sm)',
      border: selected ? '1.5px solid transparent' : '1.5px solid var(--border-default)',
      backgroundColor: selected ? '#2d5a87' : 'var(--bg-card-solid)',
      color: selected ? '#ffffff' : 'var(--text-primary)',
      fontWeight: '600',
      fontSize: 'var(--t-label)',
      cursor: disabled ? 'default' : 'pointer',
      opacity: disabled ? 0.4 : 1,
      transition: `background-color 0.15s ease, color 0.15s ease, ${PRESS_TRANSITION}`,
      ...style,
    }}
    {...rest}
  >
    {children}
  </button>
);

// A desktop browser may open no clock for a time box and take a typed time instead, so there
// the box shows while it has the keyboard.
const typesTheTime = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
const TYPED_TIME_BOX = { opacity: 1, boxSizing: 'border-box', border: 'none', padding: '0 8px', backgroundColor: 'var(--bg-card-solid)', color: 'var(--text-primary)', font: 'inherit', textAlign: 'center' };

// Any other time, from the phone's own clock picker. It answers with a choice ('5:30 PM').
export const AnotherTime = ({ value, onPick, style }) => {
  const [typing, setTyping] = React.useState(false);
  return (
    <label className="hit44" style={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '9px 10px', borderRadius: 'var(--r-sm)', border: '1.5px solid var(--border-default)', backgroundColor: 'var(--bg-card-solid)', color: 'var(--text-primary)', fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer', ...style }}>
      <span style={{ visibility: typing ? 'hidden' : 'visible' }}>Another time</span>
      <input
        type="time"
        aria-label="Pick another time"
        value={clockOfChoice(value)}
        // Desktop browsers open a time input's picker only from its own icon.
        onClick={(e) => { try { if (e.currentTarget.showPicker) e.currentTarget.showPicker(); } catch { /* the field still takes a typed time */ } }}
        onFocus={() => setTyping(typesTheTime())}
        onBlur={() => setTyping(false)}
        onChange={(e) => {
          const choice = choiceOfClock(e.target.value);
          if (choice) onPick(choice);
        }}
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: 0, cursor: 'pointer', margin: 0, ...(typing ? { ...TYPED_TIME_BOX, borderRadius: (style && style.borderRadius) || 'var(--r-sm)' } : null) }}
      />
    </label>
  );
};
