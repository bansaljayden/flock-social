// A venue's own upcoming events, on its card.
import React from 'react';
import Icons from '../ui/Icons';
import { PhotoCredit, creditAt } from '../ui/GoogleCredit';
import { eventPlanWhen, eventWhenLine } from '../../lib/venueEvents';

// Cards before "Show all". Three fill a phone screen without burying the deals
// and reviews below them.
export const FIRST_SHOWN = 3;

// Where the bulbs hang on the two loops of wire in the drawing, worked out from
// the path below at quarter steps so they sit on it.
const BULBS = [
  [42.5, 37.9], [95, 45.5], [147.5, 40.9], [200, 24], [252.5, 40.9], [305, 45.5], [357.5, 37.9],
];

// The fallback: a string of lights over a warm glow, drawn in the app's own
// navy and amber. Decorative, so hidden from screen readers.
export const EventArt = ({ colors }) => {
  const bulb = colors.amber || '#F5B942';
  return (
    <svg
      data-testid="venue-event-art"
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 400 124"
      preserveAspectRatio="xMidYMid slice"
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', display: 'block' }}
    >
      <rect width="400" height="124" fill={colors.navyBg || '#0d2847'} />
      <ellipse cx="200" cy="138" rx="210" ry="62" fill={bulb} opacity="0.12" />
      <path d="M -10 18 Q 95 70 200 24 Q 305 70 410 18" fill="none" stroke="rgba(255,255,255,0.3)" strokeWidth="1.4" />
      {BULBS.map(([x, y]) => (
        <g key={x}>
          <line x1={x} y1={y} x2={x} y2={y + 5} stroke="rgba(255,255,255,0.3)" strokeWidth="1.4" />
          <circle cx={x} cy={y + 9} r="9" fill={bulb} opacity="0.16" />
          <circle cx={x} cy={y + 9} r="3.4" fill={bulb} />
        </g>
      ))}
    </svg>
  );
};

// Event i's photo, as its index in `photos`: the one after the photo the top of the card
// shows, going round the list again when it runs out.
export const eventPhotoIndex = (photos, i) => {
  const valid = Array.isArray(photos)
    ? photos.map((u, k) => (typeof u === 'string' && u !== '' ? k : -1)).filter((k) => k >= 0)
    : [];
  return valid.length ? valid[(i + 1) % valid.length] : -1;
};

// Event i's photo URL, or null when the venue has none.
export const eventPhoto = (photos, i) => {
  const k = eventPhotoIndex(photos, i);
  return k >= 0 ? photos[k] : null;
};

// `credits` is Google's credit for each photo, index for index with `photos`
// (components/ui/GoogleCredit.js). `onPlan` gets the event and the day and hour its plan starts
// with; without it the cards offer no plan.
const VenueEventsSection = ({ events, photos, credits, colors, onReport, onPlan }) => {
  // The URLs that failed to load.
  const [failed, setFailed] = React.useState(() => new Set());
  const [showAll, setShowAll] = React.useState(false);

  if (!Array.isArray(events) || events.length === 0) return null;
  const shown = showAll ? events : events.slice(0, FIRST_SHOWN);
  const markFailed = (src) => setFailed((prev) => (prev.has(src) ? prev : new Set(prev).add(src)));

  return (
    <section aria-labelledby="venue-events-heading" style={{ marginBottom: '16px' }}>
      <h4 id="venue-events-heading" style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-primary)', margin: '0 0 8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
        {Icons.calendar(colors.steel, 14)} Happening here
      </h4>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '8px' }}>
        {shown.map((e, i) => {
          const when = eventWhenLine(e.event_date, e.event_time, undefined, { weekly: e.repeats_weekly === true });
          const planWhen = onPlan ? eventPlanWhen(e) : null;
          const k = eventPhotoIndex(photos, i);
          const src = k >= 0 ? photos[k] : null;
          const credit = src && !failed.has(src) ? creditAt(credits, k) : null;
          return (
            <li key={e.id} style={{ position: 'relative', minHeight: '124px', display: 'flex', alignItems: 'flex-end', borderRadius: 'var(--r-md)', overflow: 'hidden', backgroundColor: colors.navyBg }}>
              {src && !failed.has(src) ? (
                <img
                  src={src}
                  alt=""
                  onError={() => markFailed(src)}
                  style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                />
              ) : (
                <EventArt colors={colors} />
              )}
              {/* A plain black scrim, darker at the foot where the words sit,
                  so white text reads on any photo. */}
              <div aria-hidden="true" style={{ position: 'absolute', inset: 0, background: 'linear-gradient(180deg, rgba(0,0,0,0.12) 0%, rgba(0,0,0,0.32) 45%, rgba(0,0,0,0.78) 100%)' }} />
              {/* Top left, clear of the Report flag and the words. */}
              <PhotoCredit credit={credit} style={{ position: 'absolute', top: '8px', left: '8px', maxWidth: 'calc(100% - 56px)' }} />
              <button
                aria-label={`Report ${e.title}`}
                title="Report event"
                className="hit44"
                onClick={() => onReport(e)}
                style={{ position: 'absolute', top: '8px', right: '8px', width: '30px', height: '30px', borderRadius: 'var(--r-pill)', border: 'none', backgroundColor: 'rgba(0,0,0,0.45)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
              >
                {Icons.flag('white', 13)}
              </button>
              {/* In the flow, so a long title makes its card taller, below the credit and the flag. */}
              <div style={{ position: 'relative', flex: 1, minWidth: 0, display: 'flex', alignItems: 'flex-end', gap: '10px', padding: '44px 12px 10px' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  {when && <p style={{ fontSize: 'var(--t-meta)', fontWeight: '600', color: 'rgba(255,255,255,0.9)', margin: 0, textShadow: '0 1px 4px rgba(0,0,0,0.5)' }}>{when}</p>}
                  <p style={{ fontSize: 'var(--t-label)', fontWeight: '700', color: 'white', margin: '2px 0 0', lineHeight: 1.25, textShadow: '0 1px 6px rgba(0,0,0,0.5)', overflowWrap: 'anywhere' }}>{e.title}</p>
                </div>
                {planWhen && (
                  <button
                    type="button"
                    className="hit44"
                    aria-label={`Start a flock for ${e.title}`}
                    onClick={() => onPlan(e, planWhen)}
                    style={{ flexShrink: 0, padding: '8px 12px', borderRadius: 'var(--r-pill)', border: 'none', backgroundColor: 'white', color: '#0d2847', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}
                  >
                    Start a flock
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {events.length > FIRST_SHOWN && (
        <button
          className="hit44 glass-btn glass-secondary"
          aria-expanded={showAll}
          onClick={() => setShowAll((v) => !v)}
          style={{ marginTop: '8px', width: '100%', padding: '8px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-subtle)', backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}
        >
          {showAll ? 'Show fewer' : `Show all ${events.length} events`}
        </button>
      )}
    </section>
  );
};

export default VenueEventsSection;
