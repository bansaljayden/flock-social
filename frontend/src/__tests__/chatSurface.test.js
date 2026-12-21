/** DM and flock chat, client side. */

const { localeTime, localeDate, localeDateTime } = require('../lib/localeFormat');
const fs = require('fs');
const path = require('path');

const appPath = path.join(__dirname, '..', 'App.js');
const apiPath = path.join(__dirname, '..', 'services', 'api.js');
const appSource = fs.readFileSync(appPath, 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'ChatDetail.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'DmDetail.js'), 'utf8')
  // The badge is still server truth and the assertion on it is unchanged; the row that
  // draws it is simply in a fourth file now.
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'ChatListScreen.js'), 'utf8')
  // The rule is about the app's long-string sites, not about which file holds them, so
  // the file is read here rather than the count lowered.
  + fs.readFileSync(path.join(__dirname, '..', 'components', 'PaymentSheets.js'), 'utf8');
const apiSource = fs.readFileSync(apiPath, 'utf8');

/* The stream itself is `components/chat` NOW, and that is why several counts below
   dropped from two to one and then to none. */
const dmScreenSource = fs.readFileSync(path.join(__dirname, '..', 'screens', 'DmDetail.js'), 'utf8');
const flockScreenSource = fs.readFileSync(path.join(__dirname, '..', 'screens', 'ChatDetail.js'), 'utf8');
/* A concatenated source cannot tell you that BOTH have the fix; it only tells you that
   one of them does. */
const CHAT_SCREENS = [['flock', flockScreenSource], ['DM', dmScreenSource]];
const chatModule = (f) => fs.readFileSync(path.join(__dirname, '..', 'components', 'chat', f), 'utf8');
const messageListSource = chatModule('MessageList.js');
const chatInputBarSource = chatModule('ChatInputBar.js');
const messageRowSource = chatModule('MessageRow.js');
const statusLineSource = chatModule('StatusLine.js');

function extractDeclaration(source, name) {
  const start = source.search(new RegExp(`^const ${name} = `, 'm'));
  if (start === -1) throw new Error(`extractDeclaration: no module-scope \`const ${name} =\` in source`);
  let i = source.indexOf('=', start) + 1;
  let depth = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      i = source.indexOf('\n', i);
      if (i === -1) break;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end === -1 ? source.length : end + 2;
      continue;
    }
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
  throw new Error(`extractDeclaration: unterminated declaration for ${name}`);
}

const HELPER_NAMES = [
  'SERVER_ID_MAX',
  'isServerId',
  'newestFromOthers',
  'oldestServerId',
  'prependOlder',
  'conversationStamp',
  'DM_PAGE_SIZE',
  'NOT_CONNECTED_HINT',
];

const helpers = (() => {
  const chunk = HELPER_NAMES.map((n) => extractDeclaration(appSource, n)).join('\n');
  // The lifted declarations format dates through lib/localeFormat, which App.js imports.
  return new Function('localeTime', 'localeDate', 'localeDateTime', `${chunk}\nreturn { ${HELPER_NAMES.join(', ')} };`)(localeTime, localeDate, localeDateTime);
})();

const {
  newestFromOthers,
  oldestServerId,
  prependOlder,
  conversationStamp,
  DM_PAGE_SIZE,
  NOT_CONNECTED_HINT,
} = helpers;

