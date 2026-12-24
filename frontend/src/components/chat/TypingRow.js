import React from 'react';
import './chat.css';

const COLOUR = 'var(--chat-name-fallback)';
const DOT = { width: '2.5px', height: '2.5px', borderRadius: '50%', background: COLOUR, display: 'block' };

function ThoughtDots() {
  return (
    <span
      aria-hidden="true"
      style={{ display: 'inline-flex', alignItems: 'center', gap: '2px', marginLeft: '5px' }}
    >
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '2px',
          padding: '0 4px',
          height: '10px',
          borderRadius: 'var(--r-pill)',
          border: `1px solid ${COLOUR}`,
        }}
      >
        <i className="chat-dot" style={DOT} />
        <i className="chat-dot" style={DOT} />
        <i className="chat-dot" style={DOT} />
      </span>
      <span style={{ display: 'inline-flex', flexDirection: 'column', gap: '1px', paddingTop: '6px' }}>
        <i style={DOT} />
        <i style={{ ...DOT, width: '1.5px', height: '1.5px' }} />
      </span>
    </span>
  );
}

/** Who is typing, directly above the input bar. */
export default function TypingRow({ name }) {
  const first = String(name || '').trim().split(/\s+/)[0];

  return (
    <>
      {/* The pill is decoration for a screen reader; this sentence is the content. */}
      <div className="chat-sr-only" aria-live="polite">{first && `${first} is typing`}</div>

      {first && (
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-end',
            padding: '8px var(--chat-content-x) 6px',
            background: 'var(--chat-ground)',
          }}
        >
          <span
            aria-hidden="true"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              height: '20px',
              padding: '0 8px',
              borderRadius: 'var(--r-pill)',
              border: `2px solid ${COLOUR}`,
              whiteSpace: 'nowrap',
            }}
          >
            <span style={{ fontSize: 'var(--t-meta)', lineHeight: '14px', fontWeight: 600, color: COLOUR }}>
              {first}
            </span>
            <ThoughtDots />
          </span>
        </div>
      )}
    </>
  );
}
