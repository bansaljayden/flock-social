// The first message to somebody who is not a friend goes with the friend
// request (lib/firstMessage.js). The bubble waits, neither sending nor failed,
// until they accept.
import {
  asWaiting, canGoWithRequest, dropWaiting, firstMessageOutcome, foldWaiting, hasWaiting,
} from '../lib/firstMessage';

const bubbleOf = (w) => asWaiting({ id: `temp-first-${w.userId}`, text: w.message, clientId: w.clientId }, 500);
const w = (over = {}) => ({ userId: 7, name: 'Bea', image: null, message: 'hi', clientId: 'c1', sentAt: '2026-12-16T12:00:00Z', ...over });
const fold = (rows, waiting, over = {}) => foldWaiting(rows, waiting, { askedAt: 1000, bubbleOf, ...over });

describe('what can ride on a request', () => {
  test('written words, and nothing else', () => {
    expect(canGoWithRequest({ text: 'hi' })).toBe(true);
    expect(canGoWithRequest({ text: 'hi', message_type: 'text' })).toBe(true);
    expect(canGoWithRequest({ text: '  ' })).toBe(false);
    expect(canGoWithRequest({ text: 'look', message_type: 'image', image_url: 'x' })).toBe(false);
    expect(canGoWithRequest({ text: 'here', message_type: 'venue_card', venue_data: {} })).toBe(false);
    expect(canGoWithRequest(null)).toBe(false);
  });
});

describe("the server's answer", () => {
  test.each([
    [{ status: 'pending', first_message: 'held' }, 'waiting'],
    [{ status: 'pending', first_message: 'already' }, 'already'],
    [{ status: 'accepted' }, 'send'],
    // A server that does not know about messages took the request alone.
    [{ status: 'pending' }, 'refused'],
    [{ status: 'none' }, 'refused'],
    [null, 'refused'],
  ])('%j is %s', (answer, outcome) => {
    expect(firstMessageOutcome(answer)).toBe(outcome);
  });
});

describe('the list read puts a waiting message back', () => {
  test('in a row of its own, in its place by time', () => {
    const rows = [
      { userId: 1, lastMessageTime: '2026-12-16T15:00:00Z', messages: [] },
      { userId: 2, lastMessageTime: '2026-12-10T15:00:00Z', messages: [] },
    ];
    const out = fold(rows, [w()]);
    expect(out.map((d) => d.userId)).toEqual([1, 7, 2]);
    expect(out[1]).toMatchObject({ name: 'Bea', localOnly: true, lastMessage: 'hi', lastMessageIsYou: true, unread: 0 });
    expect(hasWaiting(out[1].messages)).toBe(true);
  });

  test('a bubble that thinks it failed is the same send, and waits', () => {
    const rows = [{ userId: 7, localOnly: true, messages: [{ id: 'temp-1', clientId: 'c1', text: 'hi', failed: true }] }];
    const [row] = fold(rows, [w()]);
    expect(row.messages).toHaveLength(1);
    expect(row.messages[0]).toMatchObject({ id: 'temp-1', waiting: true, failed: false, pending: false });
  });

  test('one already waiting is left alone', () => {
    const rows = [{ userId: 7, localOnly: true, messages: [{ id: 'temp-1', clientId: 'c1', waiting: true, waitingAt: 5 }] }];
    expect(fold(rows, [w()])[0]).toBe(rows[0]);
  });

  test('one that was delivered meanwhile does not go back to waiting', () => {
    const rows = [{ userId: 7, messages: [{ id: 41, clientId: 'c1', text: 'hi' }] }];
    expect(fold(rows, [w()])[0]).toBe(rows[0]);
  });

  test('somebody hidden or blocked here stays out', () => {
    expect(fold([], [w()], { skip: (id) => id === 7 })).toEqual([]);
  });
});

describe('a request that is gone takes its message with it', () => {
  const waiting = (at) => [{ userId: 7, localOnly: true, messages: [{ id: 'temp-1', waiting: true, waitingAt: at }] }];

  test('cancelled on another device', () => {
    expect(fold(waiting(10), [])).toEqual([]);
  });

  test('but not one written after the read went out', () => {
    const rows = waiting(2000);
    expect(fold(rows, [])).toEqual(rows);
  });

  test('accepted, and a conversation now: no longer waiting, so the box opens', () => {
    const rows = [{ userId: 7, lastMessage: 'see you', messages: [{ id: 'temp-1', waiting: true, waitingAt: 10 }, { id: 90, text: 'see you' }] }];
    expect(fold(rows, [])).toEqual([{ userId: 7, lastMessage: 'see you', messages: [{ id: 90, text: 'see you' }] }]);
  });

  test('a server that did not name every one takes nothing away', () => {
    const rows = [...waiting(10), { userId: 9, messages: [{ id: 'temp-2', waiting: true, waitingAt: 10 }] }];
    expect(fold(rows, [], { partial: true })).toEqual(rows);
  });

  test('cancelled and written again on another device: the new one takes its place', () => {
    const rows = [{ userId: 7, localOnly: true, messages: [{ id: 'temp-1', clientId: 'old', text: 'first', waiting: true, waitingAt: 10 }] }];
    const [row] = fold(rows, [w({ clientId: 'new', message: 'second' })]);
    expect(row.messages).toEqual([expect.objectContaining({ clientId: 'new', text: 'second', waiting: true })]);
    expect(row.lastMessage).toBe('second');
    // One written here after the read went out is the newer of the two.
    const mine = [{ userId: 7, localOnly: true, messages: [{ id: 'temp-1', clientId: 'mine', text: 'x', waiting: true, waitingAt: 2000 }] }];
    expect(fold(mine, [w({ clientId: 'old' })])[0]).toBe(mine[0]);
  });

  test('cancelled here: the open thread stays open, empty', () => {
    expect(dropWaiting(waiting(10), 7, null)).toEqual([]);
    expect(dropWaiting(waiting(10), 7, 7)).toEqual([expect.objectContaining({ userId: 7, messages: [], lastMessage: null })]);
    expect(dropWaiting(waiting(10), 8, null)).toHaveLength(1);
  });
});
