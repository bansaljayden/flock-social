import React, { useEffect, useRef } from 'react';
import Icons from './ui/Icons';
import { SkeletonBar, SkeletonStatus } from './ui/Skeleton';
import { eventDistanceKm, formatEventDistance, eventTimeZoneLabel } from '../lib/eventWhereWhen';
import { getEventDetails, userMessage } from '../services/api';

export default function EventDetailOverlay({
  // Module-level helpers, constants and components that live in App.js and are shared
  // with screens other than this one, so they stay declared there and arrive here.
  DialogBehavior,
  colors,
  fmtMoney,
  httpUrl,
  openExternal,
  // Everything else is declared in FlockAppInner and stays declared there.
  eventDetail,
  eventDetailError,
  eventDetailLoading,
  setCurrentScreen,
  setEventDetail,
  setEventDetailError,
  setEventDetailLoading,
  setSelectedVenueForCreate,
  setShowEventsView,
  userLocation,
}) {
  // Measured from the viewer, the way the event card measures it.
  const distanceKm = eventDistanceKm(eventDetail, userLocation);
  const timeZoneLabel = eventDetail.time ? eventTimeZoneLabel(eventDetail) : null;
  // An answer that lands after this event was closed belongs to no event on screen.
  const onScreen = useRef(false);
  useEffect(() => {
    onScreen.current = true;
    return () => { onScreen.current = false; };
  }, []);
  const readAgain = () => {
    if (!eventDetail.id) return;
    setEventDetailLoading(true);
    setEventDetailError('');
    getEventDetails(eventDetail.id)
      .then((data) => { if (onScreen.current) setEventDetail((prev) => (prev ? { ...prev, ...(data?.event || {}), location: data?.event?.location ?? prev?.location ?? null } : null)); })
      .catch((err) => { if (onScreen.current) setEventDetailError(userMessage(err, 'The rest of this event did not load.')); })
      .finally(() => { if (onScreen.current) setEventDetailLoading(false); });
  };
  return (
        <div style={{ position: 'fixed', inset: 0, zIndex: 200, backgroundColor: 'var(--bg-primary)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          {/* An opaque full-bleed overlay with the whole app still tabbable behind it. */}
          <DialogBehavior onClose={() => setEventDetail(null)} label={eventDetail.name || 'Event'} />
          {/* The image grows by the top inset rather than shifting down, so it still
              bleeds into the status bar the way a native hero header does. A long title
              makes it taller, so its first line never reaches the back arrow. */}
          <div style={{ position: 'relative', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', boxSizing: 'border-box', minHeight: 'calc(220px + var(--safe-top))', padding: 'calc(56px + var(--safe-top)) 14px 14px', flexShrink: 0, backgroundColor: colors.navyBg }}>
            {(eventDetail.photos?.[0] || eventDetail.image_url) && (
              <img src={eventDetail.photos?.[0] || eventDetail.image_url} alt="" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }} onError={(e) => { e.target.style.display = 'none'; }} />
            )}
            <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(transparent 30%, rgba(0,0,0,0.8) 100%)' }} />
            <button aria-label="Back" className="hit44" onClick={() => setEventDetail(null)} style={{ position: 'absolute', top: 'calc(12px + var(--safe-top))', left: '12px', width: '36px', height: '36px', borderRadius: 'var(--r-pill)', border: 'none', backgroundColor: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(8px)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.arrowLeft('white', 18)}</button>
            {eventDetail.status === 'onsale' && (
              <div style={{ position: 'absolute', top: 'calc(12px + var(--safe-top))', right: '12px', padding: '5px 12px', borderRadius: 'var(--r-sm)', backgroundColor: '#22C55E' }}>
                <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'white' }}>On Sale</span>
              </div>
            )}
            <div style={{ position: 'relative', minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '4px' }}>
                {(() => { const cc = { concert: '#4a7ba7', sports: '#22C55E', arts: '#EC4899', comedy: '#F59E0B', festival: '#EF4444', film: '#3B82F6', other: 'white' }; return (
                  <span style={{ fontSize: 'var(--t-micro)', fontWeight: '700', color: cc[eventDetail.category] || 'white', textTransform: 'uppercase', letterSpacing: '1px' }}>{eventDetail.segment || eventDetail.category}</span>
                ); })()}
                {eventDetail.genre && <span style={{ fontSize: 'var(--t-meta)', color: 'rgba(255,255,255,0.7)' }}>{eventDetail.genre}{eventDetail.subgenre && eventDetail.subgenre !== eventDetail.genre ? ` / ${eventDetail.subgenre}` : ''}</span>}
              </div>
              <h1 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', margin: 0, fontSize: 'var(--t-display)', fontWeight: '600', color: 'white', lineHeight: '1.2' }}>{eventDetail.name}</h1>
            </div>
          </div>

          {/* Content */}
          <div style={{ flex: 1, overflowY: 'auto', padding: '16px' }}>
            {/* Date & Time */}
            <div style={{ display: 'flex', gap: '12px', marginBottom: '16px', flexWrap: 'wrap' }}>
              {eventDetail.date && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 14px', borderRadius: 'var(--r-md)', backgroundColor: 'var(--bg-tertiary)', flex: 1, minWidth: '140px' }}>
                  {Icons.calendar(colors.navy, 18)}
                  <div>
                    <p style={{ margin: 0, fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy }}>{new Date(eventDetail.date + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</p>
                    {eventDetail.time && <p style={{ margin: '2px 0 0', fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', fontWeight: '500' }}>{new Date('2000-01-01T' + eventDetail.time).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}{eventDetail.time_end ? ` – ${new Date('2000-01-01T' + eventDetail.time_end).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}` : ''}{timeZoneLabel ? ` ${timeZoneLabel}` : ''}</p>}
                  </div>
                </div>
              )}
              {eventDetail.price_range && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 14px', borderRadius: 'var(--r-md)', backgroundColor: 'var(--bg-tertiary)' }}>
                  {Icons.dollar(colors.navy, 18)}
                  <div>
                    <p style={{ margin: 0, fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy }}>${fmtMoney(eventDetail.price_range.min)}{eventDetail.price_range.max ? ` – $${fmtMoney(eventDetail.price_range.max)}` : '+'}</p>
                    <p style={{ margin: '2px 0 0', fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)' }}>{eventDetail.price_range.currency}</p>
                  </div>
                </div>
              )}
            </div>

            {/* Venue info */}
            {(eventDetail.venue_details || eventDetail.venue_name) && (
              <div style={{ padding: '14px', borderRadius: 'var(--r-md)', backgroundColor: 'var(--bg-tertiary)', marginBottom: '16px' }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px' }}>
                  {Icons.mapPin(colors.navy, 18)}
                  <div style={{ flex: 1 }}>
                    <p style={{ margin: 0, fontSize: 'var(--t-body)', fontWeight: '600', color: colors.navy }}>{eventDetail.venue_details?.name || eventDetail.venue_name}</p>
                    <p style={{ margin: '3px 0 0', fontSize: 'var(--t-meta)', color: 'var(--text-secondary)' }}>{eventDetail.venue_details ? [eventDetail.venue_details.address, eventDetail.venue_details.city, eventDetail.venue_details.state, eventDetail.venue_details.postal_code].filter(Boolean).join(', ') : eventDetail.venue_address}</p>
                    {eventDetail.venue_details?.upcoming_events > 0 && (
                      <p style={{ margin: '4px 0 0', fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', fontWeight: '500' }}>{eventDetail.venue_details.upcoming_events} upcoming events at this venue</p>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Ticketmaster's link goes straight into the img, so a host the content
                policy refuses, or a dead link, is an image that never loads. */}
            {eventDetail.seatmap_url && (
              <div key={eventDetail.seatmap_url} style={{ marginBottom: '16px' }}>
                <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, margin: '0 0 8px' }}>Seat Map</p>
                <img src={eventDetail.seatmap_url} alt="Seat map" style={{ width: '100%', borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)' }} onError={(e) => { e.currentTarget.parentElement.style.display = 'none'; }} />
              </div>
            )}

            {eventDetailLoading && !eventDetail.info && (
              <SkeletonStatus label="Loading the rest of this event" style={{ marginBottom: '16px' }}>
                <SkeletonBar width={48} height={13} style={{ margin: '1px 0 8px' }} />
                <SkeletonBar width="100%" height={11} style={{ marginBottom: '7px' }} />
                <SkeletonBar width="94%" height={11} style={{ marginBottom: '7px' }} />
                <SkeletonBar width="60%" height={11} />
              </SkeletonStatus>
            )}

            {/* Info / Notes */}
            {eventDetail.info && (
              <div style={{ marginBottom: '16px' }}>
                <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, margin: '0 0 6px' }}>About</p>
                <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', lineHeight: '1.5', margin: 0 }}>{eventDetail.info}</p>
              </div>
            )}
            {eventDetail.please_note && (
              <div style={{ marginBottom: '16px', padding: '12px', borderRadius: 'var(--r-md)', backgroundColor: '#FEF3C7', border: '1px solid #FDE68A' }}>
                <p style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: '#92400E', margin: '0 0 4px' }}>Please note</p>
                <p style={{ fontSize: 'var(--t-meta)', color: '#78350F', lineHeight: '1.4', margin: 0 }}>{eventDetail.please_note}</p>
              </div>
            )}


            {eventDetailError && (
              <p role="alert" style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 12px', lineHeight: 1.5 }}>
                {eventDetailError}{' '}
                <button className="hit44" onClick={readAgain} style={{ background: 'none', border: 'none', padding: 0, color: colors.navy, fontWeight: '600', fontSize: 'inherit', cursor: 'pointer', textDecoration: 'underline' }}>Try again</button>
              </p>
            )}
            {/* Distance, from the viewer to the venue, the same number the card shows */}
            {distanceKm != null && (
              <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', fontWeight: '500', marginBottom: '16px' }}>{Icons.mapPin(colors.steel, 12)} {formatEventDistance(distanceKm)} away</p>
            )}
          </div>

          {/* Bottom action bar. Sits on the physical screen edge (fixed overlay),
              so it carries the home-indicator inset. */}
          <div style={{ padding: '12px 16px calc(12px + var(--safe-bottom))', backgroundColor: 'var(--bg-card-solid)', borderTop: '1px solid var(--border-default)', display: 'flex', gap: '10px', flexShrink: 0 }}>
            <button className="hit44" onClick={() => {
              setSelectedVenueForCreate({ name: eventDetail.venue_name || eventDetail.name, addr: eventDetail.venue_address, lat: eventDetail.location?.latitude, lng: eventDetail.location?.longitude, photo_url: eventDetail.image_url, event_name: eventDetail.name , event_date: eventDetail.date || null, event_time: eventDetail.time || null, event_datetime_utc: eventDetail.datetime_utc || null});
              setEventDetail(null);
              setShowEventsView(false);
              setCurrentScreen('create');
            }} style={{ flex: 1, padding: '12px', borderRadius: 'var(--r-md)', border: 'none', background: colors.navyBg, color: 'white', fontWeight: '600', fontSize: 'var(--t-body)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}>
              {Icons.startFlock('white', 18)} Start Flock
            </button>
            {httpUrl(eventDetail.url) && (
              <button className="hit44" onClick={() => openExternal(eventDetail.url)} style={{ padding: '12px 20px', borderRadius: 'var(--r-md)', border: `2px solid ${colors.navy}`, backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontWeight: '600', fontSize: 'var(--t-body)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}>
                Tickets {Icons.arrowRight(colors.navy, 14)}
              </button>
            )}
          </div>
        </div>
  );
}
