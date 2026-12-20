// The centred grey line a plan event is recorded on.
import React from 'react';
import './cards.css';
import Icons from '../../ui/Icons';

/*
 * The ONLY place a dollar figure becomes a string in this folder.
 *
 * WHY THE TRAILING .00 IS TRIMMED. "$84.50" keeps its cents and "$40" does
 * not grow a pair it never had. Every figure in the rebuild plan is written
 * that way ("Bill $84.50", "Estimated share $40", "Settle up $16.90",
 * "Commit $40") and a card that prints "$40.00" beside a plan that says "$40"
 * is a card somebody will retype by hand later.
 */
export const formatMoney = (value) => {
  const n = typeof value === 'number' ? value : Number.NaN;
  if (!Number.isFinite(n)) return null;
  const body = Math.abs(n).toFixed(2);
  const trimmed = body.endsWith('.00') ? body.slice(0, -3) : body;
  return `${n < 0 ? '-' : ''}$${trimmed}`;
};

/* Radius 16, padding 14, one hairline, no bubble tail and no sender name. */
const TONES = {
  default: { bg: 'var(--chat-card-bg)', border: 'var(--chat-card-border)' },
  settled: { bg: 'var(--chat-card-settled-bg)', border: 'var(--chat-card-settled-border)' },
  alert: { bg: 'var(--chat-card-alert-bg)', border: 'var(--chat-card-alert-border)' },
};

export function CardShell({
  tone = 'default',
  onOpen,
  ariaLabel,
  className = '',
  style,
  children,
  ...rest
}) {
  const tappable = typeof onOpen === 'function';
  const paint = TONES[tone] || TONES.default;

  // Only a key pressed ON the shell opens the card. Every card in this folder
  // puts real buttons inside the shell (Settle up, Commit, Undo, Try again,
  // Vote, Pin, Stop, Lock it in) and their keydown bubbles to here. Without
  // this guard the preventDefault below cancels the focused button's own
  // activation and opens the card instead, so the primary action of every
  // card was unreachable by keyboard whenever onOpen was supplied. Their
  // stop() helpers only cover click, which is why the mouse path was fine.
  const onKeyDown = tappable
    ? (e) => {
      if (e.target !== e.currentTarget) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onOpen(e);
      }
    }
    : undefined;

  return (
    <div
      className={`chat-card${tappable ? ' chat-card-tappable' : ''}${className ? ` ${className}` : ''}`}
      data-card-tone={tone}
      role={tappable ? 'button' : undefined}
      tabIndex={tappable ? 0 : undefined}
      aria-label={tappable ? ariaLabel : undefined}
      onClick={tappable ? onOpen : undefined}
      onKeyDown={onKeyDown}
      style={{
        margin: '6px 16px 6px 0',
        padding: '14px',
        borderRadius: 'var(--r-lg)',
        backgroundColor: paint.bg,
        border: `1px solid ${paint.border}`,
        boxSizing: 'border-box',
        ...style,
      }}
      {...rest}
    >
      {children}
    </div>
  );
}

/*
 * One person in an avatar row, at whatever size the card asks for.
 *
 * ACCESSIBILITY. The badge is the whole point of the row, so it is in the
 * accessible name rather than left to colour: "Maya, settled", "Sam,
 * pre-committed", "Ava". A row of avatars where the only difference between
 * two people is a green tick and an amber dot is unreadable to roughly one
 * reader in twelve, and house rules section N settled that argument for toasts
 * on exactly the same grounds.
 */
const BADGE_LABEL = {
  settled: 'settled',
  committed: 'pre-committed',
  near: 'nearby',
  onTheWay: 'on the way',
};

