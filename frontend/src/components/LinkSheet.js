import React from 'react';

export const LINK_SHEET_TITLE = { fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: 'var(--text-primary)', lineHeight: 1.25, overflowWrap: 'anywhere' };

// The bottom sheet a friend or plan link opens: what it says, its one button and Not now.
export default function LinkSheet({ DialogBehavior, label, testId, isDark, onClose, primary, busy = false, children }) {
  const cursor = busy ? 'default' : 'pointer';
  return (
    <div
      onClick={onClose}
      style={{ position: 'fixed', inset: 0, zIndex: 250, backgroundColor: 'var(--modal-backdrop)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center', paddingBottom: 'var(--cb-height, 0px)', boxSizing: 'border-box' }}
    >
      <DialogBehavior onClose={onClose} label={label} />
      <div
        data-testid={testId}
        onClick={(e) => e.stopPropagation()}
        style={{ width: '100%', maxWidth: '440px', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl) var(--r-xl) 0 0', padding: '22px 20px calc(22px + var(--safe-bottom))', boxSizing: 'border-box' }}
      >
        {children}
        {primary && (
          <button
            type="button"
            className="hit44"
            onClick={primary.run}
            disabled={busy}
            aria-busy={busy || undefined}
            style={{ width: '100%', height: '48px', borderRadius: 'var(--r-md)', border: 'none', background: isDark ? '#f1ede0' : '#1e293b', color: isDark ? '#1e293b' : '#ffffff', fontSize: 'var(--t-body)', fontWeight: '600', cursor, opacity: busy ? 0.7 : 1 }}
          >
            {primary.label}
          </button>
        )}
        {/* Done already is the way out. */}
        {primary?.label !== 'Done' && (
          <button
            type="button"
            className="hit44"
            onClick={onClose}
            disabled={busy}
            style={{ width: '100%', height: '44px', marginTop: primary ? '8px' : 0, borderRadius: 'var(--r-md)', border: 'none', background: 'none', color: 'var(--text-secondary)', fontSize: 'var(--t-body)', fontWeight: '600', cursor }}
          >
            Not now
          </button>
        )}
      </div>
    </div>
  );
}
