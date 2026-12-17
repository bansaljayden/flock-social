/**
 * A RETRY IS THE SAME SEND, UNDER THE SAME ID.
 *
 * The app waits a few seconds for its own message to come back and, hearing
 * nothing, shows "Didn't send. Tap to retry". On a connection that dropped
 * after the server stored the row, the retry used to be a new message with a
 * new id, so everybody else read the line twice. And a photo whose echo was
 * lost stayed up as an unsent bubble beside its own stored row, because no
 * stored row said which send it was.
 *
 * The server now keeps a send's client id on its row (migration 141), answers
 * a send whose id it already holds with that row, and returns the id on the
 * reader's own history rows. What the app has to do for that to work:
 *
 *   1. A retry carries the id of the bubble it retries, in a plan and in a DM.
 *   2. A stored row's id reaches the row on screen (the two row mappers).
 *   3. When a bubble and a stored row both carry an id, the id decides whether
 *      the row is that send: for text as well as photos, and whatever the
 *      bubble thinks is the newest row it was sent after.
 *
 * App.js cannot be imported (it is the whole app), so its helpers are lifted
 * out by name and run, the way chatEchoOrderAndRetraction.test.js does it.
 *
 * HOW TO RUN
 *   cd frontend && CI=true npx react-scripts test --watchAll=false
 */

const fs = require('fs');
const path = require('path');
const { localeTime, localeDate, localeDateTime } = require('../lib/localeFormat');

const appSource = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');

// Skip comments and strings, match brackets, stop at the `;` that closes it.
function declarationFrom(source, start, what) {
  let i = source.indexOf('=', start) + 1;
  let depth = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') { i = source.indexOf('\n', i); if (i === -1) break; continue; }
    if (ch === '/' && next === '*') { const end = source.indexOf('*/', i + 2); i = end === -1 ? source.length : end + 2; continue; }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i += 1;
      while (i < source.length) {
        if (source[i] === '\\') { i += 2; continue; }
        if (source[i] === quote) { i += 1; break; }
        i += 1;
      }
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
    else if (ch === ';' && depth === 0) return source.slice(start, i + 1);
    i += 1;
  }
  throw new Error(`unterminated declaration for ${what}`);
}

function moduleConst(name) {
  const start = appSource.search(new RegExp(`^const ${name} = `, 'm'));
  if (start === -1) throw new Error(`no module-scope \`const ${name} =\` in App.js`);
  return declarationFrom(appSource, start, name);
}

function callback(name) {
  const start = appSource.indexOf(`  const ${name} = useCallback(`);
  if (start === -1) throw new Error(`no \`${name} = useCallback(\` in App.js`);
  return declarationFrom(appSource, start, name);
}

const HELPERS = [
  'SERVER_ID_MAX', 'isServerId', 'sameSend', 'newClientId', 'echoMatches', 'newestServerId',
  'sendLandedAs', 'landedSends', 'orderByServerId', 'retractedSince', 'retractedIdsIn',
  'saidByAny', 'withoutBlockedQuote', 'dropRetracted', 'DM_PAGE_SIZE', 'heldServerIds',
  'pageAgainstHeld', 'heldBeforeDrop', 'mergeHistory', 'mapFlockRow', 'mapDmRow',
];
const H = (() => {
  const chunk = HELPERS.map(moduleConst).join('\n');
  // eslint-disable-next-line no-new-func
  return new Function('localeTime', 'localeDate', 'localeDateTime', `${chunk}\nreturn { ${HELPERS.join(', ')} };`)(localeTime, localeDate, localeDateTime);
})();

const ME = 4;
const stored = (id, text, extra = {}) => ({
  id, sender_id: ME, sender_name: 'Me', message_text: text, message_type: 'text', created_at: '2026-12-10T02:00:00Z', ...extra,
});

describe('a retry carries the id of the bubble it retries', () => {
  test('in a plan', () => {
    const sent = [];
    // eslint-disable-next-line no-new-func
    const retry = new Function('useCallback', 'removeFailedFlockMessage', 'setFlocks', 'transmitFlockMessage',
      `${callback('retryFailedMessage')}\nreturn retryFailedMessage;`)(
      (fn) => fn, () => {}, () => {}, (flockId, text, opts) => { sent.push({ flockId, text, opts }); },
    );
    retry(7, { id: 1700000000001, text: 'on my way', message_type: 'text', clientId: 'cmine1', failed: true });
    expect(sent).toHaveLength(1);
    expect(sent[0].opts.client_id).toBe('cmine1');
    expect(sent[0].text).toBe('on my way');
    // A failed bubble stored by a build from before ids has none to keep.
    retry(7, { id: 1700000000002, text: 'old one', failed: true });
    expect(sent[1].opts.client_id).toBe(null);
  });

  test('in a DM', () => {
    const sent = [];
    // eslint-disable-next-line no-new-func
    const retry = new Function('useCallback', 'setDirectMessages', 'transmitDm',
      `${callback('retryFailedDm')}\nreturn retryFailedDm;`)(
      (fn) => fn, () => {}, (userId, payload) => { sent.push({ userId, payload }); },
    );
    retry(9, { id: 'temp-1', text: 'outside', message_type: 'text', clientId: 'cdm1', failed: true });
    expect(sent[0].payload.client_id).toBe('cdm1');
  });

  test('and the two sends use the id they are given, and mint one only when given none', () => {
    const flock = callback('transmitFlockMessage');
    expect(flock).toContain('const clientId = opts.client_id || newClientId();');
    expect(flock).not.toContain('const clientId = newClientId();');
    const dm = callback('transmitDm');
    expect(dm).toContain('const clientId = payload.client_id || newClientId();');
    expect(dm).not.toContain('const clientId = newClientId();');
    // Both transports send that same id, so the route's answer and the
    // socket's echo name the same send.
    expect(flock.match(/client_id: clientId/g)).toHaveLength(2);
    // And a send refused for want of a friendship keeps it on the request.
    expect(dm.match(/client_id: clientId/g)).toHaveLength(3);
    expect(dm).toContain('sendWithRequest(userId, tempId, { ...payload, client_id: clientId });');
  });
});

