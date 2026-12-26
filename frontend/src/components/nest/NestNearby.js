/**
 * Near you now: open places around the person and how busy each one is. It leads the Nest while
 * there is no plan on it, so the page has something for a person whose friends are not here yet.
 */
import React, { useEffect } from 'react';
import Icons from '../ui/Icons';
import { GoogleMapsMark } from '../ui/GoogleCredit';
import { CategoryGlyph, glyphCategoryFor } from '../../lib/categoryGlyph';
import { crowdChipFor, crowdLabelFor } from '../../lib/crowd';
import { formatDistance, haversineKm } from '../../lib/distance';
import { closedNow } from '../../lib/venueHours';
import { onVenuePhotoError } from '../../lib/venuePhoto';
import { BAND_HEAD, BAND_GAP } from './nestBand';

export const NEARBY_ROWS = 3;

const ROW = {
  width: '100%', minHeight: '64px', padding: '8px 12px 8px 8px', marginBottom: '8px',
  display: 'flex', alignItems: 'center', gap: '12px',
  border: 'none', borderRadius: 'var(--r-md)', backgroundColor: 'var(--bg-card-solid)',
  textAlign: 'left', cursor: 'pointer',
};
const CUT = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

/** Places not closed right now, the ones with a crowd level first, in Google's order otherwise. */
export const nearbyRows = (places, predictions = {}) => (Array.isArray(places) ? places : [])
  .filter((v) => v && v.place_id && !closedNow(v))
  .map((v) => {
    const score = predictions[v.place_id]?.score;
    return { ...v, score: Number.isFinite(score) ? score : null };
  })
  .sort((a, b) => (a.score === null) - (b.score === null))
  .slice(0, NEARBY_ROWS);

export default function NestNearby({ places, predictions, origin, loading, ListSkeleton, onOpen, onLook, onSeen }) {
  // The app can sit in the background for hours, so the places are looked at again on the way back.
  useEffect(() => {
    if (!onSeen) return undefined;
    const seen = () => { if (document.visibilityState !== 'hidden') onSeen(); };
    seen();
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }, [onSeen]);
  const rows = origin ? nearbyRows(places, predictions) : [];
  if (!origin) {
    return (
      <div data-nest-band="nearby" style={{ marginBottom: '20px' }}>
        <button type="button" onClick={onLook} style={{ ...ROW, padding: '11px 14px 11px 16px', marginBottom: 0 }}>
          <span aria-hidden="true" style={{ display: 'flex', flexShrink: 0 }}>{Icons.mapPin('var(--text-secondary)', 18)}</span>
          <span style={{ flex: 1, minWidth: 0, fontSize: 'var(--t-body)', fontWeight: '600', color: 'var(--text-primary)' }}>See how busy it is near you</span>
          <span aria-hidden="true" style={{ display: 'flex', flexShrink: 0 }}>{Icons.chevronRight('var(--text-tertiary)', 14)}</span>
        </button>
      </div>
    );
  }
  if (rows.length === 0 && !loading) return null;
  return (
    <section data-nest-band="nearby" aria-labelledby="nest-nearby-title" style={{ marginBottom: BAND_GAP }}>
      <h2 id="nest-nearby-title" style={BAND_HEAD}>Near you now</h2>
      {rows.length === 0 && <ListSkeleton count={NEARBY_ROWS} thumb={48} thumbRadius="var(--r-sm)" label="Finding places near you" />}
      {rows.map((v) => {
        const at = v.location;
        const away = at && Number.isFinite(at.latitude) && Number.isFinite(at.longitude)
          ? formatDistance(haversineKm(origin.lat, origin.lng, at.latitude, at.longitude))
          : null;
        const word = crowdLabelFor(v.score);
        return (
          <button type="button" key={v.place_id} onClick={() => onOpen(v)} style={ROW}>
            <span style={{ position: 'relative', width: '48px', height: '48px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--pill-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, overflow: 'hidden' }}>
              <CategoryGlyph category={glyphCategoryFor(v.types)} color="var(--text-secondary)" size={20} />
              {v.photo_url && <img src={v.photo_url} alt="" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }} onError={onVenuePhotoError} />}
            </span>
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ ...CUT, display: 'block', fontSize: 'var(--t-body)', fontWeight: '600', color: 'var(--text-primary)' }}>{v.name}</span>
              <span style={{ ...CUT, display: 'block', marginTop: '2px', fontSize: 'var(--t-label)', color: 'var(--text-secondary)' }}>{[v.type, away].filter(Boolean).join(' · ')}</span>
            </span>
            {word && (
              <span style={{ ...crowdChipFor(v.score), flexShrink: 0, padding: '4px 10px', borderRadius: 'var(--r-pill)', fontSize: 'var(--t-label)', fontWeight: '600' }}>{word}</span>
            )}
          </button>
        );
      })}
      {rows.length > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
          <button type="button" className="hit44" onClick={onLook} style={{ display: 'inline-flex', alignItems: 'center', minHeight: '36px', padding: 0, border: 'none', background: 'none', color: 'var(--accent-purple-text)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}>See more places</button>
          <GoogleMapsMark />
        </div>
      )}
    </section>
  );
}
