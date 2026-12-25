// What the plan chat and the direct message screens draw alike.
import React from 'react';
import { isOffline } from '../../services/api';
import { getSocket } from '../../services/socket';
import { holdStatusBarOverDark } from '../../services/systemBars';
import { photoFailure } from '../../lib/fullPhoto';
import Icons from '../ui/Icons';
import { SkeletonBlock } from '../ui/Skeleton';

/** A search term marked inside a message body. */
export const highlightMatches = (text, query) => (
  String(text)
    .split(new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'))
    .map((part, pi) => (
      part.toLowerCase() === query.toLowerCase()
        ? <mark key={pi} style={{ background: 'var(--search-highlight)', color: 'inherit', borderRadius: '2px', padding: '0 1px' }}>{part}</mark>
        : part
    ))
);

const SOCKET_SAMPLE_MS = 2000;

// api.js isOffline(), the answer request() acts on, not navigator.onLine, which a WebView can
// hold at false on a network that works.
const readConnection = () => {
  if (getSocket()?.connected) return 'online';
  return isOffline() ? 'offline' : 'reconnecting';
};

/** 'online', 'offline' or 'reconnecting', read again every two seconds. */
export function useConnectionState() {
  const [state, setState] = React.useState(readConnection);
  React.useEffect(() => {
    const sample = () => setState(readConnection());
    sample();
    const id = setInterval(sample, SOCKET_SAMPLE_MS);
    window.addEventListener('online', sample);
    window.addEventListener('offline', sample);
    return () => {
      clearInterval(id);
      window.removeEventListener('online', sample);
      window.removeEventListener('offline', sample);
    };
  }, []);
  return state;
}

/**
 * The full-size photo. History rows hold only the thumbnail; `fetchOriginal(id)` gets the rest.
 * `held` names the field that carries the original on a row this session sent.
 * Only the tapped message's answer replaces its own wait.
 */
export function usePhotoViewer(held, fetchOriginal, tapSeq) {
  const [viewer, setViewer] = React.useState(null);
  const isOpen = !!viewer;
  React.useEffect(() => (isOpen ? holdStatusBarOverDark() : undefined), [isOpen]);
  // A notification tapped for this same chat closes the photo open over it.
  React.useEffect(() => { setViewer(null); }, [tapSeq]);
  const open = (m) => {
    if (m[held]) { setViewer({ src: m[held] }); return; }
    const answer = (next) => setViewer((prev) => (prev && prev.loading && prev.id === m.id ? next : prev));
    setViewer({ loading: true, id: m.id, thumb: m.thumb || m.thumb_url || null });
    fetchOriginal(m.id)
      .then((d) => answer({ src: d.image }))
      .catch((err) => answer(photoFailure(err, m)));
  };
  return { viewer, open, close: () => setViewer(null) };
}

export function PhotoViewer({ photo, DialogBehavior }) {
  const { viewer, open, close } = photo;
  if (!viewer) return null;
  return (
    <div className="modal-backdrop" style={{ position: 'fixed', inset: 0, zIndex: 400, backgroundColor: 'rgba(6,16,31,0.92)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px' }}>
      <DialogBehavior onClose={close} label="Photo" />
      <button aria-label="Close photo" className="hit44" onClick={close} style={{ position: 'absolute', top: 'calc(var(--safe-top) + 14px)', right: '14px', width: '40px', height: '40px', borderRadius: 'var(--r-pill)', border: 'none', background: 'rgba(255,255,255,0.16)', color: 'white', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1 }}>{Icons.x('white', 18)}</button>
      {viewer.src ? (
        <img src={viewer.src} alt="Full size" style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 'var(--r-sm)' }} />
      ) : viewer.error ? (
        <div style={{ textAlign: 'center' }}>
          <p role="status" style={{ color: 'white', fontSize: 'var(--t-body)', margin: 0 }}>{viewer.error}</p>
          {viewer.retry && (
            <button type="button" className="hit44" onClick={() => open(viewer.retry)} style={{ marginTop: '14px', minHeight: '44px', padding: '8px 16px', borderRadius: 'var(--r-sm)', border: '1px solid rgba(255,255,255,0.5)', background: 'transparent', color: 'white', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}>Try again</button>
          )}
        </div>
      ) : (
        <>
          <span className="sr-only" role="status">Loading the full photo</span>
          <div aria-busy="true" style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            {viewer.thumb ? (
              <img src={viewer.thumb} alt="" style={{ width: '100%', height: '100%', objectFit: 'contain', borderRadius: 'var(--r-sm)', filter: 'blur(4px)' }} />
            ) : (
              <SkeletonBlock dark width="min(80vw, 320px)" height="min(80vw, 320px)" radius="var(--r-sm)" />
            )}
          </div>
        </>
      )}
    </div>
  );
}