describe("a stored row's id reaches the row on screen", () => {
  test('on the reader\'s own rows, in a plan and in a DM', () => {
    expect(H.mapFlockRow(stored(21, 'hi', { client_id: 'cA' }), ME).clientId).toBe('cA');
    expect(H.mapDmRow(stored(21, 'hi', { client_id: 'cA' }), ME).clientId).toBe('cA');
  });

  test('and a row that carries none gets no such field', () => {
    // Somebody else's row (the server sends null), or a row from before the
    // server kept ids.
    for (const row of [stored(21, 'hi', { client_id: null }), stored(21, 'hi')]) {
      expect('clientId' in H.mapFlockRow(row, ME)).toBe(false);
      expect('clientId' in H.mapDmRow(row, ME)).toBe(false);
    }
  });
});

describe('when a bubble and a stored row both carry an id, the id decides', () => {
  const bubble = (id, text, extra = {}) => ({
    id, text, sender: 'You', senderId: ME, message_type: 'text', failed: true, ...extra,
  });

  test('a photo whose echo was lost is settled by the next history read', () => {
    const photo = bubble(1700000000101, '', {
      message_type: 'image', image: 'data:image/jpeg;base64,AAA', clientId: 'cP', afterId: 20, failed: false, pending: true,
    });
    const row = H.mapFlockRow(stored(21, '', { message_type: 'image', thumb_url: 'data:image/jpeg;base64,T', client_id: 'cP' }), ME);
    expect(H.sendLandedAs(photo, row)).toBe(true);
    expect(H.mergeHistory([photo], [row]).map((m) => m.id)).toEqual([21]);
    // Another photo of theirs is not it, however alike the two look.
    const other = H.mapFlockRow(stored(22, '', { message_type: 'image', thumb_url: 'data:image/jpeg;base64,T', client_id: 'cQ' }), ME);
    expect(H.sendLandedAs(photo, other)).toBe(false);
    expect(H.mergeHistory([photo], [other]).map((m) => m.id)).toEqual([22, photo.id]);
  });

  test('two lines that say the same thing are told apart', () => {
    // "ok" twice: the first landed, the second did not. By words alone the
    // landed row took whichever bubble came first.
    const first = bubble(1700000000201, 'ok', { clientId: 'c1', afterId: 20 });
    const second = bubble(1700000000202, 'ok', { clientId: 'c2', afterId: 20 });
    const row = H.mapFlockRow(stored(21, 'ok', { client_id: 'c2' }), ME);
    expect(H.sendLandedAs(first, row)).toBe(false);
    expect(H.sendLandedAs(second, row)).toBe(true);
    expect(H.mergeHistory([first, second], [row]).map((m) => m.id)).toEqual([21, first.id]);
  });

  test("a retry's bubble is matched to the row its first try stored, though that row is older than the bubble's mark", () => {
    // First try: stored as row 21, echo lost. Rows 22 and 23 arrived. The
    // retry draws a new bubble marked "sent after 23" under the same id.
    const retried = bubble(1700000000301, 'on my way', { clientId: 'cR', afterId: 23, failed: false, pending: true });
    const history = [stored(21, 'on my way', { client_id: 'cR' }), stored(22, 'a'), stored(23, 'b')].map((r) => H.mapFlockRow(r, ME));
    expect(H.sendLandedAs(retried, history[0])).toBe(true);
    expect(H.mergeHistory([retried], history).map((m) => m.id)).toEqual([21, 22, 23]);
  });

  test('a row with no id keeps the old rules: words for text, nothing for a photo', () => {
    const line = bubble(1700000000401, 'ok', { clientId: 'c1', afterId: 20 });
    expect(H.sendLandedAs(line, H.mapFlockRow(stored(21, 'ok'), ME))).toBe(true);
    expect(H.sendLandedAs(line, H.mapFlockRow(stored(19, 'ok'), ME))).toBe(false);
    const photo = bubble(1700000000402, '', { message_type: 'image', image: 'data:image/jpeg;base64,AAA', clientId: 'cP', afterId: 20 });
    expect(H.sendLandedAs(photo, H.mapFlockRow(stored(21, '', { message_type: 'image', thumb_url: 'data:image/jpeg;base64,T' }), ME))).toBe(false);
  });
});
