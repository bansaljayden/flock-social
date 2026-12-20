// Monday venue digest: the email rendering, and nothing else.
const { escapeHtml, baseWebUrl } = require('../services/emailService');
const { KIND_FORECAST, isKindForecast, saysWhose } = require('../services/kindForecast');

// A card id this file has never met renders in the recap, in the order the fact engine
// sent it, rather than being dropped on the floor.
const HEADS_UP_CARD_IDS = ['around_you', 'week_ahead'];
const RECAP_CARD_IDS = ['last_night_verdict', 'readings_vs_estimates', 'listing_read_back'];

// The block that opens the email, whatever else is in the stack.
const LEAD_CARD_ID = 'last_night_verdict';

// The dashboard is where a refusal-with-a-path earns its screen; a weekly email restating
// what Flock cannot say is nagware.
function cardsForTier(cards, tier) {
  const list = Array.isArray(cards)
    ? cards.filter((c) => c && Array.isArray(c.facts) && c.status !== 'locked' && c.status !== 'refused')
    : [];
  if (tier === 'pro' || tier === 'premium') return list;
  return [];
}

// The wording stays the fact engine's hedged label; only placement changes.
function factGateFires(fact) {
  if (!fact || fact.status === 'refused' || !fact.value || typeof fact.value !== 'object') return false;
  if (fact.id === 'kitchen_vs_peak') return fact.value.peakAtOrAfterLastOrder === true;
  if (fact.id === 'busy_days_agreement') {
    return Array.isArray(fact.value.sharedDays) && fact.value.sharedDays.length === 0
      && Array.isArray(fact.value.curveSays) && fact.value.curveSays.length > 0;
  }
  return false;
}

function splitAnomaly(cards) {
  const idx = cards.findIndex((c) => c.id !== LEAD_CARD_ID
    && (c.status === 'anomaly' || c.facts.some(factGateFires)));
  if (idx === -1) return { anomaly: null, rest: cards };
  const anomaly = cards[idx];
  return { anomaly, rest: cards.filter((_, i) => i !== idx) };
}

function sortForAudit(cards) {
  const bucket = (c) => {
    if (c.id === LEAD_CARD_ID) return -1;
    return HEADS_UP_CARD_IDS.includes(c.id) ? 1 : 0;
  };
  // Stable: the verdict, then the rest of the recap, then heads-up, original
  // order inside each bucket.
  return cards
    .map((c, i) => [bucket(c), i, c])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1])
    .map((x) => x[2]);
}

// It reads "Aug 19", not "2026-08-19". advisorFacts.js already exports
// shortDate for exactly this, and its own comment says why: "a date helper that
// lives in one of three files that all print dates is a raw ISO string waiting
// to reappear in the other two". It reappeared here. Every fact the engine
// builds sets `asOf: now.toISOString()`, so every line in every digest carried
// a database-shaped date in a sentence a bar owner reads on a Monday morning,
// while the SAME dates inside the fact labels were formatted properly, so one
// line could read "Your highest reading on Aug 17 ... (your reading,
// 2026-08-19)".
let shortDateFn;
function shortDate(value) {
  if (shortDateFn === undefined) {
    try {
      // eslint-disable-next-line global-require
      shortDateFn = require('../services/advisorFacts').shortDate || null;
    } catch (err) {
      shortDateFn = null;
    }
  }
  return shortDateFn ? shortDateFn(value) : value;
}

function factAsOf(asOf) {
  if (typeof asOf !== 'string' || !asOf.trim()) return '';
  const m = asOf.match(/^(\d{4}-\d{2}-\d{2})(?:T|$)/);
  if (m) return shortDate(m[1]);
  return asOf.trim().replace(/\d{4}-\d{2}-\d{2}/g, (d) => shortDate(d));
}

// The fact engine's source vocabulary, worded for a person.
const SOURCE_WORDS = {
  owner_report: 'your reading',
  intake: 'from your intake',
  arithmetic: 'arithmetic on your numbers',
  model_holdout: 'forecast',
  model_unverified_axis: 'forecast',
  category_pattern: "Flock's forecast for places like yours",
  user_reports: 'user reports',
  served_prediction: 'served estimates',
  google_baseline: 'your Google profile',
  votes: 'group votes',
  events: 'Ticketmaster',
  weather: 'weather service',
  table_sensor: 'your table sensor',
  // The money move's move (services/advisorMoneyMove.js).
  roost_playbook: 'Roost playbook',
};

