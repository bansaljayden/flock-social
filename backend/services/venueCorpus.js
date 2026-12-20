// Corpus membership — is this claimed venue in the data the model runs on?

const pool = require('../config/database');
const { isPlaceIdShaped } = require('../utils/places');

// A full week of local hours, 7 days x 24.
const FULL_BASELINE_ROWS = 168;

// How long a stored answer is trusted before the next read refreshes it.
const CORPUS_TTL_MS = 24 * 60 * 60 * 1000;

const STATUSES = ['baselines', 'venue_only', 'absent', 'unknown'];

// Rows of this venue's own curve, counted.
function noteCurveRowsSeen(placeId) {
  try {
    require('./mlPredictor').noteCurveRowsSeen(placeId);
  } catch { /* the membership answer stands either way */ }
}

/** Look up corpus membership for a place id. */
async function checkCorpusMembership(placeId) {
  // Shape first, same predicate the rest of the app gates on. An unshaped id
  // cannot be in either table, and asking is a query spent on a certainty.
  if (!isPlaceIdShaped(placeId)) return { status: 'absent', baselineRows: 0 };

  try {
    const { rows } = await pool.query(
      `SELECT
         EXISTS (SELECT 1 FROM ml_venues WHERE google_place_id = $1) AS in_venues,
         (SELECT COUNT(*)::int FROM ml_venue_baselines WHERE google_place_id = $1) AS baseline_rows`,
      [placeId]
    );
    const row = rows[0] || {};
    const baselineRows = Number(row.baseline_rows) || 0;
    const status = baselineRows > 0 ? 'baselines' : (row.in_venues === true ? 'venue_only' : 'absent');
    if (baselineRows > 0) noteCurveRowsSeen(placeId);
    return { status, baselineRows };
  } catch (err) {
    console.error('Corpus membership check failed:', err.message);
    return null;
  }
}

/** True when this profile may be shown or sold model-backed intelligence. */
function hasModelBackedData(profile) {
  return !!profile && profile.corpus_status === 'baselines' && Number(profile.corpus_baseline_rows) > 0;
}

/** One sentence, for the dashboard and the end of onboarding, saying exactly what we have. */
function corpusSummary(profile) {
  const rows = Number(profile?.corpus_baseline_rows) || 0;
  switch (profile?.corpus_status) {
    case 'baselines':
      return rows >= FULL_BASELINE_ROWS
        ? 'We have a full week of crowd history for this venue.'
        : `We have crowd history for ${rows} of the ${FULL_BASELINE_ROWS} hours in a week here.`;
    case 'venue_only':
      return 'This venue is in our collection list but has no crowd history yet, so there is nothing to predict from.';
    case 'absent':
      return 'We have no crowd history for this venue. Your dashboard will show what happens in Flock, not a model forecast.';
    default:
      return 'We have not checked what crowd history we hold for this venue yet.';
  }
}

module.exports = {
  checkCorpusMembership,
  hasModelBackedData,
  corpusSummary,
  CORPUS_TTL_MS,
  FULL_BASELINE_ROWS,
  STATUSES,
};
