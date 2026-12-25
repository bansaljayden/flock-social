// Who has arrived, as one card that updates through the night.
import React from 'react';
import { CardShell, MemberAvatar } from './CardShell';
import { MODE_LABEL } from '../../../lib/travel';
import './cards.css';

const asCount = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

/**
 * Everything after the name on a traveller's line, as one string, so the render below is
 * a name and a detail and nothing else decides the wording.
 */
const travellerDetail = (t) => {
  if (t.intent === 'need_ride') {
    return `needs a ride${t.distanceLabel ? ` · ${t.distanceLabel}` : ''}`;
  }
  let out = t.etaLabel || t.distanceLabel || 'on the way';
  const modeLabel = t.mode ? MODE_LABEL[t.mode] : null;
  if (modeLabel) out += ` · ${modeLabel}`;
  const seats = Number(t.seats);
  if (t.mode === 'drive' && Number.isFinite(seats) && seats > 0) {
    out += `, ${seats} ${seats === 1 ? 'seat' : 'seats'}`;
  }
  return out;
};

export default function WhoIsHereCard({
  venueName = null,
  nearCount,
  onTheWayCount,
  members,
  travellers = [],
  onOpenMap,
}) {
  const near = asCount(nearCount);
  const onTheWay = asCount(onTheWayCount);
  const people = Array.isArray(members) ? members : [];
  const moving = Array.isArray(travellers) ? travellers : [];

  if (near === 0 && onTheWay === 0) return null;

  const clauses = [];
  if (near > 0) {
    clauses.push(venueName ? `${near} near ${venueName}` : `${near} nearby`);
  }
  if (onTheWay > 0) {
    clauses.push(`${onTheWay} on the way`);
  }
  const sentence = clauses.join(', ');

  return (
    <CardShell
      onOpen={onOpenMap}
      ariaLabel={onOpenMap ? `${sentence}. Open the map.` : undefined}
      data-card="who-is-here"
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
        <span
          style={{
            fontSize: 'var(--t-micro)',
            fontWeight: 700,
            letterSpacing: '0.06em',
            textTransform: 'uppercase',
            color: 'var(--text-tertiary)',
          }}
        >
          Who&apos;s here
        </span>

        {people.length > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            {people.map((m) => (
              <MemberAvatar
                key={m.id ?? m.name}
                name={m.name}
                src={m.avatarUrl}
                color={m.color}
                size={28}
                badge={m.status === 'near' || m.status === 'onTheWay' ? m.status : null}
              />
            ))}
          </div>
        )}

        <span
          aria-live="polite"
          className="chat-truncate"
          style={{ fontSize: 'var(--t-body)', fontWeight: 600, color: 'var(--text-primary)', lineHeight: '20px' }}
        >
          {sentence}
        </span>

        {moving.length > 0 && (
          // The avatar carries the on-the-way badge for the same reason the strip above
          // does: the line is what the reader hears, the badge is what they see.
          <div
            role="group"
            aria-label="On the way"
            style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}
          >
            {moving.map((t) => (
              <div
                key={t.id ?? t.name}
                style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}
              >
                <MemberAvatar
                  name={t.name}
                  src={t.avatarUrl}
                  color={t.color}
                  size={22}
                  badge="onTheWay"
                />
                <span
                  className="chat-truncate"
                  style={{ fontSize: 'var(--t-label)', color: 'var(--text-secondary)', lineHeight: '18px' }}
                >
                  <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{t.name}</span>
                  {` · ${travellerDetail(t)}`}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </CardShell>
  );
}
