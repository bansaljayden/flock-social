import React from 'react';
import { mapsChoices } from '../../lib/mapsLinks';

let present = null;

// noopener, as App.js openExternal does. In the iOS app the shell hands the url to the system.
function openInNewWindow(url) {
  if (typeof window === 'undefined' || typeof window.open !== 'function') return false;
  window.open(url, '_blank', 'noopener,noreferrer');
  return true;
}

// False when there is nothing to open. A single choice opens directly, and so does the first when
// no host is mounted, so the button never does nothing.
export function openMapsChooser({ place, googleUrl } = {}) {
  let choices;
  try {
    choices = mapsChoices({ place, googleUrl });
  } catch {
    // encodeURIComponent throws on text it cannot encode.
    choices = mapsChoices({ googleUrl });
  }
  if (choices.length === 0) return false;
  if (present && choices.length > 1) {
    present(choices);
    return true;
  }
  return openInNewWindow(choices[0].url);
}

export function closeMapsChooser() {
  if (present) present(null);
}

export default function MapsChooserHost({ DialogBehavior }) {
  const [choices, setChoices] = React.useState(null);
  React.useEffect(() => {
    present = setChoices;
    return () => {
      if (present === setChoices) present = null;
    };
  }, []);
  if (!choices) return null;
  const close = () => setChoices(null);
  return (
    <div
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}
      style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, zIndex: 10050, backgroundColor: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}
    >
      {DialogBehavior ? <DialogBehavior onClose={close} label="Open in a maps app" /> : null}
      <div style={{ width: '100%', maxWidth: '420px', boxSizing: 'border-box', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl) var(--r-xl) 0 0', padding: '16px 16px calc(16px + var(--safe-bottom))', display: 'flex', flexDirection: 'column', gap: '8px' }}>
        <p style={{ margin: '0 0 4px', textAlign: 'center', color: 'var(--text-secondary)', fontSize: 'var(--t-meta)', fontWeight: '600' }}>Open in</p>
        {choices.map((c) => (
          <button
            key={c.app}
            type="button"
            className="hit44 glass-btn"
            onClick={() => { openInNewWindow(c.url); close(); }}
            style={{ minHeight: '48px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-mid)', backgroundColor: 'var(--bg-primary)', color: 'var(--text-primary)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}
          >
            {c.label}
          </button>
        ))}
        <button
          type="button"
          className="hit44"
          onClick={close}
          style={{ minHeight: '44px', borderRadius: 'var(--r-md)', border: 'none', background: 'none', color: 'var(--text-tertiary)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