describe('flock chat unread', () => {
  test('the phantom `read` field is gone from the unread predicate', () => {
    // The exact expression that shipped. If it comes back, so does a dot that
    // lights when you read a flock and never goes out.
    expect(appSource).not.toMatch(/m\.sender !== 'You' && !m\.read/);
    // And nothing else writes or reads a `read` flag on a chat message either,
    // which is what made the predicate a constant.
    expect(appSource).not.toMatch(/\bread: (true|false)\b/);
  });

  test('the badge is server truth, and the caught-up cursor writes through to it', () => {
    // flockSeen stays as the PUT watermark, in a ref: nothing renders from it, so writing
    // it must not cost a render.
    expect(appSource).toMatch(/const flockSeenRef = useRef\(null\);/);
    expect(appSource).not.toMatch(/setFlockSeen/);
    expect(appSource).toMatch(/flock_chat_seen/);
    expect(appSource).toMatch(/unread: Number\(f\.unread_count\) \|\| 0/);
    expect(appSource).toMatch(/const hasUnread = \(f\.unread \|\| 0\) > 0;/);
    // The failed PUT releases its key.
    expect(appSource).toMatch(/markFlockRead\(selectedFlockId, newest\)\.catch\(\(\) => \{\s*if \(readPutRef\.current === key\) readPutRef\.current = '';\s*\}\)/);
    expect(appSource).toMatch(/unread: chatOpen \? \(f\.unread \|\| 0\) : \(f\.unread \|\| 0\) \+ 1/);
  });

  test('newestFromOthers separates "nothing new" from "nothing known"', () => {
    // No history fetched yet. This MUST be null, not 0: a flock whose messages
    // have never been read must draw no dot rather than a guess.
    expect(newestFromOthers([])).toBeNull();
    // Only your own messages is also "nothing to be told about".
    expect(newestFromOthers([{ id: 5, sender: 'You' }])).toBeNull();
    // Optimistic bubbles carry temp string ids and can never be a cursor.
    expect(newestFromOthers([{ id: 'temp-abc', sender: 'Mia' }])).toBeNull();
    expect(newestFromOthers([
      { id: 4, sender: 'Mia' },
      { id: 9, sender: 'You' },
      { id: 7, sender: 'Ben' },
    ])).toBe(7);
  });

  test('a flock with no fetched history does not claim it has no messages', () => {
    expect(appSource).not.toMatch(/'No messages yet'/);
  });
});

