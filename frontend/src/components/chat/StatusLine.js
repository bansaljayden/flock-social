import React, { useState } from 'react';
import './chat.css';

/** The word under your own last message. The count and the names are the same array, so they
 *  cannot disagree. */

const WORDS = {
  sending: 'Sending',
  sent: 'Sent',
  delivered: 'Delivered',
  opened: 'Opened',
  unsending: 'Unsending…',
  waiting: 'Sent with your friend request',
};

export function nameList(names) {
  const list = (names || []).filter(Boolean);
  if (list.length === 0) return '';
  if (list.length === 1) return list[0];
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

/** At x 22, lining up with the name label rather than the body text at 18. */
const STATUS_INDENT = 'var(--chat-name-x)';

const SMALL = {
  fontSize: 'var(--chat-notice-size)',
  lineHeight: '14px',
  fontWeight: 600,
  letterSpacing: '0.8px',
  textTransform: 'uppercase',
  color: 'var(--chat-notice)',
};

export default function StatusLine({
  status,
  openedBy,
  onRetry,
  onRemove,
}) {
  const [isOpen, setIsOpen] = useState(false);

  if (status === 'failed') {
    return (
      /* On the wrapper: a button with the alert role stops announcing as a button. */
      <div
        role="alert"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
          /* No `padding` shorthand: React would write it over the "Sending" line's paddingLeft. */
          paddingTop: '3px',
          paddingLeft: STATUS_INDENT,
        }}
      >
        <span style={{ ...SMALL, color: 'var(--accent-red-text)' }}>
          Didn&apos;t send
        </span>
        {onRetry && (
          <button
            type="button"
            className="hit44"
            onClick={onRetry}
            style={{
              ...SMALL,
              color: 'var(--accent-red-text)',
              background: 'none',
              border: 'none',
              padding: 0,
              cursor: 'pointer',
            }}
          >
            Retry
          </button>
        )}
        {onRemove && (
          <button
            type="button"
            className="hit44"
            aria-label="Remove this message that did not send"
            onClick={onRemove}
            style={{
              ...SMALL,
              background: 'none',
              border: 'none',
              padding: 0,
              cursor: 'pointer',
            }}
          >
            Remove
          </button>
        )}
      </div>
    );
  }

  const word = WORDS[status];
  const readers = (openedBy || []).filter(Boolean);
  const isGroupOpen = status === 'opened' && readers.length > 0;

  let inner = null;
  if (word && !isGroupOpen) {
    inner = <span style={SMALL}>{word}</span>;
  } else if (word) {
    inner = (
      <button
        type="button"
        className="hit44"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((v) => !v)}
        style={{
          ...SMALL,
          background: 'none',
          border: 'none',
          padding: 0,
          cursor: 'pointer',
          textAlign: 'left',
        }}
      >
        {isOpen ? `Opened by ${nameList(readers)}` : `Opened by ${readers.length}`}
      </button>
    );
  }

  return (
    /* Polite: worth hearing after whatever the reader is doing. */
    <div
      aria-live="polite"
      style={{
        paddingTop: word ? '3px' : 0,
        paddingLeft: STATUS_INDENT,
      }}
    >
      {inner}
    </div>
  );
}
