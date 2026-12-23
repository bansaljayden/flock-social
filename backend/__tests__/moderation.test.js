// Run: node --test (from backend/) — uses Node's built-in test runner, no deps.
const test = require('node:test');
const assert = require('node:assert');

// Force the production posture BEFORE requiring the module (the provider-configured
// + required flags are read at require time).
process.env.IMAGE_MODERATION_REQUIRED = 'true';
process.env.VISION_API_KEY = 'test-key'; // marks an image provider as configured

const moderation = require('../utils/moderation');

// A real 1x1 PNG so moderateImage's data-URL → Blob conversion runs for real
// (an https:// URL would be fetched for bytes before the stubbed provider).
const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('text: clean text allowed, profanity blocked', () => {
  assert.strictEqual(moderation.moderateText('lets meet at 8pm').allowed, true);
  assert.strictEqual(moderation.moderateText('you piece of shit').allowed, false);
});

// The provider is Cloud Vision SafeSearch, reached over fetch, so the stub
// point is fetch itself. Each test installs one and restores it after.
const realFetch = global.fetch;
function stubVision(handler) {
  global.fetch = async () => handler();
}
function safeSearch(annotation) {
  return {
    ok: true,
    json: async () => ({ responses: [{ safeSearchAnnotation: annotation }] }),
  };
}
const CLEAN = { adult: 'VERY_UNLIKELY', racy: 'UNLIKELY', violence: 'VERY_UNLIKELY', medical: 'VERY_UNLIKELY' };

test.afterEach(() => { global.fetch = realFetch; });

test('image: provider configured but ERRORS -> rejected (fail-closed)', async () => {
  // Simulate timeout / quota / network failure from the provider.
  stubVision(() => { throw new Error('simulated provider error'); });
  const res = await moderation.moderateImage(TINY_PNG);
  assert.strictEqual(res.allowed, false, 'must REJECT the upload when the provider errors');
  assert.strictEqual(res.reason, 'moderation_error');
});

test('image: non-200 from provider -> rejected (fail-closed)', async () => {
  stubVision(() => ({ ok: false, status: 403, json: async () => ({}) }));
  const res = await moderation.moderateImage(TINY_PNG);
  assert.strictEqual(res.allowed, false);
  assert.strictEqual(res.reason, 'moderation_error');
});

test('image: 200 with no annotation -> rejected (learned nothing)', async () => {
  stubVision(() => ({ ok: true, json: async () => ({ responses: [{}] }) }));
  const res = await moderation.moderateImage(TINY_PNG);
  assert.strictEqual(res.allowed, false);
  assert.strictEqual(res.reason, 'moderation_error');
});

test('image: adult verdict -> rejected', async () => {
  stubVision(() => safeSearch({ ...CLEAN, adult: 'LIKELY' }));
  const res = await moderation.moderateImage(TINY_PNG);
  assert.strictEqual(res.allowed, false);
  assert.strictEqual(res.reason, 'unsafe_adult');
});

test('image: POSSIBLE racy -> rejected (strict category on a teen app)', async () => {
  stubVision(() => safeSearch({ ...CLEAN, racy: 'POSSIBLE' }));
  const res = await moderation.moderateImage(TINY_PNG);
  assert.strictEqual(res.allowed, false);
  assert.strictEqual(res.reason, 'unsafe_racy');
});

test('image: POSSIBLE violence -> allowed (softer category, avoids eating normal photos)', async () => {
  stubVision(() => safeSearch({ ...CLEAN, violence: 'POSSIBLE' }));
  const res = await moderation.moderateImage(TINY_PNG);
  assert.strictEqual(res.allowed, true);
});

test('image: safe verdict -> allowed', async () => {
  stubVision(() => safeSearch(CLEAN));
  const res = await moderation.moderateImage(TINY_PNG);
  assert.strictEqual(res.allowed, true);
});