describe('scrollback', () => {
  test('both message readers send the before cursor the routes have always taken', () => {
    expect(apiSource).toMatch(/export async function getDMs\(userId, \{ before \} = \{\}\)/);
    expect(apiSource).toMatch(/export async function getMessages\(flockId, \{ before \} = \{\}\)/);
    expect(apiSource).toMatch(/\?before=\$\{encodeURIComponent\(before\)\}/);
  });

  test('both threads offer the control and both loaders exist', () => {
    expect(appSource).toMatch(/const loadOlderDms = useCallback/);
    expect(appSource).toMatch(/const loadOlderFlockMessages = useCallback/);
    // Both screens still OFFER it: each hands MessageList the loader and the
    // exhausted flag, and without both the module draws no control at all.
    expect(appSource.match(/\n\s*onLoadOlder=\{/g)).toHaveLength(2);
    expect(appSource.match(/\n\s*atTop=\{/g)).toHaveLength(2);
    // And the one button both of them get is still the sentence the rest of the app uses.
    expect(messageListSource).toMatch(/\{olderLoading \? 'Loading' : 'Load earlier messages'\}/);
  });

  test('oldestServerId ignores bubbles the server never gave an id to', () => {
    expect(oldestServerId([])).toBeNull();
    expect(oldestServerId([{ id: 'temp-1' }, { id: 'temp-2' }])).toBeNull();
    expect(oldestServerId([{ id: 40 }, { id: 12 }, { id: 'temp-3' }])).toBe(12);
  });

  test('prependOlder tiles without duplicating and keeps identity when it adds nothing', () => {
    const current = [{ id: 10 }, { id: 11 }];
    const merged = prependOlder(current, [{ id: 8 }, { id: 9 }]);
    expect(merged.map((m) => m.id)).toEqual([8, 9, 10, 11]);
    // A row that arrived between the two reads belongs where it already is.
    expect(prependOlder(current, [{ id: 10 }])).toBe(current);
    // Same object back means the screen does not re-render and, more
    // importantly, that the caller can tell the top has been reached.
    expect(prependOlder(current, [])).toBe(current);
  });

  test('a full page is the only thing that offers more behind it', () => {
    // The page size the control is gated on has to be the routes' default, or
    // the button either never appears or never retires.
    expect(DM_PAGE_SIZE).toBe(50);
  });

  test('auto-scroll follows the tail, not the length', () => {
    // Loading older messages grows the list at the TOP.
    expect(appSource).not.toMatch(/const chatTailRef = useRef\(null\)/);
    expect(appSource).not.toMatch(/const chatEndRef = useRef/);
    expect(appSource).not.toMatch(/const dmChatEndRef = useRef/);
    expect(appSource).not.toMatch(/scrollIntoView\(\{ behavior: 'instant', block: 'end' \}\)/);
    // Both halves now read the messages in the list rather than its rows, and that is the
    // same property stated over the right set.
    expect(messageListSource).toMatch(/lastId !== prev\.lastId/);
    expect(messageListSource).toMatch(/messages\.length > prev\.count/);
    expect(messageListSource).toMatch(/syntheticSet \? list\.filter\(\(m\) => !syntheticSet\.has\(m && m\.id\)\) : list/);
    expect(flockScreenSource).toMatch(/syntheticIds=\{SYNTHETIC_ROW_IDS\}/);
    expect(appSource).not.toMatch(/chatMsgCountRef|dmMsgCountRef/);
    expect(messageListSource).not.toMatch(/msgCountRef/);
  });
});

describe('DM read state', () => {
  test('the read route finally has a caller', () => {
    expect(apiSource).toMatch(/export async function markDmRead\(messageId\)/);
    expect(apiSource).toMatch(/\/api\/dm\/\$\{messageId\}\/read/);
    expect(appSource).toMatch(/markDmRead\(msg\.id\)\.catch/);
  });

  test('a DM landing in the open thread is not counted unread', () => {
    expect(appSource).toMatch(/unread: \(isYou \|\| threadOpen\) \? d\.unread : d\.unread \+ 1/);
    // Read off the ref every render writes, not closed over: this effect is
    // keyed on authUser and a captured selectedDmId would be stale all session.
    expect(appSource).toMatch(/const target = catchUpTargetRef\.current \|\| \{\};/);
  });
});

describe('claims a chat screen must not make', () => {
  test('neither thread renders an empty state while its history is on the wire', () => {
    expect(appSource).toMatch(/const \[dmMessagesLoading, setDmMessagesLoading\] = useState\(false\)/);
    expect(appSource).toMatch(/\{dmMessagesLoading && selectedDm\.messages\.length === 0 \? \(/);
    expect(appSource).toMatch(/!messagesLoading && flock\.messages\.length === 0/);
  });

  test('both threads draw a skeleton rather than a blank rectangle', () => {
    expect(appSource).toMatch(/const ChatSkeleton = /);
    // FOUR uses, and the count is deliberate rather than loosened, because a count is
    // what catches one of these being quietly deleted.
    expect(appSource.match(/<ChatSkeleton /g)).toHaveLength(4);
    expect(appSource).toMatch(/<ChatSkeleton label=\{label\} \/>/);
    // And the chunk fallback is a skeleton for the chat screens specifically,
    // not a bare colour for everything.
    expect(appSource).toMatch(/\{chat \? <ChatSkeleton \/> : null\}/);
  });

  test('the still-in strip asks only while the server has a window open', () => {
    // reconfirmSweep opens the window a few hours before a confirmed plan and
    // `flock.reconfirm` is null the rest of the time.
    const gate = flockScreenSource.indexOf('{flock.reconfirm?.open && (');
    expect(gate).toBeGreaterThan(-1);
    const ask = flockScreenSource.indexOf('Still in? ');
    expect(ask).toBeGreaterThan(gate);
    expect(flockScreenSource.match(/Still in\? /g)).toHaveLength(1);
    // No gate closes between the two: the ask is inside it, not after it.
    expect(flockScreenSource.slice(gate, ask)).not.toMatch(/\n {8}\)\}/);
    // And the answer goes through the App.js action that patches the count.
    expect(flockScreenSource).toMatch(/await reconfirmFlock\(flock\.id\);/);
  });

  test('a send in flight says so', () => {
    // The word and the dimming both moved into the module, and both screens still ask for
    // them per row.
    expect(appSource.match(/<StatusLine status="sending" \/>/g)).toHaveLength(2);
    expect(statusLineSource).toMatch(/sending: 'Sending',/);
    expect(messageRowSource).toMatch(/opacity: pending \? 0\.6 : 1,/);
    // It is asked of EVERY row in flight, not just the newest, on both screens.
    CHAT_SCREENS.forEach(([name, src]) => {
      expect({ name, ok: /if \(m\.pending\) return <StatusLine status="sending" \/>;/.test(src) })
        .toEqual({ name, ok: true });
      // No screen picks "the last own row" to hang it on any more.
      expect({ name, lastOwn: /lastOwn(Dm)?Id/.test(src) }).toEqual({ name, lastOwn: false });
    });
  });

  test('a shared venue keeps no caption line, search running or not', () => {
    // Both screens blank a venue card's text, because the caption ("Check out Kome!") is
    // what the CARD says and printing it above the card says it twice.
    CHAT_SCREENS.forEach(([name, src]) => {
      // The DM screen stamps the vote onto the same object (see voteOnDmCard in
      // DmDetail.js), so the row may carry fields after the blanked text.
      expect({ name, blanks: /isCard \? \{ \.\.\.(m|quoted), text: ''(, [^}]+)? \} : (m|quoted)/.test(src) })
        .toEqual({ name, blanks: true });
      expect({ name, guarded: /if \(isCard \|\|/.test(src) }).toEqual({ name, guarded: true });
    });
  });
});

describe('the refusal a new user actually hits', () => {
  test('"not connected" is a standing explanation, not a two second toast', () => {
    // The New Message sheet searches every account by name, so the ordinary
    // way to start a DM finds strangers and the first send is refused.
    expect(NOT_CONNECTED_HINT.test("You can only do that with people you're connected with.")).toBe(true);
    expect(NOT_CONNECTED_HINT.test('Message is required')).toBe(false);
    expect(appSource).toMatch(/const \[dmNotConnected, setDmNotConnected\] = useState\(\{\}\)/);
    expect(appSource).toMatch(/You are not connected to \{selectedDm\.name\} yet/);
    expect(appSource).toMatch(/Send a friend request/);
  });

  test('the refusal wording still matches what the server sends', () => {
    // If backend/utils/relationships.js is reworded, this goes red here rather
    // than silently degrading to the old toast in front of a user.
    const relationships = fs.readFileSync(
      path.join(__dirname, '..', '..', '..', 'backend', 'utils', 'relationships.js'),
      'utf8'
    );
    const match = /const NOT_CONNECTED_MESSAGE = "([^"]+)"/.exec(relationships);
    expect(match).not.toBeNull();
    expect(NOT_CONNECTED_HINT.test(match[1])).toBe(true);
  });
});

