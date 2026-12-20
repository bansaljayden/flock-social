// invites_friends_only TRUE: only an accepted friend can add the account to a plan or
// relay a plan invite to it.

const { ageFromDob } = require('./age');

const ADULT_AGE = 18;

// Off until both things above are done. Declared on this one line, which the
// test reads to compile its switched-on copy of this file.
const MINOR_SAFER_DEFAULTS = false;

/** True only when a stored date of birth makes the account under 18 today. */
function knownMinor(dob, now = new Date()) {
  const age = ageFromDob(dob, now);
  return age !== null && age < ADULT_AGE;
}

/**
 * `row` carries invites_friends_only, show_in_suggestions and date_of_birth; the date of
 * birth is not looked at while the constant is off.
 */
function effectiveSettings(row, now = new Date()) {
  const minor = MINOR_SAFER_DEFAULTS && knownMinor(row ? row.date_of_birth : null, now);
  const friendsOnly = typeof row?.invites_friends_only === 'boolean' ? row.invites_friends_only : minor;
  const suggested = typeof row?.show_in_suggestions === 'boolean' ? row.show_in_suggestions : !minor;
  return { invitesFrom: friendsOnly ? 'friends' : 'everyone', showInSuggestions: suggested };
}

const SQL_IDENTIFIER = /^[a-z_][a-z0-9_]*$/i;
const SQL_PLACEHOLDER = /^\$[1-9][0-9]*$/;
// The UTC calendar date, the "today" utils/age.js reads. A test may pass a
// bound date instead (`$4::date`), so a leap day can be checked on any day.
const UTC_TODAY_SQL = "(NOW() AT TIME ZONE 'UTC')::date";
const DATE_PLACEHOLDER = /^\$[1-9][0-9]*::date$/;

function identifier(value, what) {
  if (typeof value !== 'string' || !SQL_IDENTIFIER.test(value)) {
    throw new Error(`invitesAndSuggestions: ${what} must be a bare SQL identifier`);
  }
  return value;
}

function placeholder(value, what) {
  if (typeof value !== 'string' || !SQL_PLACEHOLDER.test(value)) {
    throw new Error(`invitesAndSuggestions: ${what} must be a bind placeholder like "$2"`);
  }
  return value;
}

function today(value) {
  if (value === undefined) return UTC_TODAY_SQL;
  if (typeof value !== 'string' || !DATE_PLACEHOLDER.test(value)) {
    throw new Error('invitesAndSuggestions: today must be a bound date like "$4::date"');
  }
  return value;
}

/** TRUE when `alias`'s stored date of birth makes it under 18, FALSE otherwise (never NULL). */
function knownMinorSql(alias, { asOf } = {}) {
  const a = identifier(alias, 'alias');
  return `(${a}.date_of_birth IS NOT NULL AND ${a}.date_of_birth > (${today(asOf)} - INTERVAL '18 years'))`;
}

// The alias and asOf are checked either way, so a fragment refused with the constant on
// is refused with it off.
function ageDefaultSql(alias, opts) {
  const minor = knownMinorSql(alias, opts);
  return MINOR_SAFER_DEFAULTS ? minor : 'FALSE';
}

/** The account's choice, else the default (ageDefaultSql). Never NULL. */
function invitesFriendsOnlySql(alias, opts) {
  const a = identifier(alias, 'alias');
  return `COALESCE(${a}.invites_friends_only, ${ageDefaultSql(a, opts)})`;
}

/** The account's choice, else the default (ageDefaultSql). Never NULL. */
function showInSuggestionsSql(alias, opts) {
  const a = identifier(alias, 'alias');
  return `COALESCE(${a}.show_in_suggestions, NOT ${ageDefaultSql(a, opts)})`;
}

// An accepted friendship between the account and the other person, in either direction.
function friendsWithSql(alias, other) {
  const a = identifier(alias, 'alias');
  const o = placeholder(other, 'other');
  return `EXISTS (SELECT 1 FROM friendships reach_f WHERE reach_f.status = 'accepted' AND ((reach_f.requester_id = ${o} AND reach_f.addressee_id = ${a}.id) OR (reach_f.requester_id = ${a}.id AND reach_f.addressee_id = ${o})))`;
}

/** May the person in `inviter` add the account `alias` to a plan? */
function acceptsInvitesFromSql(alias, inviter, opts) {
  return `(${invitesFriendsOnlySql(alias, opts)} IS NOT TRUE OR ${friendsWithSql(alias, inviter)})`;
}

/** May the account `alias` be suggested to the person in `viewer`? */
function suggestableToSql(alias, viewer, opts) {
  return `(${showInSuggestionsSql(alias, opts)} IS NOT FALSE OR ${friendsWithSql(alias, viewer)})`;
}

module.exports = {
  MINOR_SAFER_DEFAULTS,
  ADULT_AGE,
  knownMinor,
  effectiveSettings,
  knownMinorSql,
  invitesFriendsOnlySql,
  showInSuggestionsSql,
  acceptsInvitesFromSql,
  suggestableToSql,
};
