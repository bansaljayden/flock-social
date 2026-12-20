// Venue intake — the fuller registration form, defined ONCE.

const { body } = require('express-validator');
const { scalarOnly, freeText } = require('./shape');

// int2 is the ceiling on four of these columns and int4 on capacity.
const BOUNDS = {
  capacity: { min: 1, max: 20000 },
  largestWalkinGroup: { min: 1, max: 200 },
  typicalDwellMinutes: { min: 10, max: 600 },
  typicalSpendPerPerson: { min: 1, max: 1000 },
};

const MAX_EVENT_NOTE = 120;
const MAX_ANCHOR_NOTE = 200;
const MAX_QUIRKS = 1000;
const MAX_ANCHOR_TYPES = 6;

const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

const SERVICE_STYLES = [
  'seated_table',    // hosted, they sit you
  'counter_order',   // order at the counter, sit anywhere
  'bar_standing',    // mostly standing, order at the bar
  'mixed',
];

const RESERVATION_POLICIES = [
  'walk_in_only',
  'reservations_accepted',
  'reservations_required',
];

// The restriction, not the schedule. `age_restricted_after` says when it
// starts; null there means it applies all day.
const AGE_POLICIES = ['all_ages', 'eighteen_plus', 'twenty_one_plus'];

// What is NEXT DOOR, in the only vocabulary that is useful: a kind of demand event whose
// calendar somebody can go and look up.
const ANCHOR_TYPES = [
  'stadium_arena',
  'college_campus',
  'transit_hub',
  'office_district',
  'theater_music_hall',
  'hotel_cluster',
  'beach_boardwalk',
  'nightlife_strip',
  'highway_stop',
  'hospital',
  'shopping_center',
];

// 24-hour HH:MM. Not a TIME column (see migration 030), so the shape is this
// regex's job and nothing else's.
const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

// ─── Rule builders ───────────────────────────────────────────────────────────

// '' means "leave it alone" on this router — every field below is spelled into a COALESCE
// and a client that round-trips a blank must not 400.
const optionalEnum = (field, label, allowed) =>
  scalarOnly(body(field).optional({ nullable: true }), label).trim()
    .custom((v) => v === '' || allowed.includes(v))
    .withMessage(`${label} must be one of: ${allowed.join(', ')}`);

const optionalInt = (field, label, { min, max }) =>
  scalarOnly(body(field).optional({ nullable: true }), label)
    .custom((v) => {
      if (v === '' || v === null || v === undefined) return true;
      // Bounded on BOTH ends for the venueDashboard.js reason — an unbounded max is a
      // 22003 from Postgres, i.e. a 500 for a plainly bad request.
      if (typeof v === 'boolean') return false;
      const n = Number(v);
      return Number.isInteger(n) && n >= min && n <= max;
    })
    .withMessage(`${label} must be a whole number between ${min} and ${max}`);

const optionalTime = (field, label) =>
  scalarOnly(body(field).optional({ nullable: true }), label).trim()
    .custom((v) => v === '' || HHMM_RE.test(v))
    .withMessage(`${label} must be a time like 21:30`);

const optionalBool = (field, label) =>
  scalarOnly(body(field).optional({ nullable: true }), label)
    .custom((v) => v === null || v === undefined || typeof v === 'boolean')
    .withMessage(`${label} must be yes or no`);

// A set, stored as an array.
const optionalSet = (field, label, allowed, max) =>
  body(field).optional({ nullable: true }).custom((v) => {
    if (!Array.isArray(v)) throw new Error(`${label} must be a list`);
    if (v.length > max) throw new Error(`Too many ${label} (max ${max})`);
    for (const item of v) {
      if (typeof item !== 'string' || !allowed.includes(item)) {
        throw new Error(`${label} must be chosen from the list`);
      }
    }
    return true;
  });

const optionalProse = (field, label, max) =>
  freeText(body(field).optional({ nullable: true }), label)
    .isLength({ max }).withMessage(`${label} is too long (max ${max} characters)`);

