export function pulseEndsAt(pulse) {
  if (!pulse || pulse.expires_at == null) return null;
  const ms = new Date(pulse.expires_at).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/** Null when it is over at `nowMs`. */
export function livePulse(pulse, nowMs = Date.now()) {
  if (!pulse || !pulse.status) return null;
  const end = pulseEndsAt(pulse);
  return end == null || end > nowMs ? pulse : null;
}

/** 'clear' only when that same status is still on, otherwise 'set'. */
export function pulseTapAction(pulse, status, nowMs = Date.now()) {
  const live = livePulse(pulse, nowMs);
  return live && live.status === status ? 'clear' : 'set';
}

/** Reads friendsPulses as App.js already holds it, so it costs no request. */
const firstNameOf = (name) => String(name || '').trim().split(/\s+/)[0] || 'A friend';

const listNames = (names, verbOne, verbMany) => {
  if (names.length === 1) return `${names[0]} ${verbOne}`;
  if (names.length === 2) return `${names[0]} and ${names[1]} ${verbMany}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} more ${verbMany}`;
};

export function friendsDownLine(friendsPulses, now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(d.getTime())) return null;
  if (d.getHours() < 4) return null;
  const nowMs = d.getTime();
  const live = (Array.isArray(friendsPulses) ? friendsPulses : [])
    .filter((p) => p && p.id != null && livePulse(p, nowMs));
  const down = live.filter((p) => p.status === 'down');
  const maybe = live.filter((p) => p.status === 'maybe');
  if (down.length === 0 && maybe.length === 0) return null;
  const parts = [];
  if (down.length) parts.push(listNames(down.map((p) => firstNameOf(p.name)), 'is down tonight', 'are down tonight'));
  if (maybe.length) parts.push(listNames(maybe.map((p) => firstNameOf(p.name)), 'said maybe', 'said maybe'));
  const people = [...down, ...maybe].map((p) => ({ id: p.id, name: p.name || '', profile_image_url: p.profile_image_url || null }));
  return {
    people,
    text: parts.join(', '),
    planLabel: people.length === 1 ? `Plan with ${firstNameOf(people[0].name)}` : 'Plan with them',
  };
}

/** The ones already picked first, then these friends, up to the create screen's 25. */
export function mergePlanFriends(prev, people, cap = 25) {
  const out = Array.isArray(prev) ? prev.slice() : [];
  const have = new Set(out.map((f) => String(f.id)));
  for (const p of Array.isArray(people) ? people : []) {
    if (out.length >= cap) break;
    if (p && p.id != null && !have.has(String(p.id))) {
      have.add(String(p.id));
      out.push({ id: p.id, name: p.name, profile_image_url: p.profile_image_url || null });
    }
  }
  return out;
}

export const PULSE_HEADING = 'Out tonight?';
export const PULSE_HEADING_LATE = 'Your answer for tonight';

export function pulseHeading(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(d.getTime())) return PULSE_HEADING;
  return d.getHours() < 4 ? PULSE_HEADING_LATE : PULSE_HEADING;
}
