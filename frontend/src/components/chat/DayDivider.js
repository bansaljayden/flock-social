import React from 'react';
import './chat.css';

/** DayDivider: the line between one night and the next. */
export default function DayDivider({ label }) {
  if (!label) return null;
  return (
    <div
      role="separator"
      aria-label={`Messages from ${label}`}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '10px 0 8px',
      }}
    >
      <span
        style={{
          fontSize: 'var(--chat-divider-size)',
          lineHeight: '16px',
          fontWeight: 600,
          color: 'var(--chat-meta)',
        }}
      >
        {label}
      </span>
    </div>
  );
}
