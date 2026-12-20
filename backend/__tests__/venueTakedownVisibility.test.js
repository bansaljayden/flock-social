// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { sanitizeVenueData } = require('../utils/venuePayload');

const FRONTEND = path.join(__dirname, '..', '..', 'frontend', 'src');
const APP_FILE = path.join(FRONTEND, 'App.js');
const FIREBASE_FILE = path.join(FRONTEND, 'services', 'firebase.js');
const DASHBOARD_FILE = path.join(__dirname, '..', 'routes', 'venueDashboard.js');

// Line endings normalised: these files are edited on Windows and on CI, and a
// guard that passes or fails on \r\n is a guard nobody can trust.
const read = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');

const appSrc = read(APP_FILE) + read(path.join(FRONTEND, 'screens', 'VenueDashboard.js'));
const firebaseSrc = read(FIREBASE_FILE);
const dashboardSrc = read(DASHBOARD_FILE);

// Comments are prose and must never satisfy a check about code. Every source
// assertion below runs against this, not against the raw file.
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '');
}
const appCode = stripComments(appSrc);
const firebaseCode = stripComments(firebaseSrc);
const dashboardCode = stripComments(dashboardSrc);

// ─── 1. The field name, end to end ───────────────────────────────────────────

test('the server states the takedown flag on BOTH owner lists', () => {
  // The frontend contract below is only worth anything if this is still true.
  const promoList = /router\.get\('\/promotions'[\s\S]*?^}\);/m.exec(dashboardCode);
  const eventList = /router\.get\('\/events'[\s\S]*?^}\);/m.exec(dashboardCode);
  assert.ok(promoList, 'GET /promotions not found in routes/venueDashboard.js');
  assert.ok(eventList, 'GET /events not found in routes/venueDashboard.js');
  assert.match(promoList[0], /hidden_by_moderation/, 'GET /promotions stopped stating hidden_by_moderation');
  assert.match(eventList[0], /hidden_by_moderation/, 'GET /events stopped stating hidden_by_moderation');
});

test('the server still refuses an edit to hidden content with 409 CONTENT_HIDDEN', () => {
  // The whole reason the interface has to show the state: this refusal exists
  // and reads as nonsense when nothing on screen ever mentioned a takedown.
  const conflicts = dashboardCode.match(/status\(409\)[\s\S]{0,400}?CONTENT_HIDDEN/g) || [];
  assert.strictEqual(
    conflicts.length, 2,
    'expected exactly two CONTENT_HIDDEN refusals (promotions PUT, events PUT); ' +
    `found ${conflicts.length}. If a third resource grew one, the dashboard has to render it too.`
  );
});

test('App.js reads the flag the server sends', () => {
  assert.match(
    appCode, /hidden_by_moderation/,
    'App.js does not mention hidden_by_moderation anywhere. A taken-down promotion ' +
    'renders identically to a running one and the owner is told nothing.'
  );
});

test('the events mapper carries the takedown flag through', () => {
  const m = /setVenueEventsList\(\([\s\S]{0,400}?\)\)\);/.exec(appCode);
  assert.ok(m, 'the events list mapper was not found in App.js');
  assert.match(
    m[0], /hidden_by_moderation: isModerationHidden\(e\)/,
    'the events mapper drops the takedown flag, so the events tab can never show one'
  );
});

// ─── 2. isModerationHidden, executed rather than grepped ─────────────────────

// Pulled out of App.js and run. A source check would pass on a helper that
// always returned false; this does not.
const isModerationHidden = (() => {
  const m = /const isModerationHidden = ([\s\S]*?);\n/.exec(appCode);
  assert.ok(m, 'const isModerationHidden not found in App.js — it was renamed, and this guard went with it.');
  return new Function(`return (${m[1]});`)();
})();

