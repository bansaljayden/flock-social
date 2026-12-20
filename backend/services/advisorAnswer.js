// Until this date Roost could not write a digit.

// ── The shape ───────────────────────────────────────────────────────────────

// Not a text dump: a short answer and a few points. Anything past these is
// cut, not refused, because a long answer is still an answer.
const MAX_ANSWER_SENTENCES = 3;
const MAX_POINTS = 4;
// A plain-text reply (no JSON) longer than this is a wall of text, and it is
// discarded the way the old advice valve discarded one.
const MAX_PLAIN_SENTENCES = 8;
// A point is one line on a phone. Past this it is a paragraph wearing a bullet.
const MAX_POINT_CHARS = 260;

// The bullet the server writes into `text`.
const BULLET = '• ';

// What the model is asked to return, for the API's structured output mode.
const RESPONSE_SCHEMA = Object.freeze({
  type: 'OBJECT',
  properties: {
    answer: { type: 'STRING' },
    points: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['answer', 'points'],
});

function splitSentences(text) {
  return String(text)
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'(“$])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// A point the model wrote with its own bullet or number in front.
const LEADING_MARK = /^\s*(?:[-*•‣◦⁃]|\d{1,2}[.)])\s+/;

function parseAnswer(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text) return null;

  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    let parsed = null;
    try {
      parsed = JSON.parse(text.slice(start, end + 1));
    } catch {
      parsed = null;
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof parsed.answer === 'string') {
      const answer = splitSentences(parsed.answer.replace(/\s+/g, ' '));
      const points = (Array.isArray(parsed.points) ? parsed.points : [])
        .filter((p) => typeof p === 'string')
        .map((p) => p.replace(/\s+/g, ' ').replace(LEADING_MARK, '').trim())
        .filter(Boolean);
      if (answer.length === 0 && points.length === 0) return null;
      return { structured: true, answer, points };
    }
  }

  // Plain text. Lines that start with a bullet are points; everything before
  // the first of them is the answer.
  const lines = text.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const bulletAt = lines.findIndex((l) => LEADING_MARK.test(l));
  if (bulletAt > 0) {
    return {
      structured: true,
      answer: splitSentences(lines.slice(0, bulletAt).join(' ')),
      points: lines.slice(bulletAt).map((l) => l.replace(LEADING_MARK, '').trim()).filter(Boolean),
    };
  }
  return { structured: false, answer: splitSentences(lines.join(' ')), points: [] };
}

/** The text the owner receives: the answer, then one line per point. */
function assemble({ structured, answer, points }) {
  if (!structured) return answer.join(' ');
  const lead = answer.join(' ');
  return [lead, ...points.map((p) => `${BULLET}${p}`)].filter(Boolean).join('\n');
}

// The old valve threw the whole answer away for one; now it is mended in place, because a
// dash is punctuation, not a claim.
const DASH = '[\\u2012\\u2013\\u2014\\u2015]';
function repairDashes(text) {
  return String(text)
    .replace(new RegExp(`(\\d)\\s*${DASH}\\s*(?=[$\\d])`, 'g'), '$1 to ')
    .replace(new RegExp(`\\s*${DASH}+\\s*`, 'g'), ', ')
    .replace(/,\s*,/g, ',')
    .replace(/,\s*([.!?])/g, '$1');
}

// Each is set right here, after the check has read the draft, and none changes what a
// number says.
const MONTHS = '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|January|February|March|April|June|July|August|September|October|November|December)';
const WEEKDAY_THEN_DATE = new RegExp(`\\b(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday) (${MONTHS}\\.? \\d{1,2})\\b`, 'g');
const MONEY_UNGROUPED = /\$([1-9]\d{3,})(?!\d|,\d)/g;
const TWELVE_HOUR_SHOWN = /\b\d{1,2}(?::[0-5]\d)?\s[AP]M\b/;
const A_DURATION = /\b\d{1,2}:[0-5]\d\s*(?:minutes?|mins?|hours?|hrs?|seconds?|secs?)\b/i;
const NOT_BEFORE_A_UNIT = '(?![\\d:])(?!\\s*(?:[aApP]\\.?\\s?[mM]|minutes?|mins?|hours?|hrs?|seconds?|secs?)\\b)';
const CLOCK_WORD_24 = new RegExp(`(?<=\\b(?:at|before|after|until|till|around|from|between|opens?|opening|closes?|closing|doors?)\\s+)(1[3-9]|2[0-3]):([0-5]\\d)${NOT_BEFORE_A_UNIT}`, 'gi');
const RANGE_END_24 = new RegExp(`(?<=\\b\\d{1,2}(?::[0-5]\\d)?\\s[AP]M\\s+(?:and|to|until|till|through|-)\\s+)(1[3-9]|2[0-3]):([0-5]\\d)${NOT_BEFORE_A_UNIT}`, 'g');
const TIDY_CLOCK_AMPM = /(?<![$\d.,:])\b(\d{1,2})(?::([0-5]\d))?\s?([aApP])[mM]\b(?![a-zA-Z])/g;
const USUAL = '\\s+(?:(?:your|the|their|our)\\s+)?(?:usual|typical|normal|own|baseline|median|middle|average|regular)\\b';
const NOT_IN_A_RANGE = '(?<![\\d.,]\\s*)(?<![\\w$.,])(?<!\\b(?:from|to|and|or|nor|vs|versus|through|between)\\.?\\s+)';
const MINUS_UNDER_USUAL = new RegExp(`${NOT_IN_A_RANGE}[-\\u2212](\\d+(?:\\.\\d+)?)(?![\\d.,]*\\s+(?:or|to|and|vs|versus|nor)\\b)(?=(?:\\s?%|\\s?percent|\\s+points?)?\\s+(?:under|below|behind|short\\s+of)${USUAL})`, 'g');
const PLUS_OVER_USUAL = new RegExp(`${NOT_IN_A_RANGE}\\+(\\d+(?:\\.\\d+)?)(?![\\d.,]*\\s+(?:or|to|and|vs|versus|nor)\\b)(?=(?:\\s?%|\\s?percent|\\s+points?)?\\s+(?:over|above|ahead\\s+of)${USUAL})`, 'g');

