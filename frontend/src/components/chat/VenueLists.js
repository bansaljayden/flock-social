// The two venue lists both chats offer: places to vote for, and places to share. A row's tap
// votes or shares, so its photo is a button of its own laid over it, to the venue's sheet. A
// venue with no place id has no sheet and shows the tile instead of a Google photo.
import React from 'react';
import Icons from '../ui/Icons';
import { GoogleMapsMark, ThumbToSheet } from '../ui/GoogleCredit';
import { crowdChipFor } from '../../lib/crowd';

const ROW = { position: 'relative', display: 'flex', flexDirection: 'column' };
const hasSheet = (venue) => !!(venue.photo_url && venue.place_id);

const ListMark = ({ venues }) => (venues.some((v) => v.place_id) ? (
  <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '6px 2px 0' }}>
    <GoogleMapsMark />
  </div>
) : null);

/** `fromLabel` names the city when no real coordinate made the list: only then is it not "nearby". */
export function SuggestedVenues({ venues, fromLabel, onVote, onOpen, colors, getCategoryColor, onVenuePhotoError }) {
  if (venues.length === 0) return null;
  return (
    <>
      <p style={{ fontSize: 'var(--t-micro)', fontWeight: '700', color: 'var(--text-tertiary)', marginBottom: '10px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>{fromLabel ? `Popular in ${fromLabel}` : 'Popular nearby'}</p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
        {venues.map((venue) => (
          <div key={venue.id || venue.name} style={ROW}>
            <button className="hit44 glass-btn glass-secondary" onClick={(e) => onVote(e, venue)} style={{ width: '100%', textAlign: 'left', padding: '10px 12px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)', backgroundColor: 'var(--bg-card-solid)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '10px', transition: 'opacity 0.2s', position: 'relative', overflow: 'hidden' }}>
              {hasSheet(venue) ? (
                <img src={venue.photo_url} alt="" style={{ width: '36px', height: '36px', borderRadius: 'var(--r-sm)', objectFit: 'cover', flexShrink: 0 }} onError={onVenuePhotoError} />
              ) : (
                <div style={{ width: '36px', height: '36px', borderRadius: 'var(--r-sm)', backgroundColor: getCategoryColor(venue.category), display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                  {Icons.mapPin('white', 14)}
                </div>
              )}
              <div style={{ flex: 1, minWidth: 0 }}>
                <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{venue.name}</p>
                <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: '1px 0 0' }}>{venue.type || venue.category}{venue.stars ? <> · {venue.stars} {Icons.starFilled('currentColor', 12)}</> : ''}{venue.price ? ` • ${venue.price}` : ''}</p>
              </div>
              <div style={{ padding: '6px 12px', borderRadius: 'var(--r-sm)', backgroundColor: `${colors.navy}08`, color: colors.navy, fontSize: 'var(--t-meta)', fontWeight: '500', flexShrink: 0 }}>
                {Icons.vote(colors.navy, 12)} Vote
              </div>
            </button>
            {hasSheet(venue) && <ThumbToSheet label={`Open ${venue.name}`} onOpen={() => onOpen(venue)} left="13px" size="36px" radius="var(--r-sm)" />}
          </div>
        ))}
      </div>
      <ListMark venues={venues} />
    </>
  );
}

const CATEGORY_ICON = { Food: 'pizza', Nightlife: 'cocktail', 'Live Music': 'music' };

/** `crowdOf(venue)` answers `{ score, label }`, and a null score draws no chip. `empty` stands in for no venues. */
export function ShareVenueList({ venues, empty, crowdOf, onShare, onOpen, colors, getCategoryColor, onVenuePhotoError, resolveVenuePhoto }) {
  return (
    <>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        {venues.length === 0 ? empty : venues.map((venue) => {
          const { score, label } = crowdOf(venue);
          return (
            <div key={venue.id} style={ROW}>
              <button className="hit44"
                onClick={(e) => onShare(e, venue)}
                style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '12px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)', backgroundColor: 'var(--bg-card-solid)', cursor: 'pointer', textAlign: 'left', transition: 'opacity 0.2s ease', position: 'relative', overflow: 'hidden' }}
              >
                {hasSheet(venue) ? (
                  <img src={resolveVenuePhoto(venue.photo_url)} alt="" style={{ width: '44px', height: '44px', borderRadius: 'var(--r-md)', objectFit: 'cover', flexShrink: 0 }} onError={onVenuePhotoError} />
                ) : (
                  <div style={{ width: '44px', height: '44px', borderRadius: 'var(--r-md)', backgroundColor: getCategoryColor(venue.category), display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    {Icons[CATEGORY_ICON[venue.category] || 'sports']('white', 20)}
                  </div>
                )}
                <div style={{ flex: 1 }}>
                  <p style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: colors.navy, margin: 0 }}>{venue.name}</p>
                  <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '2px 0 0' }}>{venue.type}{venue.price ? ` · ${venue.price}` : ''}</p>
                </div>
                {score !== null && (
                  <div style={{ padding: '4px 10px', borderRadius: 'var(--r-md)', ...crowdChipFor(score), fontSize: 'var(--t-meta)', fontWeight: '500', whiteSpace: 'nowrap' }}>
                    {score}%{label ? ` ${label}` : ''}
                  </div>
                )}
              </button>
              {hasSheet(venue) && <ThumbToSheet label={`Open ${venue.name}`} onOpen={() => onOpen(venue)} left="13px" size="44px" radius="var(--r-md)" />}
            </div>
          );
        })}
      </div>
      <ListMark venues={venues} />
    </>
  );
}
