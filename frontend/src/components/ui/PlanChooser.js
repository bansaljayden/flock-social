// "Add to": a place found on Discover goes into a plan that is still deciding, or starts a new one.
import React from 'react';

let present = null;

// `choice` is { venueName, plans: [{ id, name, when }], onPick(planId), onNew() }. With no host
// mounted (a screen rendered on its own) the new plan starts, as the button did before.
export function openPlanChooser(choice) {
  if (present) {
    present(choice);
    return;
  }
  choice.onNew();
}

export function closePlanChooser() {
  if (present) present(null);
}

const rowStyle = {
  minHeight: '52px',
  padding: '8px 14px',
  borderRadius: 'var(--r-md)',
  border: '1px solid var(--border-mid)',
  backgroundColor: 'var(--bg-primary)',
  color: 'var(--text-primary)',
  fontSize: 'var(--t-label)',
  fontWeight: '600',
  cursor: 'pointer',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  justifyContent: 'center',
  gap: '2px',
  textAlign: 'left',
  flexShrink: 0,
};

const oneLine = { maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

export default function PlanChooserHost({ DialogBehavior }) {
  const [choice, setChoice] = React.useState(null);
  React.useEffect(() => {
    present = setChoice;
    return () => {
      if (present === setChoice) present = null;
    };
  }, []);
  if (!choice) return null;
  const close = () => setChoice(null);
  const then = (act) => () => { close(); act(); };
  return (
    <div
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}
      style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, zIndex: 10050, backgroundColor: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}
    >
      {DialogBehavior ? <DialogBehavior onClose={close} label={`Add ${choice.venueName} to a plan`} /> : null}
      <div style={{ width: '100%', maxWidth: '420px', maxHeight: '80vh', overflowY: 'auto', boxSizing: 'border-box', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl) var(--r-xl) 0 0', padding: '16px 16px calc(16px + var(--safe-bottom))', display: 'flex', flexDirection: 'column', gap: '8px' }}>
        <p style={{ ...oneLine, margin: '0 0 4px', textAlign: 'center', color: 'var(--text-secondary)', fontSize: 'var(--t-meta)', fontWeight: '600' }}>Add {choice.venueName} to</p>
        {choice.plans.map((p) => (
          <button key={p.id} type="button" className="hit44 glass-btn" onClick={then(() => choice.onPick(p.id))} style={rowStyle}>
            <span style={oneLine}>{p.name}</span>
            <span style={{ ...oneLine, color: 'var(--text-secondary)', fontSize: 'var(--t-meta)', fontWeight: '500' }}>{p.when}</span>
          </button>
        ))}
        <button type="button" className="hit44 glass-btn" onClick={then(choice.onNew)} style={{ ...rowStyle, minHeight: '48px' }}>
          A new plan
        </button>
        <button
          type="button"
          className="hit44"
          onClick={close}
          style={{ minHeight: '44px', borderRadius: 'var(--r-md)', border: 'none', background: 'none', color: 'var(--text-tertiary)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer', flexShrink: 0 }}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