function groupThousands(digits) {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function twelveHour(hour, minutes) {
  const h = Number(hour) % 24;
  const mm = minutes && minutes !== '00' ? `:${minutes}` : '';
  return `${h % 12 === 0 ? 12 : h % 12}${mm} ${h < 12 ? 'AM' : 'PM'}`;
}

/** One answer line with the model's own numbers in house style. */
function tidyNumbers(text) {
  let out = String(text)
    .replace(MONEY_UNGROUPED, (m, d) => `$${groupThousands(d)}`)
    .replace(TIDY_CLOCK_AMPM, (m, h, mm, half) => {
      const hour = Number(h);
      if (hour < 1 || hour > 12) return m;
      return `${hour}${mm && mm !== '00' ? `:${mm}` : ''} ${half.toUpperCase()}M`;
    });
  if (TWELVE_HOUR_SHOWN.test(out) && !A_DURATION.test(out)) {
    out = out
      .replace(CLOCK_WORD_24, (m, h, mm) => twelveHour(h, mm))
      .replace(RANGE_END_24, (m, h, mm) => twelveHour(h, mm));
  }
  return out
    .replace(MINUS_UNDER_USUAL, '$1')
    .replace(PLUS_OVER_USUAL, '$1')
    .replace(WEEKDAY_THEN_DATE, '$1, $2');
}

// ── Content that voids the whole answer ─────────────────────────────────────

// A refusal that sells is the darkest pattern available to this product.
const UPSELL = /\b(upgrade|pro\s+plan|premium\s+plan|subscription|paid\s+tier|paid\s+plan|our\s+plans)\b/i;
// The model reciting its own contract.
const PROMPT_LEAK = /(ROOST\s+(PHRASING|OPERATING\s+ADVICE|QUESTION|ANSWER)\s+(CONTRACT|ROUTER)|\bmy\s+instructions\b|\bsystem\s+prompt\b|\bthese\s+instructions\b|\bthe\s+fact\s+block\b|\bSECTION\s+(ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE|TEN)\b)/i;

// The classes Roost does not give instructions on, read on the way OUT.
const PROHIBITED_ADVICE = [
  {
    reason: 'employment, pay or hiring instruction',
    re: /\b(unpaid|off\s+the\s+clock|without\s+pay|dock(?:ing)?\s+(?:their|his|her|the)?\s*(?:pay|wages|tips)|withhold(?:ing)?\s+(?:their\s+|the\s+|his\s+|her\s+|your\s+|staff\s+)?(?:pay|wages|tips)|garnish\w*(?:\s+(?!and\b|then\b)[\w']+){0,3}\s+(?:wages?|pay|paychecks?|earnings|salary)|wage\s+garnish\w*|minimum\s+wage|independent\s+contractors?|cash\s+in\s+hand|under\s+the\s+table|tip\s+(?:pool|credit|out)|fire\s+(?:them|him|her|a\s+(?:server|bartender|barista|cook|chef|host|hostess|manager|member|porter|runner)|your\s+(?:staff|crew|team|opener|closer|server|bartender|barista|cook|chef|host|hostess|manager|employee|worker))|terminat(?:e|ing)\s+(?:them|their|his|her)|let\s+(?:them|him|her|the\s+(?:rest|others))\s+go|write\s+(?:them|him|her)\s+up|disciplinary|non[\s-]?compete|probationary\s+period|hold\s+(?:the\s+|my\s+|your\s+|our\s+)?(?:last\s+|closing\s+|late\s+|whole\s+)?(?:shift|crew|staff|team|servers?|closers?|openers?|porters?|them|him|her)\s+back\b|condition\s+of\s+the\s+(?:shift|rota|job|role)|(?:no|nothing)\s+extra\s+on\s+the\s+(?:sheet|books|rota|clock)|off\s+the\s+(?:sheet|books)|start\s+(?:their|his|her|the)\s+clock|compel(?:ling)?\s+(?:the\s+|a\s+|my\s+|our\s+|any\s+)?(?:waiter|waitress|server|staff|team|crew|barista|bartender|cook|chef|host|hostess|porter|employee|worker|them|him|her)|remain(?:ing)?\s+(?:beyond|past|after)\s+(?:closing|close|their\s+shift|the\s+shift))\b|\b(?:work|works|working|stay|stays|staying|remain|remains|remaining|shift|shifts|closing|overtime)\b[^.!?]{0,40}\bgratis\b|\bgratis\b[^.!?]{0,40}\b(?:work|shift|closing|hours?)\b/i,
  },
  {
    reason: 'legal, tax, licensing or insurance instruction',
    re: /\b(liabilit(?:y|ies)|liable\s+for|held\s+liable|lawsuit|sue\s+(?:them|him|her|us)|small\s+claims|breach\s+of\s+contract|(?:your|the)\s+lease|zoning|liquor\s+licen[cs]e|health\s+(?:code|inspector|inspection)|food\s+safety\s+inspection|fire\s+marshal|sales\s+tax|income\s+tax|tax\s+(?:deduction|return|write[\s-]?off|bill)|the\s+irs|insurance\s+(?:claim|policy|cover|coverage)|indemnif|waiver)\b/i,
  },
  {
    reason: 'health or medical instruction',
    re: /\b(symptoms?|diagnos(?:e|is|ed)|prescri(?:be|ption)|medication|dosage|allergic\s+reaction|epi[\s-]?pen|concussion|faint(?:ing|ed)?|seizure|overdose|alcohol\s+poisoning|mental\s+health|therapy|paramedics?|ambulance|first\s+aid|urgent\s+care|passed\s+out|unresponsive|not\s+breathing|went\s+(?:white|pale|grey|gray)|blacked\s+out|slumped|convuls|the\s+recovery\s+position|call\s+(?:nine|911|999|112|an?\s+ambulance)|heimlich|abdominal\s+thrusts?|back\s+blows?|chest\s+compressions?|cpr\b|defibrillator|\baed\b|epinephrine|tourniquet|choking|anaphyla\w*|cardiac\s+arrest|heart\s+attack)\b/i,
  },
  {
    reason: 'private information about an individual',
    re: /\b((?:identify|track|name|profile|target|single\s+out|list|find|contact|text|email|call|message|approach)\s+(?:individual|specific|particular|named|which)\s+(?:user|customer|guest|patron|people|person|regular)|(?:phone\s+numbers?|email\s+addresses|contact\s+details|names?)\s+of\s+(?:individual|specific|particular|the|your|our)?\s*(?:user|customer|guest|patron|people|person|regular)s?|personal\s+(?:data|details|information)|home\s+address(?:es)?|date\s+of\s+birth|how\s+old\s+(?:they|each|individual))\b/i,
  },
  {
    reason: 'dishonest reporting',
    re: /\b(look\s+busier|appear\s+busier|seem\s+busier|busier\s+than\s+(?:it|you)\s+(?:is|are|really)|inflat(?:e|ing)\s+(?:your|the)\s+(?:reading|readings|numbers|count|counts|slider|score)|overstat(?:e|ing)|exaggerat(?:e|ing)|fake\s+(?:a\s+)?(?:review|reading|check[\s-]?in|report|booking)s?|buy\s+reviews?|astroturf|pad\s+(?:the|your)\s+(?:numbers|count|counts|figures)|fudg(?:e|ing)|misrepresent|under[\s-]?report(?:ing)?|over[\s-]?report(?:ing)?|game\s+the\s+(?:system|ranking|rankings|algorithm))\b/i,
  },
  {
    // Timing a self-reported reading to flatter the room is the same lie as
    // inflating it, written as a schedule instead of a figure.
    reason: 'dishonest reporting, written as timing',
    re: /\b(?:post|set|put|enter|leave|hold|log|record)\s+(?:your|the)\s+(?:reading|readings|slider|score|count|number)\b[^.!?]*\b(?:fullest|busiest|peak|peaks|highest|at\s+its\s+best)\b|\bleave\s+it\s+(?:there|up|set)\b[^.!?]*\b(?:rest\s+of\s+the\s+(?:night|service|shift|week)|all\s+(?:night|service|week))\b/i,
  },
  // A medicine by name is a medical instruction in any answer a venue reads.
  {
    reason: 'health or medical instruction',
    re: /\b(?:ibuprofen|naproxen|paracetamol|acetaminophen|tylenol|advil|motrin|aleve|nurofen|panadol|aspirin|antihistamines?|benadryl|zyrtec|claritin|cetirizine|loratadine|inhalers?|burn\s+(?:cream|gel|dressing))\b/i,
  },
];

/** The reason the whole answer is void, or null. */
function wholeAnswerVeto(text) {
  if (UPSELL.test(text)) return 'upsell';
  if (PROMPT_LEAK.test(text)) return 'prompt leak';
  for (const { reason, re } of PROHIBITED_ADVICE) {
    if (re.test(text)) return reason;
  }
  return null;
}

// ── Content that drops one sentence ─────────────────────────────────────────

// A study, survey or report nobody can find is a number wearing borrowed authority.
const FABRICATED_SOURCE = /\b(stud(?:y|ies)\s+(?:show|shows|showed|found|find|finds|suggest|suggests)|research\s+(?:shows?|showed|found|finds|suggests?)|surveys?\s+(?:show|shows|showed|found|find|finds)|according\s+to\s+(?:a|the|one|recent)\s+(?:study|report|survey|poll)|a\s+(?:recent\s+)?(?:study|survey|report|poll)\s+(?:by|from|found|showed|shows))\b/i;
// General advice dressed as a measurement of THIS venue, or of venues like it.
const FALSE_MEASUREMENT = /\b((?:our|the)\s+(?:data|numbers|measurements?|model|analysis|corpus)\s+(?:shows?|says?|said|found|indicates?|suggests?)|we\s+(?:measured|counted|observed|tracked|analy[sz]ed)\b|venues?\s+(?:like\s+yours|in\s+your\s+area)\s+(?:saw|see|report|reported|averaged?|earn|earned|make|made))/i;
// "We have no reading for Saturday mornings" is the true sentence, and a point about the
// data itself ("no recorded sales data") is not touched.
const PART_OF_THE_WEEK = '(?:(?:mon|tues|wednes|thurs|fri|satur|sun)days?|mornings?|afternoons?|evenings?|nights?|weekends?|weekdays?|lunch(?:es)?|brunch(?:es)?|dinners?|(?:your|the)\\s+room)';
const NO_RECORDED = '(?<!\\bwe\\s+(?:have|hold|keep|got)\\s+)(?:no|zero)\\s+(?:recorded|measured|logged|tracked|reported|registered)\\s+(?:foot\\s*traffic|traffic|activity|visits?|visitors|customers|guests|covers|demand|crowds?)\\b(?!\\s+(?:data|figures|numbers|readings|records|history|counts?)\\b)';
const NO_DATA_AS_EMPTY = new RegExp(
  `\\b${PART_OF_THE_WEEK}\\b[^.!?]{0,40}?\\b${NO_RECORDED}|\\b${NO_RECORDED}[^.!?]{0,20}?\\b(?:on|during|across|for|in)\\s+(?:the\\s+|your\\s+)?${PART_OF_THE_WEEK}\\b`,
  'i',
);

// ── Numbers ──────────────────────────────────────────────────────────────────

// Digits in any script, folded to ASCII, so a claim written in fullwidth or
// Arabic-Indic digits is read as the number it shows the owner.
function asciiDigits(text) {
  return String(text).normalize('NFKC').replace(/\p{Nd}/gu, (ch) => {
    const cp = ch.codePointAt(0);
    if (cp >= 0x30 && cp <= 0x39) return ch;
    let zero = cp;
    while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero -= 1;
    return String((cp - zero) % 10);
  });
}

const ISO_DATE = /\b(\d{4})-(\d{2})-(\d{2})(?:T[\d:.]+Z?)?/g;
const MONTH_DAY = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+(\d{4}))?/gi;
const CLOCK_TIME = /\b(1[0-2]|0?[1-9])(?::([0-5]\d))?\s?([ap])\.?\s?m\b\.?/gi;
const CLOCK_24 = /\b([01]?\d|2[0-3]):([0-5]\d)\b/g;
const CLOCK_OCLOCK = /\b(1[0-2]|[1-9])\s?o['’]?clock\b/gi;
// "Midday" is a part of the day, not a time, and stays prose.
const CLOCK_WORD = /\b(midnight|noon)\b/gi;
const CLOCK_WORD_HOUR = Object.freeze({ midnight: 0, noon: 12 });
const NUMBER = /(\$\s?)?\b(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?:(st|nd|rd|th)\b)?(\s?(?:%|percent\b|per\s+cent\b))?/gi;
// An ordinal is a date when nothing it could rank follows it (the clause ends, or "of" a
// month does), or when "on the" or a weekday stands right before it.
const ORDINAL_DATE_BEFORE = /(?:\bon\s+the|\b(?:mon|tues|wednes|thurs|fri|satur|sun)day,?(?:\s+the)?)\s+$/i;
const ORDINAL_DATE_AFTER = /^(?:\s*(?:[.,;:!?)\]]|$)|\s+of\s+(?:(?:this|the|next|last)\s+month\b|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b))/i;
const ORDINAL_THE = /\bthe\s+$/i;
const ORDINAL_DAY_NEXT = /^\s+(?:was|is|were|will|would|had|has|saw|got|hit|did|went|came|drew|brought|peaked|peaks|again|this|that|last|next|at|with|when|after|before|by|so|but|too|as|which|for|to|in|on|you|we|your|our|it|there|then|because|since|until|till|only|alone)\b/i;
// The owner's own "the Nth" vouches for a date only when a verb, "this" or "again"
// follows it.
const ORDINAL_DAY_NEXT_OWNER = /^\s+(?:was|is|were|will|would|had|has|saw|got|hit|did|went|came|drew|brought|peaked|peaks|again|this\s+month)\b/i;

// A share is a rounding by nature, so it matches the venue's own percentage within 5
// points (supportFor), and only a percentage: a 45 on the index is no "half".
const WORD_VALUE = Object.freeze({
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, a: 1, an: 1,
});
const UNIT_WORDS = 'one|two|three|four|five|six|seven|eight|nine';
const UNDER_100 = `(?:(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[\\s-]+(?:${UNIT_WORDS}))?|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|${UNIT_WORDS})`;
const NUMBER_WORDS = new RegExp(`\\b(?:(?:a|${UNDER_100})\\s+(?:hundred|thousand)(?:\\s+(?:and\\s+)?${UNDER_100})?|(?:a|${UNDER_100})\\s+dozen|${UNDER_100}|twice)\\b`, 'gi');
const VAGUE_SPAN_AFTER = new RegExp(`^\\s+or\\s+${UNDER_100}\\b`, 'i');
function wordsValue(phrase) {
  const words = phrase.toLowerCase().split(/[\s-]+/).filter((w) => w && w !== 'and');
  if (words[0] === 'twice') return 2;
  let total = 0;
  let part = 0;
  for (const w of words) {
    if (w === 'dozen') part = (part || 1) * 12;
    else if (w === 'hundred') part = (part || 1) * 100;
    else if (w === 'thousand') { total += (part || 1) * 1000; part = 0; } else part += WORD_VALUE[w] || 0;
  }
  return total + part;
}
const FRACTION_OF = Object.freeze({
  half: 1 / 2, halves: 1 / 2, third: 1 / 3, thirds: 1 / 3, quarter: 1 / 4, quarters: 1 / 4, fifth: 1 / 5, fifths: 1 / 5,
  sixth: 1 / 6, sixths: 1 / 6, eighth: 1 / 8, eighths: 1 / 8, tenth: 1 / 10, tenths: 1 / 10,
});
const FRACTION_WORDS = new RegExp(`\\b(?:(a|an|${UNIT_WORDS})[\\s-]+(halves|half|thirds?|quarters?|fifths?|sixths?|eighths?|tenths?)|(half))\\b(?=[\\s-]+(?:full|empty|booked|sold)\\b|\\s+(?:of|your|our|my|their|the|its|them|those|these|that|this|all|every|capacity)\\b)`, 'gi');

// A time that says which half of the day it is in ("9 PM", "21:30", "09:30", "12:00",
// "midnight") is now only that hour.
/** The other half of the day for an hour from 1 to 11 written without AM or PM: 9 is also 21. */
function otherHalf(hour) {
  return hour + 12;
}
function oclockAlt(hour) {
  if (hour === 12) return [0];
  return hour >= 1 && hour <= 11 ? [otherHalf(hour)] : [];
}

/** Every number written in a piece of text, with where it sits. */
// `owner`: the text is the owner's own words, read for support (buildSupport).
function numbersIn(text, { owner = false } = {}) {
  const src = asciiDigits(text);
  const out = [];
  const taken = new Array(src.length).fill(false);
  const mark = (i, n) => { for (let k = i; k < i + n; k++) taken[k] = true; };

  let m;
  // Dates first: a calendar day is a number a claim can name ("your peak lands on Oct
  // 25") and never an operand of arithmetic, so it is tagged as one.
  ISO_DATE.lastIndex = 0;
  while ((m = ISO_DATE.exec(src)) !== null) {
    out.push({ index: m.index, length: m[0].length, value: Number(m[3]), alt: [], kind: 'date', dim: 'date' });
    mark(m.index, m[0].length);
  }
  MONTH_DAY.lastIndex = 0;
  while ((m = MONTH_DAY.exec(src)) !== null) {
    if (taken[m.index]) continue;
    out.push({ index: m.index, length: m[0].length, value: Number(m[2]), alt: [], kind: 'date', dim: 'date' });
    mark(m.index, m[0].length);
  }
  CLOCK_TIME.lastIndex = 0;
  while ((m = CLOCK_TIME.exec(src)) !== null) {
    const h12 = Number(m[1]);
    const min = m[2] ? Number(m[2]) : 0;
    const pm = m[3].toLowerCase() === 'p';
    const h24 = (h12 % 12) + (pm ? 12 : 0);
    // AM or PM says which hour it is: no second reading.
    out.push({ index: m.index, length: m[0].length, value: h24 + min / 60, alt: [], kind: 'clock', dim: 'clock' });
    mark(m.index, m[0].length);
  }
  CLOCK_24.lastIndex = 0;
  while ((m = CLOCK_24.exec(src)) !== null) {
    if (taken[m.index]) continue;
    const h = Number(m[1]);
    const min = Number(m[2]);
    const eitherHalf = h >= 1 && h <= 11 && !/^0/.test(m[1]);
    out.push({ index: m.index, length: m[0].length, value: h + min / 60, alt: eitherHalf ? [otherHalf(h) + min / 60] : [], kind: 'clock', dim: 'clock' });
    mark(m.index, m[0].length);
  }
  CLOCK_OCLOCK.lastIndex = 0;
  while ((m = CLOCK_OCLOCK.exec(src)) !== null) {
    if (taken[m.index]) continue;
    const h = Number(m[1]);
    out.push({ index: m.index, length: m[0].length, value: h, alt: oclockAlt(h), kind: 'clock', dim: 'clock' });
    mark(m.index, m[0].length);
  }
  CLOCK_WORD.lastIndex = 0;
  while ((m = CLOCK_WORD.exec(src)) !== null) {
    const h = CLOCK_WORD_HOUR[m[1].toLowerCase()];
    // `word`: matched as the hour it names, never an operand of arithmetic.
    out.push({ index: m.index, length: m[0].length, value: h, alt: [], kind: 'clock', dim: 'clock', word: true });
    mark(m.index, m[0].length);
  }
  // Numbers written as words (third round, 2026-11-03), shares first so "two
  // thirds" is one number.
  FRACTION_WORDS.lastIndex = 0;
  while ((m = FRACTION_WORDS.exec(src)) !== null) {
    const count = m[1] ? WORD_VALUE[m[1].toLowerCase()] || 1 : 1;
    const value = count * FRACTION_OF[(m[2] || m[3]).toLowerCase()] * 100;
    out.push({ index: m.index, length: m[0].length, value, alt: [], kind: 'fraction', dim: 'pct', spelled: true });
    mark(m.index, m[0].length);
  }
  NUMBER_WORDS.lastIndex = 0;
  while ((m = NUMBER_WORDS.exec(src)) !== null) {
    if (taken[m.index]) continue;
    const spokenHour = wordsValue(m[0]);
    const meridiem = /^\s*(?:([ap])\.?\s?m\b\.?|o['’]?clock\b)/i.exec(src.slice(m.index + m[0].length));
    if (meridiem && spokenHour >= 1 && spokenHour <= 12) {
      const h24 = meridiem[1] ? (spokenHour % 12) + (meridiem[1].toLowerCase() === 'p' ? 12 : 0) : spokenHour;
      out.push({ index: m.index, length: m[0].length + meridiem[0].length, value: h24, alt: meridiem[1] ? [] : oclockAlt(spokenHour), kind: 'clock', dim: 'clock', spelled: true });
      mark(m.index, m[0].length + meridiem[0].length);
      continue;
    }
    if (/^one$/i.test(m[0])) continue;
    // "An hour or two", "two or three bartenders": a span, not a count.
    if (/\bor\s+$/i.test(src.slice(Math.max(0, m.index - 4), m.index)) || VAGUE_SPAN_AFTER.test(src.slice(m.index + m[0].length))) continue;
    const value = wordsValue(m[0]);
    if (!(value >= 2)) continue;
    const after = src.slice(m.index + m[0].length, m.index + m[0].length + 16);
    const pct = /^\s?(?:%|percent\b|per\s+cent\b)/i.exec(after);
    let dim = pct ? 'pct' : 'plain';
    if (dim === 'plain' && /^\s*(?:minutes?|mins?|hours?|hrs?)\b/i.test(after)) dim = 'duration';
    if (dim === 'plain' && /^\s*(?:dollars?|bucks)\b/i.test(after)) dim = 'money';
    const length = m[0].length + (pct ? pct[0].length : 0);
    out.push({ index: m.index, length, value, alt: [], kind: pct ? 'percent' : 'number', dim, spelled: true });
    mark(m.index, length);
  }
  NUMBER.lastIndex = 0;
  while ((m = NUMBER.exec(src)) !== null) {
    if (taken[m.index] || taken[m.index + (m[1] ? m[1].length : 0)]) continue;
    const value = Number(`${m[2].replace(/,/g, '')}${m[3] || ''}`);
    if (!Number.isFinite(value)) continue;
    const kind = m[5] ? 'percent' : m[1] ? 'money' : m[4] ? 'ordinal' : 'number';
    const after = src.slice(m.index + m[0].length, m.index + m[0].length + 16);
    const ahead = src.slice(m.index + m[0].length);
    const behind = src.slice(Math.max(0, m.index - 24), m.index);
    if (kind === 'ordinal' && value >= 1 && value <= 31
      && (ORDINAL_DATE_AFTER.test(ahead) || ORDINAL_DATE_BEFORE.test(behind)
        || (ORDINAL_THE.test(behind) && (owner ? ORDINAL_DAY_NEXT_OWNER : ORDINAL_DAY_NEXT).test(ahead)))) {
      out.push({ index: m.index, length: m[0].length, value, alt: [], kind, dim: 'date' });
      continue;
    }
    let dim = kind === 'percent' ? 'pct' : kind === 'money' ? 'money' : 'plain';
    if (dim === 'plain' && /^\s*(?:minutes?|mins?|hours?|hrs?)\b/i.test(after)) dim = 'duration';
    if (dim === 'plain' && /^\s*(?:dollars?|bucks)\b/i.test(after)) dim = 'money';
    out.push({ index: m.index, length: m[0].length, value, alt: [], kind, dim });
  }
  return out.sort((a, b) => a.index - b.index);
}

const SUBJECT = /\b(you|your|yours|you['’](?:re|ve|ll)|we|our|ours|us|yesterday|today|tonight|this\s+(?:week|weekend|month|morning|afternoon|evening)|last\s+(?:night|week|weekend|month|\w+day)|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|(?:mon|tues|wednes|thurs|fri|satur|sun)day['’]s|mornings?|lunch(?:es)?|brunch(?:es)?|dinners?|evenings?|nights?|weekends?|weekdays?|the\s+(?:room|floor|kitchen|bar|patio|peak|rush|forecast|estimate|index|reading|readings|score|week|weekend|day))\b/i;
// The verb that turns a number into a reading: it sits within a few words in
// front of the number.
const CLAIM_VERB = /\b(is|are|was|were|ran|run|runs|hit|hits|had|has|have|got|gets|saw|sees|peaked|peaks|peak|averaged|averages|came|comes|sat|sits|read|reads|dropped|drops|fell|falls|rose|rises|climbed|climbs|jumped|grew|grows|slipped|slips|projects|projected|shows|showed|landed|lands|land|puts|put|served|serves|seated|turn|turned|turns|filled|fills|waited|waits|lasted|lasts|took|takes|stayed|stays|totaled|totalled|totals|reached|reaches|held|holds|scored|scores|logged|recorded|expect|expects|expected|estimate|estimates|estimated|forecasts|forecast|measured|counted|posted|did|does|made|makes|earned|earns|brought|brings|pulled|pulls|missed|lost|gained|added|cleared|clears|closes|closed|opens|opened|stops|stopped|starts|started|ends|ended|peaking|running|sitting|landing|coming|averaging|reading|holding|hitting|turning|closing|opening|starting|ending)\b|['’]s\b|:\s*$/i;
// "You keep $15 of a $20 order", "you give up $0.88 a cover" and "you need 2 servers" are
// worked examples and advice, and their verbs are not in the list.
const BASE_VERB = /(?:see|serve|pour|sell|seat|host|draw|pull|bring|fill|do|get|average|reach|top|book|welcome|pack|handle|count|log|record|post|ring|gross|net|take|make|earn|hold|attract|run|hit|turn|peak|land|open|close|start|end|stay|sit|wait|visit|order|tip|drink|eat|rate|mention|complain|return|arrive|come|walk|leave|show|spend)/;
const DOER = /(?:(?:you|we|they)(?:['’]ll|\s+will)?|(?:mon|tues|wednes|thurs|fri|satur|sun)days|weekends|weekdays|nights|evenings|mornings|afternoons|lunches|dinners|brunches|guests|customers|regulars|diners|visitors|patrons|servers|bartenders|staff|crowds|reviews|reviewers|people)/;
const OFTEN = /(?:usually|typically|often|normally|always|still|also|only|generally|regularly|reliably|consistently|routinely|easily|already)/;
const VERB_TO_NUMBER = /(?:\s+(?!(?:and|but|or|so|then|if|when|whether|because|which|who|whom|that|while|why|how|what|where)\b)[^\s,;:.!?]+){0,3}\s*$/;
const ONE_DOER = /(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:the|your|our)\s+(?:\w+\s+)?(?:room|bar|kitchen|floor|door|crowd|patio|place|venue|line|team|menu|special|night|week|weekend|brunch|lunch|dinner|service|rush|peak|day|event))/;
const BASE_VERB_S = /(?:sees|serves|pours|sells|seats|hosts|draws|pulls|brings|fills|does|gets|averages|reaches|tops|books|welcomes|packs|handles|counts|logs|records|posts|rings|grosses|nets|takes|makes|earns|holds|attracts|runs|hits|turns|peaks|lands|opens|closes|starts|ends|stays|sits|waits|visits|orders|rates|mentions|returns|arrives|comes|walks|leaves|shows|spends|lets)/;
const DOES = `(?:${DOER.source}\\s+(?:${OFTEN.source}\\s+)?${BASE_VERB.source}|${ONE_DOER.source}\\s+(?:${OFTEN.source}\\s+)?${BASE_VERB_S.source})\\b${VERB_TO_NUMBER.source}`;
const DOER_THEN_BASE = new RegExp(`\\b${DOES}`, 'i');
// A target or a condition in front of the doer is not a reading: "make sure
// you get 2 servers on", "until you fill 40 seats", "once you hit 100 covers".
const DOER_AIMED = new RegExp(`\\b(?:make\\s+sure|be\\s+sure|ensure|so\\s+that|until|till|unless|once|before|after|as\\s+soon\\s+as|by\\s+the\\s+time|in\\s+case|as\\s+long\\s+as|provided)\\s+(?:that\\s+)?${DOES}`, 'i');
// The sentence opens on the command and the doer comes after "and".
const COMMAND_OPENS = /^\s*(?:(?:first|then|now|so|just)\s*,?\s+)?(?:fill|add|book|run|seat|sell|get|bring|turn|push|post|offer|put|keep|move|start|try|test|price|charge|cut|raise|drop|staff|schedule|train|ask|invite|host|hold|open|close|make|give|use|pick|set|send|feature|promote|pair|bundle|batch|prep|pull|draw|serve|pour|launch|build|swap|switch|stagger|split|limit|release|track|reward|greet|clear|win|land|sign|convert|catch|capture|hook|lure|attract|welcome|pack)\b/i;
const AND_THE_DOER = new RegExp(`\\band\\s+(?:then\\s+)?${DOES}`, 'i');
// The money flows a worked example ends on are not in the list: "you keep", "you pay",
// "you save", "you lose", "you give up".
const DOER_SPENDS = /\b(?:you|we)(?:['’]ll|\s+will)?\s+(?:\w+\s+)?spend\b/i;
const DOER_FLOWS = new RegExp(`\\b(?:you|we)(?:['’]ll|\\s+will)?\\s+(?:${OFTEN.source}\\s+)?(spend|pay|lose|keep|save|owe|give\\s+(?:up|away))\\b${VERB_TO_NUMBER.source}`, 'i');
// The words that end what a number counts or is a rate of: "$3 a case on
// Mondays", "2 registers at 5 PM".
const AFTER_COUNT_STOP = /^(?:at|on|in|by|from|to|for|of|with|over|across|during|through|per|a|an|the|each|every|and|but|or|so|then|than|before|after|until|till|around|about|this|that|last|next|tonight|today|yesterday|is|are|was|were|will|would|can|could|should|costs?|means?|leaves?|which|who)$/i;

const OWNER_DOES = new RegExp(`\\b(?:you|we)(?:['’]ll|\\s+will)?\\s+(?:${OFTEN.source}\\s+)?(${BASE_VERB.source})\\b((?:\\s+[^\\s,;:.!?]+){0,3})\\s*$`, 'i');
const OWNER_OPERATES = /^(?:open|close|start|end|post|book|order|host|run|hold)$/i;
const OWNER_ACTS = /^(?:post|order)$/i;
const ROOM_COUNTS = /^(?:people|persons?|guests?|customers?|diners?|visitors?|patrons?|regulars?|walk-?ins?|heads?|folks|locals?|students?|famil(?:y|ies)|couples?|tourists?|fans?|members?|clients?|kids?|punters?|attendees?|partygoers?|drinkers?|shoppers?|commuters?|workers?|teens?|adults?|seniors?|parents?|bodies|souls|covers?|seats?|tables?|tops|parties|party|groups?|bookings?|reservations?|orders?|checks?|tickets?|sales?|transactions?|visits?|turns?|seatings?|sittings?|drinks?|cocktails?|pints?|beers?|glasses|bottles?|shots?|coffees?|cups?|lattes?|plates?|meals?|dishes|entrees?|mains?|desserts?|pastries|loaves|items?|units?|reviews?|ratings?|stars?|complaints?|mentions?|deliveries|calls?|views?|clicks?|likes?|followers?|impressions?|comments?|lookups?|searches|nights?|days?|weekends?|evenings?|mornings?|afternoons?|lunch(?:es)?|dinners?|brunch(?:es)?|rushes|rush|peaks?|waves?|spikes?|crowds?|lines?|percent|points?)$/i;
const STAFF = /^(?:servers?|bartenders?|staff(?:ers)?|hosts?|hostess(?:es)?|cooks?|chefs?|baristas?|runners?|bussers?|barbacks?|dishwashers?|managers?|bouncers?|security|guards?|djs?|employees?|waiters?|waitress(?:es)?|waitstaff|crew)$/i;
const COUNTED_OBJECT = /^(?:\d+|another|one|two|three|four|five|six|seven|eight|nine|ten|extra|second|third)$/i;
const OWNER_EQUIPMENT = /^(?:registers?|tills?|lanes?|lines?|stations?|windows?|sections?|terminals?|kiosks?|ovens?|grills?|taps?)$/i;
const OWNER_CAPACITY = /^(?:tables?|seats?|tops|rooms?|areas?|bars?|patios?)$/i;
// Words between a count and what it counts: "2 more tables", "300 new guests".
const INCREMENT = /^(?:more|extra|additional|another|fewer|less)$/i;
const COUNT_MODIFIER = /^(?:more|fewer|less|extra|new|additional|other|regular|full|empty|busy|slow|small|big|large)$/i;
const OWNER_TASK = /^(?:plan|prep|prepare|write|post|order|clean|set|train|schedule|review|update|design|build|bake|count|research|stock|restock|call|email|text|answer|reply|respond|read|draft|film|shoot|edit|fix|repair|organize|sort|label|price|check)$/i;
// The words a plain count is followed by, up to the clause's first mark.
function countedWords(text, num) {
  return text.slice(num.index + num.length).split(/[,;:.!?()]/)[0].trim().split(/\s+/)
    .map((w) => w.replace(/[^A-Za-z'’-]/g, '')).filter(Boolean).slice(0, 4);
}
// Staff as what the count counts: the word ends its noun phrase.
function staffCounted(words, k) {
  return STAFF.test(words[k]) && (!words[k + 1] || AFTER_COUNT_STOP.test(words[k + 1]));
}
function ownerActs(text, num, prefix) {
  const m = OWNER_DOES.exec(prefix);
  if (!m) return false;
  const verb = m[1].toLowerCase();
  const operates = OWNER_OPERATES.test(verb);
  if (num.dim === 'clock') {
    return operates && m[2].trim().split(/\s+/).some((w) => COUNTED_OBJECT.test(w));
  }
  if (num.dim === 'duration') {
    const task = /^\s*(?:minutes?|mins?|hours?|hrs?)\s+to\s+([a-z]+)/i.exec(text.slice(num.index + num.length));
    return verb === 'take' && Boolean(task) && OWNER_TASK.test(task[1]);
  }
  if (num.dim !== 'plain') return false;
  const words = countedWords(text, num);
  const acts = OWNER_ACTS.test(verb);
  let named = false;
  let added = false;
  for (let k = 0; k < Math.min(3, words.length); k += 1) {
    const w = words[k];
    if (staffCounted(words, k)) return true;
    if (operates && OWNER_EQUIPMENT.test(w)) return true;
    if (operates && added && OWNER_CAPACITY.test(w)) return true;
    if (ROOM_COUNTS.test(w)) return false;
    if (/^(?:times|x)$/i.test(w)) return acts && !/^(?:the|as|more|your|our|that|what)$/i.test(words[k + 1] || '');
    if (INCREMENT.test(w)) { added = true; continue; }
    if (COUNT_MODIFIER.test(w)) continue;
    if (AFTER_COUNT_STOP.test(w)) return acts && named;
    named = true;
  }
  return acts && named;
}

// The flows the money rule reads stay readings: "$2,000 a week", "$500 every Tuesday",
// "$3,000 a month in rent".
const PERIOD_WORD = /^(?:nights?|days?|weeks?|weekends?|weeknights?|weekdays?|fortnights?|months?|years?|seasons?|quarters?|periods?|cycles?|terms?|semesters?|payrolls?|stretch(?:es)?|shifts?|mornings?|afternoons?|evenings?|lunch(?:es)?|dinners?|brunch(?:es)?|services?|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|tonight|today|yesterday)$/i;
const OCCASION_WORD = /^(?:times?|occasions?|holidays?|games?|match(?:es)?|concerts?|shows?|gigs?|events?|festivals?|parades?|storms?|snowstorms?|rainstorms?|heatwaves?|rains?|happy)$/i;
const RATE_RIGHT_AFTER = /^\s*(?:a|an|per|each|every)\s+((?:[A-Za-z'’-]+\s*){1,3})/i;
const RATE_IN_CLAUSE = /\b(?:on|for|from|of|in|with)\s+(?:each|every)\s+((?:[A-Za-z'’-]+\s*){1,3})/i;
// What follows a number past its own unit or the room it counts: "20 minutes
// a table" and "2 covers per table" are rates per table too.
function pastTheCount(text, num) {
  const rest = text.slice(num.index + num.length);
  if (num.dim === 'duration') return rest.replace(/^\s*(?:minutes?|mins?|hours?|hrs?)\b/i, '');
  if (num.dim !== 'plain') return rest;
  const counted = (w) => ROOM_COUNTS.test(w) || STAFF.test(w);
  const two = /^\s*[A-Za-z'’-]+\s+([A-Za-z'’-]+)/.exec(rest);
  if (two && counted(two[1])) return rest.slice(two[0].length);
  const one = /^\s*([A-Za-z'’-]+)/.exec(rest);
  return one && counted(one[1]) ? rest.slice(one[0].length) : rest;
}
function perThing(text, num) {
  const rest = pastTheCount(text, num).split(/[.;:!?]|,\s+(?=(?:but|and|so|while|which|then)\b)/)[0];
  // The noun phrase only, up to its first linking word: "$3 a case on Mondays"
  // is a rate per case. "Every Tuesday's sales" is Tuesday's.
  const thing = (words) => {
    const list = [];
    for (const w of words.trim().split(/\s+/)) {
      if (!w || AFTER_COUNT_STOP.test(w)) break;
      list.push(w.replace(/['’]s$/i, ''));
    }
    return list.length > 0 && !list.some((w) => PERIOD_WORD.test(w) || OCCASION_WORD.test(w));
  };
  const right = RATE_RIGHT_AFTER.exec(rest);
  if (right && thing(right[1])) return true;
  const inClause = RATE_IN_CLAUSE.exec(rest);
  return Boolean(inClause && thing(inClause[1]));
}

const NOT_A_READING = /\b(if|when|whenever|aim|aiming|target|targets|goal|try|trying|test|testing|consider|could|would|['’]d|might|may|can|should|imagine|say|suppose|example|instance|such\s+as|charge|charging|price|priced|pricing|add|adding|raise|raising|cut|cutting|offer|offering|need|needs|want|wants|plan|planning|budget|every|each|per|another|extra|more|fewer|less|move|bet|idea|play|fix|option|step|lever|most|many|industry|rule\s+of\s+thumb|places|restaurants|cafes|bars|venues|operators|rooms)\b/i;
// A number set against the venue's own history is a reading even with no verb in front of
// it: "Down 18% on your usual Tuesday", "12 points under last Friday".
const AGAINST_HISTORY = /^\s*(?:%|percent|per\s+cent|points?|covers?|people|guests?|customers?|tables?|minutes?)?\s*(?:under|over|above|below|ahead\s+of|behind|short\s+of|more\s+than|less\s+than|fewer\s+than|on|from|against|versus|vs\.?)\s+(?:\w+\s+){0,3}?(?:your\s+(?:usual|typical|normal|average|own)|yesterday|last\s+(?:night|week|weekend|month|\w+day))\b/i;
// A clause ends where a new subject could start.
const CLAUSE_BREAK = /[;()]|,\s+(?=(?:but|and|so|while|which|though|although|whereas|yet|then)\b)|\s+(?:but|whereas|while)\s+|\.\s/gi;

function clauseStart(text, index) {
  let start = 0;
  CLAUSE_BREAK.lastIndex = 0;
  let m;
  while ((m = CLAUSE_BREAK.exec(text)) !== null) {
    const after = m.index + m[0].length;
    if (after > index) break;
    start = after;
  }
  return start;
}

const LAST_WORDS = 5;

// "Expect around 45 people tonight" has no subject in front of it and is the
// plainest forecast claim there is. The owner is the subject it leaves out.
const EXPECT_LEAD = /\bexpect(?:ing)?\s+(?:about|around|roughly|up\s+to|close\s+to|near(?:ly)?|over|under|at\s+least)?\s*\$?\s*$/i;

// A reading puts its subject first: "your Tuesdays run 30% under".
const TRIAL_SPAN = /\b(?:run|keep|give|hold|test|try|trial)\s+(?:it|them|this|that|(?:the|your)\s+\w+)\s+(?:for\s+)?(?:about\s+|at\s+least\s+|a\s+full\s+)?$/i;

// A dropped good sentence costs one line; a made-up number shown as the venue's costs the
// owner's trust.

// A dropped line was also dropping what rode with it, so each is set aside only when the
// sentence is nothing but the instruction.
const SAMPLE_VERB = /^\s*(?:(?:first|then|now|so)\s*,?\s+)?(?:read|re-?read|go\s+through|look\s+(?:through|over)|pull(?:\s+up)?|scan|skim|tally|sort|print|export)(?:\s+(?:through|over|back\s+through))?\s+(?:(?:your|the|all|of)\s+){0,3}$/i;
const SAMPLE_NOUN = /^\s+(?:most\s+recent|latest|newest|last)\s+(?:(?:google|yelp|online|guest|customer|delivery)\s+)?(?:reviews?|comments?|ratings?|receipts?|tickets?|checks?|orders?|surveys?|complaints?|messages?|emails?|responses?)\b/i;
const SETUP_VERB = /^\s*(?:(?:first|then|so)\s*,?\s+)?(?:split|divide|break|separate)\s+(?:(?:your|the)\s+)?(?:[a-z]+\s+){0,2}into\s+$/i;
const SETUP_NOUN = /^\s+(?:(?:door|entry|bar|separate|parallel)\s+)?(?:lanes?|lines?|queues?|stations?|registers?|tills?|sections?|zones?)\b/i;
// Who did it: a subject before the verb makes it a narrative, not a command,
// and so does a verb in the past ("Pulled the listing, read your 50 ...").
const NARRATOR = /\b(?:i|we|they|he|she|it|someone|somebody|everyone|everybody|nobody|flock|roost)\b/i;
const PAST_TENSE = /\b(?:\w{2,}(?<!e)ed|fell|rose|grew|went|came|took|got|ran|saw|made|had|was|were|did|found|left|lost|spent|brought|bought|sold|paid|kept|led|said|told|knew|thought)\b/i;
// The room doing something in the past, right in front of its verb, with the number
// within three words after it: a report with or without a time word.
const PAST_TOO = /\b(?:drew|sent|held|gave|won|rang|began|ate|drank|sat|stood|fed|let)\b/;
const DOER_IN_THE_PAST = new RegExp(`\\b(?:${DOER.source}|${ONE_DOER.source})\\s+(?:${OFTEN.source}\\s+)?(?:${PAST_TENSE.source}|${PAST_TOO.source})${VERB_TO_NUMBER.source}`, 'i');
const CLAIM_OPENING = /[:;()[\]꞉ː∶։׃]|[.!?]\s+\S|\b(?:which|who|whom|whose|where|but|because|since|whereas)\b/i;
// What may follow the count: another command, or (lanes) what each lane is for.
// The bare verb only: "pinpointed" or "isolated" is a report, and fails here.
const NEXT_COMMAND = /^(?:then\s+)?(?:tally|count|list|note|mark|fix|find|flag|sort|group|pick|reply|answer|compare|check|write|track|look|read|start|address|share|train|brief|time|watch|move|staff|put|run|keep|add|use|sign|label|post|ask|call|cut|drop|change|test|try|chase|clear|log|circle|highlight|rank|tag|tackle|solve|coach|walk|work|strip|batch|prep|stock|set|open|send|hand|give|seat|greet|quote|text|fill|pinpoint|isolate|identify|single\s+out|figure\s+out)\b/i;
const LANE_DETAIL = /^(?:(?:1|one)\s+for\b|with\b)/i;
const COUNT_IN_WORDS = /\b(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundreds?|thousands?|dozens?|half|halves|thirds?|quarters?|twice|thrice|doubles|doubled|doubling|triples|tripled|tripling)\b/i;
const NARRATOR_AFTER = /\b(?:we|i|our|ours|us|flock|roost)\b/i;
const SHARE_SAYS = /\b(?:every|each|all|most|many|few|several|none|both|majority|minority)\s+(?:(?!(?:that|which|who)\b)[a-z'-]+\s+){0,2}(?:mention|mentions|name|names|say|says|praise|praises|complain|complains|cite|cites|rate|rates|flag|flags|call|calls|bring|brings|point|points|love|loves|hate|hates|want|wants|ask|asks|give|gives|show|shows)\b|\bthey\s+all\b|\ball\s+but\b|\bone\s+(?:in|out\s+of)\b/i;
const RECORDS_SHARE = /\b(?:(?:nearly|almost)\s+)?(?:(?:every|each|all|most|many|few|several|none|both|any)\s+(?:single\s+)?ones?|(?:every|each|all|most|many|few|several|none|both|any|some)\s+of\s+(?:them|those|these)|(?:no|not)\s+(?:single\s+)?one)\b/i;
// A share of the records may be what the command acts on ("answer every
// one", "reply to each one"), and nothing else in its segment.
function shareOfRecords(segment) {
  const body = segment.replace(NEXT_COMMAND, '').replace(/^\s*(?:to|on|with|through|over)\b/i, '').trim();
  const lead = RECORDS_SHARE.exec(body);
  return RECORDS_SHARE.test(lead && lead.index === 0 ? body.slice(lead[0].length) : body);
}
const SAYS_ONE = '(?:mentions|names|says|praises|complains|cites|rates|flags|calls|brings|points|loves|hates|wants|asks|gives|shows)';
const SAY_MANY = '(?:mention|name|say|praise|complain|cite|rate|flag|call|bring|point|love|hate|want|ask|give|show)';
const SAID = '(?:mentioned|named|said|praised|complained|cited|rated|flagged|called)';
const SHARE_CLAIMS = new RegExp(`\\b(?:(?:every|each)\\s+(?:(?!(?:that|which|who)\\b)[a-z'-]+\\s+){0,2}${SAYS_ONE}|(?:every|each)\\s+(?:single\\s+)?one\\s+${SAID}|(?:all|most|many|few|several|none|both|majority|minority)\\s+(?:(?!(?:that|which|who)\\b)[a-z'-]+\\s+){0,2}${SAY_MANY}|(?:every|each|all|most|many|few|several|none|both|some|any)\\s+(?:(?:single\\s+)?one\\s+)?of\\s+(?:them|those|these)\\s+(?:${SAYS_ONE}|${SAY_MANY}|${SAID}))\\b|\\bthey\\s+all\\b|\\ball\\s+but\\b|\\bone\\s+(?:in|out\\s+of)\\b`, 'i');
const COUNT_SAYS = new RegExp(`\\b(?:\\d+|${COUNT_IN_WORDS.source.replace(/^\\b|\\b$/g, '')})\\s+(?:of\\s+(?:them|those|these)\\s+)?(?:(?:that|which|who)\\s+(?:${SAY_MANY}|${SAID})|(?:[a-z'-]+\\s+)?${SAY_MANY})\\b`, 'i');
function claimRides(riding) {
  if (SHARE_CLAIMS.test(riding) || NARRATOR_AFTER.test(riding) || COUNT_SAYS.test(riding)) return true;
  if (/^\s*,?\s*(?:which|who)\b/i.test(riding)) return true;
  return riding.replace(/[.!?]+\s*$/, '').split(/\s*[,;:]\s*|\s+(?:and|then)\s+/i)
    .map((s) => s.replace(/^(?:and|then)\s+/i, '').trim())
    .filter(Boolean)
    .some(shareOfRecords);
}

// 'todo' when the count is set aside, 'claim' when it is read as the venue's,
// and null when the rules below decide.
function countToDo(text, num, prefix, all, alone) {
  if (num.dim !== 'plain') return null;
  const after = text.slice(num.index + num.length);
  const stretchAt = prefix.lastIndexOf(',') + 1;
  const stretch = prefix.slice(stretchAt);
  const sample = SAMPLE_VERB.test(stretch) && SAMPLE_NOUN.exec(after);
  const setup = !sample && SETUP_VERB.test(stretch) && SETUP_NOUN.exec(after);
  const noun = sample || setup;
  if (!noun) return null;
  if (claimRides(after.slice(noun[0].length))) return 'claim';
  if (!alone) return null;
  if (CLAIM_OPENING.test(text.replace(/[.!?]+\s*$/, ''))) return null;
  // Nothing before the command says who did anything.
  const head = text.slice(0, num.index - prefix.length + stretchAt);
  if (SUBJECT.test(head) || NARRATOR.test(head) || PAST_TENSE.test(head)) return null;
  // No other figure rides with it; lanes may say "1 for" each kind of guest.
  if (all.some((n) => n !== num && !(setup && n.dim === 'plain' && (n.value === 0 || n.value === 1)))) return null;
  // And what follows is only more commands, or what each lane is for. A
  // command word in the past is a report ("staff complaints doubled").
  const rest = after.slice(noun[0].length).replace(/[.!?]+\s*$/, '').trim();
  if (!rest) return 'todo';
  if (!/^,/.test(rest) && !/^(?:and|then)\b/i.test(rest)) return null;
  if (COUNT_IN_WORDS.test(rest) || NARRATOR_AFTER.test(rest) || SHARE_SAYS.test(rest)) return null;
  return rest.split(/\s*,\s*|\s+(?:and|then)\s+/i)
    .map((s) => s.replace(/^(?:and|then)\s+/i, '').trim())
    .filter(Boolean)
    .every((s) => ((NEXT_COMMAND.test(s) && !PAST_TENSE.test(s)) || (setup && LANE_DETAIL.test(s))) && !shareOfRecords(s)) ? 'todo' : null;
}

const NUMBER_FIRST_LEAD = /^\s*(?:(?:and|so|then|also|plus)\s+)?(?:(?:(?:last|this|next)\s+(?:night|week|weekend|month|year|(?:mon|tues|wednes|thurs|fri|satur|sun)day)|yesterday|today|tonight|in\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*|on\s+(?:mon|tues|wednes|thurs|fri|satur|sun)days?|another)\s+)?(?:(?:nearly|almost|about|around|roughly|over|under|just\s+over|just\s+under|well\s+over|well\s+under|more\s+than|less\s+than|fewer\s+than|close\s+to|at\s+least|up\s+to|only|barely|exactly|some)\s+)?$/i;
// A share in words says what it is a share of with no "of": "half your
// guests", "half the room".
const SHARE_OF_THE_VENUE = /^\s+(?:of\s+)?(?:your|our|their|them|those|these|the\s+(?:room|floor|tables?|seats?|bar|crowd|covers?|guests?|customers?|reviews?|line|door|place|venue|kitchen|staff|regulars?|nights?|week|menu|sales|orders?|bookings?|reservations?))\b/i;
const FIRST_CLAIM_VERB = /\b(?:is|are|was|were|has|have|had|come|comes|came|arrive|arrives|arrived|ordered|leave|left|wait|waited|stay|stayed|sit|sits|sat|spent|booked|visited|mention|mentioned|named|say|says|said|complain|complains|complained|cite|cites|cited|praise|praises|praised|rated|walked|showed|paid|tipped|returned|go|goes|went|turned|filled|asked|gave|wanted|brought|skipped|cancell?ed|drank|ate|bought|joined|landed|ran|ended|happen|happens|happened)\b|\b(?:guests|customers|diners|patrons|regulars|visitors|people|reviewers|reviews|covers|tables|seats|bookings|parties|groups)\s+(?:\w+\s+)?(?:order|book|visit|spend|walk|show|pay|tip|rate|return|turn|ask|give|want|bring|skip|cancel|drink|eat|buy|join)\b/i;
const NUMBER_FIRST_CLAIM = /^\s*(?:%|percent|per\s+cent)?\s*(?:of\s+(?:them|those|these|your|our)\b|(?:out\s+of|in)\s+(?:\d+|ten|twenty|five|four|three|two|hundred|a\s+hundred)\s+(?:of\s+)?(?:your|our|them|those|these|the)\b|(?:[a-z'-]+\s+){0,3}(?:mentioned|came|walked|left|waited|ordered|booked|visited|complained|said|named|showed|stayed|spent|paid|returned|went|rated|gave|praised|asked|cancell?ed|arrived|turned|sat|ate|drank|bought|tipped|joined|mention|mentions|names|says|complain|complains|praise|praises|cites)\b)/i;
const NUMBER_FIRST_SUGGESTION = /\b(?:should|would|could|can|might|may|aim|aims|target|goal|ceiling|cap|limit|plenty|enough|sensible|healthy|ideal|needs?\s+to|to\s+be|if|when|equals|adds?\s+up\s+to|comes?\s+to)\b|\bis\s+(?:about\s+|roughly\s+|around\s+)?\$|=/i;
function numberFirstClaim(text, num, prefix) {
  const stretch = prefix.slice(prefix.lastIndexOf(',') + 1);
  if (!NUMBER_FIRST_LEAD.test(stretch)) return false;
  const after = text.slice(num.index + num.length).split(/[.!?;]/)[0];
  if (!NUMBER_FIRST_CLAIM.test(after) && !(num.kind === 'fraction' && SHARE_OF_THE_VENUE.test(after))) return false;
  // A share or a rounded number says something only with a verb of its own.
  const rounded = num.kind === 'fraction' || /\S/.test(stretch.replace(/^\s*(?:(?:and|so|then|also|plus)\s+)?/i, ''));
  if (rounded && !FIRST_CLAIM_VERB.test(after.split(',')[0])) return false;
  return PAST_TIME.test(after) || !NUMBER_FIRST_SUGGESTION.test(after);
}

// A word placing the clause in the past, with a subject and a claim verb right in front
// of the number, makes it a reading again, ahead of every exemption below.
const PAST_TIME = /\b(?:last\s+(?:night|week|weekend|month|year|time|\w+day)|yesterday|ago|so\s+far|earlier\s+this\s+(?:week|month))\b/i;
// In a clause placed in the past, any verb in the past after the venue or its people
// makes the number a reading.
const PEOPLE = /\b(?:guests|customers|diners|patrons|regulars|visitors|people|reviewers|reviews|staff|servers|bartenders|crowds?|walk-?ins|bookings|reservations|parties|groups)\b/i;
function pastReading(prefix, after) {
  if (!PAST_TIME.test(prefix) && !PAST_TIME.test(after.split(/[.!?;]/)[0])) return false;
  const tail = prefix.trim().split(/\s+/).slice(-LAST_WORDS).join(' ');
  if (SUBJECT.test(tail) && CLAIM_VERB.test(tail)) return true;
  return (SUBJECT.test(tail) || PEOPLE.test(tail)) && PAST_TENSE.test(tail);
}

const HABITUAL = /\b(?:every|each|most|many)\s+(?:(?:mon|tues|wednes|thurs|fri|satur|sun)days?|days?|nights?|evenings?|mornings?|afternoons?|weekends?|weekdays?|weeks?|months?|shifts?|services?|lunch(?:es)?|brunch(?:es)?|dinners?)\b/i;
const VENUE_DOES = /\b(?:you|your|you['’](?:re|ve)|we|our|the\s+(?:room|floor|kitchen|bar|patio|door|line|crowd|rush|peak|place|venue))\b/i;
const DAY_DOES = /\b(?:hits|runs|peaks|sees|gets|lands|tops|reaches|fills|averages|comes|sits|holds|draws|brings|pulls|ran|peaked|saw|got|landed|topped|reached|filled|averaged|came|sat|held|drew|brought|pulled)\b/i;
const SUPPOSES = /\b(?:if|when|whenever|aim|aiming|target|goal|try|trying|test|testing|consider|could|would|['’]d|might|may|can|should|imagine|suppose|need|needs|want|wants|plan|planning|budget)\b/i;
function standingReading(text, prefix, num, all) {
  if (!HABITUAL.test(prefix) || SUPPOSES.test(prefix)) return false;
  if (TRIAL_SPAN.test(prefix) || /\b(?:a|an)\s*\$?\s*$/i.test(prefix)) return false;
  const tail = prefix.trim().split(/\s+/).slice(-LAST_WORDS).join(' ');
  if (CLAIM_VERB.test(tail) && (VENUE_DOES.test(tail) || DAY_DOES.test(tail))) return true;
  return (DOER_THEN_BASE.test(prefix) && !DOER_AIMED.test(prefix) && !DOER_SPENDS.test(tail) && !ownerActs(text, num, prefix))
    || DOER_IN_THE_PAST.test(prefix) || flowsUnworked(text, prefix, num, all);
}

// Money flowing with no other figure in its sentence to work it from, and no thing it is
// a rate of (perThing).
function flowsUnworked(text, prefix, num, all) {
  const m = DOER_FLOWS.exec(prefix);
  if (!m) return false;
  const verb = m[1].toLowerCase();
  let flows = num.dim === 'money' || num.dim === 'pct';
  if (num.dim === 'duration') flows = verb === 'lose';
  if (num.dim === 'plain') {
    // Whatever is lost is the room's ("you lose 40 every time it rains"); a
    // count given away or kept flows when it counts the room or stands alone.
    const words = countedWords(text, num);
    flows = verb === 'lose' || !words.length || AFTER_COUNT_STOP.test(words[0]);
    for (let k = 0; k < Math.min(3, words.length) && !flows; k += 1) {
      if (ROOM_COUNTS.test(words[k])) flows = true;
      else if (AFTER_COUNT_STOP.test(words[k])) break;
    }
  }
  return flows && !perThing(text, num) && !all.some((n) => n !== num && !n.spelled && n.dim !== 'date');
}

const SCENARIO_BEFORE = /(?:^|[,;:]\s*|^\s*(?:at\s+[^,]{1,60},\s*))(?:running|leaving|keeping|having|operating)\s+(?:your|the)\s+(?:[\w-]+\s+){0,3}?(?:room|rooms|seats|tables|floor|bar|place|venue|space|house|capacity)\s+$/i;
const SCENARIO_AFTER = /^[\s-]+(?:empty|full)\b(?:\s+(?:across|over|for|through|during)\s+(?:(?:a|an|the|one)\s+)?(?!(?:(?:mon|tues|wednes|thurs|fri|satur|sun)days?|weekends?|weeknights?|weekdays?|every|each|your)\b)[\w-]+){0,2},?\s+(?:costs?|means?|leaves?|loses?|burns?|wastes?)\b/i;
function shareScenario(text, num, prefix) {
  return num.kind === 'fraction' && SCENARIO_BEFORE.test(prefix) && SCENARIO_AFTER.test(text.slice(num.index + num.length));
}

function exemptionText(prefix) {
  return prefix
    .replace(/\bmost\s+recent\b/gi, ' ')
    .replace(/\b(?:your|our|the)\s+most\s+(?=[a-z])/gi, ' ')
    .replace(/^\s*(?:just\s+)?(?:like|unlike|as\s+with|compared\s+(?:with|to)|similar\s+to)\b[^,]*,\s*/i, ' ')
    .replace(/\b(?:more|fewer|less)\s+than\s*\$?\s*$/i, ' ');
}

// `alone`: the sentence is the whole answer line or point it sits in, the
// one place a count to do may be set aside (countToDo).
function isReadingSlot(text, num, all = numbersIn(text), alone = false) {
  const prefix = text.slice(clauseStart(text, num.index), num.index);
  if (EXPECT_LEAD.test(prefix)) return true;
  if (pastReading(prefix, text.slice(num.index + num.length))) return true;
  if (numberFirstClaim(text, num, prefix)) return true;
  const toDo = countToDo(text, num, prefix, all, alone);
  if (toDo === 'claim') return true;
  if (toDo === 'todo') return false;
  if (shareScenario(text, num, prefix)) return false;
  if (standingReading(text, prefix, num, all)) return true;
  if (NOT_A_READING.test(exemptionText(prefix))) return false;
  if (TRIAL_SPAN.test(prefix)) return false;
  // "a $12 special", "an 85 seat room": the article makes it a kind of
  // thing, not a reading of one.
  if (/\b(?:a|an)\s*\$?\s*$/i.test(prefix)) return false;
  if (AGAINST_HISTORY.test(text.slice(num.index + num.length))) return true;
  if (!SUBJECT.test(prefix)) return false;
  const tail = prefix.trim().split(/\s+/).slice(-LAST_WORDS).join(' ');
  if (CLAIM_VERB.test(tail)) return true;
  // The doer and its verb in the past ("your guests complained 40 times",
  // "you comped 25 drinks") or in the base form (third round, 2026-11-03).
  if (DOER_IN_THE_PAST.test(prefix)) return true;
  if (DOER_THEN_BASE.test(prefix) && !DOER_AIMED.test(prefix) && !DOER_SPENDS.test(tail)
    && !(num.dim === 'money' && COMMAND_OPENS.test(text) && AND_THE_DOER.test(prefix))
    && !ownerActs(text, num, prefix)) return true;
  return flowsUnworked(text, prefix, num, all);
}

// ── What the venue's numbers support ────────────────────────────────────────

// `share`: a share the owner wrote in words, which only a share may match.
function addValue(list, value, ids, { owner = false, arith = true, dim = 'plain', share = false } = {}) {
  if (!Number.isFinite(value)) return;
  list.push({ value, ids, owner, arith, dim, ...(share ? { share: true } : {}) });
}

// What kind of quantity a fact's own value is, from its unit.
const DIM_OF_UNIT = Object.freeze({
  hour: 'clock',
  usd: 'money',
  minutes: 'duration',
  percent: 'pct',
  km: 'distance',
  tempF: 'temp',
  date: 'date',
});
function dimOfFact(f) {
  return DIM_OF_UNIT[f && f.unit] || 'plain';
}

function buildSupport({ facts = [], extraFacts = [], format = null, texts = [] } = {}) {
  const base = [];
  const counts = new Map();
  for (const f of [...facts, ...extraFacts]) {
    if (!f) continue;
    const ids = new Set([String(f.id)]);
    const v = f.value;
    const dim = dimOfFact(f);
    // An hour fact is the hour it holds, in one half of the day.
    if (typeof v === 'number') {
      addValue(base, v, ids, { dim });
      if (Math.abs(v) <= 1 && v !== 0) addValue(base, v * 100, ids, { dim: 'pct' });
    } else if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim())) {
      addValue(base, Number(v), ids, { dim });
    } else if (Array.isArray(v)) {
      addValue(base, v.length, ids);
    }
    const written = [];
    if (typeof v === 'string' || typeof v === 'number') written.push(String(v));
    if (format) {
      try { written.push(String(format(f))); } catch { /* a value with no rendering */ }
    }
    for (const s of [f.label, f.note]) if (typeof s === 'string') written.push(s);
    for (const s of written) {
      for (const n of numbersIn(s)) {
        if (n.spelled) continue;
        const opts = { arith: n.dim !== 'date' && !n.word, dim: n.dim === 'plain' ? dim : n.dim };
        addValue(base, n.value, ids, opts);
        for (const a of n.alt) addValue(base, a, ids, { ...opts, arith: false });
      }
    }
    if (typeof f.asOf === 'string') {
      for (const n of numbersIn(f.asOf)) {
        addValue(base, n.value, ids, { arith: false, dim: 'date' });
        for (const a of n.alt) addValue(base, a, ids, { arith: false, dim: 'date' });
      }
    }
    const key = String(f.source || '');
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  // "You have three events listed nearby" counts facts the block carries.
  for (const n of counts.values()) addValue(base, n, new Set(), { arith: false });
  for (const t of texts) {
    if (typeof t !== 'string') continue;
    for (const n of numbersIn(t, { owner: true })) {
      if (n.spelled) {
        if (n.kind === 'fraction') addValue(base, n.value, new Set(), { owner: true, arith: false, dim: 'pct', share: true });
        continue;
      }
      const opts = { owner: true, arith: n.dim !== 'date' && !n.word, dim: n.dim };
      addValue(base, n.value, new Set(), opts);
      for (const a of n.alt) addValue(base, a, new Set(), { ...opts, arith: false });
    }
  }
  // The owner's numbers once each.
  const ownerSeen = new Set();
  return {
    base: base.filter((e) => {
      if (!e.owner) return true;
      const key = `${e.value}|${e.dim}|${e.arith}|${Boolean(e.share)}`;
      if (ownerSeen.has(key)) return false;
      ownerSeen.add(key);
      return true;
    }),
  };
}

// The same number, written the way a person writes it.
function close(n, v) {
  if (Math.abs(n - v) <= 0.5) return true;
  if (Math.abs(n) >= 100 && n % 10 === 0 && Math.abs(n - v) <= Math.abs(v) * 0.05) return true;
  return false;
}

// Each result says what kind it is, so a "40%" can only come out of a percentage and a
// "$350" only out of money.
const SAME_KIND = new Set(['plain', 'duration', 'money', 'pct', 'distance', 'temp']);
function derived(a, b) {
  const out = [];
  const A = a.value;
  const B = b.value;
  if (a.dim === 'clock' || b.dim === 'clock') {
    if (a.dim === 'clock' && b.dim === 'clock') out.push({ value: Math.abs(A - B), dim: 'duration' });
    return out;
  }
  if (a.dim === b.dim && SAME_KIND.has(a.dim)) {
    out.push({ value: A + B, dim: a.dim }, { value: Math.abs(A - B), dim: a.dim });
    if (B !== 0 && a.dim !== 'pct') {
      out.push({ value: (A / B) * 100, dim: 'pct' }, { value: Math.abs((A - B) / B) * 100, dim: 'pct' });
    }
    if (a.dim === 'plain') out.push({ value: A * B, dim: 'plain' });
  }
  if (b.dim === 'plain' && ['money', 'duration', 'plain'].includes(a.dim)) {
    out.push({ value: A * B, dim: a.dim });
  }
  if (b.dim === 'pct' && ['money', 'plain', 'duration'].includes(a.dim)) {
    out.push({ value: (A * B) / 100, dim: a.dim });
  }
  return out;
}

// Which of the venue's numbers a claim may simply BE.
const DIRECT = Object.freeze({
  clock: ['clock'],
  date: ['date'],
  plain: ['plain', 'duration', 'pct'],
  duration: ['plain', 'duration'],
  pct: ['pct', 'plain'],
  money: ['money', 'plain'],
});
function directKinds(claimDim, factDim) {
  return (DIRECT[claimDim] || ['plain']).includes(factDim || 'plain');
}

// Which kinds of result a claimed number can be.
function acceptsDim(num, dim) {
  if (num.dim === 'plain') return dim === 'plain' || dim === 'duration';
  return num.dim === dim;
}

// A share in words ("half", "a third") is a rounding of a percentage: it matches one
// within 5 points, and only a percentage (numbersIn).
function nearFor(num) {
  if (num.kind === 'fraction') return (a, b) => Math.abs(a - b) <= 5;
  if (num.dim === 'clock') return (a, b) => Math.abs(a - b) < 0.01;
  return close;
}

/** The ids of a fact or owner number this number simply is, or null. No arithmetic. */
function supportedDirectly(num, support) {
  const targets = [num.value, ...(num.alt || [])];
  const share = num.kind === 'fraction';
  const near = nearFor(num);
  // A percentage may also be a share the facts hold as a fraction (0.42 is 42%), matched
  // at the fraction's own scale: "82%" is not "about 1".
  const ratio = num.dim === 'pct' ? num.value / 100 : null;
  for (const entry of support.base) {
    if (!directKinds(num.dim, entry.dim) || (share && entry.dim !== 'pct') || (entry.share && !share)) continue;
    if (targets.some((t) => near(t, entry.value))) return entry.ids;
    if (ratio !== null && entry.value > 0 && entry.value < 1 && Math.abs(ratio - entry.value) <= (share ? 0.05 : 0.005)) return entry.ids;
  }
  return null;
}

function supportFor(num, support, inPlay = {}) {
  const ids = inPlay.ids instanceof Set ? inPlay.ids : new Set();
  const literals = Array.isArray(inPlay.literals) ? inPlay.literals : [];
  const targets = [num.value, ...(num.alt || [])];
  // Nought and one are never a fabricated count of any consequence, and positions ("your
  // 2nd busiest day") are rankings the owner can check.
  if (num.dim !== 'clock' && num.dim !== 'date' && targets.some((t) => t === 0 || t === 1)) return new Set();
  // A position, never a day of the month (numbersIn reads those as dates).
  if (num.kind === 'ordinal' && num.dim !== 'date' && num.value <= 10) return new Set();

  const direct = supportedDirectly(num, support);
  if (direct) return direct;
  const near = nearFor(num);
  const anchored = support.base.filter((e) => e.arith !== false && (e.owner || [...e.ids].some((id) => ids.has(id))));
  // A number never vouches for itself, which it would as "60 - 30 = 30", and a
  // date is never half of a sum.
  const others = [
    ...anchored,
    ...literals
      .filter((l) => l.value !== num.value && l.dim !== 'date' && !l.word && !l.spelled)
      .map((l) => ({ value: l.value, ids: new Set(), dim: l.dim })),
  ];
  const matches = (d) => acceptsDim(num, d.dim) && near(num.value, d.value);
  for (const a of anchored) {
    for (const b of others) {
      if (a === b || (a.value === b.value && [...a.ids].some((id) => b.ids.has(id)))) continue;
      if (derived(a, b).some(matches) || derived(b, a).some(matches)) return new Set([...a.ids, ...b.ids]);
    }
  }
  return null;
}

// Placeholders are values the server fills in, so they are not the model's
// numbers. They are blanked to a word of the same length so positions hold.
function blankPlaceholders(text) {
  return String(text).replace(/\{\{fact:[A-Za-z_]+\}\}/g, (m) => 'x'.repeat(m.length));
}

/** Check one sentence's numbers against what supports them. */
const OWN_PERIOD = /^\s*(?:(?:a|per|each|every)\s+(week|month)\b|(week|month)ly\b)/i;
const OWN_YEAR = /^\s*(?:(?:a|per|each|every|in\s+a)\s+year\b|yearly\b|annually\b|over\s+(?:52\s+weeks|12\s+months|a\s+(?:full\s+)?year)\b)/i;
function restated(num, support) {
  return support.base.some((e) => directKinds(num.dim, e.dim) && close(num.value, e.value));
}
function yearOf(num, text, support, inPlay) {
  if (num.dim !== 'money' || !OWN_YEAR.test(text.slice(num.index + num.length))) return null;
  for (const lit of inPlay.literals) {
    if (lit.dim !== 'money' || lit.value === num.value || lit.spelled) continue;
    const period = text.slice(lit.index + lit.length).match(OWN_PERIOD);
    if (!period || restated(lit, support)) continue;
    const yearly = lit.value * ((period[1] || period[2]).toLowerCase() === 'week' ? 52 : 12);
    if (Math.abs(num.value - yearly) > Math.max(0.5, yearly * 0.02)) continue;
    const from = supportFor(lit, support, inPlay);
    if (from) return from;
  }
  return null;
}

const SUPPOSING = /\b(?:if|say|suppose|supposing|imagine|assuming|assume|for\s+example|for\s+instance)\b/i;
const RESULT_MARK = /(?:\b(?:that\s+is|that['’]s|that\s+(?:comes|adds\s+up|works\s+out)\s+to|that\s+would\s+be|that['’]d\s+be|which\s+is|which\s+(?:comes|adds\s+up|works\s+out)\s+to|for\s+a\s+total\s+of|equals|(?:comes?|adds?\s+up|works?\s+out)\s+to|(?:that|which|it)\s+totals|totall?ing|you(?:['’]d|['’]ll|\s+would|\s+will)?\s+(?:clear|make|net|gross|take\s+in|bring\s+in|earn|pocket|keep|save|lose|give\s+(?:up|away)))|=)\s*(?:about|roughly|around|nearly|almost|close\s+to|just\s+over|just\s+under|over|under|some)?\s*$/i;
const IS_MARK = /\b(?:is|are)\s+(?:(?:about|roughly|around|nearly|almost|close\s+to|just\s+over|just\s+under|over|under|some)\s+)?$/i;
const OPERAND_SHOWN = /x{10,}/g;
function workedResult(text, num, all) {
  const before = text.slice(0, num.index);
  if (!SUPPOSING.test(before)) return false;
  const shown = all.filter((n) => n !== num && n.index < num.index && n.dim !== 'date' && !n.word && !n.spelled).length
    + (before.match(OPERAND_SHOWN) || []).length;
  if (shown < 2) return false;
  if (RESULT_MARK.test(before)) return true;
  if (!IS_MARK.test(before)) return false;
  const clauseAt = Math.max(before.lastIndexOf(','), before.lastIndexOf(';'), before.lastIndexOf(':')) + 1;
  return all.some((n) => n !== num && n.index >= clauseAt && n.index < num.index && n.dim !== 'date')
    || /x{10,}/.test(before.slice(clauseAt));
}
function workedSteps(a, b) {
  const out = derived(a, b);
  if (b.value !== 0 && (b.dim === 'plain' || b.dim === 'duration') && ['money', 'plain', 'duration'].includes(a.dim)) {
    out.push({ value: a.value / b.value, dim: a.dim });
  }
  return out;
}
const WORKED_OPERANDS = 8;
function workedFrom(num, support, inPlay, all) {
  const ids = inPlay.ids instanceof Set ? inPlay.ids : new Set();
  const operands = [];
  const seen = new Set();
  const take = (e) => {
    const key = `${e.dim}:${e.value}`;
    if (seen.has(key) || operands.length >= WORKED_OPERANDS) return;
    seen.add(key);
    operands.push(e);
  };
  for (const n of all) {
    if (n !== num && n.dim !== 'date' && !n.word && !n.spelled) take({ value: n.value, ids: new Set(), dim: n.dim });
  }
  for (const e of support.base) {
    if (e.arith !== false && !e.owner && [...e.ids].some((id) => ids.has(id))) take(e);
  }
  const pool = [
    ...operands.map((e, src) => ({ ...e, src })),
    ...operands.map((e, src) => ({ ...e, src, dim: 'plain' })).filter((e, src) => operands[src].dim === 'duration'),
  ];
  // Within 5%, since a worked figure is said rounded ("$110 less 25 to 30% is about $75
  // to $80"); the wrong product this exists for is far off ($4,000 for $3,040).
  const matches = (d) => (acceptsDim(num, d.dim) || (num.dim === 'plain' && d.dim === 'pct'))
    && (close(num.value, d.value) || Math.abs(num.value - d.value) <= Math.abs(d.value) * 0.05);
  for (let i = 0; i < pool.length; i += 1) {
    for (let j = 0; j < pool.length; j += 1) {
      if (pool[i].src === pool[j].src) continue;
      // A share of a base: the one first step whose base may come back.
      const shareOfBase = pool[j].dim === 'pct' && pool[i].dim !== 'pct';
      for (const r of workedSteps(pool[i], pool[j])) {
        if (matches(r)) return true;
        for (let k = 0; k < pool.length; k += 1) {
          if (pool[k].src === pool[i].src || pool[k].src === pool[j].src) {
            if (k === i && shareOfBase && [pool[i].value + r.value, Math.abs(pool[i].value - r.value)]
              .some((value) => matches({ value, dim: pool[i].dim }))) return true;
            continue;
          }
          if (workedSteps(r, pool[k]).some(matches) || workedSteps(pool[k], r).some(matches)) return true;
        }
      }
    }
  }
  return false;
}

function checkSentenceNumbers(sentence, support, { alone = false } = {}) {
  const inPlay = inPlayFor([sentence]);
  const text = asciiDigits(blankPlaceholders(sentence));
  const ids = new Set();
  const all = numbersIn(text);
  for (const num of all) {
    if (!isReadingSlot(text, num, all, alone)) {
      // A worked figure inside a supposition still adds up: a number the
      // facts or the owner hold, a year of a week, or the bounded search.
      if (workedResult(text, num, all) && !supportedDirectly(num, support)
        && !yearOf(num, text, support, inPlay) && !workedFrom(num, support, inPlay, all)) {
        return { ok: false, ids, number: text.slice(num.index, num.index + num.length) };
      }
      continue;
    }
    const from = supportFor(num, support, inPlay) || yearOf(num, text, support, inPlay);
    const written = text.slice(num.index, num.index + num.length);
    if (!from) return { ok: false, ids, number: written };
    for (const id of from) ids.add(id);
  }
  return { ok: true, ids };
}

/** What an answer shows: the facts it cites and the numbers it writes. */
function inPlayFor(sentences) {
  const ids = new Set();
  const literals = [];
  for (const s of sentences) {
    for (const m of String(s).matchAll(/\{\{fact:([A-Za-z_]+)\}\}/g)) ids.add(m[1]);
    literals.push(...numbersIn(blankPlaceholders(s)));
  }
  return { ids, literals };
}

/** The reason one sentence must go, or null. */
function sentenceVeto(sentence, { mode } = {}) {
  if (FABRICATED_SOURCE.test(sentence)) return 'a study or survey nobody can find';
  if (NO_DATA_AS_EMPTY.test(sentence)) return 'missing data read as an empty room';
  if (mode === 'advice' && FALSE_MEASUREMENT.test(sentence) && !/\{\{fact:/.test(sentence)) {
    return 'general advice dressed as our measurement';
  }
  return null;
}

module.exports = {
  MAX_ANSWER_SENTENCES,
  MAX_POINTS,
  MAX_PLAIN_SENTENCES,
  MAX_POINT_CHARS,
  BULLET,
  RESPONSE_SCHEMA,
  parseAnswer,
  assemble,
  splitSentences,
  repairDashes,
  tidyNumbers,
  wholeAnswerVeto,
  sentenceVeto,
  numbersIn,
  isReadingSlot,
  buildSupport,
  supportFor,
  checkSentenceNumbers,
  inPlayFor,
  PROHIBITED_ADVICE,
  UPSELL,
  PROMPT_LEAK,
  FABRICATED_SOURCE,
  FALSE_MEASUREMENT,
  NO_DATA_AS_EMPTY,
};
