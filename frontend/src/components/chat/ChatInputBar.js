/** ChatInputBar - the composer, rebuilt to Snapchat's shape. */

import React, { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import Icons from '../ui/Icons';
import { hapticTap } from '../../services/haptics';
import './chatInput.css';

/* One line of 20px plus the pill's 10px of padding top and bottom. */
const MIN_FIELD_H = 40;
/* Five lines of 20px plus the same 20px of padding. Past this the field
   scrolls rather than growing, so the composer can never eat the thread. */
const MAX_FIELD_H = 120;

const noop = () => {};
const subscribeNothing = () => noop;
const readNothing = () => '';

export default function ChatInputBar({
  // dm or flock, and the name in the placeholder
  variant = 'dm',
  threadName = '',

  /* the viewer's own colour, from the palette the app hands every member.
     Used for the caret only, which is where the capture shows it. */
  ownColor,

  /* `value` stays for callers with no store. */
  value: valueProp = '',
  draftStore = null,
  onChange = noop,
  onSend = noop,
  onTyping,
  maxLength,
  autoFocus = false,

  /* the controls */
  onCamera = noop,
  onLibrary = noop,
  /* The plus is only drawn when there is something behind it: see the slot below. */
  onPlus = null,

  /* reply quote bar */
  replyTo = null,
  onCancelReply = noop,

  /* image preview bar */
  pendingImage = null,
  pendingImageLabel = 'Ready to send',
  imageError = '',
  onRetryImage = null,
  onRemoveImage = noop,

  /* location chip, drawn only while actually sharing */
  sharingLocation = false,
  locationLabel = '',
  onStopSharingLocation = noop,

  /* Two independent facts, per decision 9. */
  disabled = false,
  disabledReason = '',

  /* wiring from useKeyboardComposer */
  registerBar,
  registerInput,

  onFocus = noop,
  onBlur = noop,
}) {
  const fieldRef = useRef(null);
  const frameRef = useRef(0);

  const stored = useSyncExternalStore(
    draftStore ? draftStore.subscribe : subscribeNothing,
    draftStore ? draftStore.get : readNothing,
  );
  const value = draftStore ? stored : valueProp;

  const hasText = typeof value === 'string' && value.trim().length > 0;
  const canSend = !disabled && (hasText || !!pendingImage);

  const attachField = useCallback((el) => {
    fieldRef.current = el;
    if (typeof registerInput === 'function') registerInput(el);
  }, [registerInput]);

  /* Height is measured one frame late, on purpose. */
  const measuredRef = useRef(null);
  const heightRef = useRef(0);
  const widthRef = useRef(-1);
  const measure = useCallback(() => {
    if (frameRef.current) cancelAnimationFrame(frameRef.current);
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = 0;
      const el = fieldRef.current;
      if (!el) return;
      const text = el.value;
      const before = measuredRef.current;
      measuredRef.current = text;
      const width = el.clientWidth;
      const sameWidth = width === widthRef.current;
      widthRef.current = width;
      const apply = (content) => {
        const next = Math.min(Math.max(content, MIN_FIELD_H), MAX_FIELD_H);
        heightRef.current = next;
        el.style.height = `${next}px`;
        el.style.overflowY = content > MAX_FIELD_H ? 'auto' : 'hidden';
      };
      if (sameWidth && before !== null && heightRef.current > 0 && text.length > before.length && text.startsWith(before)) {
        const content = el.scrollHeight;
        if (content > heightRef.current) apply(content);
        return;
      }
      el.style.height = 'auto';
      apply(el.scrollHeight);
    });
  }, []);

  useLayoutEffect(() => {
    measure();
    return () => {
      if (frameRef.current) cancelAnimationFrame(frameRef.current);
    };
  }, [value, measure]);

  /* Forgetting the last text sends the next measure down the collapse-and-read path. */
  useEffect(() => {
    const el = fieldRef.current;
    if (!el) return undefined;
    let alive = true;
    const remeasure = () => {
      if (!alive) return;
      measuredRef.current = null;
      measure();
    };
    if (typeof document !== 'undefined' && document.fonts && document.fonts.ready) {
      document.fonts.ready.then(remeasure, () => {});
    }
    let observer = null;
    if (typeof ResizeObserver === 'function') {
      // The entry's fractional width, not clientWidth: a sub-pixel change can
      // cross a wrapping point while the rounded width stays the same.
      let lastWidth = null;
      observer = new ResizeObserver((entries) => {
        const entry = entries && entries[0];
        const width = entry && entry.contentRect ? entry.contentRect.width : el.clientWidth;
        if (width === lastWidth) return;
        // The first report is measured too: a composer mounted hidden gets
        // its first report only when it is shown, at its real width.
        lastWidth = width;
        lastWidth = width;
        remeasure();
      });
      observer.observe(el);
    }
    return () => {
      alive = false;
      if (observer) observer.disconnect();
    };
  }, [measure]);

  const handleChange = useCallback((event) => {
    onChange(event.target.value);
    if (typeof onTyping === 'function') onTyping(event.target.value);
  }, [onChange, onTyping]);

  /* Settled decision 7: a light tap on send, and no sound in an open thread. */
  const handleSend = useCallback(() => {
    if (!canSend) return;
    hapticTap();
    onSend();
  }, [canSend, onSend]);

  const handleKeyDown = useCallback((event) => {
    if (event.key !== 'Enter') return;
    if (event.shiftKey) return;                                    // decision 4
    if (event.nativeEvent && event.nativeEvent.isComposing) return;
    event.preventDefault();
    handleSend();
  }, [handleSend]);

  const placeholder = variant === 'flock' && threadName
    ? `Message ${threadName}`
    : 'Send a chat';

  const iconColor = 'var(--chat-composer-icon)';

  const roundButton = {
    border: 'none',
    /* backgroundColor and never the `background` shorthand. */
    backgroundColor: 'transparent',
    padding: 0,
    cursor: disabled ? 'default' : 'pointer',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  };

  return (
    <div
      className="chat-composer"
      ref={registerBar}
      style={{
        flexShrink: 0,
        borderTop: '1px solid var(--chat-composer-hairline)',   // decision 6
        backgroundColor: 'var(--bg-nav)',
        paddingBottom: 'var(--safe-bottom)',
      }}
    >
      {/* The sentence above the field: why the composer is off, or what sending will do
          when it is not. */}
      <div aria-live="polite">
        {disabledReason ? (
          <p
            style={{
              margin: 0,
              padding: '10px 16px',
              fontSize: 'var(--t-meta)',
              lineHeight: '17px',
              color: 'var(--chat-composer-notice)',
            }}
          >
            {disabledReason}
          </p>
        ) : null}
      </div>

      {replyTo ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 13px 0 18px' }}>
          <div style={{ flex: 1, minWidth: 0, borderLeft: '1.7px solid var(--chat-send-fill)', paddingLeft: '8px' }}>
            <span style={{ fontSize: 'var(--t-micro)', fontWeight: '700', letterSpacing: '1px', textTransform: 'uppercase', color: 'var(--text-secondary)' }}>
              Replying to {replyTo.sender}
            </span>
            <p style={{ margin: '2px 0 0', fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {replyTo.preview || replyTo.text || ''}
            </p>
          </div>
          <button type="button" aria-label="Cancel reply" className="hit44" onClick={onCancelReply} style={{ ...roundButton, cursor: 'pointer', width: '28px', height: '28px' }}>
            {Icons.x(iconColor, 14)}
          </button>
        </div>
      ) : null}

      {pendingImage ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '8px 13px 0 18px' }}>
          <img
            src={pendingImage}
            alt=""
            style={{ width: '44px', height: '44px', objectFit: 'cover', borderRadius: 'var(--r-sm)', flexShrink: 0 }}
          />
          <div style={{ flex: 1, minWidth: 0 }}>
            <p style={{ margin: 0, fontSize: 'var(--t-meta)', fontWeight: '600', color: 'var(--text-primary)' }}>
              {imageError ? 'That photo did not send' : pendingImageLabel}
            </p>
            {imageError ? (
              <p style={{ margin: '2px 0 0', fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {imageError}
              </p>
            ) : null}
          </div>
          {imageError && typeof onRetryImage === 'function' ? (
            <button
              type="button"
              className="hit44"
              onClick={onRetryImage}
              style={{ border: '1px solid var(--border-default)', background: 'none', borderRadius: 'var(--r-md)', padding: '5px 11px', fontSize: 'var(--t-meta)', fontWeight: '600', color: 'var(--text-primary)', cursor: 'pointer', flexShrink: 0 }}
            >
              Try again
            </button>
          ) : null}
          <button type="button" aria-label="Remove photo" className="hit44" onClick={onRemoveImage} style={{ ...roundButton, cursor: 'pointer', width: '28px', height: '28px' }}>
            {Icons.x(iconColor, 14)}
          </button>
        </div>
      ) : null}

      {/* Decision 7: drawn only while sharing is actually running. */}
      {sharingLocation ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 13px 0 18px' }}>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              height: '26px',
              padding: '0 10px',
              borderRadius: 'var(--r-pill)',
              border: '1.5px solid var(--accent-green-text)',
              color: 'var(--accent-green-text)',
              fontSize: 'var(--t-micro)',
              fontWeight: '700',
              letterSpacing: '0.8px',
              textTransform: 'uppercase',
            }}
          >
            {Icons.mapPin('currentColor', 12)}
            {locationLabel || 'Sharing your location'}
          </span>
          <button
            type="button"
            className="hit44"
            onClick={onStopSharingLocation}
            style={{ border: 'none', background: 'none', padding: '4px 2px', fontSize: 'var(--t-meta)', fontWeight: '600', color: 'var(--text-secondary)', cursor: 'pointer' }}
          >
            Stop
          </button>
        </div>
      ) : null}

      <div
        className="chat-composer-bar"
        style={{
          minHeight: 'var(--chat-composer-bar-h)',
          display: 'flex',
          alignItems: 'flex-end',
          gap: '7px',
          padding: '6px 13px 6px 7px',
        }}
      >
        <button
          type="button"
          aria-label="Take a photo"
          className="hit44"
          onClick={onCamera}
          disabled={disabled}
          style={{
            ...roundButton,
            width: 'var(--chat-composer-camera)',
            height: 'var(--chat-composer-camera)',
            borderRadius: '50%',
            backgroundColor: 'var(--chat-camera-fill)',
            marginBottom: '1px',
            opacity: disabled ? 0.5 : 1,
          }}
        >
          {Icons.camera(iconColor, 18)}
        </button>

        {/* The same note is written on both of the composers this replaces. */}
        <div
          style={{
            position: 'relative',
            flex: '1 1 0%',
            minWidth: 0,
            display: 'flex',
            alignItems: 'flex-end',
            minHeight: 'var(--chat-composer-pill-h)',
            borderRadius: 'var(--chat-composer-pill-radius)',
            backgroundColor: 'var(--chat-input-fill)',
            paddingRight: hasText ? '14px' : '38px',
          }}
        >
          <textarea
            ref={attachField}
            className="chat-composer-field"
            /* The accessible name is not the placeholder. */
            aria-label={threadName ? `Message ${threadName}` : 'Message'}
            rows={1}
            value={value}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            onFocus={onFocus}
            onBlur={onBlur}
            placeholder={placeholder}
            disabled={disabled}
            maxLength={maxLength}
            enterKeyHint="send"
            autoFocus={autoFocus}
            /* Decision 2. On, and spelled out so it stays on. */
            autoCorrect="on"
            autoCapitalize="sentences"
            spellCheck
            autoComplete="off"
            style={{
              height: `${MIN_FIELD_H}px`,
              maxHeight: 'var(--chat-composer-pill-max-h)',
              padding: '10px 0 10px 14px',
              /* Decision 8. The colour, not the property. */
              ...(ownColor ? { '--chat-caret': ownColor } : null),
            }}
          />
          {/* The library icon lives inside the pill's right edge and steps aside when
              there is something to send, which is the swap the capture shows. */}
          {!hasText ? (
            <button
              type="button"
              aria-label="Choose a photo from your library"
              className="hit44 chat-composer-collapse"
              onClick={onLibrary}
              disabled={disabled}
              style={{
                ...roundButton,
                position: 'absolute',
                right: '5px',
                bottom: '5px',
                width: '30px',
                height: '30px',
                opacity: disabled ? 0.5 : 1,
              }}
            >
              {Icons.image(iconColor, 20)}
            </button>
          ) : null}
        </div>

        {/* Decision 1. One slot: plus until there is something to send, send
            after that. There is never a disabled send button here. */}
        {/* Nothing to send and no sheet to open leaves the slot empty rather
            than drawing a plus that answers a press with silence. */}
        {canSend ? (
          <button
            type="button"
            aria-label="Send message"
            className="hit44"
            onClick={handleSend}
            style={{
              ...roundButton,
              cursor: 'pointer',
              width: '36px',
              height: '36px',
              borderRadius: '50%',
              backgroundColor: 'var(--chat-send-fill)',
              marginBottom: '2px',
            }}
          >
            {Icons.send('var(--chat-send-glyph)', 18)}
          </button>
        ) : onPlus ? (
          <button
            type="button"
            aria-label="More to send"
            className="hit44"
            onClick={onPlus}
            disabled={disabled}
            style={{
              ...roundButton,
              width: '36px',
              height: '36px',
              marginBottom: '2px',
              opacity: disabled ? 0.5 : 1,
            }}
          >
            {Icons.plus(iconColor, 24)}
          </button>
        ) : null}
      </div>
    </div>
  );
}
