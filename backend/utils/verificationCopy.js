// What an unverified venue owner is told, written ONCE.

// A surface every plan reaches uses the live-number pair below.
const REASON_NOT_REQUESTED = 'Not verified yet. Request verification and we confirm you own this venue by hand. Forecasts turn on once that clears.';
const REASON_PENDING = 'Verification requested. We confirm ownership by hand, and forecasts turn on once that clears. Nothing more is needed from you.';

/**
 * The sentence served wherever a Roost feature is withheld for lack of verification (see
 * the note above for why only there).
 */
function unverifiedReason(profile) {
  return profile && profile.verification_requested_at ? REASON_PENDING : REASON_NOT_REQUESTED;
}

const LIVE_NUMBER_NOT_REQUESTED = 'Setting a live number needs a verified venue. Request verification and we confirm ownership by hand.';
const LIVE_NUMBER_PENDING = 'Your verification request is in. We confirm ownership by hand, and setting a live number turns on once that clears.';

function liveNumberRefusal(profile) {
  return profile && profile.verification_requested_at ? LIVE_NUMBER_PENDING : LIVE_NUMBER_NOT_REQUESTED;
}

// Every user-visible string this module can emit, for the standing copy walk.
function __copyStrings() {
  return [REASON_NOT_REQUESTED, REASON_PENDING, LIVE_NUMBER_NOT_REQUESTED, LIVE_NUMBER_PENDING];
}

module.exports = {
  unverifiedReason,
  liveNumberRefusal,
  REASON_NOT_REQUESTED,
  REASON_PENDING,
  LIVE_NUMBER_NOT_REQUESTED,
  LIVE_NUMBER_PENDING,
  __copyStrings,
};