function sourceWord(source) {
  if (typeof source !== 'string' || !source.trim()) return '';
  return SOURCE_WORDS[source] || source;
}

// The forecast's own closing words on a day's label ("..., at 51 on our 0 to 100 index,
// in Flock's forecast for places like yours.").
const KIND_FORECAST_CLAUSE = `, in ${KIND_FORECAST}.`;

function factSentence(fact, { underNote = false } = {}) {
  if (!fact || fact.status === 'refused') return null;
  const own = typeof fact.label === 'string' ? fact.label.trim() : fact.label;
  const label = underNote && typeof own === 'string' && own.endsWith(KIND_FORECAST_CLAUSE)
    ? `${own.slice(0, -KIND_FORECAST_CLAUSE.length)}.`
    : fact.label;
  const worded = [label, fact.note]
    .filter((s) => typeof s === 'string' && s.trim())
    .map((s) => s.trim())
    .join(' ');
  return worded
    || (typeof fact.text === 'string' && fact.text.trim() ? fact.text.trim() : '')
    || (fact.value == null || typeof fact.value === 'object' ? '' : String(fact.value))
    || null;
}

function factLineText(fact, { chip = true } = {}) {
  const sentence = factSentence(fact, { underNote: !chip });
  if (!sentence) return null;
  if (!chip) return sentence;
  if (isKindForecast(fact) && saysWhose(sentence)) {
    const when = factAsOf(fact.asOf);
    return when ? `${sentence} (as of ${when})` : sentence;
  }
  const chips = [sourceWord(fact.source), factAsOf(fact.asOf)].filter(Boolean).join(', ');
  return chips ? `${sentence} (${chips})` : sentence;
}

// Null for every other section, which keeps its notes line by line.
function sectionNote(card) {
  const shown = (card.facts || []).filter((f) => factSentence(f));
  if (!shown.length || !shown.every(isKindForecast)) return null;
  const latest = shown
    .map((f) => (typeof f.asOf === 'string' && /^\d{4}-\d{2}-\d{2}/.test(f.asOf) ? f.asOf : null))
    .filter(Boolean)
    .sort()
    .pop();
  return latest ? `${KIND_FORECAST}, as of ${factAsOf(latest)}.` : `${KIND_FORECAST}.`;
}

function sectionsFor(cards, tier) {
  const kept = cardsForTier(cards, tier);
  const { anomaly, rest } = splitAnomaly(kept);
  const ordered = sortForAudit(rest);
  const recap = ordered.filter((c) => !HEADS_UP_CARD_IDS.includes(c.id));
  const headsUp = ordered.filter((c) => HEADS_UP_CARD_IDS.includes(c.id));
  return { recap, anomaly, headsUp };
}

// The subject line stays plain on purpose.
const ADVISOR_FEATURE_NAME = 'Roost';

const MAX_LINES_PER_CARD = 6;
const MORE_LINE = `More in ${ADVISOR_FEATURE_NAME}, in your venue dashboard.`;

function cardLines(card) {
  const chip = !sectionNote(card);
  const lines = card.facts.map((f) => factLineText(f, { chip })).filter(Boolean);
  if (lines.length > MAX_LINES_PER_CARD) {
    return lines.slice(0, MAX_LINES_PER_CARD).concat(MORE_LINE);
  }
  return lines;
}

function renderCardText(card) {
  const lines = cardLines(card);
  if (!lines.length) return null;
  const title = String(card.title || card.id || '').trim().toUpperCase();
  const note = sectionNote(card);
  return [title, ...(note ? [`  ${note}`] : []), ...lines.map((l) => `  ${l}`)].join('\n');
}

