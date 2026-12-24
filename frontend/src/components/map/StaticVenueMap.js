import React from 'react';
import { venueStaticMapUrl, STATIC_MAP_BUCKETS, STATIC_MAP_CREDIT } from '../../lib/staticMapUrl';

// `cream` is the page ground of both palettes.
export function paletteIsDark(colors) {
  const hex = colors && typeof colors.cream === 'string' ? colors.cream.trim() : '';
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) < 128;
}

// So an image that has not arrived is a quiet patch of map ground.
const GROUND = { light: '#f1ede0', dark: '#0f172a' };

const CORNERS = {
  bottomright: { right: '6px', bottom: '6px' },
  topleft: { left: '6px', top: '6px' },
};

export default function StaticVenueMap({
  lat,
  lng,
  name,
  size = 'strip',
  dark = false,
  height,
  onOpen,
  fallback = null,
  creditCorner = 'bottomright',
  // For a caller's own rules, such as a keyboard ring.
  className,
}) {
  // The URL that failed: a venue or theme change deserves its own try.
  const [failedSrc, setFailedSrc] = React.useState(null);
  React.useEffect(() => {
    if (!failedSrc) return undefined;
    const again = () => setFailedSrc(null);
    window.addEventListener('online', again);
    return () => window.removeEventListener('online', again);
  }, [failedSrc]);
  const src = venueStaticMapUrl({ lat, lng, size, dark });
  if (!src || failedSrc === src) return fallback;

  const bucket = STATIC_MAP_BUCKETS[size];
  const theme = dark ? 'dark' : 'light';
  const place = name || 'the venue';
  const box = {
    position: 'relative',
    display: 'block',
    width: '100%',
    height: `${height || bucket.height}px`,
    overflow: 'hidden',
    backgroundColor: GROUND[theme],
  };

  const content = (
    <>
      <img
        src={src}
        // The button carries the name.
        alt={onOpen ? '' : `Map of the streets around ${place}`}
        width={bucket.width}
        height={bucket.height}
        loading="lazy"
        decoding="async"
        draggable={false}
        onError={() => setFailedSrc(src)}
        style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
      />
      <span
        data-map-credit="true"
        style={{
          position: 'absolute',
          ...(CORNERS[creditCorner] || CORNERS.bottomright),
          maxWidth: 'calc(100% - 12px)',
          padding: '0 5px',
          borderRadius: '4px',
          fontSize: '12px',
          lineHeight: '16px',
          fontWeight: 500,
          // Wraps rather than truncates: a credit cut to an ellipsis is not a credit.
          whiteSpace: 'normal',
          pointerEvents: 'none',
          color: dark ? '#e2e8f0' : '#1e293b',
          backgroundColor: dark ? 'rgba(15,23,42,0.82)' : 'rgba(255,255,255,0.86)',
        }}
      >
        {STATIC_MAP_CREDIT}
      </span>
    </>
  );

  if (typeof onOpen === 'function') {
    return (
      <button
        type="button"
        className={className}
        data-static-map={size}
        aria-label={`Map of ${place}. Open it in a maps app`}
        onClick={onOpen}
        style={{ ...box, padding: 0, margin: 0, border: 'none', cursor: 'pointer', textAlign: 'left' }}
      >
        {content}
      </button>
    );
  }
  return <div className={className} data-static-map={size} style={box}>{content}</div>;
}
