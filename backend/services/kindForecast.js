// A reader of wordings can be talked past.

const KIND_FORECAST_SOURCE = 'category_pattern';

// What the owner reads, in those words, wherever Roost answers from it.
const KIND_FORECAST = "Flock's forecast for places like yours";

/** True for a fact that is Flock's forecast for places like this venue. */
function isKindForecast(fact) {
  return Boolean(fact) && fact.source === KIND_FORECAST_SOURCE;
}

/** True when a block's facts hold the card. */
function holdsCard(facts) {
  return (Array.isArray(facts) ? facts : []).some(isKindForecast);
}

const KIND_NOUN = '(?:places?|venues?|rooms?|spots?|bars?|pubs?|caf(?:e|\\u00e9)s?|coffee\\s+shops?|restaurants?|diners?|clubs?|nightclubs?|bakeries|bakery)';

// The words an answer built on the card opens with: the forecast, for places like this
// one.
const OPENS_WHOSE = new RegExp(`\\b(?:forecasts?|typical)\\s+for\\s+(?:a\\s+|an\\s+)?${KIND_NOUN}\\s+like\\s+(?:yours|you|this\\s+one)\\b`, 'i');

/** True when the text says, in the forecast's own words, whose forecast it is. */
function saysWhose(text) {
  return OPENS_WHOSE.test(String(text === null || text === undefined ? '' : text));
}

