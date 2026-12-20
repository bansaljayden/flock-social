// A live location share, as a card in the chat.
import React, { useEffect, useRef, useState } from 'react';
import { CardShell } from './SystemRow';
import Icons from '../../ui/Icons';
import './cards.css';
import { formatDistance, usesMiles, deviceLocale, KM_PER_MILE } from '../../../lib/distance';

const TICK_MS = 15000;

export const remainingLabel = (endsAt, nowMs) => {
  if (!endsAt) return null;
  const at = typeof endsAt === 'number' ? endsAt : Date.parse(endsAt);
  if (!Number.isFinite(at)) return null;
  const ms = at - nowMs;
  if (ms <= 0) return null;
  const mins = Math.ceil(ms / 60000);
  if (mins < 60) return `${mins} min left`;
  const hours = Math.floor(mins / 60);
  const rest = mins % 60;
  return rest === 0 ? `${hours} hr left` : `${hours} hr ${rest} min left`;
};

// Number(null) is 0 and so is Number(''), both finite and neither negative,
// so coercing first turned "we have no position for this person" into "less
// than 0.1 mi away" on every peer card rendered without one. That is a false
// claim about where somebody is standing, which is worse than a cosmetic
// invented figure, so the type is settled before anything touches the value.
//
// "0.4 mi away" on a US phone, "650 m away" on a French one, with the same
// floor either way for someone a few steps off.
export const distanceLabel = (miles, { locale } = {}) => {
  if (typeof miles !== 'number' || !Number.isFinite(miles) || miles < 0) return null;
  const km = miles * KM_PER_MILE;
  if (usesMiles(locale === undefined ? deviceLocale() : locale)) {
    if (miles < 0.1) return 'less than 0.1 mi away';
  } else if (km < 0.1) {
    return 'less than 100 m away';
  }
  return `${formatDistance(km, { locale })} away`;
};

export default function LocationCard({
  mode = 'own',
  peerName,
  endsAt = null,
  distanceMiles = null,
  mapImageUrl = null,
  stopping = false,
  onStop,
  onOpenMap,
  onExpire,
}) {
  const [now, setNow] = useState(() => Date.now());
  const expired = useRef(false);

  // The window can change on a card that is already mounted: the sharer extends the
  // share, or the same slot in the stream is reused for the next one.
  useEffect(() => {
    if (!endsAt) return undefined;
    expired.current = false;
    if (remainingLabel(endsAt, Date.now()) === null) return undefined;
    const id = setInterval(() => {
      const t = Date.now();
      setNow(t);
      if (remainingLabel(endsAt, t) === null) clearInterval(id);
    }, TICK_MS);
    return () => clearInterval(id);
  }, [endsAt]);

  const remaining = remainingLabel(endsAt, now);

  useEffect(() => {
    if (!endsAt || remaining !== null || expired.current) return;
    expired.current = true;
    if (typeof onExpire === 'function') onExpire();
  }, [endsAt, remaining, onExpire]);

  const isOwn = mode !== 'peer';
  const who = (typeof peerName === 'string' && peerName.length > 0) ? peerName : null;

  // A peer card with nobody on it would say "is sharing" with a blank in front of it, so
  // it does not render.
  if (!isOwn && !who) return null;

  const headline = isOwn ? 'Sharing live location' : `${who} is sharing`;
  const clause = isOwn ? remaining : distanceLabel(distanceMiles);

  return (
    <CardShell
      onOpen={onOpenMap}
      ariaLabel={onOpenMap ? `${headline}. Open the map.` : undefined}
      data-card="location"
      data-location-mode={isOwn ? 'own' : 'peer'}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
        <div
          style={{
            width: '64px',
            height: '64px',
            flexShrink: 0,
            borderRadius: 'var(--r-md)',
            overflow: 'hidden',
            backgroundColor: 'var(--bg-tertiary)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {mapImageUrl
            ? (
              <img
                src={mapImageUrl}
                alt=""
                loading="lazy"
                decoding="async"
                style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
              />
            )
            : Icons.mapPin('var(--text-tertiary)', 22)}
        </div>

        <div style={{ flex: 1, minWidth: 0 }}>
          {/* One sentence, and the half that moves is the half that announces. */}
          <div
            className="chat-truncate"
            style={{ fontSize: 'var(--t-body)', fontWeight: 600, color: 'var(--text-primary)', lineHeight: '20px' }}
          >
            {headline}
          </div>
          {clause && (
            <div
              aria-live="polite"
              style={{ fontSize: 'var(--t-label)', fontWeight: 500, color: 'var(--text-secondary)', lineHeight: '18px', marginTop: '2px' }}
            >
              {clause}
            </div>
          )}
        </div>

        {isOwn && typeof onStop === 'function' && (
          <button
            type="button"
            className="hit44"
            onClick={(e) => { e.stopPropagation(); onStop(e); }}
            disabled={stopping}
            style={{
              flexShrink: 0,
              minHeight: '44px',
              padding: '0 16px',
              borderRadius: 'var(--r-md)',
              border: '1.5px solid var(--chat-card-border)',
              background: 'transparent',
              color: 'var(--text-primary)',
              fontSize: 'var(--t-label)',
              fontWeight: 600,
              cursor: 'pointer',
              opacity: stopping ? 0.6 : 1,
            }}
          >
            {stopping ? 'Stopping' : 'Stop'}
          </button>
        )}
      </div>
    </CardShell>
  );
}
