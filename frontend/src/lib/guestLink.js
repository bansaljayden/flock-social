// The guest page's link, read off the path it was opened on: /i/<token>, or /w/<token> for a plan
// started on the website. The token is case sensitive, so this takes the raw pathname.

// decodeURIComponent throws a URIError on a lone "%" or a half-written escape, which a
// mangled paste produces easily.
const safeDecode = (s) => {
  try { return decodeURIComponent(s); } catch { return s; }
};

export function guestLinkAt(pathname) {
  const raw = String(pathname || '');
  const web = /^\/+w\//i.test(raw);
  const rest = web ? raw.replace(/^\/+w\/+/i, '') : (raw.split('/i/')[1] || '');
  return { path: web ? 'w' : 'i', token: safeDecode(rest.split('/')[0].split('?')[0]).trim() };
}

// What this browser holds for a link, under one key whichever path the link was opened on.
export const guestKeyFor = (token) => `flock_guest_${token}`;

// The host's own link: the plan's, with the identity that can change it after the #, which no server
// is sent. It is for the host's other phone, and for a browser that forgets.
const HOST_HASH = /^#host=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
export const hostLinkFor = (planLink, guestToken) => `${planLink}#host=${guestToken}`;
export const hostIdentityIn = (hash) => (HOST_HASH.exec(String(hash || '')) || [])[1] || null;

const markFor = (token) => {
  try {
    return JSON.parse(window.localStorage.getItem(guestKeyFor(token)) || 'null');
  } catch {
    return null;
  }
};

// Whether this browser already holds an answer's identity for a link.
export function answeredHere(token) {
  const kept = markFor(token);
  return !!kept && typeof kept.guestToken === 'string' && kept.guestToken !== '';
}

// Whether this browser started the plan behind a link. StartPlan leaves the mark, and the guest
// page keeps it in step with the server's answer.
export function startedPlanHere(token) {
  const kept = markFor(token);
  return !!kept && kept.host === true;
}

// Whether a plan started in this browser has closed: its identity is still here, and the guest page
// took `plan` off the mark. A plan kept in the app leaves no identity behind.
export function startedPlanClosed(token) {
  const kept = markFor(token);
  return !!kept && !!kept.guestToken && !kept.plan;
}

// A plan is somebody's until the morning after it.
const STAYS_MS = 12 * 60 * 60 * 1000;

/**
 * The next two plans started in this browser, the soonest first: [{ token, title, when }]. A plan's
 * mark names it, as `plan`, for as long as it stands and no account has kept it.
 */
export function startedPlansAhead(now = new Date()) {
  let keys;
  try { keys = Object.keys(window.localStorage); } catch { return []; }
  const start = guestKeyFor('');
  return keys.filter((key) => key.startsWith(start))
    .map((key) => key.slice(start.length))
    .filter(startedPlanHere)
    .map((token) => ({ ...markFor(token).plan, token }))
    .filter(({ title, when }) => typeof title === 'string' && new Date(when).getTime() > now.getTime() - STAYS_MS)
    .sort((a, b) => new Date(a.when) - new Date(b.when))
    .slice(0, 2);
}
