import { localeDate } from '../../lib/localeFormat';
/**
 * groupRows: the flat message array, turned into runs.
 *
 * SYSTEM ROWS. `message_type === 'system'` (migration 067) belongs to
 * nobody, so consecutive system rows collapse into one run flagged `isSystem`,
 * with no sender and no bar, and MessageGroup draws those centred. This is
 * written now rather than later because a system row falling into a person's
 * run would put a plan event under their name in their colour, which is a
 * claim about who said it that the server never made.
 */

/** Calendar day of an ISO instant, in the reader's own zone. Null when absent or unparseable. */
export function dayKeyOf(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/** Today / Yesterday / the weekday / the dated weekday. */
export function dayLabelOf(iso, now = new Date()) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const that = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const diffDays = Math.round((today - that) / 86400000);
  if (diffDays <= 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return localeDate(d, [], { weekday: 'long' });
  return localeDate(d, [], { weekday: 'short', month: 'short', day: 'numeric' });
}

/** A plan event, a join, an unsend trace. Belongs to the room, not to a person. */
export function isSystemRow(m) {
  return m != null && m.message_type === 'system';
}

/** Who sent this, as a grouping key, for everyone who is not the viewer. */
function senderKeyOf(m) {
  if (m.senderId != null && m.senderId !== '') return `id:${String(m.senderId)}`;
  return `name:${String(m.sender == null ? '' : m.sender)}`;
}

/** `firstOfDay` is the boolean the contract asks for. */
export function groupRows(messages, options = {}) {
  const { myId = null, ownName = 'You', now } = options;
  const rows = Array.isArray(messages) ? messages : [];
  const runs = [];
  let lastDayKey = null;
  let current = null;

  for (const m of rows) {
    if (m == null) continue;

    const key = dayKeyOf(m.sentAt);
    let opensDay = false;
    if (key !== null) {
      if (lastDayKey === null || key !== lastDayKey) opensDay = true;
      lastDayKey = key;
    }

    const system = isSystemRow(m);
    const mine = !system && (
      m.sender === ownName ||
      (myId != null && m.senderId != null && String(m.senderId) === String(myId))
    );
    /* One key for every own row, in flight or settled. */
    const runKey = system ? 'system' : (mine ? 'me' : senderKeyOf(m));

    if (current === null || current.key !== runKey || opensDay) {
      current = {
        key: runKey,
        senderId: system ? null : (m.senderId == null ? null : m.senderId),
        senderName: system ? null : (mine ? ownName : (m.sender || 'Unknown')),
        isMine: mine,
        isSystem: system,
        firstOfDay: opensDay,
        dayLabel: opensDay ? dayLabelOf(m.sentAt, now || new Date()) : null,
        messages: [m],
      };
      runs.push(current);
    } else {
      current.messages.push(m);
    }
  }

  return runs;
}

export default groupRows;
