// A venue shared in the chat.
import React, { useEffect, useRef, useState } from 'react';
import { CardShell } from './SystemRow';
import Icons from '../../ui/Icons';
import { crowdLabelFor, crowdArcFor } from '../../../lib/crowd';
/* The table line, for a shared place whose Flux sensor watches its tables. */
import TableAvailability, { tableCompactText } from '../../venue/TableAvailability';
import { GoogleMapsMark } from '../../ui/GoogleCredit';
import './cards.css';

/* Places grades price 0 to 4. */
const bandFor = (level) => {
  const n = Number(level);
  if (!Number.isInteger(n) || n < 1 || n > 4) return null;
  return '$'.repeat(n);
};

/* One word, sentence case, underscores opened up, from whatever shape the source used. A list
   becomes its first item: an owner-typed "Bar & grill" does not fit this row and was cut mid-word.
   A single long name ("Coffee shop") is left alone. */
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
  actionActive = false,
  count = null,
  resolvePhoto,
  placeholder = null,
  onOpen,
  onAction,
  // The venue's table summary (lib/tableSummaries.js) and the party it was
  // asked for. Absent for every venue without a sensor, which is most.
  tables = null,
  tableParty = null,
}) {
  /* A Google photo goes uncredited here only because a tap on the card reaches the venue
     sheet, which credits it in full (components/ui/GoogleCredit.js). */
  const rawPhoto = venue && venue.place_id ? (venue.photo_url || null) : null;
  const resolved = rawPhoto && typeof resolvePhoto === 'function' ? resolvePhoto(rawPhoto) : rawPhoto;
  const [brokenSrc, setBrokenSrc] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const shownSrc = useRef(null);
  // A photo not on screen yet gets a fresh image whenever the connection comes back.
  useEffect(() => {
    const again = () => {
      if (!resolved || shownSrc.current === resolved) return;
      setBrokenSrc(null);
      setAttempt((n) => n + 1);
    };
    window.addEventListener('online', again);
    return () => window.removeEventListener('online', again);
  }, [resolved]);

  if (!venue || typeof venue.name !== 'string' || venue.name.length === 0) return null;

  const address = venue.addr || venue.formatted_address || null;

  const photo = resolved && resolved !== brokenSrc ? resolved : placeholder;

  const ratingNumber = Number(venue.stars ?? venue.rating);
  const ratingValue = Number.isFinite(ratingNumber) && ratingNumber > 0 ? ratingNumber : null;
  const reviewsRaw = Number(venue.user_ratings_total);
  const reviews = Number.isFinite(reviewsRaw) && reviewsRaw > 0 ? Math.round(reviewsRaw) : null;
  const priceValue = typeof venue.price === 'string' && venue.price.trim().length > 0
    ? venue.price.trim()
    : bandFor(venue.price_level);
  const crowdValue = venue.crowd != null && Number.isFinite(Number(venue.crowd)) ? Math.round(Number(venue.crowd)) : null;
  const crowdWord = crowdValue !== null ? crowdLabelFor(crowdValue) : null;
  const category = categoryFor(venue);
  const tally = Number.isFinite(Number(count)) && Number(count) > 0 ? Number(count) : null;

  /* A list, so a missing fact leaves no separator behind. */
  const meta = [];
  if (ratingValue !== null) meta.push('rating');
  if (tally !== null) meta.push('tally');
  if (priceValue !== null) meta.push('price');
  if (category !== null) meta.push('category');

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
      style={{ padding: 0, overflow: 'hidden', display: 'flex', alignItems: 'stretch' }}
    >
      {/* No photo and no placeholder means no photo. */}
      <div className="chat-venue-thumb">
        {photo
          ? (
            <img
              key={attempt}
              src={photo}
              alt=""
              loading="lazy"
              decoding="async"
              onLoad={() => { if (photo === resolved) shownSrc.current = resolved; }}
              onError={() => { if (photo === resolved) setBrokenSrc(resolved); }}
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
            className="chat-venue-facts"
            style={{ fontSize: 'var(--t-meta)', fontWeight: 500, color: 'var(--text-secondary)', lineHeight: '16px', marginTop: '2px' }}
          >
            {meta.map((kind, i) => (
              <span key={kind} className={kind === 'category' ? 'chat-venue-fact chat-venue-fact--rest' : 'chat-venue-fact'}>
                {i > 0 && dot}
                {kind === 'rating' && (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                    {Icons.starFilled('var(--accent-amber-text)', 11)}
                    <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{ratingValue}</span>
                    {reviews !== null && <span className="chat-venue-reviews">({reviews.toLocaleString('en-US')})</span>}
                  </span>
                )}
                {kind === 'price' && <span>{priceValue}</span>}
                {kind === 'category' && <span className="chat-truncate">{category}</span>}
                {kind === 'tally' && (
                  <span>
                    {tally} {tally === 1 ? 'vote' : 'votes'}
                  </span>
                )}
              </span>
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
          aria-label={actionActive ? 'Voted' : 'Vote'}
          aria-pressed={actionActive}
          onClick={stop(onAction)}
          data-active={actionActive ? 'true' : 'false'}
        >
          {Icons.vote('currentColor', 18)}
        </button>
      )}
    </CardShell>
  );
}
