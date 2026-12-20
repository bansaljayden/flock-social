import React, { useEffect, useState } from 'react';
import { checkStaleBuild, NEWER_BUILD_NOTE } from '../../lib/staleBuild';

const reloadPage = () => window.location.reload();

export default function NewerBuildNote({ error, check = checkStaleBuild, reload = reloadPage }) {
  const [newer, setNewer] = useState(false);

  useEffect(() => {
    if (!error) return undefined;
    // The site answers seconds later; a sheet closed by then sets nothing.
    let open = true;
    Promise.resolve()
      .then(() => check(error))
      .then((state) => { if (open && state === 'newer') setNewer(true); })
      .catch(() => { /* no answer is the sheet as it was */ });
    return () => { open = false; };
  }, [error, check]);

  if (!newer) return null;
  return (
    <div data-newer-build="" style={{ margin: '0 0 12px' }}>
      <p role="status" style={{ fontSize: 'var(--t-label)', lineHeight: 1.55, fontWeight: '600', color: 'var(--text-primary)', margin: '0 0 12px' }}>
        {NEWER_BUILD_NOTE}
      </p>
      <button
        type="button"
        className="hit44"
        onClick={reload}
        style={{ width: '100%', padding: '13px', borderRadius: 'var(--r-md)', border: 'none', background: 'var(--text-primary)', color: 'var(--bg-card-solid)', fontSize: 'var(--t-body)', fontWeight: '600', cursor: 'pointer' }}
      >
        Reload the app
      </button>
    </div>
  );
}
