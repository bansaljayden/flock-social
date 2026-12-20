// The site also answers at Cloudflare's own address for it, where our server refuses every
// request, so nobody can sign in there. The same page at the real address, or null elsewhere.
export function realAddressFor(location) {
  if (!location || location.hostname !== 'flockcorp.pages.dev') return null;
  return `https://www.flockcorp.com${location.pathname || '/'}${location.search || ''}${location.hash || ''}`;
}
