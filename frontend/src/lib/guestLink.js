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

// Whether this browser already holds an answer's identity for a link.
export function answeredHere(token) {
  try {
    const kept = JSON.parse(window.localStorage.getItem(guestKeyFor(token)) || 'null');
    return !!kept && typeof kept.guestToken === 'string' && kept.guestToken !== '';
  } catch {
    return false;
  }
}

// Whether this browser started the plan behind a link. StartPlan leaves the mark, and the guest
// page keeps it in step with the server's answer.
export function startedPlanHere(token) {
  try {
    const kept = JSON.parse(window.localStorage.getItem(guestKeyFor(token)) || 'null');
    return !!kept && kept.host === true;
  } catch {
    return false;
  }
}
