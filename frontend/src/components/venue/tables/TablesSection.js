import React from 'react';

export const STALE_OPACITY = 0.55;

// The one line a section says in place of its body when its read failed and
// nothing came before it.
export function SectionLine({ children }) {
  return <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>{children}</p>;
}

export function SectionSkeleton({ height, testId }) {
  return <div aria-hidden="true" data-testid={testId} className="skeleton" style={{ height: `${height}px`, borderRadius: 'var(--r-md)', marginBottom: '12px' }} />;
}

export function SectionNotice({ lines }) {
  return (
    <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 10px', lineHeight: 1.45 }}>
      <span style={{ fontWeight: '700', color: 'var(--accent-amber-text)' }}>{lines.lead}</span>
      {' '}{lines.detail}
    </p>
  );
}

export default function TablesSection({ title, colors, children }) {
  return (
    <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '14px', marginBottom: '12px', boxShadow: 'var(--card-shadow-sm)' }}>
      <h3 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: colors.navy, margin: '0 0 4px' }}>{title}</h3>
      {children}
    </div>
  );
}
