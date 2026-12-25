import React, { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import Icons from '../ui/Icons';
import { hapticTap } from '../../services/haptics';
import './chatInput.css';

/* One line of 20px plus the pill's padding. */
const MIN_FIELD_H = 40;
/* Past five lines the field scrolls, so the composer can never eat the thread. */
const MAX_FIELD_H = 120;

const noop = () => {};
const subscribeNothing = () => noop;
const readNothing = () => '';

export default function ChatInputBar({
  variant = 'dm',
  threadName = '',

  /* `value` stays for callers with no store. */
  value: valueProp = '',
  draftStore = null,
  onChange = noop,
  onSend = noop,
  maxLength,

  onCamera = noop,
  onLibrary = noop,
  /* Only drawn when there is something behind it. */
  onPlus = null,

  replyTo = null,
  onCancelReply = noop,

  pendingImage = null,
  onRemoveImage = noop,

  sharingLocation = false,
  onStopSharingLocation = noop,

  disabled = false,
  disabledReason = '',

  registerBar,
  registerInput,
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

  /* Measured one frame late, on purpose. */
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
      const cap = Math.min(MAX_FIELD_H, parseFloat(window.getComputedStyle(el).maxHeight) || MAX_FIELD_H);
      const apply = (content) => {
        const next = Math.min(Math.max(content, MIN_FIELD_H), cap);
        heightRef.current = next;
        el.style.height = `${next}px`;
        el.style.overflowY = content > cap ? 'auto' : 'hidden';
      };
      if (sameWidth && before !== null && heightRef.current > 0 && text.length > before.length && text.startsWith(before)) {
        const content = el.scrollHeight;
        if (content > heightRef.current) apply(content);
        return;
      }
      // The pill keeps its height meanwhile: WebKit scrolls the chat to fit even for that instant.
      const pill = el.parentElement;
      const kept = pill.style.minHeight;
      pill.style.minHeight = `${pill.offsetHeight}px`;
      el.style.height = 'auto';
      const content = el.scrollHeight;
      pill.style.minHeight = kept;
      apply(content);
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
      // Not clientWidth: a sub-pixel change can cross a wrapping point.
      let lastWidth = null;
      observer = new ResizeObserver((entries) => {
        const entry = entries && entries[0];
        const width = entry && entry.contentRect ? entry.contentRect.width : el.clientWidth;
        if (width === lastWidth) return;
        // A composer mounted hidden gets its first report only when it is shown.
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

  const handleSend = useCallback(() => {
    if (!canSend) return;
    hapticTap();
    onSend();
  }, [canSend, onSend]);

  const handleKeyDown = useCallback((event) => {
    if (event.key !== 'Enter') return;
    if (event.shiftKey) return;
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
        borderTop: '1px solid var(--chat-composer-hairline)',
        backgroundColor: 'var(--bg-nav)',
        paddingBottom: 'var(--safe-bottom)',
      }}
    >
      {/* Why the composer is off, or what sending will do. */}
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
          <p style={{ flex: 1, minWidth: 0, margin: 0, fontSize: 'var(--t-meta)', fontWeight: '600', color: 'var(--text-primary)' }}>
            Ready to send
          </p>
          <button type="button" aria-label="Remove photo" className="hit44" onClick={onRemoveImage} style={{ ...roundButton, cursor: 'pointer', width: '28px', height: '28px' }}>
            {Icons.x(iconColor, 14)}
          </button>
        </div>
      ) : null}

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
            Sharing your location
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
            dir="auto"
            className="chat-composer-field"
            /* The accessible name is not the placeholder. */
            aria-label={threadName ? `Message ${threadName}` : 'Message'}
            rows={1}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            disabled={disabled}
            maxLength={maxLength}
            enterKeyHint="send"
            /* On, and spelled out so it stays on. */
            autoCorrect="on"
            autoCapitalize="sentences"
            spellCheck
            autoComplete="off"
            style={{
              height: `${MIN_FIELD_H}px`,
              maxHeight: 'var(--chat-composer-pill-max-h)',
              padding: '10px 0 10px 14px',
            }}
          />
          {/* Steps aside when there is something to send. */}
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

        {/* Plus until there is something to send, send after that; never a disabled send
            button. */}
        {/* Empty rather than a plus that answers a press with silence. */}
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