function renderDigestText({ businessName, cards, tier, optOutUrl, weekLabel }) {
  const { recap, anomaly, headsUp } = sectionsFor(cards, tier);
  const parts = [];
  parts.push(`Your week at ${businessName}${weekLabel ? ` (${weekLabel})` : ''}`);

  const recapBlocks = recap.map(renderCardText).filter(Boolean);
  if (recapBlocks.length) parts.push(recapBlocks.join('\n\n'));

  if (anomaly) {
    const block = renderCardText({ ...anomaly, title: `Worth a look: ${anomaly.title || anomaly.id}` });
    if (block) parts.push(block);
  }

  const headsUpBlocks = headsUp.map(renderCardText).filter(Boolean);
  if (headsUpBlocks.length) parts.push(headsUpBlocks.join('\n\n'));

  if (!recapBlocks.length && !anomaly && !headsUpBlocks.length) {
    parts.push('Nothing to report this week. As readings, forecasts, and nearby events come in for your venue, this email fills in.');
  }

  parts.push(
    [
      // "the Monday email", the switch's own name in the dashboard.
      `You are getting this because the Monday email is turned on for ${businessName} in your Flock venue dashboard.`,
      optOutUrl ? `Stop these emails: ${optOutUrl}` : null,
    ].filter(Boolean).join('\n')
  );

  return parts.join('\n\n');
}

function renderCardHtml(card, opts) {
  const headline = opts && opts.headline;
  const lines = cardLines(card);
  if (!lines.length) return null;
  const title = escapeHtml(headline || card.title || card.id || '');
  // The pointer line names a dashboard, so it links it.
  const items = lines
    .map((l) => (l === MORE_LINE
      ? `<li style="margin: 0 0 8px 0;">More in ${escapeHtml(ADVISOR_FEATURE_NAME)}, in <a href="${escapeHtml(baseWebUrl())}/app?venue=true" style="color: #0d2847;">your venue dashboard</a>.</li>`
      : `<li style="margin: 0 0 8px 0;">${escapeHtml(l)}</li>`))
    .join('\n');
  // The section's one source note, under its heading, when it has one.
  const note = sectionNote(card);
  return [
    `<h2 style="font-size: 15px; letter-spacing: 0.04em; text-transform: uppercase; color: #1a2b4a; margin: 28px 0 10px;">${title}</h2>`,
    ...(note ? [`<p style="font-size: 13px; color: #a0aec0; margin: 0 0 8px;">${escapeHtml(note)}</p>`] : []),
    `<ul style="font-size: 15px; color: #4a5568; line-height: 1.6; margin: 0; padding-left: 20px;">${items}</ul>`,
  ].join('\n');
}

function renderDigestHtml({ businessName, cards, tier, optOutUrl, weekLabel }) {
  const { recap, anomaly, headsUp } = sectionsFor(cards, tier);
  const blocks = [];

  for (const card of recap) {
    const b = renderCardHtml(card);
    if (b) blocks.push(b);
  }
  if (anomaly) {
    const b = renderCardHtml(anomaly, { headline: `Worth a look: ${anomaly.title || anomaly.id}` });
    if (b) blocks.push(b);
  }
  for (const card of headsUp) {
    const b = renderCardHtml(card);
    if (b) blocks.push(b);
  }
  if (!blocks.length) {
    blocks.push(
      '<p style="font-size: 15px; color: #4a5568; line-height: 1.6;">Nothing to report this week. As readings, forecasts, and nearby events come in for your venue, this email fills in.</p>'
    );
  }

  const footer = [
    `<p style="font-size: 13px; color: #a0aec0; margin-top: 32px; line-height: 1.6;">You are getting this because the Monday email is turned on for ${escapeHtml(businessName)} in your Flock venue dashboard.`,
    optOutUrl
      ? ` <a href="${escapeHtml(optOutUrl)}" style="color: #a0aec0;">Stop these emails</a>.`
      : '',
    '</p>',
  ].join('');

  return [
    '<div style="max-width: 560px; margin: 0 auto; padding: 32px 24px; font-family: -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif;">',
    `<h1 style="font-size: 20px; color: #1a2b4a; margin: 0 0 4px;">Your week at ${escapeHtml(businessName)}</h1>`,
    weekLabel ? `<p style="font-size: 13px; color: #a0aec0; margin: 0 0 8px;">${escapeHtml(weekLabel)}</p>` : '',
    blocks.join('\n'),
    footer,
    '</div>',
  ].filter(Boolean).join('\n');
}

function digestSubject(businessName, weekLabel) {
  return `Your week at ${businessName}${weekLabel ? `, ${weekLabel}` : ''}`;
}

module.exports = {
  renderDigestText,
  renderDigestHtml,
  digestSubject,
  cardsForTier,
  factGateFires,
  ADVISOR_FEATURE_NAME,
  HEADS_UP_CARD_IDS,
  RECAP_CARD_IDS,
  LEAD_CARD_ID,
  sectionsFor,
};