export function MemberAvatar({
  name,
  src,
  color,
  size = 28,
  badge = null,
  style,
}) {
  const label = badge && BADGE_LABEL[badge]
    ? `${name || 'Member'}, ${BADGE_LABEL[badge]}`
    : (name || 'Member');
  const initial = (name || '').trim().charAt(0).toUpperCase();
  const badgeSize = Math.max(10, Math.round(size * 0.4));

  return (
    <div
      role="img"
      aria-label={label}
      style={{
        position: 'relative',
        width: `${size}px`,
        height: `${size}px`,
        flexShrink: 0,
        ...style,
      }}
    >
      <div
        style={{
          width: '100%',
          height: '100%',
          borderRadius: '50%',
          overflow: 'hidden',
          backgroundColor: 'var(--bg-tertiary)',
          border: color ? `1.5px solid ${color}` : '1.5px solid var(--chat-card-border)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          boxSizing: 'border-box',
        }}
      >
        {src ? (
          <img
            src={src}
            alt=""
            loading="lazy"
            decoding="async"
            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
          />
        ) : (
          <span
            aria-hidden="true"
            style={{
              fontSize: `${Math.max(9, Math.round(size * 0.42))}px`,
              fontWeight: 600,
              color: color || 'var(--text-secondary)',
              lineHeight: 1,
            }}
          >
            {initial}
          </span>
        )}
      </div>

      {badge === 'settled' && (
        <span
          aria-hidden="true"
          style={{
            position: 'absolute',
            right: '-1px',
            bottom: '-1px',
            width: `${badgeSize}px`,
            height: `${badgeSize}px`,
            borderRadius: '50%',
            backgroundColor: 'var(--accent-green-text)',
            border: '1.5px solid var(--chat-card-bg)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            boxSizing: 'border-box',
          }}
        >
          {Icons.check('var(--chat-on-fill)', badgeSize - 5)}
        </span>
      )}

      {/* A dot, not a second tick. */}
      {(badge === 'committed' || badge === 'onTheWay' || badge === 'near') && (
        <span
          aria-hidden="true"
          style={{
            position: 'absolute',
            right: '-1px',
            bottom: '-1px',
            width: `${Math.max(8, badgeSize - 3)}px`,
            height: `${Math.max(8, badgeSize - 3)}px`,
            borderRadius: '50%',
            backgroundColor: badge === 'near' ? 'var(--accent-green-text)' : 'var(--accent-amber-text)',
            border: '1.5px solid var(--chat-card-bg)',
            boxSizing: 'border-box',
          }}
        />
      )}
    </div>
  );
}


// A piece renders when it has something real to say.
const pieceText = (part) => {
  if (!part || typeof part !== 'object') return null;
  if (Object.prototype.hasOwnProperty.call(part, 'money')) return formatMoney(part.money);
  if (typeof part.text === 'string' && part.text.length > 0) return part.text;
  return null;
};

export default function SystemRow({ kind = 'event', parts, onTap, ariaLabel }) {
  const list = Array.isArray(parts) ? parts : [];
  const drawn = list
    .map((part, i) => ({ key: i, text: pieceText(part), accent: !!part?.accent }))
    .filter((p) => p.text !== null);

  // Nothing to say, so nothing is drawn.
  if (drawn.length === 0) return null;

  // jsdom drops a var() colour off an inline style, so the only way a test can prove the
  // changed value is the accented one is a marker in the DOM.
  const body = drawn.map((p) => (
    <span
      key={p.key}
      data-accent={p.accent ? 'true' : undefined}
      style={p.accent
        ? { color: 'var(--chat-accent)', fontWeight: 600 }
        : undefined}
    >
      {p.text}
    </span>
  ));

  const shared = {
    className: 'chat-system-row',
    'data-system-kind': kind,
    style: {
      display: 'block',
      width: '100%',
      textAlign: 'center',
      padding: '6px 16px',
      margin: 0,
      fontSize: 'var(--chat-notice-size)',
      lineHeight: 'var(--chat-notice-line)',
      fontWeight: 600,
      letterSpacing: '0.7px',
      textTransform: 'uppercase',
      color: 'var(--chat-notice)',
      background: 'none',
      border: 'none',
      boxSizing: 'border-box',
    },
  };

  if (typeof onTap === 'function') {
    // A REAL 44px box, not the .hit44 overlay.
    return (
      <button
        type="button"
        {...shared}
        className={`${shared.className} hit44`}
        aria-label={ariaLabel}
        onClick={onTap}
        style={{
          ...shared.style,
          cursor: 'pointer',
          fontFamily: 'inherit',
          padding: '12px 16px',
          minHeight: '44px',
        }}
      >
        {body}
      </button>
    );
  }

  return <div {...shared}>{body}</div>;
}
