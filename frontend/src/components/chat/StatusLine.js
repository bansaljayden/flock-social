import React, { useState } from 'react';
import './chat.css';

/**
 * StatusLine: the one small word under your own last message.
 *
 * What this replaces. Two things. The per-message "Sending" that both screens
 * print beside every own bubble's timestamp, and the failed-send pair of
 * buttons ChatDetail draws inline ("Didn't send. Tap to retry" plus "Remove").
 *
 * GROUPS. "Opened by 3" expands to the names on tap. The count and the names
 * are the same array, so the expanded form can never disagree with the
 * collapsed one. If a group hands us an empty `openedBy`, the word is plain
 * "Opened": a "0" is not a receipt.
 */

const WORDS = {
  sending: 'Sending',
  sent: 'Sent',
  delivered: 'Delivered',
  opened: 'Opened',
  unsending: 'Unsending…',
  waiting: 'Sent with your friend request',
};

/** "Ava", "Ava and Bo", "Ava, Bo and Cal". */
export function nameList(names) {
  const list = (names || []).filter(Boolean);
  if (list.length === 0) return '';
  if (list.length === 1) return list[0];
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

/**
 * The status word sits at x 22, lining up with the name label above the run rather than
 * with the body text at 18.
 */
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
  onExpand,
  expanded,
  onRetry,
  onRemove,
}) {
  const [openLocal, setOpenLocal] = useState(false);
  const isControlled = expanded !== undefined;
  const isOpen = isControlled ? expanded : openLocal;

  if (status === 'failed') {
    return (
      /* role="alert" on the wrapper, not on either button: a button that claims the alert
         role stops announcing as a button. */
      <div
        role="alert"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
          padding: '3px 0 0',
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
        aria-expanded={!!isOpen}
        onClick={() => {
          if (!isControlled) setOpenLocal((v) => !v);
          if (onExpand) onExpand(!isOpen);
        }}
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
    /* Polite, not assertive: a receipt changing under your own message is worth hearing,
       and worth hearing after whatever the reader is doing. */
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