describe('a block landing mid-thread', () => {
  test('the blocked flag the route already sends is read', () => {
    // GET /api/dm/:userId answers a blocked pair with `{ messages: [], blocked: true }`.
    expect(appSource).toMatch(/if \(data\.blocked\) \{/);
    expect(appSource).toMatch(/const \[dmBlocked, setDmBlocked\] = useState\(\{\}\)/);
    expect(appSource).toMatch(/You can no longer message \{selectedDm\.name\}/);
    expect(appSource).toMatch(/These messages are not available\./);
  });

  test('the composer is removed rather than left live', () => {
    // The gate is what matters and it has not moved: a blocked pair gets no
    // composer at all, rather than one that takes typing and refuses the send.
    expect(appSource).toMatch(/\{!dmBlocked\[String\(selectedDmId\)\] && \(\s*<>/);
    expect(appSource).toMatch(/\{!dmBlocked\[String\(selectedDmId\)\] && \(\s*<>[\s\S]{0,2600}<ChatInputBar/);
    // The DM screen draws no tab bar, so the composer IS the bottom of the phone and has
    // to carry the home indicator inset itself.
    expect(chatInputBarSource).toMatch(/paddingBottom: 'var\(--safe-bottom\)'/);
  });

  test('the live blocked_by event closes the thread too', () => {
    // Without this the thread stayed open and typeable until the screen was
    // left and re-entered, and every send was refused with a two second toast.
    expect(appSource).toMatch(/return onBlockedBy\(\(\{ userId \}\) => \{[\s\S]*?setDmBlocked/);
  });
});

describe('layout', () => {
  test('a message with nowhere to break wraps instead of widening the phone', () => {
    // The message body is MessageRow's now, so the rule is asserted once in
    // the file that draws it for both threads rather than twice in the screens.
    expect(messageRowSource).toMatch(/overflowWrap: 'anywhere',/);
    expect(messageRowSource).toMatch(/whiteSpace: 'pre-wrap',/);
    // The one scroller both threads mount refuses a horizontal axis outright.
    expect(messageListSource).toMatch(/overflowY: 'auto',/);
    expect(messageListSource).toMatch(/overflowX: 'hidden',/);
    // And App.js's own long-string sites still wrap.
    expect(appSource.match(/overflowWrap: 'anywhere'/g).length).toBeGreaterThanOrEqual(2);
  });

  test('a conversation row does not date-stamp something that arrived a minute ago', () => {
    // The clock is pinned here, and it has to be.
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date(2026, 5, 17, 12, 0, 0));

      const now = new Date();
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const today = conversationStamp(now);
      expect(today).toBe(now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));

      // One hour before today's midnight is the previous calendar day, always.
      expect(conversationStamp(new Date(midnight.getTime() - 60 * 60 * 1000))).toBe('Yesterday');

      const older = new Date(midnight.getTime() - 20 * 24 * 60 * 60 * 1000);
      expect(conversationStamp(older)).toBe(
        older.toLocaleDateString([], { month: 'short', day: 'numeric' })
      );

      expect(conversationStamp(null)).toBe('');
      expect(conversationStamp('not a date')).toBe('');
    } finally {
      jest.useRealTimers();
    }
  });
});

// A pin cannot prove the property.
describe('a message that leaves the composer arrives, fails, or says which', () => {
  const transmit = (() => {
    const start = appSource.indexOf('const transmitFlockMessage');
    expect(start).toBeGreaterThan(-1);
    const end = appSource.indexOf('const retryFailedMessage', start);
    expect(end).toBeGreaterThan(start);
    return appSource.slice(start, end);
  })();

  test('the socket EMIT decides the transport, not the connected flag beside it', () => {
    // `connected` and the emit are two reads of the same socket a moment apart.
    expect(transmit).toMatch(
      /const sentOverSocket = !!sock\?\.connected\s*\r?\n\s*&& socketSendMessage\(/
    );
  });

  test('an echo that never arrives turns the bubble failed, on a timer a person will wait out', () => {
    expect(transmit).toMatch(/pendingEchoRef\.current\.delete\(tempId\);/);
    expect(transmit).toMatch(/\{ \.\.\.m, pending: false, failed: true \}/);
    // Long enough not to fire on a slow echo, short enough that the retry is still the
    // same thought.
    const [, imgMs, txtMs] = transmit.match(/\}, image \? (\d+) : (\d+)\);/) || [];
    expect(Number(txtMs)).toBeGreaterThan(2000);
    expect(Number(txtMs)).toBeLessThanOrEqual(15000);
    expect(Number(imgMs)).toBeGreaterThan(Number(txtMs));
    expect(Number(imgMs)).toBeLessThanOrEqual(60000);
  });

  test('the HTTP branch says out loud that a send was refused', () => {
    // Moderation refusals and network errors both land here. Silence is what
    // made a rejected photo look like it had gone through.
    const httpCatch = transmit.slice(transmit.indexOf('} catch (err) {'));
    // In the server's or api.js's words when written for people
    // (userMessage), and the send's own line otherwise.
    expect(httpCatch).toMatch(/showToast\(userMessage\(err, "That didn't send\. Tap it to retry\."\), 'error'\)/);
    expect(httpCatch).toMatch(/\{ \.\.\.m, pending: false, failed: true \}/);
  });

  test('a temp bubble only adopts an id the server could have issued', () => {
    // tempId is Date.now(), which is above int4, and mergeHistory compares ids
    // numerically.
    expect(transmit).toMatch(/\.\.\.\(isServerId\(savedId\) \? \{ id: savedId \} : \{\}\)/);
  });

  test('an empty composer sends nothing', () => {
    const send = appSource.slice(appSource.indexOf('const sendChatMessage = useCallback'));
    const body = send.slice(0, send.indexOf('const getCategoryColor'));
    expect(body).toMatch(/if \(currentInput\.trim\(\)\) \{/);
    // And the typing latch is cleared on the way out, or the NEXT message this
    // person types shows no typing indicator to anyone in the flock.
    expect(body).toMatch(/typingActiveRef\.current = false;/);
  });

  test('a retry carries every attachment the bubble was holding', () => {
    const retry = appSource.slice(appSource.indexOf('const retryFailedMessage = useCallback'));
    const body = retry.slice(0, retry.indexOf('}, [transmitFlockMessage])'));
    // While venue_data was missing from this list, retrying a venue card
    // re-sent it as a plain sentence with no card under it.
    expect(body).toMatch(/message_type: failedMsg\.message_type/);
    expect(body).toMatch(/image_url: failedMsg\.image \|\| null/);
    expect(body).toMatch(/venue_data: failedMsg\.venue_data \|\| null/);
  });
});

// `chatInputHasText` is the only thing arming Send on both chat screens, and both input
// handlers write it.

/** Lift a `const <name> = useCallback(...)` declared INSIDE a component. */
function liftCallback(source, name) {
  const marker = `  const ${name} = useCallback(`;
  const start = source.indexOf(marker);
  if (start === -1) throw new Error(`liftCallback: no \`${name} = useCallback(\` in source`);
  let i = source.indexOf('=', start) + 1;
  let depth = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      i = source.indexOf('\n', i);
      if (i === -1) break;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end === -1 ? source.length : end + 2;
      continue;
    }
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
  throw new Error(`liftCallback: unterminated declaration for ${name}`);
}

/** Build one composer handler and hand back what it wrote. */
function runComposerHandler(name, value, { threadOpen = true } = {}) {
  const chatInputRef = { current: 'stale' };
  let hasText = null;
  const setChatInputHasText = (next) => {
    hasText = typeof next === 'function' ? next(hasText) : next;
  };
  const noop = () => {};
  const source = liftCallback(appSource, name);
  const factory = new Function(
    'useCallback', 'chatInputRef', 'setChatInputHasText', 'selectedFlockId',
    'selectedDmId', 'startTyping', 'stopTyping', 'dmStartTyping', 'dmStopTyping',
    'typingActiveRef', 'typingTimeoutRef', 'dmTypingActiveRef', 'dmTypingTimeoutRef',
    `${source}\nreturn ${name};`
  );
  const handler = factory(
    (fn) => fn, chatInputRef, setChatInputHasText,
    threadOpen ? 7 : null, threadOpen ? 7 : null,
    noop, noop, noop, noop,
    // Two latches now, one per composer.
    { current: false }, { current: null }, { current: false }, { current: null }
  );
  handler({ target: { value } });
  return { hasText, draft: chatInputRef.current };
}

describe('whitespace does not arm the Send button on either chat screen', () => {
  const HANDLERS = [
    ['handleChatInputChange', 'the flock composer'],
    ['handleDmInputChange', 'the DM composer'],
  ];

  test('the lift found both handlers, so nothing below is running on nothing', () => {
    HANDLERS.forEach(([name]) => {
      const source = liftCallback(appSource, name);
      expect(source.length).toBeGreaterThan(120);
      expect(source).toContain('setChatInputHasText');
    });
  });

  HANDLERS.forEach(([name, label]) => {
    test(`${label} refuses to arm Send for spaces alone`, () => {
      // Three spaces is what a thumb on a phone keyboard produces on the way
      // to giving up on a sentence.
      expect(runComposerHandler(name, '   ').hasText).toBe(false);
      expect(runComposerHandler(name, '\n\t ').hasText).toBe(false);
    });

    test(`${label} still arms Send for real text, padded or not`, () => {
      expect(runComposerHandler(name, 'hi').hasText).toBe(true);
      // A leading space is ordinary and must not disarm anything.
      expect(runComposerHandler(name, '  see you at 9  ').hasText).toBe(true);
    });

    test(`${label} disarms Send for an empty box`, () => {
      expect(runComposerHandler(name, '').hasText).toBe(false);
    });

    test(`${label} still hands the untrimmed draft to the send path`, () => {
      // The trim belongs to the BUTTON, not to the draft.
      expect(runComposerHandler(name, '  see you at  ').draft).toBe('  see you at  ');
    });
  });

  test('the DM send path is the one reading that boolean', () => {
    // If this ever stops being true the executed tests above are describing a control
    // nothing is wired to.
    const dmSource = dmScreenSource;
    expect(dmSource).toContain('const canSendDmText = chatInputHasText && dmComposerHasRealText;');
    // The whitespace guard still gates the TEXT send.
    expect(dmSource).toMatch(/if \(canSendDmText\) sendDmMessage\(\);/);
    expect(dmSource).toMatch(/if \(showDmImagePreview && dmPendingImage\) \{/);
    expect(dmSource).toMatch(/const caption = dmDraftRef\.current\.trim\(\);/);
    expect(dmSource).toMatch(/setDmComposerHasRealText\(next\.trim\(\)\.length > 0\);/);
    // And no disabled send survived the swap on this screen.
    expect(dmSource).not.toContain('disabled={!chatInputHasText}');
  });
});

// Four more, and the one above.
test('reaching the top of the scrollback is not permanent', () => {
  // Nothing cleared the exhausted flag, and a read that does not keep older rows
  // truncates the list back to one page, so the pages exist again.
  expect(appSource).toMatch(/if \(!keepOlder \|\| pageAgainstHeld\(msgs, reach\) === 'gap'\) \{\s*setFlockAtTop\(t => \{/);
  expect(appSource).toMatch(/delete next\[flockId\];/);
});

test('a send the server will always refuse has a way off the screen', () => {
  expect(appSource).toMatch(/const discardFailedMessage = useCallback\(\(flockId, failedMsg\) => \{/);
  expect(appSource).toMatch(/removeFailedFlockMessage\(flockId, failedMsg\.id\);/);
  // The control is StatusLine's, drawn for whichever screen hands it onRemove.
  expect(statusLineSource).toMatch(/aria-label="Remove this message that did not send"/);
  expect(appSource).toMatch(/onRemove=\{\(\) => discardFailedMessage\(/);
});

test('an unsent message stops being counted as unread', () => {
  expect(appSource).toMatch(/return badge\(was\) === 'drop' \? \{ \.\.\.f, unread: \(f\.unread \|\| 0\) - 1 \} : f;/);
});

test('search says what it actually searched, and can widen it', () => {
  // There is no server-side message search, so the filter runs over the rows this client
  // holds.
  expect(appSource).toMatch(/Nothing loaded so far matches/);
  // "Everything is here" is the top of the scrollback OR a thread shorter than one page.
  expect(appSource).toMatch(/\(flockAtTop\[flock\.id\] \|\| flock\.messages\.length < DM_PAGE_SIZE\)/);
  expect(appSource).toMatch(/Load earlier messages above to search further back\./);
  expect(appSource).not.toMatch(/\{!messagesLoading && !\(showChatSearch && chatSearch\.trim\(\)\) && !flockAtTop\[flock\.id\]/);
  expect(appSource).toMatch(/\{visibleMessages\.length === 1 \? 'message' : 'messages'\} found/);
});

test('a blocked person leaves with their reactions, and the full-size photo route agrees', () => {
  const messages = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'backend', 'routes', 'messages.js'), 'utf8');
  expect(appSource).toMatch(/const kept = m\.reactions\.filter\(r => String\(r && r\.user_id\) !== id\);/);
  // The one read in that file with no visibility filter.
  expect(messages).toMatch(/AND \(sender_id IS NULL OR NOT \(sender_id = ANY\(\$3::int\[\]\)\)\)/);
});

test('a direct message that cannot send has the same way out as a flock message', () => {
  // A failed DM is not written to localStorage, so it does not survive a reload the way a
  // failed flock message does.
  expect(appSource).toMatch(/const discardFailedDm = useCallback\(\(userId, failedMsg\) => \{/);
  // One control, written once, wired from both threads. The count of two is
  // now the two wirings rather than two copies of the button.
  expect(statusLineSource).toMatch(/aria-label="Remove this message that did not send"/);
  expect((appSource.match(/\n\s*onRemove=\{\(\) => discard/g) || []).length).toBe(2);
  expect((appSource.match(/\n\s*onRetry=\{\(\) => retry/g) || []).length).toBe(2);
});


test('the DM scrollback flag is reset the way the flock one is', () => {
  expect(appSource).toMatch(/if \(!keepOlder \|\| pageAgainstHeld\(msgs, reach\) === 'gap'\) \{\s*setDmAtTop\(t => \{/);
  expect(appSource).toMatch(/delete next\[userId\];/);
});

test('a DM thread opened before its list row exists keeps its history', () => {
  // The loader now makes the row.
  expect(appSource).toMatch(/if \(!prev\.some\(d => d\.userId === userId\)\) \{/);
  expect(appSource).toMatch(/name: fromThem\?\.sender_name \|\| 'Unknown',/);
  expect(appSource).toMatch(/messages: old && old\.messages && old\.messages\.length \? old\.messages : \[\],/);
});

test('the day before is the calendar day before, on the night the clocks go back too', () => {
  jest.useFakeTimers();
  try {
    // New York's clocks go back on Sunday 1 November 2026, so that Sunday has 25 hours.
    jest.setSystemTime(new Date(2026, 10, 2, 10, 0, 0));
    expect(conversationStamp(new Date(2026, 10, 1, 0, 30, 0))).toBe('Yesterday');
  } finally {
    jest.useRealTimers();
  }
});
