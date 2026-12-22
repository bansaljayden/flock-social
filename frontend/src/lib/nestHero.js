/** The hero is tonight's plan, or the next one (lib/nestTime.js pickHero). */

const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || '';

/**
 * The names line under the faces, the reader always first as "You": "Just you", "You and
 * Jordan", "You, Jordan and 1 more".
 */
export function heroNames(previews, total, myId) {
  const list = Array.isArray(previews) ? previews.filter((p) => p && typeof p === 'object') : [];
  const isMe = (p) => myId != null && String(p.id) === String(myId);
  const others = list.filter((p) => !isMe(p));
  const count = Math.max(1, Number(total) || list.length || 1);
  const rest = count - 1; // everyone but the reader
  if (rest <= 0) return 'Just you';
  const named = others.map((p) => firstName(p.name)).find(Boolean);
  if (!named) return `You and ${rest} more`;
  if (rest === 1) return `You and ${named}`;
  return `You, ${named} and ${rest - 1} more`;
}

/** On Sam's plan the faces read S, M while the line said "You and Sam". */
export function heroFaces(previews, myId) {
  const list = Array.isArray(previews) ? previews : [];
  const faces = list.map((m, i) => (typeof m === 'string'
    ? { key: `s${i}`, name: m, image: null, me: false }
    : { key: m.id ?? `i${i}`, name: m.name || '', image: m.profile_image_url || m.image || null, me: myId != null && m.id != null && String(m.id) === String(myId) }));
  const ordered = [...faces.filter((f) => f.me), ...faces.filter((f) => !f.me)];
  return ordered.map(({ me, ...face }) => face);
}

/** The plan's status beside its time. */
export function heroStatus(flock) {
  if (!flock) return null;
  if (flock.status === 'confirmed' || flock.status === 'locked') return { key: 'locked', label: 'Locked in' };
  if (flock.status === 'voting') return { key: 'voting', label: 'Still voting' };
  return null;
}

/**
 * The one button, or null: the first ask the plan has (lib/nestAsks.js, in its order:
 * owe, budget, bring, vote).
 */
export const HERO_ACTION_LABEL = {
  owe: 'Pay your share of the bill',
  budget: 'Add your budget',
  bring: 'Invite friends',
  vote: 'Vote on a place',
};

export function heroAction(flock, asks) {
  if (!flock) return null;
  const mine = (Array.isArray(asks) ? asks : []).find((a) => a && a.flock && a.flock.id === flock.id);
  if (mine && HERO_ACTION_LABEL[mine.kind]) return { kind: mine.kind, label: HERO_ACTION_LABEL[mine.kind] };
  return null;
}

/** The place line: the venue, or "No place yet" for a plan still choosing. */
export const placeLine = (venue) => (venue && venue !== 'TBD' ? venue : 'No place yet');

/**
 * The chip on a plan row or card: the READER's state, not the plan's phase.
 *
 *   voting, the reader's vote    "Needs your vote"   accent
 *   voting, voted                "Voted"             neutral
 *   voting, not known            "Voting"            neutral
 *   a night over, unrated        "How was it?"       neutral, star
 *   locked in                    "Locked in"         locked (blush), check
 */
export const ASK_CHIP = { owe: 'Needs your share', budget: 'Needs your budget', vote: 'Needs your vote' };

export function planChip(flock, { needsVote = false, voted = false, ask = null } = {}) {
  if (!flock) return null;
  if (flock.timePassed) return { label: 'Time passed', tone: 'neutral', icon: null };
  if (ask && ASK_CHIP[ask]) return { label: ASK_CHIP[ask], tone: 'accent', icon: null };
  if (flock.status === 'voting') {
    if (needsVote) return { label: ASK_CHIP.vote, tone: 'accent', icon: null };
    if (voted) return { label: 'Voted', tone: 'neutral', icon: null };
    return { label: 'Voting', tone: 'neutral', icon: null };
  }
  if (flock.askHowItWas) return { label: 'How was it?', tone: 'neutral', icon: 'star' };
  if (flock.status === 'confirmed' || flock.status === 'locked') return { label: 'Locked in', tone: 'locked', icon: 'check' };
  return null;
}

/** The lock-in moment, once per plan per device, and only near the lock. */
const lockSeenThisSession = new Set();

export const lockSeenKey = (id) => `nest.lockSeen.${id}`;
export const LOCK_MOMENT_FRESH_MS = 48 * 60 * 60 * 1000;

export function takeLockMoment(id, store, { lockedAt = null, now = Date.now() } = {}) {
  if (id == null) return false;
  const k = String(id);
  if (lockSeenThisSession.has(k)) return false;
  lockSeenThisSession.add(k);
  if (store.get(lockSeenKey(k))) return false;
  store.set(lockSeenKey(k), '1');
  const at = lockedAt == null ? NaN : new Date(lockedAt).getTime();
  if (Number.isFinite(at) && now - at > LOCK_MOMENT_FRESH_MS) return false;
  return true;
}
