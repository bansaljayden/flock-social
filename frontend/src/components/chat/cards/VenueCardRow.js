// A venue shared in the chat.
import React, { useState } from 'react';
import { CardShell } from './SystemRow';
import Icons from '../../ui/Icons';
import { crowdLabelFor, crowdArcFor } from '../../../lib/crowd';
/* The table line, for a shared place whose Flux sensor watches its tables. */
import TableAvailability, { tableCompactText } from '../../venue/TableAvailability';
import { GoogleMapsMark } from '../../ui/GoogleCredit';
import './cards.css';

/* An explicit prop wins over the field on the shared row, and either can be absent. */
const pick = (given, fallback) => {
  if (given != null) return given;
  return fallback != null ? fallback : null;
};

/* Places grades price 0 to 4. */
const bandFor = (level) => {
  const n = Number(level);
  if (!Number.isInteger(n) || n < 1 || n > 4) return null;
  return '$'.repeat(n);
};

/* "Bar", "night_club", "coffee shop" all arrive here in whatever shape their
   source used. One word, sentence case, underscores opened up.

   THE CONJUNCTION IS CUT, and that is what makes the "one word" above true
   rather than aspirational. Most venues reach this from categorizeVenue,
   which answers from a short closed set ("Food", "Nightlife") and always
   fitted. An owner-claimed venue does not: venue_profiles.category is free
   text somebody typed, and "Bar & grill" is the obvious thing to type. In the
   88pt row that shares its meta line with a rating, a price band and a vote
   count, it rendered as "Bar & g...", which is not a shortened category, it
   is a word cut in half.

   So a list becomes its first item. "Bar & grill" is a bar, "Bar/Restaurant"
   is a bar, and neither needs the rest to be understood at a glance in a chat
   row. A genuine single concept that happens to be long ("Coffee shop") is
   left alone and still ellipsises if the row is tight, which is the right
   outcome for a name with nothing to drop. */
const categoryFor = (venue) => {
  const raw = venue.category || venue.type || null;
  if (typeof raw !== 'string') return null;
  const first = raw.replace(/_/g, ' ').split(/[&,/|]/)[0];
  const clean = first.trim();
  if (clean.length === 0) return null;
  return clean.charAt(0).toUpperCase() + clean.slice(1).toLowerCase();
};

/* How full the place is, as a ring that fills, with the capacity in the middle. */
function CrowdDial({ score, word }) {
  const R = 11;
  const C = 2 * Math.PI * R;
  const filled = Math.max(0, Math.min(100, score)) / 100;
  return (
    <span
      className="chat-venue-dial"
      role="img"
      aria-label={word ? `${word}. ${score}% of capacity.` : `${score}% of capacity.`}
    >
      <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
        <circle cx="14" cy="14" r={R} fill="none" stroke="rgba(255,255,255,0.28)" strokeWidth="3" />
        <circle
          cx="14"
          cy="14"
          r={R}
          fill="none"
          stroke={crowdArcFor(score)}
          strokeWidth="3"
          strokeLinecap="round"
          strokeDasharray={`${(C * filled).toFixed(2)} ${(C * (1 - filled)).toFixed(2)}`}
          transform="rotate(-90 14 14)"
        />
      </svg>
      <span className="chat-venue-dial-num" aria-hidden="true">{score}</span>
    </span>
  );
}

