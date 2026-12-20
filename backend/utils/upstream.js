// Node's fetch (undici) applies no request deadline of its own, so a hung socket sits
// open for roughly five minutes.

const UPSTREAM_TIMEOUT_MS = Object.freeze({
  places: 6000,        // Google Places (search, details, photo proxy)
  weather: 6000,       // OpenWeatherMap
  ticketmaster: 6000,  // Ticketmaster Discovery
  oauth: 6000,         // Google / Apple token + userinfo endpoints
  gemini: 12000,       // Gemini generation is genuinely slower
  // Roost's own deadline, and the reason it is not the one above.
  geminiAdvisor: 30000,
  email: 8000,         // Resend
  emailRetry: 4000,    // the second try of an SOS email
  // Image moderation + link unfurling.
  moderation: 15000,
  cardAssets: 3000,
});

function upstreamSignal(kind) {
  const ms = UPSTREAM_TIMEOUT_MS[kind];
  if (!ms) throw new Error(`upstreamSignal: unknown upstream "${kind}"`);
  return AbortSignal.timeout(ms);
}

module.exports = { UPSTREAM_TIMEOUT_MS, upstreamSignal };
