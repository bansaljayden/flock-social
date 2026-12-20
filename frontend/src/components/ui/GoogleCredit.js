// The two credits Google's Places policies require: "Google Maps" wherever Places data
// shows, and the photographer's name on a photo.
//
// A thumbnail may go without a credit only if its tap reaches the credited photo in the venue
// sheet: ThumbToSheet below, or screens/FlockDetail.js for a plan. One that cannot reach it
// draws no Google photo.
import React from 'react';
import Icons from './Icons';

// Google hosts over https only. These links are Google's own, so anything else
// arriving in those fields is not a credit and is not drawn as a link.
export function googleLink(u) {
  if (typeof u !== 'string' || !u.trim()) return null;
  let url;
  try { url = new URL(u.trim()); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  const h = url.hostname.toLowerCase();
  const google = h === 'google.com' || h.endsWith('.google.com') || h === 'goo.gl' || h.endsWith('.goo.gl');
  return google ? url.toString() : null;
}

// A credit worth drawing, or null: a name, or at least the photo's page.
export function usableCredit(c) {
  if (!c || typeof c !== 'object') return null;
  const name = typeof c.name === 'string' && c.name.trim() ? c.name.trim() : null;
  const mapsUri = googleLink(c.maps_uri);
  if (!name && !mapsUri) return null;
  return { name, uri: name ? googleLink(c.uri) : null, maps_uri: mapsUri };
}

// The credit for photo i of a list the server sent index-aligned with it.
export function creditAt(credits, i) {
  return Array.isArray(credits) ? usableCredit(credits[i]) : null;
}

// A photo the app's Places photo proxy serves, which is Google's, as against
// an event listing's own image, which is not and needs no Google credit.
export function isPlacesPhotoUrl(u) {
  return typeof u === 'string' && u.includes('/api/venues/photo?');
}

export const GoogleMapsMark = ({ dark, style }) => (
  <span
    translate="no"
    data-testid="google-maps-attribution"
    style={{
      fontFamily: 'Roboto, var(--font-body, system-ui), sans-serif',
      fontStyle: 'normal',
      fontWeight: 400,
      fontSize: '12px',
      lineHeight: '16px',
      letterSpacing: 'normal',
      whiteSpace: 'nowrap',
      color: dark === true ? '#FFFFFF' : (dark === false ? '#5E5E5E' : 'var(--google-maps-attribution, #5E5E5E)'),
      ...style,
    }}
  >
    Google Maps
  </span>
);

// A link inside a credit must not also trigger whatever the photo sits in.
const stop = (e) => e.stopPropagation();

export const PhotoCredit = ({ credit, style }) => {
  const c = usableCredit(credit);
  if (!c) return null;
  return (
    <span
      data-testid="photo-credit"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '6px',
        maxWidth: '100%',
        boxSizing: 'border-box',
        padding: '3px 8px',
        borderRadius: 'var(--r-pill)',
        backgroundColor: 'rgba(0,0,0,0.55)',
        color: '#FFFFFF',
        fontSize: '12px',
        lineHeight: '16px',
        fontWeight: 500,
        ...style,
      }}
    >
      {c.name && (
        <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {'Photo: '}
          {c.uri ? (
            <a href={c.uri} target="_blank" rel="noopener noreferrer" onClick={stop} style={{ color: 'inherit', textDecoration: 'underline', textUnderlineOffset: '2px' }}>
              {c.name}
            </a>
          ) : c.name}
        </span>
      )}
      {c.maps_uri && (
        <a
          className="hit44"
          href={c.maps_uri}
          target="_blank"
          rel="noopener noreferrer"
          onClick={stop}
          aria-label="See this photo on Google Maps"
          title="See this photo on Google Maps"
          style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', flexShrink: 0, color: 'inherit', textDecoration: 'none' }}
        >
          {!c.name && 'Photo'}
          {Icons.externalLink('#FFFFFF', 12)}
        </a>
      )}
    </span>
  );
};

// The photo's own door to the venue sheet, for a row whose tap does something else.
export const ThumbToSheet = ({ label, onOpen, left, size, radius }) => (
  <button
    type="button"
    className="hit44"
    aria-label={label}
    title={label}
    onClick={(e) => { e.stopPropagation(); onOpen(); }}
    style={{ position: 'absolute', left, top: '50%', transform: 'translateY(-50%)', width: size, height: size, padding: 0, margin: 0, border: 'none', borderRadius: radius, background: 'transparent', cursor: 'pointer', zIndex: 1 }}
  />
);