// The full chain, in one array, for both routes.
const intakeRules = [
  optionalInt('capacity', 'Capacity', BOUNDS.capacity),
  optionalEnum('serviceStyle', 'Service style', SERVICE_STYLES),
  optionalEnum('reservationPolicy', 'Reservation policy', RESERVATION_POLICIES),
  optionalInt('largestWalkinGroup', 'Largest walk-in group', BOUNDS.largestWalkinGroup),
  optionalInt('typicalDwellMinutes', 'Typical visit length', BOUNDS.typicalDwellMinutes),
  optionalInt('typicalSpendPerPerson', 'Typical spend per person', BOUNDS.typicalSpendPerPerson),
  optionalBool('hasOutdoorSeating', 'Outdoor seating'),
  optionalTime('kitchenLastOrder', 'Kitchen last order'),
  optionalTime('lastCall', 'Last call'),
  optionalEnum('agePolicy', 'Age policy', AGE_POLICIES),
  optionalTime('ageRestrictedAfter', 'Age restriction start time'),
  optionalSet('eventNights', 'event nights', WEEKDAYS, WEEKDAYS.length),
  optionalProse('eventNote', 'What runs on those nights', MAX_EVENT_NOTE),
  optionalSet('ownerBusyNights', 'busy nights', WEEKDAYS, WEEKDAYS.length),
  optionalEnum('targetNight', 'Night you want fuller', WEEKDAYS),
  optionalSet('anchorTypes', 'nearby anchors', ANCHOR_TYPES, MAX_ANCHOR_TYPES),
  optionalProse('anchorNote', 'Nearby anchor detail', MAX_ANCHOR_NOTE),
  optionalProse('quirks', 'What a stranger would not guess', MAX_QUIRKS),
];

// The owner-typed strings, named once. The handler screens exactly these.
const INTAKE_TEXT_FIELDS = ['eventNote', 'anchorNote', 'quirks'];

// body key -> [column, coerce].
const COLUMNS = {
  capacity: ['capacity', (v) => Number(v)],
  serviceStyle: ['service_style', (v) => v],
  reservationPolicy: ['reservation_policy', (v) => v],
  largestWalkinGroup: ['largest_walkin_group', (v) => Number(v)],
  typicalDwellMinutes: ['typical_dwell_minutes', (v) => Number(v)],
  typicalSpendPerPerson: ['typical_spend_per_person', (v) => Number(v)],
  hasOutdoorSeating: ['has_outdoor_seating', (v) => v],
  kitchenLastOrder: ['kitchen_last_order', (v) => v],
  lastCall: ['last_call', (v) => v],
  agePolicy: ['age_policy', (v) => v],
  ageRestrictedAfter: ['age_restricted_after', (v) => v],
  eventNights: ['event_nights', (v) => orderedSet(v, WEEKDAYS)],
  eventNote: ['event_note', (v) => v],
  ownerBusyNights: ['owner_busy_nights', (v) => orderedSet(v, WEEKDAYS)],
  targetNight: ['target_night', (v) => v],
  anchorTypes: ['anchor_types', (v) => orderedSet(v, ANCHOR_TYPES)],
  anchorNote: ['anchor_note', (v) => v],
  quirks: ['quirks', (v) => v],
};

function orderedSet(list, order) {
  const present = new Set(list);
  return order.filter((k) => present.has(k));
}

const isEmptyValue = (v) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

/** Turn a request body into SET fragments for an UPDATE on venue_profiles. */
function buildIntakeSet(bodyIn, params) {
  const sets = [];
  const src = { ...(bodyIn && typeof bodyIn === 'object' && !Array.isArray(bodyIn) ? bodyIn : {}) };

  // The contradiction guard, applied to the INPUT rather than patched into the statement
  // afterwards.
  if (src.agePolicy === 'all_ages') src.ageRestrictedAfter = null;

  for (const [key, [column, coerce]] of Object.entries(COLUMNS)) {
    if (!Object.prototype.hasOwnProperty.call(src, key)) continue;
    const raw = src[key];
    const value = isEmptyValue(raw) ? null : coerce(raw);
    params.push(value);
    sets.push(`${column} = $${params.length}`);
  }

  return sets;
}

/** The columns this module owns, for a SELECT list or a test. */
const INTAKE_COLUMNS = Object.values(COLUMNS).map(([c]) => c);

module.exports = {
  intakeRules,
  buildIntakeSet,
  INTAKE_TEXT_FIELDS,
  INTAKE_COLUMNS,
  BOUNDS,
  MAX_EVENT_NOTE,
  MAX_ANCHOR_NOTE,
  MAX_QUIRKS,
  MAX_ANCHOR_TYPES,
  WEEKDAYS,
  SERVICE_STYLES,
  RESERVATION_POLICIES,
  AGE_POLICIES,
  ANCHOR_TYPES,
  HHMM_RE,
};
