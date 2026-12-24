/**
 * A blank box asks a person to invent a question; a suggestion they can tap is recognised
 * instead of recalled.
 */
import { nightsBetween } from './nestTime';

const CROWD_READ_HOURS = 12;
const asTime = (v) => {
  if (!v) return null;
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? t : null;
};
const hasPlace = (f) => !!f.venue && f.venue !== 'TBD';

export const SPOT_TONIGHT = 'Pick a spot for tonight';
export const BILL = 'How do I split a bill?';
export const WHATS_ON = "What's on tonight?";
export const BUSY_NOW = "Where's busy right now?";
export const HEAD_OUT = 'When should we head out?';
const isSpot = (text) => /^Pick a spot for /.test(text);

function crowdWhen(at, now) {
  const nights = nightsBetween(now, new Date(at));
  if (nights === 1) return 'tomorrow';
  const h = new Date(at).getHours();
  return h >= 17 || h < 4 ? 'tonight' : 'today';
}

export function birdieChips({ liveFlocks = [], now = new Date(), outOfChirps = false } = {}) {
  if (outOfChirps) return [];
  const n = now instanceof Date ? now : new Date(now);
  const nowMs = n.getTime();
  const hour = n.getHours();
  // From midnight to 4 AM the Nest does not suggest going out.
  if (hour < 4) return [BILL];
  const list = (Array.isArray(liveFlocks) ? liveFlocks : []).filter((f) => f && !f.timePassed);
  const out = [];
  const add = (text) => { if (text && !out.includes(text)) out.push(text); };

  // 1. A crowd read Birdie can actually give: a plan at a known place,
  //    starting within the next 12 hours.
  const soon = list
    .filter((f) => f.venueId && hasPlace(f))
    .map((f) => ({ f, at: asTime(f.eventTime) }))
    .filter(({ at }) => at != null && at > nowMs && at - nowMs <= CROWD_READ_HOURS * 3600 * 1000)
    .sort((a, b) => a.at - b.at)[0];
  const crowd = soon ? `How busy is ${soon.f.venue} ${crowdWhen(soon.at, n)}?` : null;
  add(crowd);

  // 2. A plan tonight: when to leave for it.
  const tonight = list.some((f) => asTime(f.eventTime) != null && nightsBetween(n, f.eventTime) === 0);
  if (tonight) add(HEAD_OUT);

  // 3. A plan still choosing its place.
  const placeless = list.find((f) => !hasPlace(f));
  const placelessSpot = placeless ? `Pick a spot for ${placeless.name}` : null;
  add(placelessSpot);

  // 4. Nothing on tonight.
  if (!tonight) {
    add(SPOT_TONIGHT);
    add(WHATS_ON);
  }

  // 5. The evening's open question.
  if (hour >= 16) add(BUSY_NOW);

  // 6. Always a question that is not about going out.
  add(BILL);

  const [first] = out;
  // After a crowd question, a spot: picking a place stays one tap away.
  if (first === crowd) return [first, placelessSpot || SPOT_TONIGHT];
  // Never a second "Pick a spot" under a first one.
  const second = out.slice(1).find((text) => !(isSpot(first) && isSpot(text)));
  return second ? [first, second] : [first];
}

/**
 * The full chat's suggestions, one tap from the Nest (its Open the full chat and Earlier
 * in this chat both open it).
 */
export function fullChatChips(now = new Date()) {
  const n = now instanceof Date ? now : new Date(now);
  if (!Number.isNaN(n.getTime()) && n.getHours() < 4) return [BILL];
  return [WHATS_ON, SPOT_TONIGHT, BUSY_NOW, BILL];
}