export default function VenueCardRow({
  venue,
  surface = 'flock',
  actionActive = false,
  count = null,
  rating = null,
  price = null,
  crowd = null,
  resolvePhoto,
  placeholder = null,
  onOpen,
  onAction,
  // The venue's table summary (lib/tableSummaries.js) and the party it was
  // asked for. Absent for every venue without a sensor, which is most.
  tables = null,
  tableParty = null,
}) {
  // Declared above the guard so the hook count is the same on every render.
  const [photoBroken, setPhotoBroken] = useState(false);

  if (!venue || typeof venue.name !== 'string' || venue.name.length === 0) return null;

  const isDm = surface === 'dm';
  const address = venue.addr || venue.formatted_address || null;

  /* A Google photo goes uncredited here only because a tap on the card reaches the venue
     sheet, which credits it in full (components/ui/GoogleCredit.js). */
  const rawPhoto = venue.place_id ? (venue.photo_url || null) : null;
  const resolved = rawPhoto && typeof resolvePhoto === 'function' ? resolvePhoto(rawPhoto) : rawPhoto;
  const photo = photoBroken ? placeholder : (resolved || placeholder);

  const ratingRaw = pick(rating, venue.stars != null ? venue.stars : venue.rating);
  const priceRaw = pick(price, venue.price);
  const crowdRaw = pick(crowd, venue.crowd);

  const ratingValue = ratingRaw != null && Number.isFinite(Number(ratingRaw)) && Number(ratingRaw) > 0
    ? Number(ratingRaw)
    : null;
  const reviewsRaw = Number(venue.user_ratings_total);
  const reviews = Number.isFinite(reviewsRaw) && reviewsRaw > 0 ? Math.round(reviewsRaw) : null;
  const priceValue = typeof priceRaw === 'string' && priceRaw.trim().length > 0
    ? priceRaw.trim()
    : bandFor(venue.price_level);
  const crowdValue = crowdRaw != null && Number.isFinite(Number(crowdRaw)) ? Math.round(Number(crowdRaw)) : null;
  const crowdWord = crowdValue !== null ? crowdLabelFor(crowdValue) : null;
  const category = categoryFor(venue);
  const tally = Number.isFinite(Number(count)) && Number(count) > 0 ? Number(count) : null;

  /* The one line of facts. Built as a list so a missing one closes the gap
     instead of leaving a separator with nothing on one side of it. */
  const meta = [];
  if (ratingValue !== null) meta.push('rating');
  if (priceValue !== null) meta.push('price');
  if (category !== null) meta.push('category');
  if (tally !== null) meta.push('tally');

  const actionWord = isDm
    ? (actionActive ? 'Pinned' : 'Pin')
    : (actionActive ? 'Voted' : 'Vote');
  const actionGlyph = isDm
    ? (actionActive ? Icons.pinFilled : Icons.pin)
    : Icons.vote;

  // A card with no page behind it is content, not a control.
  const canOpen = typeof onOpen === 'function' && !!venue.place_id;

  const stop = (fn) => (e) => {
    e.stopPropagation();
    if (typeof fn === 'function') fn(e);
  };

  const dot = (
    <span aria-hidden="true" style={{ color: 'var(--text-tertiary)', padding: '0 5px' }}>·</span>
  );

  // The table line's words for the card's accessible name: an aria-label replaces the
  // content it wraps, so the line drawn below would otherwise be read by nobody.
  const tableLine = tables ? tableCompactText(tables, tableParty) : null;

  return (
    <CardShell
      onOpen={canOpen ? onOpen : undefined}
      ariaLabel={canOpen
        ? `${venue.name}${address ? `, ${address}` : ''}${tableLine ? `. ${tableLine}` : ''}. Open the place.`
        : undefined}
      data-card="venue"
      data-venue-surface={surface}
      style={{ padding: 0, overflow: 'hidden', display: 'flex', alignItems: 'stretch' }}
    >
      {/* No photo and no placeholder means no photo. */}
      <div className={photo ? 'chat-venue-thumb' : 'chat-venue-thumb chat-venue-thumb--empty'}>
        {photo
          ? (
            <img
              src={photo}
              alt=""
              loading="lazy"
              decoding="async"
              onError={() => setPhotoBroken(true)}
              style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
            />
          )
          : Icons.mapPin('var(--text-tertiary)', 24)}

        {crowdValue !== null && <CrowdDial score={crowdValue} word={crowdWord} />}
      </div>

      <div className="chat-venue-text">
        <div
          className="chat-truncate"
          style={{ fontSize: 'var(--t-label)', fontWeight: 600, color: 'var(--text-primary)', lineHeight: '18px' }}
        >
          {venue.name}
        </div>

        {meta.length > 0 && (
          <div
            className="chat-truncate"
            style={{
              fontSize: 'var(--t-meta)',
              fontWeight: 500,
              color: 'var(--text-secondary)',
              lineHeight: '16px',
              marginTop: '2px',
              display: 'flex',
              alignItems: 'center',
            }}
          >
            {meta.map((kind, i) => (
              <React.Fragment key={kind}>
                {i > 0 && dot}
                {kind === 'rating' && (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', whiteSpace: 'nowrap' }}>
                    {Icons.starFilled('var(--accent-amber-text)', 11)}
                    <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{ratingValue}</span>
                    {reviews !== null && <span>({reviews.toLocaleString()})</span>}
                  </span>
                )}
                {kind === 'price' && <span style={{ whiteSpace: 'nowrap' }}>{priceValue}</span>}
                {kind === 'category' && <span className="chat-truncate">{category}</span>}
                {kind === 'tally' && (
                  <span style={{ whiteSpace: 'nowrap' }}>
                    {tally} {tally === 1 ? 'vote' : 'votes'}
                  </span>
                )}
              </React.Fragment>
            ))}
          </div>
        )}

        {tables && (
          <TableAvailability
            summary={tables}
            party={tableParty}
            compact
            className="chat-truncate"
            style={{ fontSize: 'var(--t-meta)', lineHeight: '16px', marginTop: '2px' }}
          />
        )}

        {/* The name, the facts and the photo are Google Maps data off a
            Google map, so the card carries Google's attribution as a 16px
            line of its own (components/ui/GoogleCredit.js). Four lines at
            most still sit inside the 88pt row. A card with no place_id did
            not come from Google and carries none. */}
        {venue.place_id && <GoogleMapsMark style={{ display: 'block', marginTop: '2px' }} />}
      </div>

      {typeof onAction === 'function' && (
        <button
          type="button"
          className="chat-venue-action"
          aria-label={actionWord}
          aria-pressed={actionActive}
          onClick={stop(onAction)}
          data-active={actionActive ? 'true' : 'false'}
        >
          {actionGlyph('currentColor', 18)}
        </button>
      )}
    </CardShell>
  );
}
