import React from 'react';
import './chat.css';

/** TypingRow: presence and typing, in one strip directly above the input bar. */

const firstNameOf = (name) => String(name || '').trim().split(/\s+/)[0] || '';

/** "Maya is typing", "Maya and Ava are typing", "Maya, Ava and Cal are typing". */
export function typingSentence(names) {
  const list = (names || []).filter(Boolean);
  if (list.length === 0) return '';
  if (list.length === 1) return `${list[0]} is typing`;
  if (list.length === 2) return `${list[0]} and ${list[1]} are typing`;
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]} are typing`;
}

/** "Ava is in the chat", "Ava and Cal are in the chat". */
export function presenceSentence(names) {
  const list = (names || []).filter(Boolean);
  if (list.length === 0) return '';
  if (list.length === 1) return `${list[0]} is in the chat`;
  if (list.length === 2) return `${list[0]} and ${list[1]} are in the chat`;
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]} are in the chat`;
}

function ThoughtDots({ colour }) {
  /* Drawn in the member's own colour at 55% so it sits behind the name rather than beside
     it. */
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
          border: `1px solid ${colour}`,
        }}
      >
        <i className="chat-dot" style={{ width: '2.5px', height: '2.5px', borderRadius: '50%', background: colour, display: 'block' }} />
        <i className="chat-dot" style={{ width: '2.5px', height: '2.5px', borderRadius: '50%', background: colour, display: 'block' }} />
        <i className="chat-dot" style={{ width: '2.5px', height: '2.5px', borderRadius: '50%', background: colour, display: 'block' }} />
      </span>
      <span style={{ display: 'inline-flex', flexDirection: 'column', gap: '1px', paddingTop: '6px' }}>
        <i style={{ width: '2.5px', height: '2.5px', borderRadius: '50%', background: colour, display: 'block' }} />
        <i style={{ width: '1.5px', height: '1.5px', borderRadius: '50%', background: colour, display: 'block' }} />
      </span>
    </span>
  );
}

export default function TypingRow({ members, ground = 'var(--chat-ground)' }) {
  const shown = (members || []).filter((m) => m && (m.present || m.typing));

  const typingNames = shown.filter((m) => m.typing).map((m) => firstNameOf(m.name));
  const presentOnly = shown.filter((m) => m.present && !m.typing).map((m) => firstNameOf(m.name));
  const spoken = [typingSentence(typingNames), presenceSentence(presentOnly)]
    .filter(Boolean)
    .join('. ');

  return (
    <>
      {/* The pills are decoration for a screen reader; this sentence is the content. */}
      <div className="chat-sr-only" aria-live="polite">{spoken}</div>

      {shown.length > 0 && (
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-end',
            flexWrap: 'wrap',
            gap: '8px',
            padding: '8px var(--chat-content-x) 6px',
            background: ground,
          }}
        >
          {shown.map((m) => {
            const colour = m.colour || 'var(--chat-name-fallback)';
            const first = firstNameOf(m.name);
            return (
              <span
                key={m.id != null ? m.id : first}
                aria-hidden="true"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  height: '20px',
                  padding: m.present ? '0 8px 0 16px' : '0 8px',
                  marginLeft: m.present ? '10px' : 0,
                  borderRadius: 'var(--r-pill)',
                  border: `2px solid ${colour}`,
                  position: 'relative',
                  whiteSpace: 'nowrap',
                }}
              >
                {m.present && (
                  <span
                    style={{
                      position: 'absolute',
                      left: '-11px',
                      top: '-7px',
                      width: '22px',
                      height: '22px',
                      borderRadius: 'var(--r-pill)',
                      border: `2px solid ${ground}`,
                      background: colour,
                      color: 'var(--chat-ground)',
                      overflow: 'hidden',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: '9px',
                      fontWeight: 700,
                    }}
                  >
                    {m.avatarUrl
                      ? <img src={m.avatarUrl} alt="" style={{ width: '22px', height: '22px', objectFit: 'cover' }} />
                      : (first[0] || '').toUpperCase()}
                  </span>
                )}
                <span
                  style={{
                    fontSize: 'var(--t-meta)',
                    lineHeight: '14px',
                    fontWeight: 600,
                    color: colour,
                  }}
                >
                  {first}
                </span>
                {m.typing && <ThoughtDots colour={colour} />}
              </span>
            );
          })}
        </div>
      )}
    </>
  );
}
