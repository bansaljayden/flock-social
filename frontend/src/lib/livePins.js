/** Live pins: when a flock member's shared position comes off this device. */

/** How often a sharer's app sends its position (App.js's emit loop). */
export const LOCATION_EMIT_MS = 10 * 1000;

/** How long a pin may go without a position before it comes off: six missed sends. */
export const PIN_STALE_AFTER_MS = 6 * LOCATION_EMIT_MS;

const sameId = (a, b) => a != null && b != null && String(a) === String(b);

/**
 * A pin with no flock on it (an older server) is dropped either way, as a stop has always
 * dropped it.
 */
export function withoutPersonPin(pins, userId, flockId) {
  if (!pins || userId == null) return pins;
  const key = String(userId);
  const entry = pins[key];
  if (!entry) return pins;
  if (flockId != null && entry.flockId != null && !sameId(entry.flockId, flockId)) return pins;
  const next = { ...pins };
  delete next[key];
  return next;
}

/** Drop every pin that belongs to any of these plans (one id or a list). */
export function withoutFlockPins(pins, flockIds) {
  const ids = new Set((Array.isArray(flockIds) ? flockIds : [flockIds])
    .filter((id) => id != null)
    .map(String));
  if (!pins || ids.size === 0) return pins;
  let next = null;
  for (const [key, entry] of Object.entries(pins)) {
    if (entry && entry.flockId != null && ids.has(String(entry.flockId))) {
      if (!next) next = { ...pins };
      delete next[key];
    }
  }
  return next || pins;
}

/** Drop every pin not heard from for longer than `maxAgeMs`. */
export function withoutStalePins(pins, now = Date.now(), maxAgeMs = PIN_STALE_AFTER_MS) {
  if (!pins) return pins;
  let next = null;
  for (const [key, entry] of Object.entries(pins)) {
    const heard = Number(entry && (entry.receivedAt != null ? entry.receivedAt : entry.timestamp));
    if (!Number.isFinite(heard) || now - heard > maxAgeMs) {
      if (!next) next = { ...pins };
      delete next[key];
    }
  }
  return next || pins;
}
