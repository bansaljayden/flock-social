/**
 * "The same place" allows the ten metres a live share lets the map lag behind the fix,
 * and stays well inside the kilometre the server rounds the position to.
 */

// About 110 m north to south: the same place, for this purpose.
const SAME_PLACE_DEG = 0.001;
// Older than a day reads as a day. Stale either way, and inside what the
// server accepts.
const MAX_AGE_SEC = 24 * 60 * 60;

export function birdieLocationAgeSec(location, fix, now = Date.now()) {
  if (!location || !fix) return null;
  const values = [location.lat, location.lng, fix.lat, fix.lng, fix.at, now];
  if (!values.every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
  if (Math.abs(fix.lat - location.lat) > SAME_PLACE_DEG || Math.abs(fix.lng - location.lng) > SAME_PLACE_DEG) return null;
  const age = Math.floor((now - fix.at) / 1000);
  if (age < 0) return null;
  return Math.min(age, MAX_AGE_SEC);
}
