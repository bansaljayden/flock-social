//     "drink special(s)" and "drink deal(s)" are unambiguous. A PRICE on drinks
//     is how a bar writes a drink deal, though ("2-for-1 drinks", "$5 drinks",
//     "half-price drinks", "BOGO drinks"), so drinks next to a deal word count
//     unless the deal names a soft drink (DEAL_DRINKS_RE and SOFT_DRINK_RE
//     below; for a promotion, only its title or description can name one):
//     a cafe's "2-for-1 drinks: lattes and teas" still reaches everyone.
const { ageFromDob } = require('./age');

const OVER_21_AGE = 21;

const DRINK_WORDS = Object.freeze([
  // Beer
  'beer', 'beers', 'ale', 'ales', 'ipa', 'ipas', 'lager', 'lagers', 'pilsner', 'pilsners',
  'pint', 'pints', 'drafts', 'on draft', 'cask', 'casks', 'keg', 'kegs',
  'brewery', 'breweries', 'brewpub', 'brewpubs', 'taproom', 'taprooms', 'oktoberfest', 'octoberfest',
  // Wine
  'wine', 'wines', 'winery', 'wineries', 'champagne', 'prosecco', 'mimosa', 'mimosas', 'sangria', 'sangrias',
  // Spirits and mixed drinks
  'spirits', 'liquor', 'liquors', 'whiskey', 'whiskeys', 'whisky', 'whiskies', 'bourbon', 'bourbons',
  'tequila', 'tequilas', 'mezcal', 'vodka', 'vodkas', 'rum', 'rums', 'gin',
  'cocktail', 'cocktails', 'margarita', 'margaritas', 'shots', 'seltzer', 'seltzers',
  // Drinking itself
  'alcohol', 'alcoholic', 'booze', 'boozy', 'happy hour', 'happy hours', 'bottomless',
  'drink special', 'drink specials', 'drink deal', 'drink deals',
  'pub crawl', 'pub crawls', 'bar crawl', 'bar crawls',
  '21+', '21 and over', '21 and up', '21 & over', '21 & up',
]);

const SMOKE_WORDS = Object.freeze([
  'hookah', 'hookahs', 'shisha', 'cigar', 'cigars', 'cigarette', 'cigarettes', 'tobacco',
  'vape', 'vapes', 'vaping', 'nicotine', 'cannabis', 'marijuana', 'thc', 'dispensary', 'dispensaries',
]);

const OVER_21_WORDS = Object.freeze([...DRINK_WORDS, ...SMOKE_WORDS]);

// The edges are "not a letter or digit" rather than \b, which would never fire after the
// "+" in "21+".
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const OVER_21_RE = new RegExp(
  `(?<![a-z0-9])(?:${OVER_21_WORDS.map((w) => escapeRe(w).split(' ').join('[\\s-]*')).join('|')})(?![a-z0-9])`,
  'i'
);

// Drinks with a price on them: a deal word within a few words before "drink(s)", or a
// price within a few words after it.
const DEAL = String.raw`(?:(?:\d+|one|two)[\s-]*for[\s-]*(?:\d+|one|two)|bogo|buy[\s-]+one[\s,-]*get[\s-]+one|half[\s-]*(?:price|off)|\$\s*\d+(?:\.\d{1,2})?|\d+\s*%\s*off|discounted|cheap)`;
const DEAL_DRINKS_RE = new RegExp(
  String.raw`(?<![a-z0-9])${DEAL}(?![a-z0-9])(?:[\s,:-]+[a-z0-9'&]+){0,3}?[\s,:-]+drinks?(?![a-z0-9])` +
    String.raw`|(?<![a-z0-9])drinks?(?:[\s,:-]+[a-z0-9'&]+){0,3}?[\s,:-]+${DEAL}(?![a-z0-9])`,
  'i'
);
// A soft drink the deal names makes its "drinks" coffee, tea and the like, and the deal
// reaches everyone.
const SOFT_DRINK_RE = new RegExp(
  String.raw`(?<![a-z0-9])(?:coffees?|lattes?|espressos?|cappuccinos?|mochas?|teas?|chai|matcha|smoothies?|juices?|lemonades?|sodas?|soft[\s-]*drinks?|milkshakes?|shakes|boba|hot[\s-]*chocolates?|cocoa|mocktails?|frapp(?:e|uccino)s?|cold[\s-]*brews?|kombucha|slushies?|slushes?)(?![a-z0-9])`,
  'i'
);

