/** The intent that rides on a shared position, and the arithmetic behind "about 8 min". */

export const TRAVEL_INTENTS = Object.freeze(['omw', 'need_ride']);
export const TRAVEL_MODES = Object.freeze(['walk', 'drive', 'transit']);
export const MAX_SEATS = 8;

const ROAD_FACTOR = 1.3;
const SPEED_KMH = Object.freeze({ walk: 4.8, drive: 28, transit: 18 });

export const MODE_LABEL = Object.freeze({ walk: 'walking', drive: 'driving', transit: 'on transit' });

export const isTravelIntent = (v) => typeof v === 'string' && TRAVEL_INTENTS.includes(v);
export const isTravelMode = (v) => typeof v === 'string' && TRAVEL_MODES.includes(v);

/** Empty for a plain share. */
export function travelFields(travel) {
  if (!travel || typeof travel !== 'object') return {};
  const out = {};
  if (isTravelIntent(travel.intent)) out.intent = travel.intent;
  if (isTravelMode(travel.mode)) out.mode = travel.mode;
  if (out.mode === 'drive') {
    // Strict, like the server: '2' is not a seat count.
    const n = travel.seats;
    if (Number.isInteger(n) && n >= 0 && n <= MAX_SEATS) out.seats = n;
  }
  return out;
}

export function etaMinutes(distanceKm, mode) {
  if (distanceKm == null) return null;
  const d = Number(distanceKm);
  const speed = SPEED_KMH[mode];
  if (!Number.isFinite(d) || d < 0 || !speed) return null;
  return (d * ROAD_FACTOR) / speed * 60;
}

export function formatEta(minutes) {
  if (minutes == null) return null;
  const m = Number(minutes);
  if (!Number.isFinite(m) || m < 0) return null;
  if (m < 1) return 'under a minute';
  const whole = Math.round(m);
  if (whole < 60) return `about ${whole} min`;
  const hrs = Math.floor(whole / 60);
  const rest = whole % 60;
  return rest === 0 ? `about ${hrs} hr` : `about ${hrs} hr ${rest} min`;
}
