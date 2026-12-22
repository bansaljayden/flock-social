import React from 'react';
import { hapticSelection } from '../../services/haptics';
import { PRESS_TRANSITION } from '../../lib/press';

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