// Accents folded first, so an accented letter is a letter to the edges above:
// "Ginés" is a name, and unfolded its "é" would end a word and leave "gin".
const fold = (t) => t.normalize('NFKD').replace(/[̀-ͯ]/g, '');

// The three questions the rule asks, over texts already folded.
const foldTexts = (texts) => texts.filter((t) => typeof t === 'string' && t !== '').map(fold);
const hasListWord = (folded) => folded.some((t) => OVER_21_RE.test(t));
const hasPricedDrinks = (folded) => DEAL_DRINKS_RE.test(folded.join(' \n '));
const namesSoftDrink = (folded) => SOFT_DRINK_RE.test(folded.join(' \n '));

function mentionsOver21(...texts) {
  const folded = foldTexts(texts);
  return hasListWord(folded) || (hasPricedDrinks(folded) && !namesSoftDrink(folded));
}

// ONLY THE DEAL ITSELF CAN SAY ITS DRINKS ARE SOFT. The title and the
// description are where an owner says what the deal is ("2-for-1 drinks",
// "any iced latte or cold brew"), so a soft drink named there excuses the
// price on the drinks. The time slot and the days hold a schedule. A soft
// drink typed into one of them is odd at best and a way around the rule at
// worst ("$5 drinks" with the days "Daily, sodas too"), and the rule errs
// toward hiding, so those two boxes can make a deal a drink deal and can
// never excuse one.
function promotionIsOver21(p) {
  if (!p) return false;
  const shown = foldTexts([p.title, p.description, p.time_slot, p.days]);
  if (hasListWord(shown)) return true;
  return hasPricedDrinks(shown) && !namesSoftDrink(foldTexts([p.title, p.description]));
}

// A Ticketmaster event as routes/events.js maps it.
function eventIsOver21(e) {
  if (!e) return false;
  const acts = Array.isArray(e.attractions) ? e.attractions.map((a) => a && a.name) : [];
  return mentionsOver21(e.name, e.attraction_name, e.genre, e.subgenre, ...acts);
}

// The same rule as a deal: a list word, or drinks with a price on them, in any of the
// three makes it an event for people we know are 21.
function venueEventIsOver21(e) {
  if (!e) return false;
  const shown = foldTexts([e.title, e.event_date, e.event_time]);
  if (hasListWord(shown)) return true;
  return hasPricedDrinks(shown) && !namesSoftDrink(foldTexts([e.title]));
}

// 21 or older by the stored date of birth. No date, or one that is not a real
// calendar date, is not a known age, and that answer is no.
function knownOver21(dob, now = new Date()) {
  const age = ageFromDob(dob, now);
  return Number.isInteger(age) && age >= OVER_21_AGE;
}

// The viewer's answer, read fresh from users.date_of_birth (req.user carries no
// birthday).
async function viewerKnownOver21(db, userId, now = new Date()) {
  if (!db || userId == null) return false;
  try {
    const { rows } = await db.query('SELECT date_of_birth FROM users WHERE id = $1', [userId]);
    return knownOver21(rows[0] ? rows[0].date_of_birth : null, now);
  } catch (err) {
    console.error('Viewer age read failed:', err.message);
    return false;
  }
}

// The same answer for many viewers in one read: the ids we know are 21, as a Set.
async function viewersKnownOver21(db, userIds, now = new Date()) {
  const ids = [...new Set((Array.isArray(userIds) ? userIds : []).map(Number).filter(Number.isInteger))];
  if (!db || ids.length === 0) return new Set();
  try {
    const { rows } = await db.query('SELECT id, date_of_birth FROM users WHERE id = ANY($1::int[])', [ids]);
    return new Set(rows.filter((r) => knownOver21(r.date_of_birth, now)).map((r) => Number(r.id)));
  } catch (err) {
    console.error('Viewer age read failed:', err.message);
    return new Set();
  }
}

module.exports = {
  OVER_21_AGE,
  DRINK_WORDS,
  SMOKE_WORDS,
  OVER_21_WORDS,
  DEAL_DRINKS_RE,
  SOFT_DRINK_RE,
  mentionsOver21,
  promotionIsOver21,
  eventIsOver21,
  venueEventIsOver21,
  knownOver21,
  viewerKnownOver21,
  viewersKnownOver21,
};
