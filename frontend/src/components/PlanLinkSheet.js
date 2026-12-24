import React from 'react';
import LinkSheet, { LINK_SHEET_TITLE } from './LinkSheet';
import { SkeletonBar } from './ui/Skeleton';
import { creditAt, usableCredit } from './ui/GoogleCredit';
import { isPlaceId } from '../lib/planLink';

// Start a flock's venue from a /api/venues/details answer, in the shape the place sheet's
// Start a plan here gives it (overlays/VenueDetailSheet.js); null with no name.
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

  return (
    <LinkSheet DialogBehavior={DialogBehavior} label="Start a flock" testId="plan-link-sheet" isDark={isDark} onClose={onClose} primary={primary}>
      {phase === 'loading' ? (
        <div role="status" aria-label="Finding that place" style={{ marginBottom: '18px' }}>
          <SkeletonBar width="70%" height={18} style={{ marginBottom: '10px' }} />
          <SkeletonBar width="45%" height={12} />
        </div>
      ) : (
        <h3 style={{ ...LINK_SHEET_TITLE, margin: '0 0 18px' }}>{title}</h3>
      )}
    </LinkSheet>
  );
}
