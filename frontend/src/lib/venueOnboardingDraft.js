/**
 * The venue signup, kept on the device while the owner is part way through.
 *
 * Venue onboarding is twelve steps, and the later ones ask for things an owner
 * goes and looks up: capacity, last call, the typical spend. Every answer lived
 * in App.js state and nowhere else, so leaving the app to check a number was
 * enough to lose them: iOS reclaims a backgrounded WebView, a browser tab gets
 * reloaded, and the owner came back to step zero with every box empty.
 *
 * The draft is written on every change while the screen is up, read once when
 * it next opens, and removed when Launch Dashboard saves the profile. It is
 * stored with the account id it belongs to and only given back to that
 * account, and the sign-out sweep in services/api.js clears it with every
 * other flock_* key. A draft older than DRAFT_MAX_AGE_MS is dropped instead of
 * restored: a month later the owner is better served by fresh questions than
 * by answers they no longer remember giving.
 *
 * Failure is quiet in both directions. Storage that throws or is full means no
 * draft, the way it was before this file; a stored value that does not parse,
 * or carries fields of the wrong type, is ignored field by field against the
 * blank form the caller passes in, so nothing restored can be a shape the
 * screen or the server's validator has not seen.
 */
import { lsGet, lsSet, lsRemove } from './storage';

export const VENUE_DRAFT_KEY = 'flock_venue_onboarding_draft';
export const DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
// The index of the last step in screens/VenueOnboarding.js, so a restored
// step can never point past the end. That screen is a lazy chunk, which is
// why the number lives here instead of being read off its steps array; a test
// (venueOnboardingDraft.test.js) counts the steps there and holds the two equal.
export const VENUE_ONBOARDING_LAST_STEP = 11;

// The form as it starts, a fresh object each call. The whole object is POSTed
// as-is (createVenueProfile), so every key here is a key the server validates.
// '' and [] and null all mean "not answered" and the server maps them to a
// NULL column, which is what lets an owner clear a field they filled in by
// mistake.
export function blankVenueOnboarding() {
  return {
    businessName: '', category: '', location: '', description: '', goals: [],
    // The room
    capacity: '', serviceStyle: '', hasOutdoorSeating: null,
    // Groups, which is what this app plans
    reservationPolicy: '', largestWalkinGroup: '', typicalDwellMinutes: '', typicalSpendPerPerson: '',
    // The clock the front door does not show
    kitchenLastOrder: '', lastCall: '', agePolicy: '', ageRestrictedAfter: '',
    // The week
    eventNights: [], eventNote: '', ownerBusyNights: [], targetNight: '',
    // The street
    anchorTypes: [], anchorNote: '',
    // The thing a stranger would not guess
    quirks: '',
  };
}

// Fields the form starts without but sets along the way. googlePlaceId is the
// pick on step 1, and the steps after it require it (canAdvance).
const EXTRA_STRING_FIELDS = ['googlePlaceId'];

function sameShape(blankValue, value) {
  if (Array.isArray(blankValue)) return Array.isArray(value) && value.every((v) => typeof v === 'string');
  if (blankValue === null) return value === null || typeof value === 'boolean';
  return typeof value === typeof blankValue;
}

export function saveVenueDraft(userId, step, data) {
  if (userId == null || !data || typeof data !== 'object') return false;
  return lsSet(VENUE_DRAFT_KEY, JSON.stringify({ userId: String(userId), step, data, savedAt: Date.now() }));
}

// The draft for this account, or null. `blank` is the form's starting object;
// `lastStep` the index of the final step.
export function readVenueDraft(userId, blank, lastStep, now = Date.now()) {
  if (userId == null || !blank) return null;
  let draft;
  try {
    draft = JSON.parse(lsGet(VENUE_DRAFT_KEY) || 'null');
  } catch (_) {
    return null;
  }
  if (!draft || typeof draft !== 'object' || draft.userId !== String(userId)) return null;
  if (typeof draft.savedAt !== 'number' || now - draft.savedAt > DRAFT_MAX_AGE_MS) return null;
  const stored = draft.data && typeof draft.data === 'object' ? draft.data : {};
  const data = {};
  Object.keys(blank).forEach((key) => {
    if (Object.prototype.hasOwnProperty.call(stored, key) && sameShape(blank[key], stored[key])) data[key] = stored[key];
  });
  EXTRA_STRING_FIELDS.forEach((key) => {
    if (typeof stored[key] === 'string') data[key] = stored[key];
  });
  let step = Number.isInteger(draft.step) ? Math.min(Math.max(draft.step, 0), lastStep) : 0;
  // Past step 1 only with a venue picked, the same rule Continue enforces.
  if (!data.googlePlaceId) step = Math.min(step, 1);
  return { step, data };
}

export function clearVenueDraft() {
  return lsRemove(VENUE_DRAFT_KEY);
}
