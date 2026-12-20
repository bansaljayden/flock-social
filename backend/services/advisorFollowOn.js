// A typed question that only makes sense after the last answer.

const { normalizeOwnerText } = require('./ownerWords');
const roostPlaybook = require('./roostPlaybook');

const PREVIOUS_KEYS = Object.freeze(['question', 'intentId', 'tactics']);
const MAX_PREVIOUS_TACTICS = 6;
const TACTIC_IDS = Object.freeze(new Set(roostPlaybook.tactics.map((t) => t.id)));

const LEAD_IN = '(?:(?:ok(?:ay)?|cool|thanks|thank\\s+you|thx|got\\s+it|hmm+|and|so|alright|right|sure|nice|great|yeah|yes|no|nah|good|perfect|interesting|makes\\s+sense)[\\s,.!]+)*';

const ELSE = new RegExp(`^${LEAD_IN}(?:what\\s+else|anything\\s+else|any\\s+other\\s+(?:ideas?|options?|moves?|ways?|suggestions?)|other\\s+(?:ideas?|options?|moves?|suggestions?)|another\\s+(?:idea|option|move|one|way|suggestion)|something\\s+else|(?:any\\s+)?more\\s+ideas|give\\s+me\\s+(?:another(?:\\s+one)?|more|something\\s+else)|(?:i|we)\\s+(?:already\\s+)?(?:tried|do|did|have\\s+done|have\\s+tried)\\s+(?:that|this|it)(?:\\s+already)?|(?:that|this|it)\\s+(?:won'?t|doesn'?t|didn'?t|wouldn'?t)\\s+work(?:\\s+(?:for\\s+us|for\\s+me|here))?)(?:[\\s,]+(?:can|could|should|would)\\s+(?:i|we)\\s+(?:do|try))?[\\s?.!]*$`);

const DAY_WORDS = '(?:mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|saturdays?|sundays?|weekends?|weekdays?|weeknights?|tonight|tomorrow|today|yesterday|last\\s+night)';
const PART_WORDS = '(?:breakfast|brunch|lunch|dinner|mornings?|afternoons?|evenings?|late\\s+nights?|happy\\s+hour)';
const DAY = new RegExp(`\\b${DAY_WORDS}\\b`);
const PART = new RegExp(`\\b${PART_WORDS}\\b`);
const SWAP = new RegExp(`^${LEAD_IN}(?:(?:and\\s+)?(?:what|how)\\s+about|and|same\\s+(?:for|with)|now|what\\s+if\\s+it'?s)\\s+(?:on\\s+|for\\s+|at\\s+|in\\s+the\\s+|the\\s+)?(${DAY_WORDS}|${PART_WORDS})[\\s?.!]*$`);

/** Check the `previous` a client sent. */
function readPrevious(raw, { sanitize, isIntent }) {
  if (raw === undefined) return { ok: true, previous: null };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false };
  const keys = Object.keys(raw);
  if (!keys.includes('question') || keys.some((k) => !PREVIOUS_KEYS.includes(k))) return { ok: false };
  const clean = sanitize(raw.question);
  if (!clean || !clean.ok) return { ok: false };
  // The wrong TYPE is still a bad request.
  let intentId = null;
  if (raw.intentId !== undefined && raw.intentId !== null) {
    if (typeof raw.intentId !== 'string') return { ok: false };
    intentId = isIntent(raw.intentId) ? raw.intentId : null;
  }
  let tactics = [];
  if (raw.tactics !== undefined) {
    if (!Array.isArray(raw.tactics) || raw.tactics.length > MAX_PREVIOUS_TACTICS) return { ok: false };
    if (raw.tactics.some((id) => typeof id !== 'string')) return { ok: false };
    tactics = [...new Set(raw.tactics.filter((id) => TACTIC_IDS.has(id)))];
  }
  return { ok: true, previous: { question: clean.text, intentId, tactics } };
}

function kindOf(word) {
  if (DAY.test(word)) return 'day';
  if (PART.test(word)) return 'part';
  return null;
}

// "How do I fill Tuesdays" + "what about Wednesdays" is "how do I fill Wednesdays".
function swapInto(question, word) {
  const kind = kindOf(word);
  const text = normalizeOwnerText(question);
  const same = kind === 'day' ? DAY : PART;
  if (same.test(text)) return text.replace(same, word);
  const joint = kind === 'day' && !/^(?:tonight|tomorrow|today|yesterday|last night)$/.test(word) ? 'on' : kind === 'day' ? '' : 'at';
  return `${text.replace(/[\s?.!]+$/, '')} ${joint ? `${joint} ` : ''}${word}`.replace(/\s+/g, ' ');
}

/** What the owner is asking, read with the turn before it. */
function followOn(question, previous, { maxChars, sanitize }) {
  const asIs = { question, kind: null, exclude: [], previous: null };
  if (!previous) return asIs;
  // A question built here goes through the same sanitiser as anything typed.
  const ready = (text) => {
    const clean = sanitize(text);
    return clean && clean.ok && clean.text.length <= maxChars ? clean.text : null;
  };
  const said = normalizeOwnerText(question).trim();
  if (ELSE.test(said)) {
    const both = ready(`${previous.question} ${question}`) || ready(previous.question);
    if (both) return { question: both, kind: 'else', exclude: previous.tactics, previous };
    return asIs;
  }
  const swap = SWAP.exec(said);
  if (swap) {
    const swapped = ready(swapInto(previous.question, swap[1].replace(/\s+/g, ' ')));
    if (swapped) return { question: swapped, kind: 'swap', exclude: [], previous };
  }
  return asIs;
}

module.exports = {
  readPrevious,
  followOn,
  MAX_PREVIOUS_TACTICS,
};
