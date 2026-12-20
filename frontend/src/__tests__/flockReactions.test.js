/** A row is an object child, which React refuses outright. */

import { groupReactions } from '../screens/ChatDetail';

const fs = require('fs');
const path = require('path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8');
const API = fs.readFileSync(path.join(__dirname, '..', 'services', 'api.js'), 'utf8');
const CHAT = fs.readFileSync(path.join(__dirname, '..', 'screens', 'ChatDetail.js'), 'utf8');
const ROW = fs.readFileSync(path.join(__dirname, '..', 'components', 'chat', 'MessageRow.js'), 'utf8');

const row = (emoji, userId, name) => ({ emoji, user_id: userId, user_name: name });

// The handler is sliced out of a 20,000 line file by the name of the function that
// follows it.
function handlerSource() {
  const from = APP.indexOf('const addReactionToMessage');
  const to = APP.indexOf('const simulateTyping', from);
  expect(from).toBeGreaterThan(-1);
  expect(to).toBeGreaterThan(from);
  const src = APP.slice(from, to);
  // Big enough to be the handler, small enough not to be half the file.
  expect(src.length).toBeGreaterThan(400);
  expect(src.length).toBeLessThan(6000);
  return src;
}

describe('grouping: one pill per emoji, counting people', () => {
  it('collapses the same emoji from different people into one pill', () => {
    const groups = groupReactions([
      row('❤️', 1, 'Ava'),
      row('❤️', 2, 'Bo'),
      row('🔥', 3, 'Cal'),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups.find((g) => g.emoji === '❤️').count).toBe(2);
    expect(groups.find((g) => g.emoji === '🔥').count).toBe(1);
  });

  it('reports who is in each group, so the caller can tell if one is yours', () => {
    const groups = groupReactions([row('❤️', 1, 'Ava'), row('❤️', 2, 'Bo')]);
    expect(groups[0].userIds.map(String).sort()).toEqual(['1', '2']);
  });

  it('keeps insertion order, so pills do not reshuffle as reactions arrive', () => {
    const groups = groupReactions([row('🔥', 1), row('❤️', 2), row('🔥', 3)]);
    expect(groups.map((g) => g.emoji)).toEqual(['🔥', '❤️']);
  });

  it('degrades a legacy bare string to an ownerless pill instead of rendering an object', () => {
    // Anything still holding the pre-fix shape (a message in memory across the
    // change, an older cached payload) must not reach the renderer as-is.
    const groups = groupReactions(['❤️', row('❤️', 7, 'Dee')]);
    expect(groups).toHaveLength(1);
    expect(groups[0].count).toBe(2);
    expect(groups[0].userIds.map(String)).toEqual(['7']);
  });

  it('survives the empty and missing cases without throwing', () => {
    expect(groupReactions([])).toEqual([]);
    expect(groupReactions(undefined)).toEqual([]);
    expect(groupReactions([null, {}, { user_id: 3 }])).toEqual([]);
  });
});

describe('the reaction actually leaves the device', () => {
  const handler = handlerSource();

  it('calls the server on both halves of the toggle', () => {
    // The entire bug: this function used to end at setFlocks.
    expect(handler).toContain('removeReaction(messageId, emoji)');
    expect(handler).toContain('addReaction(messageId, emoji)');
  });

  it('imports both wrappers, so neither call is a free variable', () => {
    expect(APP).toMatch(/import \{[^}]*\baddReaction\b[^}]*\} from '\.\/services\/api'/s);
    expect(APP).toMatch(/import \{[^}]*\bremoveReaction\b[^}]*\} from '\.\/services\/api'/s);
  });

  it('api.js can reach the DELETE half, which POST cannot do for it', () => {
    // POST is ON CONFLICT DO NOTHING server side: add-only, never a toggle.
    expect(API).toContain('export async function removeReaction');
    const fn = API.slice(API.indexOf('export async function removeReaction'));
    const body = fn.slice(0, fn.indexOf('\n}'));
    expect(body).toContain('/react/');
    expect(body).toContain("method: 'DELETE'");
    expect(body).toContain('encodeURIComponent(emoji)');
  });

  it('puts the reaction back when the write is refused', () => {
    expect(handler).toContain('previousReactions');
    expect(handler).toMatch(/\.catch\(/);
    // The movement has to be explained or it reads as a bug on its own.
    expect(handler).toContain("didn't save");
  });

  it('does not address a message the server has never issued', () => {
    // An optimistic bubble keeps its Date.now() placeholder id until the echo lands.
    expect(handler).toContain('!isServerId(messageId)');
    expect(handler).not.toContain("typeof messageId !== 'number'");
  });
});

describe('one shape for one field', () => {
  const handler = handlerSource();

  it('the local toggle stores the same row the socket handlers store', () => {
    // socket: { emoji: data.emoji, user_id: data.userId, user_name: data.userName }
    expect(handler).toMatch(/\{\s*emoji,\s*user_id:/);
    // And no longer the bare string it used to push.
    expect(handler).not.toContain('m.reactions.includes(reaction)');
  });

  it('identity is compared as a string, because ids arrive as both', () => {
    // users.id is a SERIAL integer, and it reaches this file as a number from
    // React state and as a string from a socket payload.
    expect(handler).toContain('String(r.user_id) === String(myId)');
  });

  it('the renderer never hands a raw reaction to React', () => {
    // groupReactions turns the raw rows into { emoji, count, userIds }, and a bare emoji
    // string from an older cached payload degrades to a pill with no owner.
    expect(ROW).toContain('const reactions = groupReactions(message && message.reactions);');
    expect(ROW).toContain('{reactions.map((r) => {');
    expect(ROW).not.toMatch(/>\s*\{r\}\s*</);
  });

  it('the pill shows how many people reacted, not a hardcoded 1', () => {
    expect(ROW).toContain('{r.count}');
    // And the count is spoken as well as drawn, so it is not a bare numeral.
    expect(ROW).toContain("const counted = r.count === 1 ? '1 reaction' : `${r.count} reactions`;");
  });

  it('a pill is tappable and announces whether the reaction is yours', () => {
    expect(ROW).toContain('onReactionTap(r.emoji, message)');
    // Ownership is only claimed when it can be known.
    expect(ROW).toContain('aria-pressed={canTellMine ? mine : undefined}');
    expect(ROW).toContain("const owned = mine ? ', including you' : '';");
    // And the flock screen is the thing that turns a tap into the write.
    expect(CHAT).toContain('addReactionToMessage');
  });
});
