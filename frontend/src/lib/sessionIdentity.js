/** Which sign-in a token belongs to, read off the token itself. */

// The payload of a JWT as an object, or null for anything that is not one.
export function tokenClaims(token) {
  if (typeof token !== 'string') return null;
  const part = token.split('.')[1];
  if (!part) return null;
  try {
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const claims = JSON.parse(atob(padded));
    return claims && typeof claims === 'object' ? claims : null;
  } catch (_) {
    return null;
  }
}

// One string per sign-in, or null when the token names no account.
export function signInKey(token) {
  const claims = tokenClaims(token);
  if (!claims || claims.userId === undefined || claims.userId === null) return null;
  const at = Number.isInteger(claims.auth_time) ? claims.auth_time : `iat${claims.iat}`;
  return `${claims.userId}:${at}`;
}

export function sameSignIn(a, b) {
  const key = signInKey(a);
  return key !== null && key === signInKey(b);
}
