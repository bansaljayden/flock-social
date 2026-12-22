import React from 'react';
import { SkeletonBar } from './ui/Skeleton';
import { creditAt, usableCredit } from './ui/GoogleCredit';
import { isPlaceId } from '../lib/planLink';

/**
 * Start a flock's venue from a /api/venues/details answer, in the shape the place sheet's
 * Start a plan here gives it (components/overlays/VenueDetailSheet.js). null with no name.
 */
export function planVenueFrom(venue, askedId) {
  if (!venue || typeof venue !== 'object') return null;
  const placeId = isPlaceId(venue.place_id) ? venue.place_id : askedId;
  if (typeof venue.name !== 'string' || !venue.name.trim() || !isPlaceId(placeId)) return null;
  const photo = Array.isArray(venue.photos) && venue.photos[0] ? venue.photos[0] : null;
  const level = Number.isInteger(venue.price_level) && venue.price_level > 0 ? Math.min(venue.price_level, 4) : null;
  return {
    name: venue.name,
    addr: venue.formatted_address,
    place_id: placeId,
    rating: venue.rating,
    stars: venue.rating,
    price_level: venue.price_level,
    price: level ? '$'.repeat(level) : null,
    photo_url: photo || venue.photo_url || null,
    photo_attribution: photo ? creditAt(venue.photo_attributions, 0) : (venue.photo_url ? usableCredit(venue.photo_attribution) : null),
    type: venue.types?.[0]?.replace(/_/g, ' ')?.replace(/\b\w/g, (c) => c.toUpperCase()) || 'Venue',
    crowd: null,
    crowdLabel: null,
    lat: venue.location?.latitude,
    lng: venue.location?.longitude,
  };
}

// A venue's /plan/ link while its place loads, and when it can't.
export default function PlanLinkSheet({ DialogBehavior, sheet, isDark, onClose, onRetry }) {
  if (!sheet) return null;
  const { phase } = sheet;
  let title = '';
  let primary = null;
  if (phase === 'missing') {
    title = "We couldn't find that place";
    primary = { label: 'Done', run: onClose };
  } else if (phase === 'error') {
    title = "That place didn't load";
    primary = { label: 'Try again', run: onRetry };
  }
  // Done already is the way out; a second button saying the same is noise.
  const offerNotNow = !primary || primary.run !== onClose;

  return (
    <div
      onClick={onClose}
      style={{ position: 'fixed', inset: 0, zIndex: 250, backgroundColor: 'var(--modal-backdrop)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center', paddingBottom: 'var(--cb-height, 0px)', boxSizing: 'border-box' }}
    >
      <DialogBehavior onClose={onClose} label="Start a flock" />
      <div
        data-testid="plan-link-sheet"
        onClick={(e) => e.stopPropagation()}
        style={{ width: '100%', maxWidth: '440px', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl) var(--r-xl) 0 0', padding: '22px 20px calc(22px + var(--safe-bottom))', boxSizing: 'border-box' }}
      >
        {phase === 'loading' ? (
          <div role="status" aria-label="Finding that place" style={{ marginBottom: '18px' }}>
            <SkeletonBar width="70%" height={18} style={{ marginBottom: '10px' }} />
            <SkeletonBar width="45%" height={12} />
          </div>
        ) : (
          <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: 'var(--text-primary)', margin: '0 0 18px', lineHeight: 1.25, overflowWrap: 'anywhere' }}>{title}</h3>
        )}
        {primary && (
          <button
            type="button"
            className="hit44"
            onClick={primary.run}
            style={{ width: '100%', height: '48px', borderRadius: 'var(--r-md)', border: 'none', background: isDark ? '#f1ede0' : '#1e293b', color: isDark ? '#1e293b' : '#ffffff', fontSize: 'var(--t-body)', fontWeight: '600', cursor: 'pointer' }}
          >
            {primary.label}
          </button>
        )}
        {offerNotNow && (
          <button
            type="button"
            className="hit44"
            onClick={onClose}
            style={{ width: '100%', height: '44px', marginTop: primary ? '8px' : 0, borderRadius: 'var(--r-md)', border: 'none', background: 'none', color: 'var(--text-secondary)', fontSize: 'var(--t-body)', fontWeight: '600', cursor: 'pointer' }}
          >
            Not now
          </button>
        )}
      </div>
    </div>
  );
}