const LIKE_YOURS = new RegExp(`\\b${KIND_NOUN}\\s+(?:like|similar\\s+to|such\\s+as)\\s+(?:yours|you|this\\s+one)\\b`, 'gi');
const SECOND_PERSON = /\b(?:you|your|yours|you're|you've|you'll|youre)\b/i;
// The words that rank a day against the week, or name a forecast.
const RANKING = /\b(?:quiet(?:er|est)?|slow(?:er|est)?|dead(?:est)?|empt(?:y|ier|iest)|weak(?:er|est)|lowest|least\s+busy|busy|busi(?:er|est)|biggest|strong(?:er|est)|fullest|highest|peak(?:s|ed|ing)?|packed|lull|(?:best|worst|top|big)\s+(?:day|night|evening)s?|forecasts?|pattern|curve|history)\b/i;

function ownsCard(sentence) {
  const s = String(sentence === null || sentence === undefined ? '' : sentence).replace(LIKE_YOURS, ' ');
  return SECOND_PERSON.test(s) && RANKING.test(s);
}

// The playbook writes its moves for the venue's own week: "Give your slowest day one
// recurring reason to visit".
const QUIET_DAY_PHRASE = /\byour\s+(?:own\s+)?(?:quietest|slowest|quiet|slow|weakest|deadest|emptiest)\s+(day|night|evening)(s?)\b/gi;

/** The playbook's copy with its "your slowest day" naming `day` instead. */
function unownDays(text, day) {
  const s = String(text === null || text === undefined ? '' : text);
  if (typeof day !== 'string' || !day) return s;
  return s.replace(QUIET_DAY_PHRASE, (m, noun, plural) => (plural ? `${noun}s like ${day}` : day));
}

/** A playbook move as the payload carries it ({move, why, example, watch}), renamed the same way. */
function unownPlay(play, day) {
  if (!play || typeof play !== 'object') return play;
  return Object.fromEntries(Object.entries(play).map(([k, v]) => [k, typeof v === 'string' ? unownDays(v, day) : v]));
}

/** The weekday of the card's quietest day in `facts`, or null. */
function cardQuietDay(facts) {
  let low = null;
  for (const f of Array.isArray(facts) ? facts : []) {
    if (!isKindForecast(f) || !f.value || typeof f.value.weekday !== 'string') continue;
    // Today beside the week, away from its quiet end, is no quiet day
    // (besideWeek below).
    if (f.quietEnd === false) continue;
    const score = Number(f.value.peakScore);
    if (!Number.isFinite(score)) continue;
    if (!low || score < low.score) low = { score, weekday: f.value.weekday };
  }
  return low ? low.weekday : null;
}

function besideCard(text, facts) {
  const day = cardQuietDay(facts);
  return day ? unownDays(text, day) : text;
}

// The note says the same to the phrasing model.
const BESIDE_WEEK_NOTE = 'This is today. The other days are the week ahead, which starts tomorrow, so today is not ranked against them.';

/** Today's entry on the card, as a block carries it beside the card's week. */
function besideWeek(fact, { quietEnd = null } = {}) {
  return {
    ...fact,
    note: [fact.note, BESIDE_WEEK_NOTE].filter(Boolean).join(' '),
    ...(typeof quietEnd === 'boolean' ? { quietEnd } : {}),
  };
}

// The same note tells the phrasing model, and every reader of besideWeek's mark reads
// this one too (isBesideWeek).
const BESIDE_NIGHT_NOTE = 'This is tonight, the night still running. The other days are the seven days from today, so tonight is not ranked against them.';

/** Tonight's entry, the night still running, as a block carries it beside the calendar's week. */
function besideNight(fact) {
  return { ...fact, note: [fact.note, BESIDE_NIGHT_NOTE].filter(Boolean).join(' ') };
}

/** True for the night still running handed over beside the calendar's week (besideNight). */
function isBesideNight(fact) {
  return Boolean(fact) && typeof fact.note === 'string' && fact.note.includes(BESIDE_NIGHT_NOTE);
}

/** True for today's entry handed over beside the card's week (besideWeek), or tonight beside the calendar's (besideNight). */
function isBesideWeek(fact) {
  return Boolean(fact) && typeof fact.note === 'string' && (fact.note.includes(BESIDE_WEEK_NOTE) || fact.note.includes(BESIDE_NIGHT_NOTE));
}

// Blunt on purpose, like the rules above: a false alarm costs wording, and the template
// is today's true line.
const SUPERLATIVE = '(?:quietest|slowest|busiest|biggest|smallest|lowest|highest|strongest|weakest|deadest|emptiest|fullest|best|worst)';
const COMPARATIVE = '(?:quieter|slower|busier|bigger|smaller|lower|higher|stronger|weaker|deader|emptier|fuller|better|worse)';
const RANK_WORD = `(?:${SUPERLATIVE}|${COMPARATIVE}|top|peak|(?:most|least)\\s+(?:busy|crowded|packed|quiet|full|popular))`;
const DAY_NOUN = '(?:day|night|evening|weekday|weeknight)s?';
const WEEKDAY_NAME = '(?:mon|tues|wednes|thurs|fri|satur|sun)days?';
const RANKED_DAY = new RegExp(`\\b${RANK_WORD}\\s+(?:[a-z']+\\s+){0,2}?${DAY_NOUN}\\b`, 'i');
const WEEKS_RANK = new RegExp(`\\bweek'?s\\s+(?:[a-z']+\\s+)?${RANK_WORD}\\b`, 'i');
const OVER_THE_WEEK = new RegExp(`\\b${SUPERLATIVE}\\b[^.!?]*?\\b(?:(?:of|in)\\s+the\\s+week|(?:this|all)\\s+week)\\b`, 'i');
const THAN_OTHER_DAYS = new RegExp(`\\b${COMPARATIVE}\\s+than\\s+(?:[a-z']+\\s+){0,3}?(?:${WEEKDAY_NAME}|${DAY_NOUN}|usual|normal|average|typical|rest|others?|most|any|week|weekend|yesterday|tomorrow|today|tonight)\\b`, 'i');
const STANDS_FOR_DAY = new RegExp(`\\bthe\\s+(?:[a-z']+\\s+)?${SUPERLATIVE}(?=\\s*(?:[.,;:!?)]|$))`, 'i');

/** True when `sentence` ranks a day against other days (above). */
function ranksToday(sentence) {
  const s = String(sentence === null || sentence === undefined ? '' : sentence);
  return [RANKED_DAY, WEEKS_RANK, OVER_THE_WEEK, THAN_OTHER_DAYS, STANDS_FOR_DAY].some((re) => re.test(s));
}

module.exports = {
  KIND_FORECAST_SOURCE,
  KIND_FORECAST,
  isKindForecast,
  holdsCard,
  saysWhose,
  ownsCard,
  unownDays,
  unownPlay,
  cardQuietDay,
  besideCard,
  BESIDE_WEEK_NOTE,
  besideWeek,
  isBesideWeek,
  BESIDE_NIGHT_NOTE,
  besideNight,
  isBesideNight,
  ranksToday,
};