test('venue text from a map provider is not refused for being a real name', () => {
  const PLACE = 'ChIJN1t_tDeuEmsRUsoyG83frY4';
  for (const name of ["Dick's Sporting Goods", 'Cox Farms', "Wang's Kitchen", "Hell's Kitchen", 'Sexy Fish', 'Bloody Run Road', 'Butt Rd', "Fanny's Diner"]) {
    assert.strictEqual(moderation.moderateVenueText(name, PLACE).allowed, true, `${name} refused with a place id`);
    assert.strictEqual(moderation.moderateVenueText(name, null).allowed, moderation.moderateText(name).allowed,
      `${name}: without a place id the verdict must be the general one`);
  }
  // A slur or an explicit term is still refused whatever the source.
  const hard = 'the ' + String.fromCharCode(102, 117, 99, 107) + ' bar';
  assert.strictEqual(moderation.moderateVenueText(hard, PLACE).allowed, false);
  assert.strictEqual(moderation.moderateVenueText(hard, null).allowed, false);
  // Empty and a too-short id fall back to the full list.
  assert.strictEqual(moderation.moderateVenueText('', PLACE).allowed, true);
  assert.strictEqual(moderation.moderateVenueText("Dick's", 'abc').allowed, false);
  // The refusal names the venue rather than the person.
  assert.match(moderation.VENUE_REJECTED_MESSAGE, /venue/);
  assert.ok(!/—/.test(moderation.VENUE_REJECTED_MESSAGE));
});

// Text a reader could retype into a browser, a messaging app or a phone.
const LINKS_REFUSED = [
  'evil.com', 'see evil.com now', 'EVIL.COM', 'sub.evil.co.uk', 'evil.com/path',
  'evil.ai', 'evil.dev', 'evil.club',
  'https://x', 'http:evil', 'www.evil', 'x://y',
  'evil[.]com', 'evil(.)com', 'evil{.}com', 'evil [.] com', 'evil[dot]com', 'evil(dot)com',
  'evil\u200B.com', 'evil.\u200Bcom', 'ev\u200Dil\u2060.com', 'evil\u00AD.com', 'evil\uFEFF.com',
  'evil\uFF0Ecom', 'evil\uFE0F.com',
  // Shown right to left, these read evil.com and t.co.
  '\u202Emoc.live', '\u202Eoc.t',
  '\u043F\u0440\u0438\u043C\u0435\u0440.\u0440\u0444',
];

const LINKS_ALLOWED = [
  'Friday dinner', '', '7.30', 'Dinner 12.24', 'Dinner at 7.30pm', '$12.50 each', 'v1.2', 'No. 5',
  "St. Patrick's", "St. Patrick's at Joe's", 'Dr. Lee', 'Mt. Airy', 'a.m.', 'Brunch 10 a.m. sharp',
  'p.m. drinks', 'e.g. tacos', 'U.S.A. night', 'J.R. turns 30', 'Ph.D. party',
  'Wait... what', 'Wait...what', 'Dinner...', 'So\u2026 yes', 'Dinner. Then drinks.',
  'Dinner / drinks @ 7', 'Xmas 12-25-2026', '\u{1F468}\u200D\u{1F469}\u200D\u{1F467} dinner',
  'Caf\u00E9 night', '\u05D0\u05E8\u05D5\u05D7\u05EA \u05E2\u05E8\u05D1\u200F',
];

test('readsLikeLink: the table of refused and allowed text', () => {
  for (const text of LINKS_REFUSED) {
    assert.strictEqual(moderation.readsLikeLink(text), true, `${JSON.stringify(text)} should read as a link`);
    assert.strictEqual(moderation.readsLikeContact(text), true, `${JSON.stringify(text)} should read as contact`);
  }
  for (const text of LINKS_ALLOWED) {
    assert.strictEqual(moderation.readsLikeLink(text), false, `${JSON.stringify(text)} should not read as a link`);
  }
  for (const notText of [undefined, null, 7.3, ['evil.com'], { a: 'evil.com' }]) {
    assert.strictEqual(moderation.readsLikeLink(notText), false);
    assert.strictEqual(moderation.readsLikeContact(notText), false);
  }
});

test('readsLikeContact: handles and phone numbers, with or without hidden characters', () => {
  const refused = [
    'follow @some_handle', '@ab', 'me@example', '@\u200Bsome_handle', '\u202Eeldnah_emos@',
    'call 555-123-4567', '(555) 123 4567', '+1 555.123.4567', '5 5 5 1 2 3 4 5 6 7',
    '555\u200B-123\u2060-4567', '\uFF15\uFF15\uFF15 123 4567 89',
  ];
  for (const text of refused) {
    assert.strictEqual(moderation.readsLikeContact(text), true, `${JSON.stringify(text)} should read as contact`);
  }
  const allowed = [
    'Friday dinner', 'Dinner / drinks @ 7', 'Xmas 12-25-2026', 'Table for 12 at 7.30', 'Maya', 'J.R.',
    "St. Patrick's", 'Room 204, 8pm', '12 Main St', '',
  ];
  for (const text of allowed) {
    assert.strictEqual(moderation.readsLikeContact(text), false, `${JSON.stringify(text)} should pass`);
  }
});
