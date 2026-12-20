/* The server refuses a direct message between two people who are not connected, and a
   friend request can carry one (backend/utils/firstMessage.js). */

/* Can this send ride on a friend request? A photo or a place cannot. */
export function canGoWithRequest(payload) {
  return !!payload
    && typeof payload.text === 'string' && payload.text.trim() !== ''
    && (payload.message_type || 'text') === 'text'
    && !payload.image_url
    && !payload.venue_data;
}

/* What to do with the server's answer to a request that carried a message. */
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

/* The conversation list, with what the server says is still waiting put back. */
export function foldWaiting(rows, waiting, { askedAt = 0, openId = null, skip = () => false, bubbleOf, startedAt = 0, partial = false }) {
  const named = new Map();
  for (const w of waiting || []) if (w && w.userId != null && !skip(w.userId)) named.set(String(w.userId), w);

  let out = rows || [];
  const older = (m) => m.waiting && (m.waitingAt || 0) < askedAt;
  for (const d of partial ? [] : rows || []) {
    if (named.has(String(d.userId)) || !(d.messages || []).some(older)) continue;
    out = d.localOnly
      ? dropWaiting(out, d.userId, openId)
      : out.map((x) => (x === d ? { ...d, messages: d.messages.filter((m) => !older(m)) } : x));
  }

  out = out.map((d) => {
    const w = named.get(String(d.userId));
    if (!w) return d;
    named.delete(String(d.userId));
    let messages = d.messages || [];
    const here = messages.find((m) => m.waiting);
    const same = here && (w.clientId ? here.clientId === w.clientId : here.text === w.message);
    if (here && (same || !older(here))) return d;
    if (here) messages = messages.filter((m) => m !== here);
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