test('isModerationHidden reads both spellings the server actually sends', () => {
  // GET /promotions and GET /events derive `hidden_by_moderation`.
  assert.strictEqual(isModerationHidden({ hidden_by_moderation: true }), true, 'list row');
  assert.strictEqual(isModerationHidden({ is_hidden: true }), true, 'write response row');

  // And a running row is not hidden, however it is spelled.
  assert.strictEqual(isModerationHidden({ hidden_by_moderation: false, is_hidden: false }), false);
  assert.strictEqual(isModerationHidden({ title: 'Half price apps' }), false, 'flag absent');
  assert.strictEqual(isModerationHidden(null), false);
  assert.strictEqual(isModerationHidden(undefined), false);

  assert.strictEqual(isModerationHidden({ is_hidden: 'false' }), false, "the string 'false' is not true");
  assert.strictEqual(isModerationHidden({ is_hidden: 1 }), false);
  assert.strictEqual(isModerationHidden({ hidden_by_moderation: 'yes' }), false);
});

// ─── 3. No control that cannot succeed ───────────────────────────────────────

// The promotions list body and the events list body, isolated so an assertion
// about one cannot be satisfied by the other.
function listBody(anchor) {
  const start = appCode.indexOf(anchor);
  assert.notStrictEqual(start, -1, `list anchor not found in App.js: ${anchor}`);
  // To the start of the next tab rather than a fixed 4000 characters.
  const end = appCode.indexOf("{venueTab === '", start);
  assert.ok(end > start, `no tab follows the list at ${anchor}`);
  return appCode.slice(start, end);
}
const promoListBody = listBody('Your promotions ({promotions.length})');
const eventListBody = listBody('Your events ({venueEventsList.length})');

