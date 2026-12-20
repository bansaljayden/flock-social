import React, { useLayoutEffect, useRef } from 'react';

export const NOTICE_HEIGHT_VAR = '--notice-h';

function publishHeight(el) {
  if (!el) return;
  const height = el.getBoundingClientRect().height;
  // A bar with no box yet publishes nothing, rather than "0px" or "NaNpx": the
  // page keeps the room it had.
  if (!(height > 0)) return;
  // Rounded UP. 44.6px of bar needs 45px of room; rounded down, a hairline of
  // the heading shows under the bar's bottom border.
  const value = Math.ceil(height) + 'px';
  const style = document.documentElement.style;
  // Compared with what is on <html> now, not with a number remembered from the last call.
  if (style.getPropertyValue(NOTICE_HEIGHT_VAR) !== value) style.setProperty(NOTICE_HEIGHT_VAR, value);
}

export default function NoticeBar({ children, onDismiss }) {
  const barRef = useRef(null);

  useLayoutEffect(() => { publishHeight(barRef.current); });

  useLayoutEffect(() => {
    const el = barRef.current;
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => { frame = 0; publishHeight(el); });
    };
    window.addEventListener('resize', schedule);
    // The observer hears a font arriving, which no window event reports.
    let observer = null;
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(schedule);
      observer.observe(el);
    }
    return () => {
      // A frame still waiting would publish the height of a bar that has gone,
      // and the app would keep an empty band at its top until the next reload.
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', schedule);
      if (observer) observer.disconnect();
      document.documentElement.style.removeProperty(NOTICE_HEIGHT_VAR);
    };
  }, []);

  return (
    <div
      ref={barRef}
      role="status"
      data-notice-bar=""
      style={{
        position: 'fixed', top: 0, left: 0, right: 0, zIndex: 9000,
        padding: 'calc(var(--device-top, 0px) + 10px) 14px 12px',
        backgroundColor: 'rgba(11,18,32,0.97)',
        borderBottom: '1px solid rgba(244,239,227,0.18)',
        fontFamily: "'Hanken Grotesk', -apple-system, BlinkMacSystemFont, sans-serif",
      }}
    >
      <div style={{ maxWidth: '440px', margin: '0 auto', display: 'flex', alignItems: 'flex-start', gap: '12px' }}>
        <span style={{ flex: 1, minWidth: 0, fontSize: 'var(--t-body)', lineHeight: 1.45, color: '#f1ede0' }}>{children}</span>
        <button
          type="button"
          className="hit44"
          onClick={onDismiss}
          style={{ flexShrink: 0, background: 'none', border: 'none', padding: '0 2px', color: 'rgba(241,237,224,0.6)', fontSize: 'var(--t-label)', fontWeight: 600, fontFamily: 'inherit', cursor: 'pointer' }}
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}
