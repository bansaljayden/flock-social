/* THE FIRST MESSAGE TO SOMEBODY WHO IS NOT A FRIEND.
 *
 * The server refuses a direct message between two people who are not connected,
 * and a friend request can carry one (backend/utils/firstMessage.js). So the
 * refused message goes again as the words on the request, and its bubble waits:
 * `waiting: true`, neither sending nor failed, until they accept and the server
 * moves it into the conversation, where its echo or a history read settles the
 * bubble by client id like any other send.
 *
 * Text only, one per request: the same two rules the server keeps.
 */

/* Can this send ride on a friend request? A photo or a place cannot. */
export function canGoWithRequest(payload) {
  return !!payload
    && typeof payload.text === 'string' && payload.text.trim() !== ''
    && (payload.message_type || 'text') === 'text'
    && !payload.image_url
    && !payload.venue_data;
}

/* What to do with the server's answer to a request that carried a message.
 *
 *   'waiting'  it is on the request.
 *   'send'     the two are friends now and the message was not taken: send it
 *              the ordinary way.
 *   'already'  an earlier message is on the request, from another device.
 *   'refused'  anything else, a server that does not know about messages
 *              included: the words are nowhere but in the bubble.
 */
export function firstMessageOutcome(answer) {
  if (answer && answer.status === 'accepted') return 'send';
  if (answer && answer.status === 'pending') {
    if (answer.first_message === 'held') return 'waiting';
    if (answer.first_message === 'already') return 'already';
  }
  return 'refused';
}

/* The bubble, marked. `waitingAt` is when this phone learned of it, which is
   what a list read is measured against in foldWaiting. */
export const asWaiting = (bubble, now) => ({ ...bubble, pending: false, failed: false, waiting: true, waitingAt: now });

export const hasWaiting = (messages) => (Array.isArray(messages) ? messages : []).some((m) => m && m.waiting);

/* Take a waiting message out of a thread: the request it was on is gone. The
   row goes with it when nothing else is in it and it is not the open one. */
export function dropWaiting(rows, userId, openId) {
  return (rows || []).flatMap((d) => {
    if (!d || String(d.userId) !== String(userId) || !hasWaiting(d.messages)) return [d];
    const messages = d.messages.filter((m) => !m.waiting);
    const open = openId != null && String(openId) === String(d.userId);
    if (messages.length === 0 && d.localOnly && !open) return [];
    return [{ ...d, messages, lastMessage: null, lastMessageTime: null, lastMessageIsYou: false }];
  });
}

const timeOf = (iso) => {
  const t = iso ? new Date(iso).getTime() : NaN;
  return Number.isFinite(t) ? t : 0;
};

/* The conversation list, with what the server says is still waiting put back.
 *
 * A waiting message is on the request and not in the conversation, so the list
 * read never has it and a relaunch lost it from the sender's own screen. GET
 * /api/dm names them beside the list (`waiting`). Each one settles the bubble
 * that is already here by client id, whatever that bubble thought had happened
 * (an answer lost on the way leaves one saying it failed), or becomes one.
 *
 * And the other way: a bubble that was waiting before the read went out and
 * that the server no longer names belongs to a request cancelled on another
 * device. Only where the server lists no conversation with them: an accepted
 * one is settled by the thread's own read.
 *
 *   bubbleOf(w)  builds the bubble (the caller has the clock and the account).
 *   skip(id)     true for somebody hidden or blocked here.
 */
export function foldWaiting(rows, waiting, { askedAt = 0, openId = null, skip = () => false, bubbleOf, startedAt = 0 }) {
  const named = new Map();
  for (const w of waiting || []) if (w && w.userId != null && !skip(w.userId)) named.set(String(w.userId), w);

  let out = rows || [];
  for (const d of rows || []) {
    if (!d.localOnly || named.has(String(d.userId))) continue;
    if ((d.messages || []).some((m) => m.waiting && (m.waitingAt || 0) < askedAt)) out = dropWaiting(out, d.userId, openId);
  }

  out = out.map((d) => {
    const w = named.get(String(d.userId));
    if (!w) return d;
    named.delete(String(d.userId));
    const messages = d.messages || [];
    if (messages.some((m) => m.waiting)) return d;
    const at = w.clientId ? messages.findIndex((m) => m.clientId === w.clientId) : -1;
    if (at !== -1 && typeof messages[at].id === 'number') return d;
    const bubble = bubbleOf(w);
    return {
      ...d,
      messages: at === -1 ? [...messages, bubble] : messages.map((m, i) => (i === at ? asWaiting(m, bubble.waitingAt) : m)),
      lastMessage: w.message,
      lastMessageTime: w.sentAt,
      lastMessageIsYou: true,
    };
  });

  // The ones with no row here, each in its place by time, so a request nobody
  // has answered for a week does not sit on top of today's conversations.
  for (const w of named.values()) {
    const row = {
      userId: w.userId,
      name: w.name,
      image: w.image || null,
      messages: [bubbleOf(w)],
      lastMessage: w.message,
      lastMessageTime: w.sentAt,
      lastMessageIsYou: true,
      unread: 0,
      localOnly: true,
      startedAt,
    };
    const before = out.findIndex((d) => d.lastMessageTime && timeOf(d.lastMessageTime) < timeOf(w.sentAt));
    out = before === -1 ? [...out, row] : [...out.slice(0, before), row, ...out.slice(before)];
  }
  return out;
}