test('the Edit control does not render on a taken-down promotion or event', () => {
  // This project treats a control that cannot succeed as a defect.
  for (const [what, body] of [['promotion', promoListBody], ['event', eventListBody]]) {
    // The label names the deal or event since 2026-10-03 (`Edit ${title}`).
    const edit = /\{!hidden && \(\s*<button aria-label=\{(?:promo|event)\.title \? `Edit /.exec(body);
    assert.ok(
      edit,
      `the ${what} Edit button is not gated on the takedown flag. It renders on a row ` +
      'the server will answer 409 CONTENT_HIDDEN for.'
    );
  }
});

test('Delete still renders on a taken-down promotion and event', () => {
  // The handler is what identifies the control either way, and it is what this test is
  // about.
  for (const [what, body, handler] of [
    ['promotion', promoListBody, 'deletePromo('],
    ['event', eventListBody, 'deleteEvent('],
  ]) {
    assert.ok(body.includes(handler), `${what} row lost its Delete control`);
    assert.match(body, /aria-label=\{(promo|event)\.title \?/, `${what} Delete lost its accessible name`);
    // Read backwards from the handler instead and look at what actually precedes it.
    const before = body.slice(Math.max(0, body.indexOf(handler) - 200), body.indexOf(handler));
    const lastButton = before.lastIndexOf('<button');
    assert.ok(
      lastButton === -1 || !before.slice(0, lastButton).includes('{!hidden && ('),
      `the ${what} Delete button was gated on the takedown flag; deleting a hidden row is ` +
      'exactly what the server tells the owner to do.'
    );
  }
  for (const verb of ['DELETE FROM venue_promotions', 'DELETE FROM venue_events']) {
    const at = dashboardCode.indexOf(verb);
    assert.notStrictEqual(at, -1, `${verb} not found in routes/venueDashboard.js`);
    // Bounded by the closing quote of the string literal it sits in.
    const stmt = dashboardCode.slice(at, dashboardCode.indexOf("'", at));
    assert.ok(
      !/is_hidden/.test(stmt),
      `${verb} grew an is_hidden predicate; the dashboard offers Delete on hidden rows ` +
      'because it does not have one.'
    );
  }
});

test('both lists render the takedown notice', () => {
  assert.match(promoListBody, /<ModerationHiddenNotice kind="promotion"/);
  assert.match(eventListBody, /<ModerationHiddenNotice kind="event"/);
});

test('the takedown copy promises nothing that does not exist', () => {
  const m = /const MODERATION_HIDDEN_COPY = \{([\s\S]*?)\};/.exec(appCode);
  assert.ok(m, 'MODERATION_HIDDEN_COPY not found in App.js');
  const copy = m[1];

  // What must be there: the fact, and the two things that actually work.
  for (const line of copy.split('\n').filter((l) => l.includes(':'))) {
    assert.match(line, /Removed by moderation/, `takedown copy does not say what happened: ${line.trim()}`);
    assert.match(line, /cannot be edited/, `takedown copy does not say the edit will fail: ${line.trim()}`);
    assert.match(line, /Delete it and/, `takedown copy does not name the way out: ${line.trim()}`);
  }

  for (const forbidden of [/appeal/i, /contact support/i, /under review/i, /reach out/i, /permanently/i, /—/]) {
    assert.ok(!forbidden.test(copy), `takedown copy promises or claims something untrue: ${forbidden}`);
  }
});

// A modal's own onSave, run with stand-ins for everything it calls.
function saveHandler(modal, world) {
  const open = appCode.indexOf('onSave={', appCode.indexOf(`<${modal}\n`)) + 'onSave='.length;
  let depth = 0;
  let end = open;
  do {
    if (appCode[end] === '{') depth += 1;
    if (appCode[end] === '}') depth -= 1;
    end += 1;
  } while (depth > 0);
  const scope = new Proxy(world, { has: (t, k) => typeof k === 'string' && !(k in globalThis) });
  return new Function('scope', `with (scope) { return (${appCode.slice(open + 1, end - 1)}); }`)(scope);
}

// `const name = ...;` on one line of the dashboard, with the same stand-ins.
function lineOf(name, world) {
  const m = new RegExp(`const ${name} = (.*);\\n`).exec(appCode);
  assert.ok(m, `${name} not found in the dashboard`);
  return new Function(...Object.keys(world), `return (${m[1]});`)(...Object.values(world));
}

test('a 409 from the server is reconciled into the list, and the dead form is closed', async () => {
  for (const [modal, editing, update, setList, setShow, setEditing, mark, close] of [
    ['PromoModal', 'editingPromo', 'updateVenuePromotion', 'setPromotions', 'setShowPromoModal', 'setEditingPromo', 'markPromoTakenDown', 'closePromoModal'],
    ['EventModal', 'editingEvent', 'updateVenueEvent', 'setVenueEventsList', 'setShowEventModal', 'setEditingEvent', 'markEventTakenDown', 'closeEventModal'],
  ]) {
    const save = async (code, stillOpen) => {
      const screen = { rows: [{ id: 4, title: 'Wings' }, { id: 5, title: 'Trivia' }], open: true, said: [] };
      const world = {
        [setList]: (fn) => { screen.rows = fn(screen.rows); },
        [setShow]: (v) => { screen.open = v; },
        [setEditing]: () => {},
      };
      Object.assign(world, {
        [mark]: lineOf(mark, world),
        [close]: lineOf(close, world),
        [editing]: { id: 4 },
        [update]: async () => { throw Object.assign(new Error('no'), { code }); },
        showToast: (line) => { screen.said.push(line); },
        userMessage: (e, line) => line,
      });
      await saveHandler(modal, world)({ title: 'Wings', desc: '', time: '', date: '', days: [] }, () => stillOpen);
      return screen;
    };

    const refused = await save('CONTENT_HIDDEN', true);
    assert.deepStrictEqual(refused.rows.map((r) => r.hidden_by_moderation === true), [true, false], `${modal}: a 409 did not mark its own row hidden`);
    assert.strictEqual(refused.open, false, `${modal}: a 409 left the composer open on a form that can never save`);
    assert.strictEqual(refused.said.length, 1, `${modal}: a 409 said nothing`);

    const movedOn = await save('CONTENT_HIDDEN', false);
    assert.strictEqual(movedOn.rows[0].hidden_by_moderation, true);
    assert.strictEqual(movedOn.open, true, `${modal}: a late 409 closed a form opened since`);

    const failed = await save('SOMETHING_ELSE', true);
    assert.deepStrictEqual(failed.rows, [{ id: 4, title: 'Wings' }, { id: 5, title: 'Trivia' }]);
    assert.strictEqual(failed.open, true, `${modal}: a failed save threw away what was typed`);
  }
});

test('a 404 on delete is reconciled, not reported as a failure', () => {
  // The server answers 404 for "not yours / already gone", so the row in front of the
  // owner does not exist.
  for (const [what, setter] of [['promotion', 'setPromotions'], ['event', 'setVenueEventsList']]) {
    const m = new RegExp(`const delete${what === 'promotion' ? 'Promo' : 'Event'} = async[\\s\\S]{0,700}?\\n    \\};`).exec(appCode);
    assert.ok(m, `the ${what} delete handler was not found in App.js`);
    assert.match(m[0], /status === 404/, `the ${what} delete handler does not reconcile a 404`);
    assert.ok(
      (m[0].match(new RegExp(`${setter}\\(prev =>`, 'g')) || []).length >= 2,
      `the ${what} delete handler reports a 404 without dropping the row it says is gone`
    );
  }
});

test('a newly created event is prepended, matching the order the server returns', () => {
  // GET /events orders by created_at DESC.
  const at = appCode.indexOf('const created = await createVenueEvent(');
  assert.notStrictEqual(at, -1, 'the event create branch was not found in App.js');
  // `toRow(created)` since 2026-10-20: one mapping for the created and the
  // edited row, which also carries the server's public_status.
  assert.match(
    appCode.slice(at, at + 700), /setVenueEventsList\(prev => \[(?:\{ id: created\.id|toRow\(created\))/,
    'a new event is appended, so it sorts differently before and after a reload'
  );
});

// ─── 4. A failed list read is not an empty list ──────────────────────────────

test('a failed promotions or events read never renders as "create your first one"', () => {
  assert.ok(
    !/getVenuePromotions\(\)\.catch\(\(\) => \(\{ promotions: \[\] \}\)\)/.test(appCode),
    'the promotions read still swallows its failure into an empty list'
  );
  assert.ok(
    !/getVenueEvents\(\)\.catch\(\(\) => \(\{ events: \[\] \}\)\)/.test(appCode),
    'the events read still swallows its failure into an empty list'
  );
  assert.match(appCode, /venueListErrors/, 'no load-failure state exists for the owner content lists');

  for (const [what, body] of [['promotions', promoListBody], ['events', eventListBody]]) {
    assert.match(body, new RegExp(`venueListErrors\\.${what}`), `${what} list does not read its own error state`);
    assert.match(body, /Try again/, `${what} list offers no way to retry a failed read`);
    // under a failure banner is still the same false statement.
    assert.match(
      body, new RegExp(`venueListErrors\\.${what} \\? null :`),
      `${what} list still prints its create-your-first-one empty state after a failed read`
    );
  }
});

test('a failed read leaves the rows that did load on screen', () => {
  // The banner must not replace the list.
  for (const [what, body] of [['promotions', promoListBody], ['events', eventListBody]]) {
    const listVar = what === 'promotions' ? 'promotions' : 'venueEventsList';
    const errorFirst = body.indexOf(`venueListErrors.${what} && (`);
    const lengthCheck = body.indexOf(`${listVar}.length === 0`);
    assert.notStrictEqual(errorFirst, -1, `${what} error banner not found`);
    assert.notStrictEqual(lengthCheck, -1, `${what} length check not found`);
    assert.ok(
      errorFirst < lengthCheck,
      `${what}: the error state is branched BEFORE the list, so a failed read hides rows that did load`
    );
  }
});

// ─── 5. The venue payload contract ───────────────────────────────────────────

test('rating survives the round trip under one name, from either name', () => {
  assert.strictEqual(sanitizeVenueData({ name: 'Bar', stars: 4.4 }).data.rating, 4.4);
  assert.strictEqual(sanitizeVenueData({ name: 'Bar', rating: 4.1, stars: 2 }).data.rating, 4.1, 'the canonical name wins');
  assert.strictEqual(sanitizeVenueData({ name: 'Bar', stars: 4.4 }).data.stars, undefined, 'stars is not echoed back');
});

test('price survives the round trip when price_level is unusable', () => {
  for (const [priceLevel, label] of [
    [undefined, 'absent'],
    [null, 'null'],
    ['2', 'a numeric string'],
    ['PRICE_LEVEL_MODERATE', 'an unmapped Places v1 name'],
    [2.5, 'not an integer'],
  ]) {
    const { data } = sanitizeVenueData({ name: 'Bar', price: '$$', price_level: priceLevel });
    assert.strictEqual(data.price_level, 2, `price_level ${label}: the '$$' beside it was thrown away`);
  }
  // And the integer still wins when it is a real one.
  assert.strictEqual(sanitizeVenueData({ name: 'Bar', price: '$', price_level: 3 }).data.price_level, 3);
  assert.strictEqual(sanitizeVenueData({ name: 'Bar', price_level: 0 }).data.price_level, 0, 'free is a price level');
});

test('the price alias is clamped exactly as hard as the integer it feeds', () => {
  // Out of range is dropped, never clamped, the same way a rating of 1e308 is dropped
  // rather than printed as 5.
  for (const bad of ['$$$$$', '$$$$$$$$', '££', 'cheap', '', '  ', '$ $', '2', 4, ['$$'], { toString: () => '$$' }, null]) {
    const { data } = sanitizeVenueData({ name: 'Bar', price: bad });
    assert.strictEqual(data.price_level, null, `let ${JSON.stringify(bad)} through as a price level`);
  }
  assert.strictEqual(sanitizeVenueData({ name: 'Bar', price: ' $$$ ' }).data.price_level, 3, 'surrounding space is not a reason to drop a price');
  // The output still carries no `price` string of its own — one name per fact,
  // and no free-text display field a sender could put anything into.
  assert.strictEqual(sanitizeVenueData({ name: 'Bar', price: '$$' }).data.price, undefined);
});

test('a garbage price_level with no price alias is still dropped', () => {
  // The pre-existing rule this change must not weaken (utilAudit.test.js pins
  // it too): an out-of-range integer is not clamped into a plausible one.
  for (const bad of [99, -1, 5, 1e308, NaN]) {
    assert.strictEqual(sanitizeVenueData({ name: 'Bar', price_level: bad }).data.price_level, null, `price_level ${bad}`);
  }
});

// ─── 6. One definition of the auth token ─────────────────────────────────────

test('firebase.js does not keep its own copy of the auth-token key', () => {
  assert.ok(
    !/flockToken/.test(firebaseCode),
    "services/firebase.js still spells out 'flockToken'. api.js owns that name."
  );
  assert.match(
    firebaseCode, /import \{[^}]*getToken as getAuthToken[^}]*\} from '\.\/api'/,
    'services/firebase.js does not take the auth token from api.js'
  );
  assert.match(firebaseCode, /getAuthToken\(\)/, 'firebase.js imports the token reader but does not call it');
  assert.match(firebaseCode, /signInKey\(token\)/, 'the session key is no longer derived from the sign-in the token belongs to');
  assert.match(
    firebaseCode, /handledSession === session/,
    'the session watcher stopped comparing token values; an account switch would no longer re-register this device'
  );
});
