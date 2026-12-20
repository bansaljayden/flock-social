// Every in-memory cache and counter keyed by something a request can choose.
//
//     A cache key or a spend counter is a security control, and it is only as
//     good as the part of the key the caller cannot choose.
//
//   1. Which part of the key can the caller pick? If the answer is "all of it",
//      the cache is not a control at all — it is an optimisation the caller can
//      switch off at will, and something else has to be the control.
//   2. What does a miss cost? A miss that is free needs nothing. A miss that
//      spends money, a Postgres round trip, an email, a push notification or
//      milliseconds of the only thread needs a budget denominated in THAT, not
//      in requests. Raising the cache size is never the fix: no cache beats an
//      unbounded key space.
//
// How to add an entry. Add the row here in the same change that adds the map.


/** @type {Entry[]} */
const INVENTORY = [
  // ── routes/auth.js ────────────────────────────────────────────────────────
  {
    file: 'routes/auth.js', name: 'loginFailures', kind: 'counter',
    key: 'canonicalEmail(req.body.email)',
    callerControls: 'all of it — unauthenticated body field, canonicalised',
    protects: 'bcrypt CPU + the users lookup, i.e. credential stuffing on one account',
    denominator: 'failed logins (10 / 15 min)',
    bound: '20k keys, low-water 18k, least-consumed-first',
    verdict: 'SAFE',
    why: 'Key space is unbounded but eviction is count-ordered, so displacing a victim\'s locked entry costs ~20k addresses that have each already failed 10 times, through a 10/min per-IP limiter.',
  },
  {
    file: 'routes/auth.js', name: 'oauthTokensUsed', kind: 'counter',
    key: 'ID tokens: sha256 over 11 length-prefixed parts (provider + canonical JWT signature + 9 verified claims). Google access tokens: sha256 of the opaque bearer string, which has exactly one spelling',
    callerControls: 'an ID token entry: nothing, every component is covered by the provider RS256 signature and read after verification. An access token entry: the string, but only one Google accepted at tokeninfo seconds earlier',
    protects: 'OAuth credential replay into a fresh session with a fresh iat (sudo mode)',
    denominator: 'successful sign-ins per unique verified credential',
    bound: '20k keys, soonest-to-expire-first, TTL exp+5min clamped to [60s, 70min]',
    verdict: 'SAFE',
    why: 'Fully provider-derived: flooding it costs 20k real credentials Google or Apple will actually validate, and fresh junk always expires later than the entry it would need to displace. Google access tokens are claimed here too, because an unclaimed one could mint session after session, each with a fresh iat.',
  },
  {
    file: 'routes/auth.js', name: 'oauthNonces', kind: 'counter',
    key: 'the nonce itself, crypto.randomBytes(24)',
    callerControls: 'nothing — server-minted; a caller can only look one up',
    protects: 'in-flight OAuth sign-ins',
    denominator: 'outstanding server-issued nonces',
    bound: '20k keys, soonest-to-expire-first, 10 min TTL',
    verdict: 'SAFE',
    why: '192 bits of server randomness; a caller cannot choose a key, only miss on one.',
  },
  {
    file: 'routes/auth.js', name: 'warnedEvictions', kind: 'counter',
    key: "sha256('unconfirmed-warning:' + provider + ':' + verified subject + ':' + users.id)",
    callerControls: 'nothing: the provider and subject come out of a signature-verified Google or Apple token, and the row id is the unconfirmed account the provider-vouched address already belongs to. An entry is only written after every gate of a sign-in has passed',
    protects: 'an unconfirmed email-and-password account with friends, plans or messages in it from being evicted on one tap: the first tap is warned, the same identity tapping again within 10 minutes is let through',
    denominator: 'distinct (identity, account) pairs warned in the last 10 minutes (presence + expiry, not a count)',
    bound: '20k keys, expired-then-soonest-to-expire-first down to 18k, 10 min TTL; the entry is dropped once the eviction lands',
    verdict: 'SAFE',
    why: 'Writing an entry takes a real Google or Apple credential vouching for an address an unconfirmed account with activity holds, so a flood costs one such account per key. Losing an entry fails toward safety: the person is warned a second time instead of being evicted, and an entry can only ever let its own identity through for its own row.',
  },
  {
    file: 'routes/auth.js', name: 'underageAttempts', kind: 'counter',
    key: "'email:' or 'ip:' + HMAC(pepper, '<label>:' + identity). Three labels, two classes: 'underage:email:<canonicalEmail>' (a PROVED address) and 'underage:email+ip:<canonicalEmail>NUL<req.ip>' (an ASSERTED one) both sit in the 'email:' class; 'underage:ip:<req.ip>' is the 'ip:' class. The class is in plaintext ahead of the digest so eviction can segment on it; the identity is not",
    callerControls: 'the address on an ASSERTED entry, but that entry is scoped to their own source IP. A PROVED entry is address-only and needs a completed sign-in or a provider signature to write',
    protects: 'the COPPA age gate — stops a refused under-13 retrying with a new birthday',
    denominator: 'distinct refused identities (presence + expiry, not a count)',
    bound: '20k keys total, split into two independently-budgeted classes: email 18k/low-water 16.2k, ip 2k/low-water 1k; expire-then-longest-remaining-first WITHIN a class, never across',
    verdict: 'FIXED',
    why: 'Two classes with independent budgets. One refusal writes an email entry and a 15-minute address entry, and in a single shared map a flood from rotating addresses could evict a real 24-hour email block. Inside a class every lifetime is the same, so a flood never evicts an entry older than itself (__tests__/underageFloodSegmentation.test.js). A block on an address alone needs proof of that address (a completed sign-in or a provider signature); a typed one is scoped to the caller\'s IP, so one request cannot lock a stranger out. Residuals: a flood that holds a class at its ceiling crowds out refusals recorded during it, which only moving the map to Postgres would fix, and somebody on the victim\'s own network can block that address from that network for 24 hours.',
  },

  // ── routes/badge.js ───────────────────────────────────────────────────────
  {
    file: 'routes/badge.js', name: 'cache', kind: 'cache',
    key: 'req.params.placeId, checked by utils/places.js isPlaceIdShaped before anything reads it',
    callerControls: 'all of it, and UNAUTHENTICATED — but only within PLACE_ID_RE',
    protects: 'a paid Google Place Details call, a weather call and an ML prediction, plus one unauthenticated Postgres query per miss',
    denominator: 'cached SVGs; the spend leg is allowGlobalPlacesCall(1) per miss, now under allowBadgeMiss (120/IP/hr, 600/day)',
    bound: 'BADGE_CACHE_MAX 500, low-water 450, expire-then-oldest-first with delete-before-set; each entry lives 15 min or to the next turn of the hour, or to :03 when made in its first three minutes (utils/liveReadingsClock.js)',
    verdict: 'FIXED',
    why: 'The shape gate refuses a made-up id for free, with the 404 an unknown venue gets, so it tells the caller nothing. Delete-before-set keeps a refreshed badge from being treated as the oldest. The door has no account, so allowBadgeMiss meters the misses (hits are free) per address and per day.',
  },

  {
    file: 'routes/badge.js', name: 'badgeIpHits', kind: 'counter',
    key: 'req.ip',
    callerControls: 'nothing but the source address',
    protects: 'the badge MISS path — one unauthenticated Postgres query plus a paid Place Details call, on a door with no account to charge',
    denominator: 'badge cache MISSES per address per rolling hour (120), under a 600/UTC-day badge leg',
    bound: '5k addresses, expire-then-least-consumed-first, low-water 4.5k',
    verdict: 'SAFE',
    why: 'The badge needs no account, so the source address is the only dimension it has. Cache hits are free and never counted, so an embed on a busy page serves everybody from one entry and only the metered miss can be flooded. Least-used entries go first, so a spray of fresh addresses deletes its own. BADGE_DAILY(600) is pinned by a test below UNAUTH_DAILY(1800), so the badge never spends more than a third of what the doors with no account share, and never touches the share kept for signed-in people.',
  },

  // ── routes/budget.js ──────────────────────────────────────────────────────
  {
    file: 'routes/budget.js', name: 'reminderCooldowns', kind: 'counter',
    key: '`remind:${flockId}`',
    callerControls: 'nothing usable — flockId is bounded by INT4_MAX and the caller must already be a member',
    protects: 'push fan-out to flock members + the members JOIN users query',
    denominator: 'reminder sends per flock (1 / 5 min)',
    bound: '10k entries, expire-then-oldest-first',
    verdict: 'SAFE',
    why: 'Key space is the flocks the authenticated caller actually belongs to, and the cooldown is claimed before the work so a failure still burns the window.',
  },

  // ── routes/checkin.js ─────────────────────────────────────────────────────
  {
    file: 'routes/checkin.js', name: 'tapCache', kind: 'counter',
    key: '`u:${userId}|${placeId}` or `ip:${ip}|${placeId}`',
    callerControls: 'the placeId half (deliberately unvalidated against known venues)',
    protects: 'duplicate checkin rows + the socket fan-out — the concurrency half only',
    denominator: 'last tap timestamp per (identity, place), 30 min window',
    bound: '10k entries, expire-then-oldest-first',
    verdict: 'SAFE',
    why: 'Oldest-first IS the attacker-favourable order here, but the entry an attacker evicts buys exactly one extra check-in row, and tapBudget / anonTapBudget is the real ceiling. The miss is not free (it reaches the INSERT), which is what caps it.',
  },
  {
    file: 'routes/checkin.js', name: 'anonTapBudget', kind: 'counter',
    key: 'String(req.ip)',
    callerControls: 'nothing but the source address',
    protects: 'unbounded checkins rows from anonymous taps',
    denominator: 'anonymous taps per IP per hour (60)',
    bound: '5k IPs, expire-then-least-consumed-first',
    verdict: 'SAFE',
    why: 'IP-keyed so a fresh lane costs a real address, least-consumed eviction means displacing a spent counter costs a flood of IPs that have each already spent an hour, and refundAnonTap stops a DB blip from charging.',
  },
  {
    file: 'routes/checkin.js', name: 'tapBudget', kind: 'counter',
    key: "createUserBudget name:'venue-checkin' — authenticated user id (15/hr, 50/day)",
    callerControls: 'nothing',
    protects: 'checkin rows + attendance marking',
    denominator: 'taps',
    bound: 'probeBudget: 20k, least-consumed-first',
    verdict: 'SAFE',
    why: 'Account-keyed; a fresh lane costs a fresh account.',
  },

  // ── routes/crowd.js ───────────────────────────────────────────────────────
  {
    file: 'routes/crowd.js', name: 'crowdCache', kind: 'cache',
    key: '`full:${placeId}:${serverHour}:${serverDay}` and `alt:${placeId}:${serverHour}:${serverDay}`, plus the `altsearch:` neighbour-search entries',
    callerControls: 'placeId only (shape-checked by isPlaceIdShaped). The hour and day are the SERVER\'s on both prefixes, never the caller\'s localHour/localDay',
    protects: 'paid Google Places calls (1 for /:placeId, 2 for /alternatives) + ML CPU',
    denominator: 'cached predictions; the spend meter is allowPlacesSearch (30/user/hr)',
    bound: '200 entries shared by every prefix, expire-then-oldest-first, 10 min TTL; full: and alt: entries also end at the next turn of the hour, or at :03 when made in its first three minutes (utils/liveReadingsClock.js)',
    verdict: 'SAFE',
    why: 'Each venue has one live key per prefix and the venue half is shape-checked, so a key cannot be walked. The hour is the server\'s: a caller-sent hour would make 168 keys a venue for one answer, and misses that cost no Places unit could then flush the map every card shares.',
  },

  // ── routes/events.js ──────────────────────────────────────────────────────
  {
    file: 'routes/events.js', name: 'eventCache', kind: 'cache',
    key: 'three prefixes over coarseLoc(toFixed(1)) | searchQuery(slice 40) | radius | category, or a TM_EVENT_ID-matched id',
    callerControls: 'all components, but every one is coarsened, sorted or length-capped first',
    protects: 'paid Ticketmaster calls',
    denominator: 'cached answers AND negative answers (90s negative TTL so one 429 cannot blank a metro)',
    bound: '100 entries, expire-then-oldest-first',
    verdict: 'SAFE',
    why: 'Coarsening bounds the key space, and a miss is metered before the call by the 2000/day global leg plus tmUserBudget (20/hr, 200/day), so cache churn costs the churner their own allowance.',
  },
  {
    file: 'routes/events.js', name: 'inflight', kind: 'inflight',
    key: 'the same cacheKey values as eventCache',
    callerControls: 'same as eventCache',
    protects: 'N concurrent identical requests collapsing to one budget charge and one paid call',
    denominator: 'in-flight promises',
    bound: 'none, but deleted on settle so size <= concurrent request count',
    verdict: 'SAFE',
    why: 'Self-draining: an entry lives only for one upstream call, and creation is gated behind the circuit breaker and both budgets.',
  },
  {
    file: 'routes/events.js', name: 'tmUserBudget', kind: 'counter',
    key: "createUserBudget name:'ticketmaster' — authenticated user id (20/hr, 200/day)",
    callerControls: 'nothing',
    protects: 'paid Ticketmaster, under a 2000/day global leg',
    denominator: 'upstream calls (cost 2 when a query string is present)',
    bound: 'probeBudget: 20k, least-consumed-first',
    verdict: 'SAFE',
    why: 'Account-keyed and charged before the call.',
  },

  // ── routes/flocks.js ──────────────────────────────────────────────────────
  {
    file: 'routes/flocks.js', name: 'lastInvitePush', kind: 'counter',
    key: '`${inv.user_id}|flock_invite`',
    callerControls: 'nothing — inv.user_id is DB-derived from rows the route already wrote',
    protects: 'push notifications to the recipient',
    denominator: 'one timestamp per recipient, 30s debounce',
    bound: '20k entries, expire-then-oldest-first',
    verdict: 'SAFE',
    why: 'DB-derived key, claim-before-send, and rolled back when nothing was actually delivered so an undeliverable recipient does not get free suppression.',
  },
  {
    file: 'routes/flocks.js', name: 'rsvpWindows', kind: 'counter',
    key: 'String(flockId) — the flock the joiner just joined',
    callerControls: 'nothing they do not already belong to: the route only reaches this after a membership row transitioned to accepted, so an id the caller cannot join never opens a window',
    protects: 'push notifications to the HOST of a filling flock',
    denominator: 'one open window per flock, first RSVP sent immediately and the rest collapsed into one digest 60s later',
    bound: '5000 windows, oldest closed first (each entry holds a live unrefed timer, so the ceiling bounds timers as well as memory)',
    verdict: 'SAFE',
    why: 'The key comes from the database, and a miss makes the app quieter: losing a window costs one extra "X is going" push, never an unbounded fan-out. Per process on purpose, unlike crowd_alert_sends (migration 007), whose miss re-sends an alert every member already has. A Postgres claim row would be a write on every answer to save a notification that is already collapsed most of the time.',
  },
  {
    file: 'routes/flocks.js', name: 'inviteBudget', kind: 'counter',
    key: "createUserBudget name:'flock-invite' — authenticated user id (25/hr, 60/day)",
    callerControls: 'nothing',
    protects: 'invite spam + push fan-out',
    denominator: 'invites',
    bound: 'probeBudget: 20k, least-consumed-first',
    verdict: 'SAFE',
    why: 'Charged before existence is consulted, so it is not an existence oracle either.',
  },

  // ── routes/availability.js ────────────────────────────────────────────────
  {
    file: 'routes/availability.js', name: 'lastPulsePushBySender', kind: 'counter',
    key: 'req.user.id — the authenticated user who just said they are free',
    callerControls: 'nothing: the key is the token subject, not anything in the body',
    protects: 'push notifications to every one of that user\'s friends',
    denominator: 'one "free tonight" push per sender per 6 hours',
    bound: '20k entries, expire-then-oldest-first',
    verdict: 'SAFE',
    why: 'Account-keyed and claimed before the fan-out, so toggling the pulse down/not/down cannot buzz a friends list twice. A miss costs one extra notification per friend, which is why it is per-process and not a Postgres claim row.',
  },
  {
    file: 'routes/availability.js', name: 'lastPulsePushByRecipient', kind: 'counter',
    key: 'friend_id — DB-derived from accepted friendships, never supplied by the caller',
    callerControls: 'nothing; a stranger cannot put themselves in a recipient list they are not a friend on',
    protects: 'the recipient\'s evening, against the fan-IN nobody else bounds',
    denominator: 'one "free tonight" push per RECIPIENT per hour, from anybody',
    bound: '20k entries, expire-then-oldest-first',
    verdict: 'SAFE',
    why: 'This is the ceiling that actually holds: the sender window bounds one person, this bounds the sum of thirty of them, so the first friend to go free buzzes you and the next nine do not. Claimed inside the filter, before the send, so a burst of simultaneous pulses cannot all pass.',
  },

  // ── routes/friends.js ─────────────────────────────────────────────────────
  {
    file: 'routes/friends.js', name: 'friendProbeBudget', kind: 'counter',
    key: "createUserBudget name:'friend-probe' — authenticated user id (20/hr, 60/day)",
    callerControls: 'nothing',
    protects: 'directory enumeration through friend requests + push notifications',
    denominator: 'probes at strangers (existing friendships are free)',
    bound: 'probeBudget: 20k, least-consumed-first',
    verdict: 'SAFE',
    why: 'Account-keyed and charged on misses, which is where the enumeration signal lives.',
  },
  {
    file: 'routes/friends.js', name: 'contactSyncBudget', kind: 'counter',
    key: "createUserBudget name:'contact-sync' — authenticated user id (3/hr, 10/day)",
    callerControls: 'nothing',
    protects: 'bulk phone-number to identity resolution',
    denominator: 'sync calls of TWO OR MORE numbers, each after a 200-phone slice',
    bound: 'probeBudget: 20k, least-consumed-first',
    verdict: 'SAFE',
    why: 'The tightest budget in the repo, correctly: it is the highest-yield probe per request. Charged AFTER normalisation, so a batch with no resolvable number in it spends nothing, and on hits and misses alike.',
  },
  {
    file: 'routes/friends.js', name: 'phoneLookupBudget', kind: 'counter',
    key: "createUserBudget name:'phone-lookup' — authenticated user id (20/hr, 60/day)",
    callerControls: 'nothing',
    protects: 'single-number identity resolution ("add this person by their number", and a contact picked one at a time)',
    denominator: 'find-by-phone calls carrying exactly ONE resolvable number',
    bound: 'probeBudget: 20k, least-consumed-first',
    verdict: 'SAFE',
    why: 'Split out of contact-sync because one number is the friend probe question asked with a phone number, and it carries the friend probe limits for that reason. It adds NO capacity to an enumerator: 60 single lookups a day is far under the 2,000 numbers a day the bulk lane already permits, so splitting a list into singles is strictly worse for the attacker than sending it as a list.',
  },
  {
    file: 'routes/friends.js', name: 'previewPasses', kind: 'cache',
    key: '`${req.user.id}:${target.id}`: the authenticated caller, and the id of the account a friend code resolved to, read from users.friend_code',
    callerControls: 'which code they looked at, and only through a GET /by-code/:code that was charged to friendProbeBudget and answered 200 with that person',
    protects: 'one friendProbeBudget unit: the request that follows a charged look at a friend link is not charged a second time',
    denominator: 'one pass per charged, successful preview; spent on first use by POST /request or POST /add-by-code; 10 minute expiry',
    bound: 'PREVIEW_PASS_MAX 20k, expired first, then oldest-written first (delete-before-set)',
    verdict: 'SAFE',
    why: 'A pass can only be bought with a probe that already returned this person by name, so the request it pays for answers nothing new, and it is spent once. It is never written for a miss (no holder, banned, blocked, budget spent), so those four stay alike in cost as well as in body: a pass after a banned code would make the next add free, a difference the caller could count. Evicting a live pass costs its holder one probe, never a free one; flooding the table costs a charged probe per entry, 60 a day per account.',
  },

  // ── routes/moderation.js ──────────────────────────────────────────────────
  {
    file: 'routes/moderation.js', name: 'reportHourly', kind: 'counter',
    key: 'req.user.id',
    callerControls: 'nothing',
    protects: 'content_reports INSERTs + the moderator alert channel',
    denominator: 'reports per user per hour (10)',
    bound: 'expire-only sweep above 5k; no hard cap',
    verdict: 'SAFE',
    why: 'Key space is registered accounts and the sweep never resets a live counter; the missing hard cap is memory-only and costs an account per entry.',
  },
  {
    file: 'routes/moderation.js', name: 'blockProbeBudget', kind: 'counter',
    key: "createUserBudget name:'block-probe' - authenticated user id (60/hr, 150/day)",
    callerControls: 'nothing',
    protects: 'the user directory through POST /blocks/:userId, which answered "does account N exist" for free',
    denominator: 'blocks aimed at an account the caller has not already blocked (a re-block is free)',
    bound: 'probeBudget: 20k, least-consumed-first',
    verdict: 'FIXED',
    why: 'Charged on hits and misses alike, and the exhausted answer is the same 404 body a missing row and a banned row get, so the refusal is not a new oracle. Limits sit above the friend probe on purpose: this is a safety control, and the worst legitimate hour is blocking every stranger in a 50-person link-joined flock.',
  },

  // ── routes/ogCard.js ──────────────────────────────────────────────────────
  {
    file: 'routes/ogCard.js', name: 'drawnCards', kind: 'cache',
    key: 'the signed card fields n, w and g joined by newlines, read only after the HMAC over exactly those fields has checked out',
    callerControls: 'n and w indirectly, one key per edit: an owner who renames a flock or moves its time gets a newly signed card from the next invite preview. Nobody without OG_CARD_SECRET can mint a key, and anybody can replay a real card URL',
    protects: 'milliseconds of the only thread: a miss is one satori + resvg render, 15-30 ms of CPU, plus the font or emoji downloads for a card the bundled font cannot draw alone',
    denominator: 'drawn PNGs, about 30 KB each',
    bound: 'CACHE_MAX 64, oldest first, delete-before-set; misses go through a render line per kind (one drawing, eight waiting, the rest a 503 at once; a fallback card also gives up after 4 s in line or 3 s of drawing)',
    verdict: 'SAFE',
    why: 'An unsigned or tampered card is a 403 before this map is read, so every key is a card some invite preview signed. Replaying a real URL is a hit after its first render, and copies that arrive while it is being drawn share that one render (rendering, below). Minting misses costs a flock edit and a preview fetch per key; cycling more than 64 real URLs makes every request a miss, and then the render lines rather than this map are the control: one render at a time per kind, eight waiting, the rest refused at once, so the worst case is one core drawing cards back to back with every other request served between renders and no queue that grows. Raising CACHE_MAX would buy nothing against that.',
  },
  {
    file: 'routes/ogCard.js', name: 'rendering', kind: 'inflight',
    key: 'the same signed n, w and g as drawnCards',
    callerControls: 'the same as drawnCards: only keys some invite preview signed',
    protects: 'one render per card: requests for a card already being drawn wait for that render instead of queueing another, so a preview several bots fetch at once costs one render and one place in the line',
    denominator: 'n/a, one promise per card being drawn, not a counter',
    bound: 'one entry per render running or waiting, so at most one running and eight waiting per kind (18 in all); deleted when its render settles, success or failure',
    verdict: 'SAFE',
    why: 'An entry exists only while its render is running or waiting in a line that refuses past eight, and a finally deletes it on every exit, so the map cannot outgrow the two lines and a failed render leaves nothing behind for the next request to join.',
  },
  {
    file: 'routes/ogCard.js', name: 'familyRanges', kind: 'cache',
    key: 'a Google Fonts family name from the fixed FALLBACK_FAMILIES table (18 families)',
    callerControls: 'which of the 18 get read, by putting that script in a signed card; never a name outside the table',
    protects: 'one Google Fonts stylesheet request per family per process: the characters each fallback family covers',
    denominator: 'n/a (not a counter)',
    bound: '18 entries at most, one per family in FALLBACK_FAMILIES, never evicted; written only after a whole stylesheet came back',
    verdict: 'SAFE',
    why: 'Keys come only from a fixed table in the code, so card text decides which entries exist but not how many, and each value is the unicode ranges of one stylesheet. Nothing else downloaded for a card, no font and no emoji picture, is kept between renders, which is the point: the loader inside @vercel/og kept every one of those in a module-level map that never shrank.',
  },

  // ── routes/pro.js ─────────────────────────────────────────────────────────
  {
    file: 'routes/pro.js', name: 'syncQueues', kind: 'inflight',
    key: 'the authenticated account id (req.user.id)',
    callerControls: 'nothing but being signed in: the key is the caller\'s own account',
    protects: 'the database pool: each RevenueCat sync checks out a pooled connection before it waits on the account lock, so a burst of POST /api/pro/sync from one account could hold every connection while one read ran',
    denominator: 'n/a, a per-account queue of at most one running and one waiting read, not a counter',
    bound: 'one entry per account with a sync running right now; the entry deletes itself when the last queued read settles, success or failure, and /api/pro is behind the 30-per-minute proLimiter',
    verdict: 'SAFE',
    why: 'It only orders one account\'s own syncs, so a caller can queue behind nobody but themselves, and every caller still gets a read that began after it asked. Empty at rest; proven in proWebCheckout.test.js (five at once: one connection at a time, two reads).',
  },

  // ── routes/revenuecat.js ──────────────────────────────────────────────────
  {
    file: 'routes/revenuecat.js', name: 'syncQueues', kind: 'inflight',
    key: 'a Flock account id the webhook has already found a users row for',
    callerControls: 'nothing a stranger can reach: the route answers 401 before this without the shared secret, and an id with no users row never gets an entry',
    protects: 'the database pool: each subscriber re-read checks out a pooled connection and waits on the account lock, so a burst of deliveries for one account could hold every connection while one read ran',
    denominator: 'n/a, a per-account queue of at most one running and one waiting read, not a counter',
    bound: 'one entry per account with a re-read running right now; the entry deletes itself when its last queued read settles, success or failure',
    verdict: 'SAFE',
    why: 'It only orders one account\'s own re-reads, the same queue routes/pro.js keeps for POST /api/pro/sync. Every delivery still gets a read that began after it arrived, so collapsing a burst loses nothing. Empty at rest.',
  },

  // ── routes/publicCrowd.js ─────────────────────────────────────────────────
  {
    file: 'routes/publicCrowd.js', name: 'ipHits', kind: 'counter',
    key: 'visitorKey(req): the relay-signed visitor address (HMAC under RELAY_SIGNING_SECRET, two-minute window) when it verifies, else req.ip',
    callerControls: 'nothing but the source address: an unsigned or badly signed relay header falls back to req.ip',
    protects: 'paid Google Places + weather on the UNAUTHENTICATED marketing demo',
    denominator: 'requests per IP per hour (20), under a 600/day global leg',
    bound: '5k entries, expire-then-least-consumed-first',
    verdict: 'SAFE',
    why: 'Least-consumed eviction means a flood evicts its own one-hit entries before any spent counter.',
  },
  {
    file: 'routes/publicCrowd.js', name: 'demoReveals', kind: 'counter',
    key: 'visitorKey(req) (the same key allowDemo uses), holding the UTC day and the place ids shown that day',
    callerControls: 'the source address, and which venues it asks for; never how many are remembered, and never the key itself (only the relay can sign one)',
    protects: 'the crowd level on the UNAUTHENTICATED demo once PAYWALL_ENABLED is on: three distinct venues a visitor a day, so an account at its monthly limit cannot sign out and read the map here',
    denominator: 'distinct venues per address per UTC day (3)',
    bound: '5k entries, yesterday first then least consumed first, down to 90%; at most 3 ids per entry',
    verdict: 'SAFE',
    why: 'An entry holds at most three ids and dies with its day, so the map is bounded by addresses, and eviction keeps a spent entry longest, the one an address cycler wants gone. Behind the Vercel relay the key is the signed visitor address once RELAY_SIGNING_SECRET is set on both sides; until then it is the relay egress address, so the three are shared per edge per day, strict rather than lax.',
  },
  {
    file: 'routes/publicCrowd.js', name: 'cache', kind: 'cache',
    key: '`area:${lat}:${lng}:${q}:${localDay}:${localHour}` and `venue:${placeId}:${localDay}:${localHour}`',
    callerControls: 'all of it — free-text q (60 chars), coords, and a placeId validated only by isLength({min:1,max:200})',
    protects: 'paid Google Text Search / Place Details + weather',
    denominator: 'cache entries, 20/10 min TTL',
    bound: '500 entries, expire-then-soonest-to-expire-first',
    verdict: 'OPEN',
    why: 'The key space is unbounded and a miss is a paid call, so the cache is not the control: 20 requests an hour per address and 600 a day are, and an id that is not shaped like one is refused before it costs anything. OPEN because about 30 addresses can spend the whole 600 and leave the demo dark for everybody else that day. Fix: give the daily leg a ceiling per address.',
  },

  // ── routes/safety.js ──────────────────────────────────────────────────────
  {
    file: 'routes/safety.js', name: 'testEmailLog', kind: 'counter',
    key: 'req.user.id',
    callerControls: 'nothing',
    protects: 'outbound Resend email to the account\'s own address',
    denominator: '1 send / 10 min and 3 / 24h per user',
    bound: 'expire-only sweep above 5k',
    verdict: 'SAFE',
    why: 'Account-keyed, and charged AFTER the mailable-address gate so an unmailable account cannot self-throttle.',
  },
  {
    file: 'routes/safety.js', name: 'contactWrites', kind: 'counter',
    key: 'req.user.id',
    callerControls: 'nothing',
    protects: 'outbound Resend mail to ARBITRARY third-party addresses — the relay lever',
    denominator: 'successful contact writes per user per hour (20); deletes not counted',
    bound: '5k keys, expire-then-hard-oldest-first',
    verdict: 'SAFE',
    why: 'Account-keyed, hard-bounded, and charged where the write lands rather than on arrival.',
  },
  {
    file: 'routes/safety.js', name: 'shareCooldowns', kind: 'counter',
    key: 'req.user.id',
    callerControls: 'nothing',
    protects: 'outbound Resend mail to up to 5 trusted contacts per share',
    denominator: 'last-send timestamp, 10 min cooldown',
    bound: '5k keys, expire-then-hard-oldest-insertion-first',
    verdict: 'SAFE',
    why: 'Account-keyed with a refund when no contact was mailable; the oldest-insertion order could evict a heavy sharer early under a 5k-account flood, worth at most one extra share for that user.',
  },
  {
    file: 'routes/safety.js', name: 'cancelWrites', kind: 'counter',
    key: 'req.user.id',
    callerControls: 'nothing',
    protects: 'outbound Resend mail to the trusted contacts who already received an alert',
    denominator: 'stand-down attempts per user per 15 min (3), refunded when none was delivered',
    bound: '5k keys, expire-then-hard-oldest-insertion-first',
    verdict: 'SAFE',
    why: 'Account-keyed, and it cannot reach an address that was not mailed an alert: the route refuses unless an alert inside the 6h window reached somebody or may have, and it mails only the contacts that alert went to. This is the one meter on the SOS path that is allowed to refuse, because a refused stand-down leaves somebody worried where a refused alert can leave somebody alone.',
  },
  {
    file: 'routes/safety.js', name: 'alertsSending', kind: 'inflight',
    key: 'the id of an emergency_alerts row this process is mailing',
    callerControls: 'nothing: the id comes from the INSERT',
    protects: 'the order of an SOS and its all-clear: a stand-down waits for the alarm it withdraws, so its email goes second and to whoever the alarm reached',
    denominator: 'n/a, one promise per alert being mailed, not a counter',
    bound: 'one entry per SOS request running, deleted in a finally when its emails settle (two tries, 13 s at most)',
    verdict: 'SAFE',
    why: 'An account can have one alert being mailed at a time, because a second press within the 60 s floor is refused. A stand-down that finds no entry (another process, or a restart) still mails everyone named on the row.',
  },

  // ── routes/users.js ───────────────────────────────────────────────────────
  {
    file: 'routes/users.js', name: 'cardProbeBudget', kind: 'counter',
    key: "createUserBudget name:'card-probe' — authenticated user id (120/hr, 400/day)",
    callerControls: 'nothing',
    protects: 'the user directory — GET /:id/card answers "who is behind this id"',
    denominator: 'card opens at somebody else (self is free)',
    bound: 'probeBudget: 20k, least-consumed-first',
    verdict: 'SAFE',
    why: 'Charged before the query and folded into the existing 404, so a refusal looks the same as a card that is not there.',
  },
  {
    file: 'routes/users.js', name: 'searchProbeBudget', kind: 'counter',
    key: "createUserBudget name:'search-probe' — authenticated user id (90/hr, 300/day)",
    callerControls: 'nothing',
    protects: 'the SAME directory through the other door — GET /search, plus the only leading-wildcard ILIKE in the backend (an unindexable sequential scan of users on the 20-connection primary pool)',
    denominator: 'searches, charged per REQUEST not per row',
    bound: 'probeBudget: 20k, least-consumed-first',
    verdict: 'FIXED',
    why: 'A refusal is 200 {users: []}, the same as an ordinary no-matches answer, so it tells the caller nothing. The query does not run on a refusal, because here the query is the cost; on /card it is a primary-key seek.',
  },

  // ── routes/venueDashboard.js ──────────────────────────────────────────────
  {
    file: 'routes/venueDashboard.js', name: 'recentPromotionViews', kind: 'counter',
    key: '`${userId}:${promotionId}`',
    callerControls: 'nothing — both halves are DB-minted integers',
    protects: 'UPDATE venue_promotions.views, i.e. analytics the venue is billed on',
    denominator: 'distinct (user, promotion) view marks per 30 min',
    bound: '20k entries, expire-then-hard-oldest-first',
    verdict: 'SAFE',
    why: 'Neither half can be forged into another user\'s key; the caller only chooses which promotion ids come back, via a shape-validated placeId.',
  },
  {
    file: 'routes/venueDashboard.js', name: 'intelCache', kind: 'cache',
    key: '`intel:${ctx.google_place_id}` / `strip:${ctx.google_place_id}`',
    callerControls: 'indirectly — the owner can relink their own listing',
    protects: 'paid Google Place Details + weather + ML CPU',
    denominator: 'cache entries, 60 min TTL',
    bound: '500 entries, expire-then-hard-oldest-first',
    verdict: 'SAFE',
    why: 'Two keys per venue profile, behind requirePro (Roost) and a verified claim, and a relink flood is bounded by the shared Places budget. An intel: entry can hold a build still under way (venueIntelligence), so the dashboard and Roost\'s cards, which open together, share one Places lookup; a build that fails or is refused is removed and never served. The Monday email reads the same entry for a venue with no crowd history (services/venueDigest.js shownWeekFor), once per venue per sweep, on the owner\'s Places budget.',
  },

  // ── routes/venueSearch.js ─────────────────────────────────────────────────
  {
    file: 'routes/venueSearch.js', name: 'photoIpHits', kind: 'counter',
    key: 'req.ip',
    callerControls: 'nothing but the source address',
    protects: 'paid Places /media calls on the UNAUTHENTICATED photo proxy',
    denominator: 'cache MISSES per IP per hour (100), under a derived daily brake',
    bound: '5k entries, expire-then-least-consumed-first',
    verdict: 'SAFE',
    why: 'An abuse rate and not the budget: 100 cache misses an hour per address. What Google may bill is held in services/photoStore.js, a count of paid fetches in Postgres derived from one yearly dollar figure, so a deploy does not reset it. Least-consumed eviction, so a flood evicts itself before any real counter.',
  },
  {
    file: 'routes/venueSearch.js', name: 'photoCache', kind: 'cache',
    key: 'sha256(`${photoRef}|${maxWidth}`)',
    callerControls: 'photoRef, but structurally bounded by PHOTO_REF_RE; maxWidth is snapped to exactly two values; the key is then hashed, so it is 64 bytes whatever arrives',
    protects: 'paid Google metadata call + CDN bytes, and HEAP (it stores raw image buffers)',
    denominator: 'cached BYTES, 30d TTL, only status-200 responses cached',
    bound: '32MB total, 2MB per entry, expire-then-least-recently-used to a 90% low-water mark',
    verdict: 'SAFE',
    why: 'A byte budget with a per-entry ceiling. A hit re-inserts its key, so eviction is least recently used, and it runs to a low-water mark so a full cache does not scan on every insert. It sits in front of a copy in Postgres (services/photoStore.js, migration 046), so a deploy does not buy every photo again. 30 days, because a photo\'s resource name is a handle for one photo whose bytes never change, and 30 days is the longest window the Places terms name for anything (Maps Service Specific Terms 14.3, quoted in photoStore.js); they grant photo bytes none. The key is hashed because the Place Photos reference says a photo NAME cannot be cached. Pinned by __tests__/photoCacheCost.test.js.',
  },
  // ── services/proBilling.js ────────────────────────────────────────────────
  {
    file: 'services/proBilling.js', name: 'priceCache', kind: 'cache',
    key: 'a Stripe price id read from STRIPE_PRICE_PRO_MONTHLY, STRIPE_PRICE_PRO_YEARLY, STRIPE_PRICE_ROOST_MONTHLY or STRIPE_PRICE_ROOST_YEARLY',
    callerControls: 'nothing: the key comes from the environment, never from a request',
    protects: 'one Stripe prices.retrieve per plan per ten minutes on GET /api/pro/status and GET /api/venue-billing/status',
    denominator: 'n/a, not a counter',
    bound: 'at most four keys, one per configured plan (two Pro, two Roost), TTL 10 minutes',
    verdict: 'SAFE',
    why: 'The key space is the set of configured price ids, which is at most four. A caller can only choose which plan to ask about by name, and an unconfigured plan never reaches the map. A stale entry for ten minutes after a price change shows the old figure on the page, while checkout itself charges the price id, so the charge is never wrong.',
  },
  {
    file: 'services/proBilling.js', name: 'checkoutQueues', kind: 'inflight',
    key: 'the authenticated account id (req.user.id), as a string',
    callerControls: 'nothing but being signed in: the key is the caller\'s own account',
    protects: 'one person being charged twice: two interleaved checkouts could each create a payable session after the other expired the open ones',
    denominator: 'n/a, a per-account promise chain, not a counter',
    bound: 'one entry per account with a checkout being built right now; the entry deletes itself when its chain settles, and /api/pro is behind the 30-per-minute proLimiter',
    verdict: 'SAFE',
    why: 'It only orders one account\'s own requests, so a caller can queue behind nobody but themselves. Each entry lives for the length of three Stripe calls and removes itself when the last queued request settles, whether it succeeded or threw, so the map is empty at rest.',
  },

  // ── services/moneyHub.js ──────────────────────────────────────────────────
  {
    file: 'services/moneyHub.js', name: 'externalCache', kind: 'cache',
    key: "the source and the inputs its read depends on: 'stripe:<first day of the month>', 'revenuecat:<first day of the month>:<count>:<sha256 prefix of the Pro account ids asked about>', 'besttime:key' (the key endpoint takes no input but the key, which is never in the cache key), 'model:<window days>d:<the band ladder cuts, read off crowdEngine.getLabel>' and 'database:roundtrip' (the one SELECT 1 the operator's database step times; it takes no input, and the host it reaches is never in the key)",
    callerControls: 'nothing: the month comes from the server clock, the account ids from users.is_premium, the model window is a constant, the ladder is crowdEngine\'s and the round-trip key is a constant. GET /api/admin/money is admin only (requireAdmin on the whole router), and its one input, ?refresh=1, is honoured only once the held answer is a minute old',
    protects: 'Stripe, RevenueCat and BestTime read quotas, and Postgres: a cold hub read is about ten Stripe list calls, up to two hundred RevenueCat subscriber reads, one BestTime key-endpoint read (it spends no credit, and it is still not ours to hammer), one join of a month of served_predictions against the live ml_training_data readings, and one SELECT 1 on a pooled connection',
    denominator: 'n/a, not a counter: one held answer per question, 5 minutes after a good vendor read and 1 minute after a failed one, and the database round trip under the same two holds; the served-forecast check is held for an hour after a good answer, because the readings it scores against land hourly; a read in flight is shared only by requests asking the same question',
    bound: 'one settled answer per source: storing an answer deletes every other settled key of that source, so at rest the map holds at most five keys, one per source, plus a read in flight for a question asked mid-read',
    verdict: 'SAFE',
    why: 'The inputs are in the key because the reads depend on them: under a fixed key, the first read after midnight on the 1st would serve last month\'s balance as this month\'s. The round trip has a constant key because it takes no input. No input comes from the request, so a caller cannot grow the map, and an answer to a question nobody can ask again is dropped when a newer one lands. It lives in this process, which is enough on one instance (numReplicas 1 on Railway); a second would cost one extra read per source per hold.',
  },

  // ── services/photoStore.js ────────────────────────────────────────────────
  // The durable half of the photo proxy. The CACHE and the LEDGER are Postgres
  // tables (migration 046) and so are deliberately absent from this file, which
  // sweeps module-scope heap structures; the only heap thing here is a log
  // throttle, and it is in the inventory because it is keyed and unbounded-
  // looking, not because it protects money.
  {
    file: 'services/photoStore.js', name: 'lastLoggedAt', kind: 'counter',
    key: "a fixed reason string: 'day-80' | 'day-burst' | 'month-budget'",
    callerControls: 'nothing at all',
    protects: 'the log, not a resource: it keeps a budget refusal to one line an hour instead of one line per refused photo for the rest of the day',
    denominator: 'wall-clock hours per reason',
    bound: 'three keys, by construction',
    verdict: 'SAFE',
    why: 'The key space is a closed set of literals written in this file. No caller input reaches it, so it cannot grow, and nothing is refused on the strength of it: it keeps the line that says a budget is spent down to one an hour.',
  },

  // The state, the claims and the counts are Postgres (migration 130, push_debounce), so
  // the only heap map is a log throttle.
  {
    file: 'services/sensorTables.js', name: 'ignoredNotedAt', kind: 'cache',
    key: 'the device_id of a sensor unit whose reading carried a tables value the strict parse ignored -> when that was last logged',
    callerControls: 'nothing it can choose freely: the id comes from the sensor_devices row the presented API key resolved to, read back from the ingest statement, never from the body. A holder of one stolen key reaches exactly one key.',
    protects: 'the log, not a resource: a unit with a firmware bug sends the same bad string twice a minute, and this keeps it to one line an hour per unit',
    denominator: 'not a counter. One entry per unit, holding the time of its last line',
    bound: '1000 entries, oldest note evicted first (re-set on every line so insertion order is age order); never cleared wholesale',
    verdict: 'SAFE',
    why: 'Nothing reads this to decide anything a device or a person sees: the reading is stored and answered 201 whether or not the line is written, so the worst a flood of keys could do is make a unit log once more often, which makes a problem more visible rather than less. The key space is the fleet, because a note is written only after the key has authenticated and the reading has been stored. It lives in this process, so a deploy or a second instance costs at most one extra line per unit.',
  },
  {
    file: 'services/sensorTables.js', name: 'clashNotedAt', kind: 'cache',
    key: 'the place id of a venue whose floor read found two units reporting the same table number -> when that was last logged',
    callerControls: 'the place id in the URL of GET /api/sensors/:placeId/tables, but a note is written only past authenticate, the verified-owner gate and the Roost gate, and only when the place holds rows from two units sharing a number. So the key space is the venues with two table units whose owner is reading, and an owner reaches exactly the places they own.',
    protects: 'the log, not a resource: the dashboard reads the floor every 15 seconds for as long as it is open, and this keeps a clash to one line an hour per venue instead of one every 15 seconds until a box is renumbered',
    denominator: 'not a counter. One entry per place, holding the time of its last line',
    bound: '1000 entries, oldest note evicted first (re-set on every line so insertion order is age order); never cleared wholesale',
    verdict: 'SAFE',
    why: 'Nothing reads this to decide anything a person sees: the floor is answered the same way whether or not the line is written (the newer row is shown either way), so the worst a flood of keys could do is make a venue log once more often. The keys come from reads that have already passed three gates, and the line names device ids and table numbers only, never a table\'s people or state. It lives in this process, so a deploy or a second instance costs at most one extra line per venue.',
  },
  // services/sensorCameraLooks.js The table camera's looks.
  {
    file: 'services/sensorCameraLooks.js', name: 'notedAt', kind: 'cache',
    key: 'the device_id of a sensor unit whose reading carried camera_looks entries the strict parse dropped -> when that was last logged',
    callerControls: 'nothing it can choose freely: the id comes from the sensor_devices row the presented API key resolved to, never from the body. A holder of one stolen key reaches exactly one key.',
    protects: 'the log, not a resource: a unit with a firmware bug sends the same bad entries with every reading, and this keeps it to one line an hour per unit',
    denominator: 'not a counter. One entry per unit, holding the time of its last line',
    bound: '1000 entries, oldest note evicted first (re-set on every line so insertion order is age order); never cleared wholesale',
    verdict: 'SAFE',
    why: 'Nothing reads this to decide anything a device or a person sees: the reading is stored and answered 201 and the good looks kept whether or not the line is written. A note is written only after the key has authenticated and the reading has been stored, so the key space is the fleet. It lives in this process, so a deploy or a second instance costs at most one extra line per unit.',
  },
  {
    file: 'routes/venueSearch.js', name: 'inflight', kind: 'inflight',
    key: '`search:${normalizedQuery}|${coords}` (the `detail:${placeId}` half moved to services/placeDetailsCache.js)',
    callerControls: 'the query text (NFKC-normalised, whitespace-collapsed, lowercased, 80 chars)',
    protects: 'deduplicates concurrent paid Google calls — only the leader charges',
    denominator: 'in-flight promises',
    bound: 'none, deleted on settle',
    verdict: 'SAFE',
    why: 'Self-draining; workers never reject so the cleanup cannot leak.',
  },
  {
    file: 'routes/venueSearch.js', name: 'photoInflight', kind: 'inflight',
    key: 'the same sha256(`${photoRef}|${maxWidth}`)',
    callerControls: 'same as photoCache',
    protects: 'same, and now also the L2 database read: the flight wraps the Postgres lookup as well as the Google call, so N concurrent viewers of one uncached photo are one round trip',
    denominator: 'in-flight promises',
    bound: 'none, deleted on settle',
    verdict: 'SAFE',
    why: 'Self-draining; followers ride free, which is the intended "charge what you spend" reading. A heal (healDeadPhoto) runs inside one of these flights, so it never waits on a flight whose key is healing (healingKeys, a Set that holds a key only while that flight heals): that is what keeps a flight from waiting on itself, directly or round a loop of heals, where it would never settle and never leave this map. Pinned by __tests__/photoHeal.test.js.',
  },
  {
    file: 'routes/venueSearch.js', name: 'deadPhotoRefs', kind: 'cache',
    key: 'photoCacheKey(photoRef, 0): the same sha256 the photo tiers use, with a width of 0, so the name itself is never held',
    callerControls: 'the ref, within isPhotoRefShaped',
    protects: 'the paid /media metadata call from being repeated, and charged, for a name Google has already answered 400 or 404 to; one phone re-rendering five stale flock-tile photos was five paid calls per render',
    denominator: 'rejected names, 24h TTL',
    bound: 'MAX_DEAD_PHOTO_REFS = 5000, oldest out first',
    verdict: 'SAFE',
    why: 'An entry is written only AFTER Google refused the name, which means the caller already paid the metadata charge every other gate in this path meters; filling it costs a charged call per entry. Bounded, expiring, hashed, and cleared on restart with the rest of memory. A transient failure (429, 5xx, timeout) is never written, so the next request for a healthy name still goes upstream.',
  },
  {
    file: 'routes/venueSearch.js', name: 'healedPlaces', kind: 'cache',
    key: 'the place id inside a photo name Google refused (`places/{placeId}/photos/...`), shape-checked by utils/places.js isPlaceIdShaped',
    callerControls: 'the ref, within isPhotoRefShaped; but an entry is written only for a name Google has already refused, and learning that took a metadata call the per-address gate, the shared ledger and the photo budget all charged',
    protects: 'the photos-only Place Details lookup healDeadPhoto makes (Essentials IDs Only: $0, but a unit of the unauthenticated Places share and of the project quota), and the purchase of the current photo, which a repeat request for any dead name of the place is served without',
    denominator: 'places, one entry each holding the photoCacheKey hashes of the current photo at 160 and 400 (or null when there is nothing to show), a count of billed Google faults in a row, up to ten positions in the place\'s photo list whose photo answered "Photo not found" (each skipped for a day), and two times: the hold (24h; a refusal\'s own wait, from 1h to 24h; or 1h doubling to 24h after each fault) and the end of the entry, a day past its last write while a fault streak or a skip is kept',
    bound: 'MAX_HEALED_PLACES = 5000, oldest out first with delete-before-set; cleared on restart',
    verdict: 'SAFE',
    why: 'A place gets an entry only once one of its photo names is known dead, and a name is known dead only after chargePhotoFetch paid for the call that said so, so a day adds at most PHOTO_FETCH_BURST_PER_DAY (451) entries against a ceiling of 5000, however many addresses ask. The entry holds a place to one lookup a day. A purchase refused by a gate or a spent budget holds the place only for that refusal\'s own wait, so one address cannot hold a place off for everybody until tomorrow, and a billed Google fault backs off 1h, 2h, 4h and so on to a day. Only the heal that wrote the entry may change it, so a late answer cannot undo a newer heal, and the hold is checked again right before buying. It holds hashes, list positions and place ids, never a photo name, so it keeps nothing the Places terms do not allow. Pinned by __tests__/photoHeal.test.js.',
  },
  {
    file: 'routes/venueSearch.js', name: 'venueCache', kind: 'cache',
    key: '`search:${normalized}|${lat2dp,lng2dp}`; a place\'s details are in services/placeDetailsCache.js',
    callerControls: 'the ~80-char free-text query',
    protects: 'paid Places Text Search + Place Details',
    denominator: 'cache entries, 5 min TTL',
    bound: 'VENUE_CACHE_MAX 750, low-water 675, expire-then-oldest-first with delete-before-set',
    verdict: 'FIXED',
    why: 'Every write is one allowPlacesSearch unit, so an account\'s writes are its Places allowance: PER_USER_HOURLY(30) x 24 = 720 < VENUE_CACHE_MAX(750), and one account spending every unit it has around the clock cannot evict the shared set. Same shape as EVENT_USER_DAILY(400) < EVENT_CACHE_MAX(500), and the test reads PER_USER_HOURLY from placesBudget. The 24 is the pessimistic reading (with the 5-minute TTL the real figure is 30), because a TTL is a freshness setting somebody will change.',
  },

  // ── routes/waitlist.js ────────────────────────────────────────────────────
  {
    file: 'routes/waitlist.js', name: 'ipHourly', kind: 'counter',
    key: 'req.ip',
    callerControls: 'nothing but the source address',
    protects: 'the one unauthenticated WRITE in the product: a waitlist INSERT + a Resend confirmation',
    denominator: 'requests per IP per hour (3); a separate 500/day global leg on mail only',
    bound: 'expire-only sweep above 5k; no hard cap',
    verdict: 'SAFE',
    why: 'No forgeable key and the two budgets are correctly separated so the mail ceiling cannot refuse a signup; the missing hard cap is memory-only and counters stay correct.',
  },

  // ── routes/revenuecat.js, utils/sanitize.js — not caches ──────────────────
  {
    file: 'routes/revenuecat.js', name: 'PREMIUM_BY_EVENT', kind: 'table',
    key: 'a file-local literal event-name table',
    callerControls: 'nothing — it is never written at runtime',
    protects: 'n/a',
    denominator: 'n/a',
    bound: 'fixed at module load',
    verdict: 'SAFE',
    why: 'A static lookup table, not a cache: written once at module load, never at runtime, so no key is caller-chosen and there is no miss. Listed so the scanner does not report it as unenumerated.',
  },
  {
    file: 'utils/sanitize.js', name: 'RAW_TEXT_END', kind: 'table',
    key: 'a file-local literal tag table',
    callerControls: 'nothing — never written at runtime',
    protects: 'n/a',
    denominator: 'n/a',
    bound: 'fixed at module load',
    verdict: 'SAFE',
    why: 'A static lookup table, not a cache: it is written once at module load and never at runtime, so there is no key for a caller to choose and no miss to pay for.',
  },

  // ── services/advisorPhrasing.js ──────────────────────────────────────────
  {
    file: 'services/advisorPhrasing.js', name: 'advisorVenueSpend', kind: 'counter',
    key: 'accountKey(req.user.id) + UTC day, behind authenticate AND requireVenueTier(pro)',
    callerControls: 'not the key — the VALUE magnitude only weakly, via which intent chip they tap (the server builds the whole prompt; there is no free-text field)',
    protects: 'paid Gemini for advisor phrasing (50 answers + 150k tokens per venue per day)',
    denominator: 'phrased ANSWERS and TOKENS, charged before the call, never refunded',
    bound: '5k / 4.5k, evict-least-consumed-by-tokens before insert',
    verdict: 'SAFE',
    why: 'Account-keyed, server-sized payloads, and the money leg is not even here: the global daily token wall is the Postgres row advisor_spend (migration 035), which survives deploys and instances, closing the "a brake, not a cap" gap birdieUsage documents in its own global figure.',
  },

  // ── services/advisorFacts.js ─────────────────────────────────────────────
  {
    file: 'services/advisorFacts.js', name: 'ZONE_FORMATTERS', kind: 'cache',
    key: 'an IANA time zone name: ml_venues.timezone of the venue the owner is linked to, or the literal UTC',
    callerControls: 'nothing — the zone is a stored column of the linked venue (advisorFacts.getVenueContext, lastNightVerdict); no request field reaches it',
    protects: 'milliseconds of the only thread: building an Intl.DateTimeFormat for a zone, which tzOffsetMinutes did on every call',
    denominator: 'n/a (a pure memo, no counter)',
    bound: 'ZONE_FORMATTERS_KEPT = 64, oldest-first; a zone the formatter refuses throws before it is stored',
    verdict: 'SAFE',
    why: 'A formatter is a pure function of its zone, so a kept one answers exactly as a new one would, and there are far fewer real zones than the cap; a miss costs one formatter build, the work every call did before the cache.',
  },

  // ── services/roostDayReader.js ───────────────────────────────────────────
  {
    file: 'services/roostDayReader.js', name: 'READINGS', kind: 'cache',
    key: 'the owner\'s typed question as the route hands it to the reader (sanitised, at most FREE_TEXT_MAX_CHARS = 280 characters, the previous turn included when the follow-on reads it in)',
    callerControls: 'all of it — the owner types the question',
    protects: 'milliseconds of the only thread: the route reads one question several times (dayGate, readingFor, the weekend\'s plan, the advice path, and the plain form it is, for dayConfidence and formOnRoute), and each read normalised and parsed it again',
    denominator: 'n/a (a pure memo, no counter)',
    bound: 'READINGS_KEPT = 32, oldest-first',
    verdict: 'SAFE',
    why: 'An optimisation the caller can switch off by asking new questions, which only puts back the per-read cost the route paid before; the reading is a pure function of the text, so a kept entry is what a fresh read would return; advisorQuestionLimiter (10 an hour per account on POST /api/venue/advisor/question) and the 280-character cap bound how many misses there are and what each costs.',
  },

  // ── services/birdieUsage.js ───────────────────────────────────────────────
  {
    file: 'services/birdieUsage.js', name: 'userRateLimits', kind: 'counter',
    key: 'accountKey(req.user.id) + UTC day',
    callerControls: 'nothing',
    protects: 'the Birdie turn budget, and indirectly paid Gemini',
    denominator: 'conversation turns (150/day premium, 10 free, 15/min)',
    bound: '20k / 18k, evict-least-consumed before insert',
    verdict: 'SAFE',
    why: 'Keyed on the account with a server clock, so nothing in it is the caller\'s to vary. The day count is written through to Postgres and loaded back at boot (services/usageStore.js, migration 075), so a deploy does not hand out a fresh day, and an evicted entry comes back from its row at the next boot.',
  },
  {
    file: 'services/birdieUsage.js', name: 'geminiUserSpend', kind: 'counter',
    key: 'accountKey(req.user.id); global leg on UTC day',
    callerControls: 'not the key — but the VALUE magnitude, via prompt length',
    protects: 'paid Gemini, which is billed per token',
    denominator: 'TOKENS — 1M/user/hr, 4M/user/day, 30M/day global',
    bound: '20k / 18k, least-consumed, evict before insert',
    verdict: 'SAFE',
    why: 'The rare counter denominated in the thing that is actually billed rather than in requests; a longer prompt only ever spends more, and it is charged before the call and settled up on usageMetadata. The day figure per account survives a restart since migration 075, and the global day figure is rebuilt from those rows at boot; the rolling hour is not stored, so a restart hands back at most one hour of that window.',
  },

  // ── services/emailService.js ──────────────────────────────────────────────
  {
    file: 'services/emailService.js', name: 'recipientCounts', kind: 'counter',
    key: 'the CATEGORY + the recipient address, lowercased, + a rolling 24h window',
    callerControls: 'the address, on exactly one path: an unauthenticated waitlist signup names its own recipient. Every other sender resolves the address from a database row (the venue owner, the account being verified, a trusted contact, an admin). The category is never caller data: every call site passes a literal.',
    protects: 'Resend, which bills per send, and the sending domain reputation a runaway loop burns',
    denominator: 'messages of one category to one address (300 per 24h), charged before the provider is called. The emergency category is counted and NOT capped.',
    bound: '5k entries, expired-first sweep',
    verdict: 'SAFE',
    why: 'A backstop, not the control: every caller has its own throttle (waitlist 3/IP/hr + 500/day, moderation 40/hr, reset debounced hourly, digest one marker per venue per week), and this bounds a loop that spans two of them or a caller added later with none. Naming your own address only spends your own allowance. Emergency mail is counted and never refused, so an SOS and its stand-down always go out; routes/safety.js holds its cooldown in Postgres, and passing the number every other category stops at raises an alarm. The key carries the category, so a flood of one kind of mail never stops a password reset to the same address.',
  },

  {
    file: 'services/emailService.js', name: 'alarmSaid', kind: 'cache',
    key: 'the alarm condition, which for two of the five conditions carries the recipient address, -> the UTC day it last spoke',
    callerControls: 'the address half of the locked-out and emergency-loop keys, on the same single unauthenticated path as recipientCounts (a waitlist signup names its own recipient)',
    protects: 'the reader. It is a dedupe on an ALARM, so a miss costs a repeated log line and a repeated Sentry message, never a send and never a refusal',
    denominator: 'not a counter. One entry per condition, holding a date string',
    bound: '2k entries, stale-first sweep (entries whose day is not today); never cleared wholesale',
    verdict: 'SAFE',
    why: 'It cannot refuse anything. Nothing reads it to decide whether a message goes out, only whether the log has already said this today, so flooding it with distinct keys at worst repeats an alarm. Swept stale first, like the others. The alarm is there because every caller fails soft on a mail failure: an expired Resend key would otherwise stop sign-ups, password resets and SOS emails with nothing on any screen looking wrong.',
  },
  {
    file: 'services/emailService.js', name: 'alarmPaged', kind: 'cache',
    key: 'the alarm CONDITION CLASS (the part of the alarm key before the colon: failing, no-key, cap, locked-out, emergency-loop) -> { the UTC day a page about it reached somebody, the earliest time another attempt may run }',
    callerControls: 'nothing. The address half of a locked-out or emergency-loop key is cut off before the class is taken, so a thousand distinct addresses are one entry',
    protects: 'a Postgres claim in ops_alert_ledger and an admin push. A miss costs one INSERT that the ledger then dedupes, never a second push the same day',
    denominator: 'not a counter. One entry per condition class, holding a date string and a retry time',
    bound: 'the five condition classes the alarm raises, plus one per new class a future alarm adds; nothing a caller can grow',
    verdict: 'SAFE',
    why: 'The page leg of the email alarm goes through services/opsAlert.js, which already dedupes per key per day in Postgres. This map only saves that claim on a bad day when alarmSaid speaks about many distinct addresses of one class: keyed by class, it cannot grow with the addresses and cannot be used to force pushes, since the ledger key is the class too.',
  },

  // ── services/emailSuppression.js ──────────────────────────────────────────
  {
    file: 'services/emailSuppression.js', name: 'cache', kind: 'cache',
    key: 'the recipient address, lowercased and trimmed',
    callerControls: 'the address, on the same single path as above (a waitlist signup)',
    protects: 'a Postgres round trip per outbound message — the digest sweep asks once per venue in a loop, and the SOS path asks while somebody is in trouble',
    denominator: 'n/a — a read cache, 5 minute TTL',
    bound: '5k entries, expired-first sweep then clear',
    verdict: 'SAFE',
    why: 'A MISS here is a database read, not money and not a security decision, and both outcomes are cached (a null means "checked, not suppressed") so a chosen address cannot be used to force repeated reads. Poisoning it is not possible from outside: the only writer is suppress(), which deletes the key rather than seeding it. Staleness costs at most one more send inside the TTL, in the safe direction.',
  },

  // ── services/noDeviceEmail.js ───────────────────────────
  {
    file: 'services/noDeviceEmail.js', name: 'senderBudget', kind: 'counter',
    key: "createUserBudget name:'no-device-email-sender' — the id of the account whose friend request or plan invite caused the email (10/hr, 20/day)",
    callerControls: 'nothing in the key: it is the authenticated sender. They pick the recipient, and a different recipient still spends the same counter',
    protects: 'outbound email under Flock\'s own name: one account cannot turn requests and invites into a mailer',
    denominator: 'emails this account caused, charged after the recipient\'s one-a-day claim is won and before the provider is called',
    bound: 'probeBudget: 20k, least-consumed-first',
    verdict: 'SAFE',
    why: 'Account-keyed, so no part of it is caller data. It is the second limit, not the only one: the recipient side is one email a day per person, held in Postgres (push_sends, outcome emailed) under an advisory lock, so a restart that clears this counter still cannot mail anybody twice in a day.',
  },

  // ── services/forecastUsage.js ─────────────────────────────────────────────
  {
    file: 'services/forecastUsage.js', name: 'usage', kind: 'counter',
    key: 'accountKey(req.user.id) + calendar month',
    callerControls: 'nothing',
    protects: 'nothing upstream — it is the Flock Pro paywall meter for AI forecasts',
    denominator: 'distinct venues charged (30 free per calendar month; reopening one already charged is free)',
    bound: 'NO size ceiling; an hourly interval drops previous-month entries',
    verdict: 'SAFE',
    why: 'One entry per signed-in account per month, so growing it costs an account each. It has no maxEntries because it is a paywall meter and not a security control. It survives a restart (services/usageStore.js, migration 075).',
  },

  // ── services/usageStore.js ────────────────────────────────────────────────
  {
    file: 'services/usageStore.js', name: 'pending', kind: 'inflight',
    key: '`${accountId}|${meter}|${period}`, all three server-derived (the meter is a literal at each call site, the period a UTC clock)',
    callerControls: 'nothing',
    protects: 'Postgres write volume: it coalesces the meters\' changes so a Birdie turn that charges the token ledger six times is one upsert',
    denominator: 'n/a — a write-behind buffer of absolute meter values, one per row, the newest winning',
    bound: 'at most one entry per account per meter per period with a change in the last 250 ms; emptied on every flush',
    verdict: 'SAFE',
    why: 'It holds rows for at most a quarter of a second and never decides anything: enforcement reads the meters, not this. A write that fails is dropped and the next change to that row carries its whole value again, so losing an entry costs durability for one change, never a charge or a refusal. It only fills after boot has loaded the table, so a process that could not read the stored counts never overwrites them with zeros.',
  },

  // ── services/mlPredictor.js ───────────────────────────────────────────────
  {
    file: 'services/mlPredictor.js', name: 'slowNoted', kind: 'counter',
    key: "a fixed label written in this file: 'lookups' | 'box' | 'self'",
    callerControls: 'nothing at all',
    protects: 'the log, not a resource: a slow score or slow read is said at most once every ten seconds per label, so eight venues scored side by side make one line',
    denominator: 'ten-second windows per label',
    bound: 'three keys, by construction',
    verdict: 'SAFE',
    why: 'The same rule as photoStore.js lastLoggedAt: a closed set of literals no caller input reaches, and nothing is refused on the strength of it, because throttling the log never throttles a score.',
  },
  {
    file: 'services/mlPredictor.js', name: 'eventCache', kind: 'cache',
    key: '`${lat.toFixed(2)},${lng.toFixed(2)},${utcHourSlot}`',
    callerControls: 'lat/lng and the timestamp, but routes/crowd.js pre-buckets both coordinates to 2dp (~1.1 km)',
    protects: 'paid Ticketmaster',
    denominator: 'upstream calls; 1500/day global, 200/hr + 400/day per account',
    bound: 'boundedSet at EVENT_CACHE_MAX = 500, delete-then-set, oldest-first',
    verdict: 'SAFE',
    why: 'Bounded, and a miss is bought again against the budgets above. The PINNED inequality EVENT_USER_DAILY(400) < EVENT_CACHE_MAX(500) keeps one account\'s day of single-hour lookups below what it holds: a strip\'s wide call writes an entry per hour, so 21 strips in 21 areas fill it. What that costs everybody else is buying their areas again, inside the same daily budget. It depends on crowd.js keeping its 2dp bucketing, which a test pins.',
  },
  {
    file: 'services/mlPredictor.js', name: 'eventInflight', kind: 'inflight',
    key: 'the same eventCache key',
    callerControls: 'same',
    protects: 'collapses 20 concurrent batch misses into 1 paid call and 1 charge',
    denominator: 'in-flight promises',
    bound: 'none, deleted in a finally',
    verdict: 'SAFE',
    why: 'Bounded by concurrency; an entry cannot outlive one fetch.',
  },
  {
    file: 'services/mlPredictor.js', name: 'eventRangeInflight', kind: 'inflight',
    key: 'the eventCache key of the first hour wanted, and the offset of every other hour wanted',
    callerControls: 'same as eventCache. The route sets how many hours; GET /api/crowd/:placeId starts them at the caller\'s localHour when Google gave the venue no clock',
    protects: 'strips built at the same moment, in one eventCache area and missing the same hours, are bought once between them, each call charged once (the owner dashboard\'s competitors)',
    denominator: 'in-flight promises',
    bound: 'none, deleted in a finally',
    verdict: 'SAFE',
    why: 'Bounded by concurrency. An entry lasts as long as the strip that made it is asking: the wide call, and after it either one hour and one more wide call (it failed) or another wide call for the hours a full page did not reach. Each starts at a later hour than the last, so the chain ends and never waits on its own key.',
  },
  {
    file: 'services/mlPredictor.js', name: 'baselineCache', kind: 'cache',
    key: '`${placeId}_${dayOfWeek}_${hour}`',
    callerControls: 'the whole placeId — POST /api/crowd/batch passes v.place_id.slice(0, 256) with NO shape check; mlPredictor now re-imposes utils/places.js isPlaceIdShaped at the lookup instead',
    protects: 'a Postgres ml_venue_baselines lookup on the 20-connection primary pool',
    denominator: 'uncached DB lookups — 1500/hr, 5000/day per account',
    bound: 'boundedSet at PREDICTOR_CACHE_MAX = 2000, 24h TTL',
    verdict: 'FIXED',
    why: '20 venues a request across 3 place-keyed caches is up to 60 round trips, so allowVenueLookup stands in front of the query: a free shape refusal (an id that is not shaped like one cannot match a row) plus a charged per-account budget. A refused caller neither queries nor writes.',
  },
  {
    file: 'sockets/handlers.js', name: 'dmShareCounts', kind: 'cache',
    key: '`${actorId}:${receiverId}` — the authenticated socket user and the DM peer '
      + 'they are sharing location with',
    callerControls: 'only receiverId, and only after isBlockedBetweenCached and '
      + 'hasDmRelationshipCached have both passed for that pair, so a caller can '
      + 'create an entry only for a peer they are actually allowed to share with',
    protects: 'nothing upstream — it counts how many sockets of one account are '
      + 'live-sharing to one peer, so dm_member_stopped_sharing is emitted once, '
      + 'when the LAST socket stops, instead of once per device',
    denominator: 'not a spend surface; one small integer per live (actor, receiver) pair',
    bound: 'self-bounding: an entry exists only while at least one socket is '
      + 'sharing to that peer, is deleted the moment the count reaches zero, and '
      + 'every socket decrements its own entries on disconnect, so the map can '
      + 'never hold more entries than there are live DM shares',
    verdict: 'SAFE',
    why: 'Counted per account because stopping a share is an account-level event: one phone dropping must not tell the peer that the laptop stopped too. The only way to grow it is to open sockets and start shares, which the handshake ceiling and the dm_location rate limit already meter.',
  },
  {
    file: 'sockets/handlers.js', name: 'flockPinHolders', kind: 'cache',
    key: 'flockId (asId) -> the authenticated sharer\'s user.id -> the set of member '
      + 'ids the latest update_location tick was fanned out to',
    callerControls: 'only the flockId, and only after asId has normalised it and '
      + 'verifyMembership has found an accepted row for the sharer; the sharer id is '
      + 'the socket\'s own account and the member ids come from the flock_members '
      + 'read at emit time, so nothing in a set is a value the caller sent',
    protects: 'nothing upstream: it records who was handed a live position, so the '
      + 'member_stopped_sharing that takes it off a map reaches them even after a '
      + 'block or a departure has taken them out of the fan-out',
    denominator: 'not a spend surface; one set per live (flock, sharer) share, no '
      + 'larger than that flock\'s accepted roster',
    bound: 'self-bounding: every tick REPLACES its set rather than adding to it; the '
      + 'stop, the leave route and the delete paths drop an entry when they announce '
      + 'it; every socket records the flocks it ticked into (flocksSharedHere) and '
      + 'drops each of their entries on disconnect, so the map never outlives the '
      + 'sockets that are sharing',
    verdict: 'SAFE',
    why: 'Remembers who holds a live pin, so a stop still reaches somebody blocked mid-share: the pin went to them before the block, and the app only clears a pin on the stop. A caller can make an entry only for a flock they are an accepted member of, at the update_location rate limit (30/10s a socket, 60 an account), and the entry is roster-sized and cleared with the share.',
  },
  {
    file: 'sockets/handlers.js', name: 'shareEndMarks', kind: 'cache',
    key: '`f:${flockId}` for a whole plan, `s:${flockId}:${sharerId}` for one person, '
      + '`d:${sharerId}:${peerId}` for one person\'s DM share with one peer '
      + '-> the counter value of the last time that share was announced ended',
    callerControls: 'nothing directly: a mark is written only by the paths that end a '
      + 'share (the stop, leave, plan delete, block, ban, disconnect, a tick from a '
      + 'non-member, and dm_stop_sharing_location once the pair has passed its block '
      + 'and relationship checks), with a flock or peer id from asId and the sharer\'s '
      + 'own account id',
    protects: 'nothing upstream: an update_location tick, and a dm_share_location '
      + 'position, reads its mark before and after its reads and drops itself if a '
      + 'stop was announced in between, so a position cannot land on maps that were '
      + 'just cleared',
    denominator: 'not a spend surface; one entry per recently ended share',
    bound: 'pruned: once the map passes 5,000 entries, every mark older than ten '
      + 'minutes (far longer than any tick\'s reads take) is deleted on the next write; '
      + 'a pruned mark reads as 0, which can only drop a tick, never keep one',
    verdict: 'SAFE',
    why: 'Keeps a position posted after its share ended from drawing a pin. An entry is created only by ending a share, which needs an account and an accepted membership or a live socket, so there is no key to invent, and the counter only rises, so a mark is never reused.',
  },
  {
    file: 'services/mlPredictor.js', name: 'deviationCache', kind: 'cache',
    key: '`${placeId}` alone — one row per venue, no day or hour in the key',
    callerControls: 'the whole placeId, the same 256-char field POST /api/crowd/batch '
      + 'passes; the read is a primary-key lookup on ml_venue_recent_deviation and '
      + 'a value the caller invents simply misses',
    protects: 'one indexed Postgres lookup per prediction on the 20-connection '
      + 'primary pool, in front of the per-venue trailing deviation offset',
    denominator: 'not a separate spend surface: it rides the same request as the '
      + 'baselineCache lookup, which allowVenueLookup already meters at '
      + '1500/hr and 5000/day per account. It adds one keyed read to a request '
      + 'that was already making one, and never fans out',
    bound: 'boundedSet at PREDICTOR_CACHE_MAX = 2000, 5 minute TTL, never past the next turn of the hour, or :03 when read in its first three minutes (utils/liveReadingsClock.js)',
    verdict: 'SAFE',
    why: 'Five minutes rather than the baseline cache\'s 24 hours, and the short '
      + 'TTL is the point rather than caution. A baseline is static; this tracks '
      + 'a level that moves, and a TRAILING window is the whole reason it beats '
      + 'the static per-venue intercept that measured HARM at depth >= 50 '
      + 'readings. Caching it for a day would reintroduce exactly the staleness '
      + 'the design exists to avoid. Growth is bounded by distinct place ids '
      + 'seen in 5 minutes, under the same 2000-entry ceiling as its siblings.',
  },
  {
    file: 'services/mlPredictor.js', name: 'baselineMissCache', kind: 'cache',
    key: '`${placeId}_${dayOfWeek}_${hour}` — the same key as baselineCache',
    callerControls: 'the whole placeId, same 256-char batch field as baselineCache; '
      + 'the entry is only ever written on a path that already refused or failed',
    protects: 'nothing — it stores no upstream answer, only WHICH of the three '
      + 'reasons getBaseline returned 0, so predictBusyness can tag the refusal '
      + 'as a corpus gap, a budget refusal or a query error instead of reporting '
      + 'all three to the coverage counter as `rule_engine_no_baseline`',
    denominator: 'not a spend surface; it rides alongside the lookups baselineCache meters',
    bound: 'boundedSet at PREDICTOR_CACHE_MAX = 2000, and read behind the same '
      + 'BASELINE_CACHE_TTL so a reason can never outlive the lookup it explains',
    verdict: 'SAFE',
    why: 'A short string per slot, on the same key and the same ceiling as the '
      + 'cache it shadows, so it cannot grow faster than baselineCache does. It '
      + 'is deliberately NOT a field on the baselineCache entry: the refused path '
      + 'must not write a baselineCache entry at all, or an account that cannot '
      + 'query could evict a real venue\'s number.',
  },
  {
    file: 'services/mlPredictor.js', name: 'feedbackCache', kind: 'cache',
    key: 'placeId',
    callerControls: 'all of it, same 256-char batch field',
    protects: 'a Postgres venue_feedback aggregate',
    denominator: 'uncached DB lookups — shares the 1500/hr, 5000/day venue-lookup budget',
    bound: 'boundedSet at 2000, 1h TTL',
    verdict: 'FIXED',
    why: 'Same gate as baselineCache. A refusal returns the documented noFeedback, which is what a query error already returns.',
  },
  {
    file: 'services/mlPredictor.js', name: 'neighborCache', kind: 'cache',
    key: '`${lat.toFixed(3)}_${lng.toFixed(3)}` — coordinates only; the entry holds the box a weekday at a time (at most seven, each with its own age)',
    callerControls: 'all of it: a coordinate the caller sends, about 648M reachable buckets at crowd.js\'s 2dp rounding',
    protects: 'a bounding-box RANGE SCAN over ml_venues JOIN ml_venue_baselines on the primary pool',
    denominator: 'uncached ~1 km buckets — 120/hr, 400/day per account',
    bound: 'boundedSet at 2000, 24h TTL',
    verdict: 'FIXED',
    why: 'No part of the key is server-derived, so the cache cannot be the control. A per-account budget on misses is: about 2 scans a minute instead of about 4,000, and a refused miss writes no entry. Requests for a box already being read share that scan, so an ordinary 20-venue batch costs one. The self-subtraction arithmetic matches prepare_features.py add_neighbor_features.',
  },
  {
    file: 'services/mlPredictor.js', name: 'selfBaselineCache', kind: 'cache',
    key: 'placeId',
    callerControls: 'all of it, same 256-char batch field',
    protects: 'a Postgres ml_venues JOIN ml_venue_baselines index seek',
    denominator: 'uncached DB lookups — shares the venue-lookup budget',
    bound: 'boundedSet at 2000, 24h TTL',
    verdict: 'FIXED',
    why: 'Same gate as baselineCache. A refusal returns null, so nothing is subtracted and the neighbour count is one too high, which is the failure direction the file documents.',
  },
  {
    file: 'services/mlPredictor.js', name: 'neighborInflight', kind: 'inflight',
    key: 'the same neighborCache bucket key and the weekday, 0 to 6',
    callerControls: 'same, and the weekday, a closed set of seven',
    protects: 'collapses 20 concurrent callers on one bucket and weekday into 1 range scan and 1 charge',
    denominator: 'in-flight promises',
    bound: 'none, deleted in a finally',
    verdict: 'FIXED',
    why: 'Bounded by concurrency, and a rejection cannot leave a poisoned key behind.',
  },
  {
    file: 'services/mlPredictor.js', name: 'curveCache', kind: 'cache',
    key: 'placeId alone — one whole week of ml_venue_baselines rows for that venue, '
      + 'with no day and no hour in the key',
    callerControls: 'the whole placeId, the same 256-char field POST /api/crowd/batch '
      + 'passes. allowVenueLookup re-imposes utils/places.js isPlaceIdShaped in front '
      + 'of the query, so an unshaped id is refused for free and a shaped id that names '
      + 'nothing reads zero rows',
    protects: 'the up-to-168-row ml_venue_baselines read that primeBaselineCache replays. '
      + 'routes/venueDashboard.js GET /intelligence builds one strip for today and one for '
      + 'each of the next six days, so a single cold venue ran that identical read SEVEN '
      + 'times and six of the seven could only write what the first had already written',
    denominator: 'uncached whole-week curve reads, charged to the same crowd-venue-lookup '
      + 'budget as the slot lookups it feeds (1500/hr, 5000/day per account). A hit is '
      + 'answered above the gate and costs nothing, which is the reading of charge-what-you-'
      + 'spend getBaseline already applies to its own hits',
    bound: 'boundedSet at CURVE_CACHE_MAX = 50, delete-then-set, oldest-first, 10 minute TTL',
    verdict: 'SAFE',
    why: 'One account\'s hourly lookups are far more than fifty, so a flooding caller can churn this map, and churn is the whole cost: an evicted curve is read again on the budget that already meters that read, and no eviction can publish a wrong number. What is kept is the rows, so a replay writes only slots the venue really has a row for. A refused caller writes nothing, because allowVenueLookup sits in front of the query. 50 and not the 2000 its siblings carry, because an entry holds up to 168 real rows.',
  },
  {
    file: 'services/mlPredictor.js', name: 'curveInflight', kind: 'inflight',
    key: 'the same placeId as curveCache',
    callerControls: 'same',
    protects: 'collapses the concurrent misses of one week view — seven days of one venue '
      + 'asked for at once — into 1 read and 1 charge',
    denominator: 'in-flight promises',
    bound: 'none, deleted in a finally',
    verdict: 'SAFE',
    why: 'Coalesce first and charge second, the rule getNearbyEvents and getNeighborActivity '
      + 'already state: a cache remembers a FINISHED read, so without this map six '
      + 'simultaneous misses on one venue would still be six reads. Bounded by concurrency, '
      + 'and the finally deletes the key whatever happened, so a read that threw cannot leave '
      + 'a poisoned promise behind for the next caller to await.',
  },
  {
    file: 'services/mlPredictor.js', name: 'curveInflightState', kind: 'inflight',
    key: 'the same placeId as curveCache, one entry per whole-curve read in flight',
    callerControls: 'same',
    protects: 'nothing scarce. A flag that another read saw rows while this read was out, so the '
      + 'read is remembered unfillable and fillUnmeasuredStripSlots never writes zeros from a '
      + 'snapshot that may lack them',
    denominator: 'in-flight reads',
    bound: 'none, created when primeVenueCurve sends a read and deleted in its finally',
    verdict: 'SAFE',
    why: 'Written only by primeVenueCurve, after allowVenueLookup has charged the read, and deleted when that read settles, so it never holds more entries than reads in flight. The worst a caller can do is mark a read it raced, which only sends that strip\'s unmeasured hours back to their own queries.',
  },
  {
    file: 'services/mlPredictor.js', name: 'curvePresenceCache', kind: 'cache',
    key: 'placeId alone: whether ml_venue_baselines holds any row for that venue',
    callerControls: 'the whole placeId, the same 256-char field POST /api/crowd/batch '
      + 'passes. allowVenueLookup re-imposes utils/places.js isPlaceIdShaped in front of '
      + 'the query, so an unshaped id is refused for free and a shaped id that names '
      + 'nothing reads no row',
    protects: 'one indexed SELECT 1 ... LIMIT 1 on ml_venue_baselines on the 20-connection '
      + 'primary pool (an index-only scan, 0.3 ms median round trip at production\'s row '
      + 'count), asked at the no-baseline exit and only while CROWD_NO_CURVE_FALLBACK is on, '
      + 'after every gate that needs no query has passed. Every read that sees the venue\'s '
      + 'rows also writes it (noteCurvePresence) from rows it already paid for: a strip\'s '
      + 'whole-curve read, the rows it replays from curveCache, a slot lookup that finds '
      + 'rows, the neighbour self-read, the row count a venue profile save makes '
      + '(services/venueCorpus.js). A no lands only if nothing was written after its '
      + 'read was sent, so a slow probe cannot put an old no back over a newer yes',
    denominator: 'uncached presence probes, charged to the same crowd-venue-lookup budget '
      + 'as the slot lookup in front of it (1500/hr, 5000/day per account). A hit is '
      + 'answered above the gate and costs nothing',
    bound: 'boundedSet at PREDICTOR_CACHE_MAX = 2000, delete-then-set, oldest-first; a '
      + 'yes is held BASELINE_CACHE_TTL (24h), a no is trusted for CURVE_ABSENT_RECHECK_MS '
      + '(5 min) and then asked again at the gate, charged',
    verdict: 'SAFE',
    why: 'Same key, same gate and same ceiling as baselineCache, which it is only ever read '
      + 'beside, so it cannot grow faster than that cache already does, and the re-ask is at '
      + 'most twelve probes an hour per venue that reaches the gate. A refused or failed '
      + 'probe writes nothing and answers unknown, which keeps the rule engine, so an '
      + 'account that cannot query can neither evict a real venue\'s answer nor buy a '
      + 'category value for one. The no is trusted for minutes rather than a day because '
      + 'a stale no is the answer that could put a category value over a venue that has '
      + 'since gained a curve of its own.',
  },
  {
    file: 'services/mlPredictor.js', name: 'eventUserBudget', kind: 'counter',
    key: "createUserBudget name:'crowd-events' — authenticated user id (200/hr, 400/day)",
    callerControls: 'nothing',
    protects: 'paid Ticketmaster',
    denominator: 'upstream calls, charged only on cache misses',
    bound: 'probeBudget: 20k, least-consumed-first',
    verdict: 'SAFE',
    why: 'Global ceiling read first, per-account charge second, global increment last, so a globally-refused call never eats a caller unit.',
  },
  {
    file: 'services/mlPredictor.js', name: 'venueLookupBudget', kind: 'counter',
    key: "createUserBudget name:'crowd-venue-lookup' — authenticated user id (1500/hr, 5000/day)",
    callerControls: 'nothing',
    protects: 'the three place-keyed Postgres lookups above',
    denominator: 'uncached DB lookups (a cold venue costs 3)',
    bound: 'probeBudget: 20k, least-consumed-first',
    verdict: 'FIXED',
    why: 'Deliberately loose because the unit is a cheap indexed lookup rather than a paid call: the ceiling is set where a real session cannot reach it, and all three refusals degrade to a documented value rather than an error.',
  },
  {
    file: 'services/mlPredictor.js', name: 'neighborUserBudget', kind: 'counter',
    key: "createUserBudget name:'crowd-neighbors' — authenticated user id (120/hr, 400/day)",
    callerControls: 'nothing',
    protects: 'the neighbour range scan',
    denominator: 'uncached ~1 km buckets',
    bound: 'probeBudget: 20k, least-consumed-first',
    verdict: 'FIXED',
    why: 'The unit is a bucket, not a request and not a venue, so a batch of 20 venues in one metro costs single digits after coalescing.',
  },

  // ── services/placeDetailsCache.js ─────────────────────────────────────────
  {
    file: 'services/placeDetailsCache.js', name: 'detailsCache', kind: 'cache',
    key: 'placeId, and nothing else',
    callerControls: 'the place id, shape-checked by utils/places.js isPlaceIdShaped ([A-Za-z0-9_-]{6,128}) at every route that reaches this',
    protects: 'the paid Enterprise Place Details SKU, $20 per 1,000 against a 1,000-call monthly free allowance',
    denominator: 'cache entries, 10 min TTL',
    bound: 'PLACE_DETAILS_CACHE_MAX 500, low-water 450, expire-then-oldest-first with delete-before-set',
    verdict: 'FIXED',
    why: 'One Place Details payload per place for the venue screen, the crowd card and Birdie, which would otherwise each buy the same answer. No hour in the key, because the hour changes the prediction and not the payload. Every write is behind one allowPlacesSearch unit and PER_USER_HOURLY is 30 against a 10-minute TTL, so one account holds at most 30 live entries of 500 and cannot evict the shared set. The TTL is bounded by currentOpeningHours.openNow, the only field Google works out at request time. The photo proxy\'s heal (fetchPlacePhotos) reads an entry and never writes one, so nothing unauthenticated adds here.',
  },
  {
    file: 'services/placeDetailsCache.js', name: 'detailsInflight', kind: 'inflight',
    key: 'the same placeId',
    callerControls: 'same as detailsCache',
    protects: 'the same paid call, for the CONCURRENT case the cache cannot reach',
    denominator: 'in-flight promises',
    bound: 'none, deleted on settle',
    verdict: 'FIXED',
    why: 'The duplicate requests arrive together, so the second one looks at a cache the first has not filled yet, and the sharing has to happen on the flight. The leader charges utils/placesBudget.js and calls Google; every follower rides the same promise for nothing. The worker never rejects, so the cleanup cannot leak, and a failed fetch is never written to the cache, so a bad minute is not kept for a whole TTL.',
  },
  {
    file: 'services/placeDetailsCache.js', name: 'gonePlaceIds', kind: 'cache',
    key: 'the same placeId',
    callerControls: 'the place id, shape-checked by isPlaceIdShaped at every route that reaches this, and at Birdie\'s get_crowd_prediction tool (routes/ai.js), which reads and writes this map too',
    protects: 'the paid Place Details call, and a unit of the caller\'s hourly Places allowance, for an id Google has already answered NOT_FOUND to; a flock\'s saved venue whose listing was retired cost a call every time anyone opened it, and every Birdie turn that asked about it',
    denominator: 'NOT_FOUND answers (and INVALID_ARGUMENT naming the place id), 6h TTL',
    bound: 'GONE_PLACE_MAX = 2000, oldest out first with delete-before-set',
    verdict: 'SAFE',
    why: 'Written only after Google answered that the id is gone (NOT_FOUND, or INVALID_ARGUMENT naming the place id and no API key reason: utils/placesHealth.js isPlaceNotFoundAnswer), to a call already charged a unit, so one account holds at most PER_USER_HOURLY x 6 = 180 entries across the two cards and Birdie. Every other failure is never written, so a healthy id is never answered from here. The photo proxy\'s heal reads it and never writes it.',
  },
  {
    file: 'services/placeDetailsCache.js', name: 'photosInflight', kind: 'inflight',
    key: 'the same placeId',
    callerControls: 'the place id inside a photo name Google refused, shape-checked by isPlaceIdShaped in routes/venueSearch.js before it reaches here',
    protects: 'the photo proxy\'s photos-only Place Details request (PLACE_PHOTOS_FIELD_MASK, Essentials IDs Only) in the concurrent case: a chat list drawing two flocks planned at one venue asks Google once',
    denominator: 'in-flight promises',
    bound: 'none, deleted on settle',
    verdict: 'SAFE',
    why: 'Self-draining on both arms, so a rejection cannot wedge it. The leader is charged by routes/venueSearch.js healDeadPhoto in the same tick the flight is registered; followers ride for nothing. It is the only place a photos-only answer lives: the answer is a list of photo names, which may not be cached, so it is gone when the flight settles, and it is never written to detailsCache, whose readers would score a payload without rating, review count and price at the corpus median.',
  },

  // ── services/poiPlaceResolver.js ──────────────────────────────────────────
  {
    file: 'services/poiPlaceResolver.js', name: 'poiCache', kind: 'cache',
    key: '`poi:${normalizedName.toLowerCase()}|${lat.toFixed(4)},${lng.toFixed(4)}`',
    callerControls: 'all of it: the name (NFKC-folded, whitespace-collapsed, 1-120 chars) and the point (validated to the globe) of a glyph tapped on the Discover map; a client can send any name at any point',
    protects: 'the Places daily quota and the caller\'s hourly allowance; the call itself is Text Search Essentials (IDs Only), which Google lists at unlimited free usage, so no money sits behind a miss',
    denominator: 'cache entries: found ids 24h, "nothing there" 1h, failures never',
    bound: 'POI_CACHE_MAX 5000, low-water 4500, expire-then-oldest-first with delete-before-set',
    verdict: 'SAFE',
    why: 'The caller picks the whole key, so this cache is an optimisation, not the control. The control is the charge: every write follows exactly one allowPlacesSearch unit, taken before Google is asked, so one account can mint at most PER_USER_HOURLY (30) entries an hour, 720 a day against a 5000 ceiling; the whole app cannot write more than GLOBAL_DAILY (3000) a day, under the ceiling as well. One caller cannot evict the shared working set, and the worst a caller can buy with its units is its own free IDs-only lookups.',
  },
  {
    file: 'services/poiPlaceResolver.js', name: 'inflight', kind: 'inflight',
    key: 'the same poi key',
    callerControls: 'same as poiCache',
    protects: 'the same lookup, for taps that arrive together (a double tap, two people on one glyph)',
    denominator: 'in-flight promises',
    bound: 'none, deleted on settle',
    verdict: 'SAFE',
    why: 'Self-draining: askGoogle never rejects, so the cleanup .then() cannot leak, and only the leader charges, so followers ride free, the "charge what you spend" reading the other Places flights use.',
  },

  // ── services/pushHelper.js ────────────────────────────────────────────────
  {
    file: 'services/pushHelper.js', name: 'lastPushSent', kind: 'counter',
    key: '`${userId}|${type}|${scope}` where scope is f<flockId> or u<senderId>',
    callerControls: 'the flock/sender half, but only ids the route already authorised',
    protects: 'FCM/APNs sends + the delivery visibility query',
    denominator: 'pushes sent, 30s debounce',
    bound: 'no ceiling; a 5-minute interval drops entries older than 2x the window',
    verdict: 'SAFE',
    why: 'Key space is (recipient x fixed type x one flock or actor the caller already belongs to) and entries live at most 60s, so it cannot be grown.',
  },
  {
    file: 'services/pushHelper.js', name: 'sosSlots', kind: 'inflight',
    key: '`${recipientId}|${senderId}` of an SOS alarm or all-clear push: the sender is the account that pressed SOS or stood it down, the recipient one of the flockmates routes/safety.js read from the database for it',
    callerControls: 'nothing in a request: the sender is the authenticated account, and the recipients come from SOS_FLOCK_AUDIENCE_SQL or an alert\'s recorded audience, never from the body',
    protects: 'no spend; correctness. It holds the SOS pushes to one person from one sender that are still on their way, which copy each of that person\'s devices accepted last and in what order (or that a send to it failed without saying the copy never arrived), with the stand-down an all-clear carried and whether the push was a correction and to what, the devices a push that went to the provider was addressed to, and the newest all-clear sent to them, so that once the last push answers, each device is checked against emergency_alerts and a device on the wrong push, or unsure of what it holds, is sent the right one, alone, and one whose row has gone is stood in for by the devices registered now (rule 4 of AN SOS ALARM MUST NOT OUTLIVE ITS ALL-CLEAR, NOR AN ALL-CLEAR A NEWER ALARM)',
    denominator: 'SOS pushes still waiting on the provider, per person and sender',
    bound: 'self-draining: a push leaves its slot once its send has answered and the retry and ledger row that answer calls for are written, and a slot is deleted once its last push has answered and every device it reached agrees with Postgres or is still registered and waiting on the retry its own failed correction queued; hard ceiling SOS_SLOTS_MAX 5000 slots, past which a push is sent unregistered; per slot, one entry per device (a person has at most 20 device rows, MAX_TOKENS_PER_USER), the ids the slot\'s pushes were addressed to (at most 20 per push), and one all-clear; the corrections it sends are counted in sosCorrections, and none is started past the alert\'s deadline, six hours from its created_at (rule 5); at most three re-checks (SOS_RECHECK_DELAYS_MS) when Postgres cannot be read',
    verdict: 'SAFE',
    why: 'Only an SOS or its stand-down can open a slot, and both are metered per account (/alert: one send a minute and six attempts per fifteen minutes; the stand-down: three that reach somebody and twelve attempts per fifteen minutes), each fanned out to the flockmates on a confirmed plan within twelve hours. A push leaves its slot once its send has settled and its retry and ledger row are written, and the send always settles. A slot that could not read Postgres waits at most three times. The ceiling covers sends that stop answering and gives up only the correction, never a push, and rule 5 starts nothing after the alert\'s deadline, which is read from Postgres. It needs the one instance this app runs (numReplicas 1 on Railway): at two, a push running on the other would not be in this slot, rules 1 and 3 would still hold there, and only the correction would be lost.',
  },
  {
    file: 'services/pushHelper.js', name: 'sosCorrections', kind: 'counter',
    key: '`${deviceId}|${target}` for a correction to a known device, or `u${recipientId}|${target}` for devices sent to in place of one whose row has gone, where target is rule 4\'s `alarm|<alertId>` or `clear|<alertId>`: device ids and alert ids are rows the server read, and the recipient is a flockmate routes/safety.js read from the database',
    callerControls: 'nothing in a request: every part of the key is a row the server read from Postgres',
    protects: 'no spend; a bound. It counts the corrections rule 4 has sent one device for one push, so a correction that fails, is queued like any failed push, and fails again when that retry is released (in a new slot each time) cannot be sent without end; per device, so no device\'s history stops another device being corrected',
    denominator: 'devices corrected to one SOS push inside the stand-down window',
    bound: 'at most SOS_CORRECTIONS_PER_KEY (3) corrections per key; SOS_CORRECTIONS_MAX 5000 keys, the least recently corrected out first (delete-before-set); an entry older than SOS_ALERT_WINDOW_MS (six hours, CANCEL_WINDOW_MS in routes/safety.js) is not used and is deleted when read. The count is the fine bound, not the last one: whatever it holds, no correction is started, and nothing is queued or released, past the alert\'s deadline (rule 5)',
    verdict: 'SAFE',
    why: 'Only a correction adds to it, and corrections follow SOS pushes, which are metered per account, so the key space is bounded by real alerts and their flockmates\' devices (at most 20 each). An evicted key starts its count again, so the count alone does not end a chain; the alert\'s deadline does. It is six hours from the alert\'s created_at, read from Postgres on every check and every queued row (rule 5), and no eviction moves it. A deploy empties the map, and the same deadline still holds.',
  },
  {
    file: 'services/pushHelper.js', name: 'sosAlarmCopies', kind: 'cache',
    key: 'the id of an emergency_alerts row whose alarm this process sent, taken from the push routes/safety.js built for it',
    callerControls: 'nothing: the id is the one /alert claimed for the authenticated account, carried on the push by the server and never read from a request',
    protects: 'no spend; accuracy. It keeps the exact alarm each alert went out with, the radius of the fix included, which Postgres does not store, so rule 4 sends a device the same alarm again rather than one rebuilt without the radius (which is worded as an approximate location)',
    denominator: 'alerts whose alarm was sent in the last thirty minutes',
    bound: 'SOS_ALARM_COPIES_MAX 1000 entries, oldest out first (delete-before-set moves a re-sent alert to the back); an entry older than SOS_ALARM_COPY_TTL_MS (30 minutes) is never used and is deleted when read',
    verdict: 'SAFE',
    why: 'Only a sent SOS alarm adds an entry, and /alert meters those per account (the sixty second floor, six attempts per fifteen minutes), so the key space is bounded by real alerts and cannot be grown by a caller. A miss costs one read of emergency_alerts and users, and the alarm built from it loses only the fix radius. The entry is not needed past thirty minutes, the life of an outbox retry. It lives in this process like the slot it serves, and a deploy empties it, which is the case the Postgres rebuild exists for.',
  },

  // ── services/weatherService.js ────────────────────────────────────────────
  {
    file: 'services/weatherService.js', name: 'weatherCache', kind: 'cache',
    key: '`${lat.toFixed(2)},${lon.toFixed(2)}`',
    callerControls: 'ALL of it on GET /api/weather, which passes the caller\'s lat/lon straight through',
    protects: 'OpenWeatherMap (free tier, a real 1000/day quota)',
    denominator: 'cache entries; misses charge allowWeatherFetch',
    bound: 'MAX_CACHE_ENTRIES 1000, 30 min TTL, expire-then-oldest-first',
    verdict: 'FIXED',
    why: 'The cap is the control, not the rounding. At 2 decimals (about 1.1 km) there are still about 6.5e8 reachable buckets, and coarser rounding would cost the model accuracy. Every write follows a charged allowWeatherFetch unit, so WX_DAILY(950) < MAX_CACHE_ENTRIES(1000) means a whole UTC day of paid calls cannot evict one unexpired entry. Same shape as EVENT_USER_DAILY < EVENT_CACHE_MAX. bucketCoord rounds both the key and the coordinate sent upstream, so the two cannot drift apart.',
  },
  {
    file: 'services/weatherService.js', name: 'wxUserHits', kind: 'counter',
    key: 'Number(userId), refused unless a positive integer',
    callerControls: 'nothing',
    protects: 'OpenWeatherMap',
    denominator: 'upstream fetches (40/rolling hour); global legs 55/min and 950/UTC day',
    bound: '20k / 18k, prune-then-least-consumed-first',
    verdict: 'SAFE',
    why: 'The key is sound; the weakness is COVERAGE, not the key — the crowd, publicCrowd and dashboard call sites pass no userId, so the two global legs carry them with no caller dimension.',
  },
  {
    file: 'services/weatherService.js', name: 'inFlight', kind: 'inflight',
    key: 'the same coordinate string',
    callerControls: 'same as weatherCache',
    protects: 'dedupes concurrent upstream calls',
    denominator: 'in-flight promises',
    bound: 'none, deleted in a finally with an identity check',
    verdict: 'SAFE',
    why: 'Self-draining and bounded by concurrency.',
  },

  // ── utils/ ────────────────────────────────────────────────────────────────
  {
    file: 'utils/blocks.js', name: 'blockCache', kind: 'cache',
    key: 'pairKey(a, b) — the two ids, sorted',
    callerControls: 'half of it: sockets/handlers.js passes (user.id, receiverId) with receiverId straight off the socket payload',
    protects: 'one indexed Postgres user_blocks UNION query',
    denominator: 'cached pair decisions, 30s TTL',
    bound: '5000 entries, expire-then-oldest-first',
    verdict: 'SAFE',
    why: 'The key space is every (me, arbitrary id) pair and 5000 entries flush easily, but the miss is a single indexed lookup on an int pair and the whole surface sits behind the per-USER socket token buckets, which survive reconnect. Amplification is bounded by those buckets; the eviction half costs a real user one extra indexed query. Re-check this if blockCache is ever read from a REST route with a looser limiter.',
  },
  {
    file: 'utils/serverFault.js', name: 'faults', kind: 'cache',
    key: 'the method and ROUTE PATTERN of a request that finished with a 500 (GET /api/flocks/:id); only when Express matched no route, the URL with every segment holding a digit or over 24 characters replaced by :param',
    callerControls: 'the unmatched fallback: a caller who can make an unrouted URL answer 500 picks its letter-only segments. A matched route is the route table, not the caller',
    protects: 'nothing scarce. It is a count read by the money watch, and the alert it feeds is deduped once a day in ops_alert_ledger',
    denominator: 'faulted responses per route inside a 15-minute window',
    bound: '500 routes, oldest newest-fault evicted first; 1000 timestamps per route; timestamps older than the window pruned on every write and read',
    verdict: 'SAFE',
    why: 'Only a response that actually ended in a server fault is counted, so filling the map needs the server to fail, and a 404 or a 4xx never writes. The worst a flood of distinct unrouted faults can do is push a real route out of the count, which under-reports one route while the flood itself trips the same once-a-day alert. No key carries an id, a token or an address, and the kept message is clamped with addresses and JWTs blanked.',
  },
  {
    file: 'utils/serverFault.js', name: 'jobs', kind: 'cache',
    key: 'a background job name, a string literal at each recordJobRun call site (flockSweep, reconfirmSweep, crowdAlerts, photoPrune, storyPurge, collectionHeartbeat)',
    callerControls: 'nothing. No request reaches recordJobRun',
    protects: 'nothing scarce. The last success and last failure of each job, read by the stalled-job alert',
    denominator: 'not a counter beyond failures since the last success',
    bound: 'one entry per call site in the source',
    verdict: 'SAFE',
    why: 'Written only from timer-driven sweeps with literal names, so its size is the number of instrumented jobs and nothing outside the process can add to it.',
  },
  {
    file: 'utils/relationships.js', name: 'relationshipCache', kind: 'cache',
    key: 'relationshipKey(a, b) — the two ids, sorted, both already validated as positive integers',
    callerControls: 'half of it: sockets/handlers.js passes (user.id, receiverId) with receiverId straight off the socket payload, exactly like blockCache above',
    protects: 'one Postgres query, two indexed EXISTS scans over friendships and direct_messages',
    denominator: 'cached connected/not-connected answers, 30s TTL',
    bound: '5000 entries, expire-then-oldest-first',
    verdict: 'SAFE',
    why: 'The twin of blockCache, read at the same call sites: the key space is every (me, arbitrary id) pair, but a miss is two indexed lookups, and every reader sits behind the per-USER socket token buckets, which survive a reconnect. An unreadable id is refused before the key is built. Blocks are checked first and separately, so a stale entry can only delay a new relationship, never keep one alive past a block.',
  },
  {
    file: 'utils/places.js', name: 'knownVenueCache', kind: 'cache',
    key: 'placeId, pre-gated by PLACE_ID_RE',
    callerControls: 'all of it, including from the UNAUTHENTICATED NFC tap',
    protects: 'a 3-way EXISTS over venue_profiles / sensor_devices / ml_venues',
    denominator: 'cached known/unknown answers, 5 min TTL; failures are not cached',
    bound: '5000 entries; expire, then drop known!==true entries oldest-first, then anything',
    verdict: 'SAFE',
    why: 'The negatives-first eviction is the mitigation that makes this work: a spray of fabricated ids evicts its OWN junk before any real venue, so the shared cache cannot be flushed by the attack that fills it. The residual is one indexed query per sprayed id, bounded by anonTapAllowed. This is the pattern the other place-keyed caches should copy.',
  },
  {
    file: 'utils/placesBudget.js', name: 'userHits', kind: 'counter',
    key: 'keyOf(userId) — positive integers only',
    callerControls: 'nothing; cost is a literal at every call site and assertCost throws otherwise',
    protects: 'paid Google Places',
    denominator: 'paid calls (30 per rolling hour per account)',
    bound: '20k / 18k, prune-then-least-consumed-first',
    verdict: 'SAFE',
    why: 'Account-keyed, charged before the call, never clear()ed.',
  },
  {
    file: 'utils/placesBudget.js', name: 'dayCount (global)', kind: 'counter',
    key: 'the UTC date only — no caller dimension at all',
    callerControls: 'nothing about the key; everything about how fast it is spent',
    protects: 'paid Google Places, ~the invoice ceiling (3000/UTC day)',
    denominator: 'paid calls',
    bound: 'reset on UTC date change or process restart',
    verdict: 'OPEN',
    why: 'A per-account ceiling is not available on a door with no account, so each of the three is limited by source address and by a daily sub-ceiling: public demo 20/IP/hr under 600/day, badge 120/IP/hr under 600/day, photo proxy 100/IP/hr under 451/day (from the yearly photo budget). That is 1,651 of the 3,000, and unauthDayCount below holds the share kept for signed-in people whatever the doors add up to. OPEN because the counter is in heap: it resets on every deploy and divides by the instance count, which makes it a brake and not a cap. Fix: move dayCount to Postgres (one row, INSERT ... ON CONFLICT DO UPDATE ... RETURNING) and keep the in-memory counter in front of it as a cheap first gate.',
  },
  {
    file: 'utils/placesBudget.js', name: 'unauthDayCount (global)', kind: 'counter',
    key: 'the UTC date only — no caller dimension, deliberately',
    callerControls: 'nothing about the key; everything about how fast it is spent, from any number of addresses',
    protects: 'the AUTHENTICATED slice of the paid Google Places day — GLOBAL_DAILY minus UNAUTH_DAILY = 1200 calls the signed-in product cannot be flooded out of',
    denominator: 'paid calls made through allowGlobalPlacesCall, which is the only entry point a caller with no account has',
    bound: 'UNAUTH_DAILY = 1800 of GLOBAL_DAILY = 3000; reset on UTC date change or process restart',
    verdict: 'OPEN',
    why: 'Per-door sub-ceilings bound each door but not their sum. Every door with no account charges this one, so the share kept for signed-in people holds however many doors there are and however many addresses they come from. 1800 is above every door\'s own ceiling, because a sub-ceiling that is not below the ceiling it sits under never binds. OPEN for the same reason as dayCount above. Fix: move it to Postgres in the same row (a units_unauth column on places_spend), charged in the same statement.',
  },
  {
    file: 'utils/visionBudget.js', name: 'dayCount (global)', kind: 'counter',
    key: 'the UTC date only',
    callerControls: 'nothing about the key',
    protects: 'paid Google Cloud Vision SafeSearch ($0.0015/image)',
    denominator: 'billed images (2000/UTC day = $3.00)',
    bound: 'reset on UTC date change',
    verdict: 'OPEN',
    why: 'Fails closed on purpose: about 34 cooperating accounts (2000/60) can turn off every image upload until 00:00 UTC for about three dollars, but failing open would let anybody buy their way past image moderation. There is no unauthenticated Vision door: allowVisionCall has one caller, utils/moderation.js moderateImage, and everything that calls it is signed in and under imageSpendLimiter (10/min, mounted once so switching doors cannot add up). A per-IP budget would refuse nobody the account budget does not. OPEN for want of an alarm. Fix: send a real alert (Sentry, or the moderation alert channel) when the global leg crosses 80%, not only the log line, so it is noticed the day it happens.',
  },
  {
    file: 'utils/visionBudget.js', name: 'userBudget', kind: 'counter',
    key: "createUserBudget name:'vision-safesearch' — authenticated user id (30/hr, 60/day)",
    callerControls: 'nothing; a supplied-but-malformed id is refused, not shared into one bucket',
    protects: 'paid Cloud Vision',
    denominator: 'billed images',
    bound: 'probeBudget: 20k, least-consumed-first',
    verdict: 'SAFE',
    why: 'Order is global-read, user-charge, global-increment, so a globally-refused call never eats a caller unit; VISION_USER_DAILY < VISION_GLOBAL_DAILY is pinned by a test.',
  },
  {
    file: 'utils/probeBudget.js', name: 'entries (factory-internal)', kind: 'counter',
    key: 'keyOf(userId) — positive integers only, per createUserBudget instance',
    callerControls: 'nothing',
    protects: 'whatever the instance is wired to',
    denominator: 'per-instance',
    bound: 'maxEntries 20k, evict to 90%, LEAST-CONSUMED-first',
    verdict: 'SAFE',
    why: 'The shared mechanism every budget above uses. Least-consumed eviction is the load-bearing choice: an attacker spends their allowance and only then floods, so an oldest-first policy would delete exactly the counter they wanted gone.',
  },

  // ── sockets/handlers.js ───────────────────────────────────────────────────
  {
    file: 'sockets/handlers.js', name: 'roomUsers', kind: 'cache',
    key: 'String(flockId) from asId(), inner key socket.id',
    callerControls: 'the flock id, but asId normalises it and a membership query gates the join',
    protects: 'presence memory + broadcast payload size + one membership SELECT per join',
    denominator: 'distinct (flock, socket) presence entries',
    bound: 'no global cap, but 8 sockets/user x 50 rooms/connection, and empty rooms are deleted',
    verdict: 'SAFE',
    why: 'Bounded by real membership and by three composing caps; repeated joins overwrite because the inner key is the socket id.',
  },
  {
    file: 'sockets/handlers.js', name: 'socketBuckets', kind: 'counter',
    key: 'socket.id + event name',
    callerControls: 'socket.id indirectly — a reconnect mints a fresh one, so this bucket IS resettable',
    protects: 'per-connection burst ceiling on every DB write, push and paid Vision call',
    denominator: 'events per socket per window',
    bound: 'deleted wholesale on disconnect',
    verdict: 'SAFE',
    why: 'Exploitable ALONE and correctly backstopped: allowEvent charges this AND userBuckets with an explicit note that && short-circuiting is forbidden, so a free socket id cannot mint a fresh allowance.',
  },
  {
    file: 'sockets/handlers.js', name: 'userBuckets', kind: 'counter',
    key: 'socket.user.id + event name',
    callerControls: 'nothing',
    protects: 'the same resources, across every connection and IP the account holds',
    denominator: 'events per account per window, at 2x the per-socket limit',
    bound: 'expire-only sweep above 5k; deliberately SURVIVES disconnect',
    verdict: 'SAFE',
    why: 'This is the real ceiling — IP rotation and socket churn both fail against it, and outliving the last connection is deliberate and commented.',
  },
  {
    file: 'sockets/handlers.js', name: 'userSockets', kind: 'cache',
    key: 'userId -> Set<socketId>',
    callerControls: 'nothing',
    protects: 'fan-out amplification, and how many rate buckets one account can hold',
    denominator: 'concurrent live sockets per account (8)',
    bound: 'hard cap, evict-oldest-and-disconnect, entry deleted when the set empties',
    verdict: 'SAFE',
    why: 'Hard-capped and self-cleaning; evicting rather than refusing is the right UX direction and does not weaken the cap.',
  },
  {
    file: 'sockets/handlers.js', name: 'relayedNotifications', kind: 'counter',
    key: '`${kind}|${from}|${to}`',
    callerControls: 'the `to` half — the attacker picks who to friend-request',
    protects: 'duplicate push/toast delivery, i.e. notification spam',
    denominator: 'distinct (kind, from, to) triples per 10 min',
    bound: '20k entries; expire, and if still full REFUSE rather than evict (fail-closed)',
    verdict: 'SAFE',
    why: 'The global cap fails globally, which would be a product-wide outage — but RELAY_NEW_KEYS_PER_USER (60/10min, charged only for keys about to be CREATED and riding on userBuckets so a reconnect cannot reset it) puts 20k slots ~334 cooperating accounts away.',
  },

  // ── server.js ─────────────────────────────────────────────────────────────
  {
    file: 'server.js', name: 'moneyWatchSaid', kind: 'counter',
    key: "'<leg>:<level>' — eight fixed strings, four legs x two levels, all literals in this file",
    callerControls: 'nothing. No request path writes to it; only the 15-minute watchdog timer does',
    protects: 'the reader. It is what stops a ceiling that stays exhausted for eight hours raising thirty-two identical alerts',
    denominator: 'one alert per leg per level per UTC day (per calendar month for the photo leg, whose ceiling is a month)',
    bound: 'eight entries, structurally — the key space is the cross product of two literal lists, so it cannot grow',
    verdict: 'SAFE',
    why: 'The only map in the repo whose key space is closed by construction rather than by an eviction policy, because nothing outside this file can produce a key. It holds day strings, not counts, so an entry going stale costs one repeated alert rather than a lost budget; and it is deliberately NOT reset on a deploy the way the counters it watches are — a fresh process starts with an empty map and a zeroed budget, which is the consistent pair.',
  },
  {
    file: 'server.js', name: 'moneyWatchPaged', kind: 'cache',
    key: 'the leg name of a watched ceiling that carries a page title, all literals in runMoneyWatch -> { the day a page about it reached somebody, the earliest time another attempt may run }',
    callerControls: 'nothing. No request path writes to it; only the 15-minute watchdog timer does',
    protects: 'a Postgres claim in ops_alert_ledger and an admin email and push. A miss costs one INSERT that the ledger then dedupes, never a second page the same day',
    denominator: 'not a counter. One entry per paged leg, holding a date string and a retry time',
    bound: 'one entry per titled checkMoneyLeg call in runMoneyWatch, which is a fixed list in this file',
    verdict: 'SAFE',
    why: 'Kept apart from moneyWatchSaid because the log and the page answer different questions: the log line is said once a day whatever happens next, while the page is done only once opsAlert reports that somebody was reached. opsAlert gives its ledger claim back when nobody was, and a day recorded before it answered would have blocked the retry that claim exists to allow.',
  },

  {
    file: 'server.js', name: 'socketConnections', kind: 'counter',
    key: 'socketClientIp(socket) — the LAST X-Forwarded-For hop',
    callerControls: 'nothing — prepended attacker hops are ignored',
    protects: 'WebSocket handshake flood: JWT verify + a token_version DB read',
    denominator: 'new connections per IP per 60s (10)',
    bound: 'expire-only sweep above 10k',
    verdict: 'SAFE',
    why: 'The last hop is what the platform appended, so a client-supplied prefix cannot move the key; rejections are counted before being recorded so a tripped client recovers within the minute.',
  },
  {
    file: 'routes/ai.js', name: 'birdieSearchCache', kind: 'cache',
    key: 'normalised query text + location rounded to 2 decimals (about 1 km)',
    callerControls: 'all of it: the model emits the query and the location from the user turn',
    protects: 'nothing on its own; it is an optimisation in front of the paid Text Search call. The control is allowPlacesSearch, which every MISS still passes through, and a HIT is free so it spends no allowance',
    denominator: 'n/a (not a counter)',
    bound: '500 keys, low-water 450, oldest-first, 5 min TTL',
    verdict: 'SAFE',
    why: 'The caller picks the whole key, so this is an optimisation and not a control. Varying the query or the coordinates only buys a miss, and every miss passes allowPlacesSearch, so the paid call is metered either way. A hit is served before that gate because it spends nothing. The entry is shared by everyone in the square, so a hit, the leader of a miss and a caller that joins its flight each get their own copy (copySearchResult): the tool loop writes a crowd reading onto the venues it collects, and on a shared object that reading would reach another account\'s card.',
  },
  {
    file: 'routes/ai.js', name: 'birdieSearchInflight', kind: 'cache',
    key: 'same key as birdieSearchCache',
    callerControls: 'all of it',
    protects: 'coalesces identical concurrent misses into one upstream call; entries live only for the duration of one fetch and are deleted in a finally',
    denominator: 'n/a (not a counter)',
    bound: 'one entry per in-flight distinct key; cleared on settle, so it cannot grow past concurrency',
    verdict: 'SAFE',
    why: 'An entry exists only while one upstream fetch for that key is in flight and is deleted in a finally on every exit path, so the map is bounded by concurrent distinct misses rather than by anything the caller can accumulate, and a rejected fetch cannot leave a poisoned promise behind for the next caller to join. A caller who joins an in-flight request gets the same answer the first caller gets, which is the answer Google gave for that exact key.',
  },
  {
    file: 'config/database.js', name: 'guardVerdicts', kind: 'cache',
    key: 'the full SQL text handed to pool.query',
    callerControls: 'which columns a partial update names: routes/venueProfile.js and the payment-handle route in routes/users.js build `UPDATE ... SET` from the fields a request carries, so a signed-in caller can mint a new text per combination of fields. Column names come from fixed lists and values travel as parameters, so no request text reaches the SQL itself',
    protects: 'CPU: the dangerous-statement guard scanned each statement a character at a time on every call (4% of the API under the chat history read)',
    denominator: 'n/a (not a counter)',
    bound: 'GUARD_CACHE_MAX_ENTRIES 1000 texts, and only texts up to GUARD_CACHE_MAX_TEXT 16384 characters; past either bound a text is checked every time',
    verdict: 'SAFE',
    why: 'The verdict is a pure function of the text, so remembering it cannot change an answer, and ALLOW_DROP_TABLES is still read before the cache on every call. The fixed statements in the code are a few hundred texts. The partial updates above add one per combination of fields, so a caller who varies the fields sent can fill the cache to its cap; past it new texts are checked every call. Filling it costs speed, never a wrong verdict.',
  },
];

// A second one, TRUE of all ten: express-rate-limit uses its MemoryStore, so
// every counter here lives in this process's heap. It resets on every deploy
// and divides by the instance count — the same caveat utils/placesBudget.js and
// utils/probeBudget.js carry, and the reason a second Railway
// instance needs `rate-limit-redis` before it needs anything else.


/** @type {Limiter[]} */
const LIMITERS = [
  {
    name: 'globalBackstopLimiter',
    windowMs: 15 * 60 * 1000,
    max: 10700,
    keyKind: 'account',
    key: 'billedImageKey — `user:<jwt.verify\'d id>` when a valid bearer token is present, `addr:<req.ip>` otherwise',
    message: 'Too many requests, please try again later',
    mounts: ['(app-wide, the FIRST middleware on the app: ahead of cors and ahead of the body parsers)'],
    protects: 'the process itself, and specifically the four surfaces that had NO ceiling of any kind',
    verdict: 'SAFE',
    why: 'The ceiling for what no other limiter covers: /api/revenuecat, /api/email-events, GET /api/health and every unmatched path. The number is derived: the sum of every other limiter\'s 15-minute allowance is 10,656, and 10700 is that rounded up to the next hundred, so it never refuses a caller the per-route limiters would allow (__tests__/rateLimiterInventory.test.js recomputes it). Windows start at each key\'s first hit and do not line up, so a caller bursting at every seam can fit about a third more than the sum; that takes thirteen requests a second across the whole app, and costs them a 429. Keyed on the account where there is one; callers without one land in addr:, where apiLimiter is far tighter. Mounted ahead of express.json, so a refusal stops the body being read, and ahead of cors(), because cors answers a preflight itself and turns an unknown Origin into an error that Sentry records. skip() exempts only a preflight from an allowed origin, which carries no Authorization header and is answered without reading a body.',
  },
  {
    name: 'apiLimiter',
    windowMs: 15 * 60 * 1000,
    max: 3000,
    keyKind: 'ip',
    key: 'req.ip (express-rate-limit default)',
    message: 'Too many requests, please try again later',
    mounts: [
      '/api/auth',
      '/api/flocks', '/api/guest', '/api/badge', '/api/sensors', '/api/checkin',
      '/api/waitlist', '/api/public', '/api/users', '/api', '/api/stories',
      '/api/friends', '/api/safety', '/api/crowd', '/api/feedback', '/api/weather',
      '/api/budget', '/api/billing', '/api/events', '/api/entitlements',
      '/api/notifications', '/api/admin', '/api/availability', '/api/calendar',
    ],
    protects: 'a flood valve on the whole authenticated product; not a spend control, every paid surface behind it carries its own in-route budget',
    verdict: 'SAFE',
    why: 'ONE instance mounted on every path above, so all of them share one 3000/15min bucket per address and not one each. 200 requests a minute is generous for a chat and feed client and is not the money ceiling: utils/placesBudget.js, utils/visionBudget.js and services/birdieUsage.js are. A school or a bar behind one address shares this bucket, which is why the signed-in meters key on the account.',
  },
  {
    name: 'authLimiter',
    windowMs: 60 * 1000,
    max: 10,
    keyKind: 'ip',
    key: 'req.ip (express-rate-limit default)',
    message: 'Too many login attempts, please try again later',
    mounts: ['/api/auth'],
    protects: 'the pure-JS bcrypt compare, which is denominated in milliseconds of the only thread, and the signup/login/reset doors generally',
    verdict: 'SAFE',
    why: 'The address is the only dimension available: nobody is signed in at a login, a signup or a password reset, and an account key would be one the caller mints for free. This is the only bound on the bcrypt compare. Ten sign-ins a minute for a whole school is tight, which is why routes/auth.js keeps per-address and per-canonical-email counters underneath. skip() exempts SIGNED_IN_ROUTES (GET /me, both sign-outs, the verification resend), which run behind authenticate, and SESSION_RENEWAL_ROUTES (POST /refresh, a 256-bit credential compared by hash, with no bcrypt behind it), because launches send those and ten cold starts behind one school address would empty the bucket. apiLimiter is mounted beside this one so they keep a ceiling (__tests__/authLimiterScope.test.js).',
  },
  {
    name: 'venueSearchLimiter',
    windowMs: 60 * 1000,
    max: 120,
    keyKind: 'ip',
    key: 'req.ip (express-rate-limit default)',
    message: 'Too many venue searches, please try again later',
    mounts: ['/api/venues'],
    protects: 'request volume in front of the unauthenticated photo proxy; NOT the money',
    verdict: 'SAFE',
    why: 'The money ceilings on this router are photoIpHits, the durable dollar budget in services/photoStore.js and the global Places leg — not this. Address-keyed because the photo proxy takes no auth, which is the one honest reason for an IP key on this router; the authenticated halves of it (text search, details) charge allowPlacesSearch on the account underneath.',
  },
  {
    name: 'imageSpendLimiter',
    windowMs: 60 * 1000,
    max: 10,
    keyKind: 'account',
    key: 'billedImageKey — a jwt.verify\'d user id, falling back to req.ip only for a request about to be 401\'d',
    message: 'Slow down a moment.',
    mounts: ['(app-wide, conditional on carriesBilledImage)'],
    protects: 'a PAID Google Cloud Vision SafeSearch call per image, plus the row and the fan-out',
    verdict: 'SAFE',
    why: 'Verified rather than decoded, so a forged token cannot mint a bucket, and mounted ONCE globally rather than per route so alternating between the four image doors cannot buy their sum. Same numbers as the socket\'s send_image bucket, pinned across both files by __tests__/imageSpendLimits.test.js. The message is one of the few in the app whose wording matches its window: a 60-second window really is a moment.',
  },
  {
    name: 'aiLimiter',
    windowMs: 60 * 1000,
    max: 30,
    keyKind: 'account',
    key: 'billedAccountKey (= billedImageKey)',
    message: 'Too many AI requests, please slow down',
    mounts: ['/api/ai'],
    protects: 'reaching the Birdie router at all; the invoice is bounded by the token ledger, not by this',
    verdict: 'SAFE',
    why: 'It bounds REQUESTS and Gemini is billed per TOKEN, so this is the cheap early brake and services/birdieUsage.js geminiUserSpend is the cap denominated in money. Neither replaces the other and the pair is the house pattern. Account-keyed for billedImageKey\'s reason.',
  },
  {
    name: 'proLimiter',
    windowMs: 60 * 1000,
    max: 30,
    keyKind: 'account',
    key: 'billedAccountKey (= billedImageKey)',
    message: 'Too many requests. Wait a minute and try again.',
    mounts: ['/api/pro', '/api/venue-billing'],
    protects: 'Stripe\'s account-wide request budget: a checkout makes two to four Stripe calls and creates a Checkout Session, a confirm retrieves one',
    verdict: 'SAFE',
    why: 'Sized for the one real burst, the return from checkout polling /status every two seconds for thirty seconds. Anything past thirty a minute from one account is a loop, and the budget it would spend is the one every other buyer\'s checkout needs.',
  },
  {
    name: 'advisorLimiter',
    windowMs: 60 * 1000,
    max: 20,
    keyKind: 'account',
    key: 'billedAccountKey (= billedImageKey)',
    message: 'Too many advisor requests, please slow down',
    mounts: ['/api/venue/advisor'],
    protects: 'Postgres and latency: one GET /cards walks seven days of ML event lookups and forecasts plus three aggregates',
    verdict: 'SAFE',
    why: 'Roost is more expensive per request than Birdie and sat on the general 3000/15min limiter until this was written, which allowed three thousand of those in a quarter of an hour from one account. The vendor meters and the token ledgers bound the money; nothing bounded the database, which is what this is for.',
  },
  {
    name: 'advisorQuestionLimiter',
    windowMs: 60 * 60 * 1000,
    max: 10,
    keyKind: 'account',
    key: 'billedAccountKey (= billedImageKey)',
    message: 'That is a lot of questions in one hour. Give it a little while and ask again.',
    mounts: ['(app-wide, conditional on the normalised path /api/venue/advisor/question)'],
    protects: 'at least two model calls per typed question, over a prompt carrying the owner\'s own words',
    verdict: 'SAFE',
    why: 'The one advisor path the caller shapes, so it gets an hour window: advisorLimiter\'s 20 a minute is 1,200 an hour. Mounted ahead of the advisor router and charged in addition to advisorLimiter, tighter one first. Matched on the path with runs of slashes collapsed (imageRoutePath), because /api/venue/advisor//question reaches the same handler. It sits under the per-venue daily cap in migration 039: this one is per process and a restart clears it, the Postgres one is not.',
  },
  {
    name: 'venueDashboardLimiter',
    windowMs: 60 * 1000,
    max: 120,
    keyKind: 'account',
    key: 'billedAccountKey (= billedImageKey)',
    message: 'Too many dashboard requests, please slow down',
    mounts: ['/api/venue-dashboard'],
    protects: 'four fourteen-day aggregate scans per /this-week, a DISTINCT ON plus a correlated NOT EXISTS per /busy-now, a per-call vote join per /incoming-flocks',
    verdict: 'SAFE',
    why: 'These landed on the general limiter, which is an ADDRESS meter sized for consumer chat and feed traffic, in front of routes that are analytics. Account-keyed because both routers are authenticated and an address meter on an authenticated route is a meter IP rotation defeats.',
  },
  {
    name: 'venueProfileLimiter',
    windowMs: 60 * 1000,
    max: 30,
    keyKind: 'account',
    key: 'billedAccountKey (= billedImageKey)',
    message: 'Too many profile requests, please slow down',
    mounts: ['/api/venue-profile'],
    protects: 'an EXISTS plus a COUNT(*) over ml_venue_baselines on every save',
    verdict: 'SAFE',
    why: 'Same reasoning as venueDashboardLimiter, sized for a profile saved by hand rather than a dashboard opening a dozen panels at once.',
  },
  {
    name: 'tablesPublicLimiter',
    windowMs: 60 * 1000,
    max: 120,
    keyKind: 'account',
    key: 'billedAccountKey (= billedImageKey)',
    message: 'Too many table lookups, please slow down',
    mounts: ['/api/sensors/tables/summaries', '/api/sensors/:placeId/tables/summary'],
    protects: 'Postgres: each public table summary is a scan of the venue\'s recent seatings (the turn medians) and 28 days of its readings (the busy hours), and the batch route does both across up to fifty venues in one request',
    verdict: 'SAFE',
    why: 'The two public table routes answer any signed-in user with counts and minutes about a venue\'s tables (routes/sensors.js, services/tableHistory.js), and the app reads them as a venue card opens and as a list scrolls. Each read aggregates a month of rows, so they have a meter of their own, sized like venueSearchLimiter. Keyed on the account, because changing address defeats an address meter on a signed-in route. Mounted ahead of the sensors router, so a request is charged here and then to apiLimiter, tighter one first.',
  },
  {
    name: 'digestOptOutLimiter',
    windowMs: 60 * 1000,
    max: 20,
    keyKind: 'ip',
    key: 'req.ip (express-rate-limit default)',
    message: 'Too many requests, please try again later',
    mounts: ['/api/venue-digest', '/api/unsubscribe', '/api/key-approval'],
    protects: 'an open unauthenticated endpoint being used as free load',
    verdict: 'SAFE',
    why: 'The two unsubscribe surfaces and the admin key approval link (routes/keyApproval.js) have no login, so the address is all there is to key on, and one instance covers all three. Each is authorised by something unguessable (an HMAC, or a one-use token of 32 random bytes), so this is not a brute-force gate. One-click unsubscribes (RFC 8058) arrive from Gmail\'s and Apple Mail\'s own addresses, so a very large send could put many of them in one bucket; at this list size it cannot.',
  },
  {
    name: 'clientCrashLimiter',
    windowMs: 60 * 60 * 1000,
    max: 10,
    keyKind: 'ip',
    key: 'req.ip (express-rate-limit default)',
    message: 'That is a lot of crash reports from here in one hour. Try again later.',
    mounts: ['/api/client-crash'],
    protects: 'a Postgres upsert per report, and at most one ops email per new crash shape per day',
    verdict: 'SAFE',
    why: 'The crash screen has no login by design (a crash can come before sign-in, and a report carries no account), so the address is the only key. It is a brake, not the cap: routes/clientCrash.js caps the table at 200 new crash shapes a day and the email at 10 shapes a day through ops_alert_ledger, so rotating addresses buys a script at most those two ceilings. A school behind one NAT shares ten reports an hour, which is more crashes than one room of people will press Send on.',
  },
];

// All four are now covered by globalBackstopLimiter, which is the whole reason it exists.
const UNLIMITED_MOUNTS = [
  {
    path: '/api/stripe-webhook',
    why: 'Stripe\'s webhook, authorised by a signature over the raw bytes. It is what hands a completed web checkout to RevenueCat when the buyer never comes back to the app, so refusing it can leave somebody who paid without Pro. Stripe retries on its own schedule; the body ceiling is the scoped raw-bytes parser, the identity check is the signature, and the backstop is the volume ceiling.',
  },
  {
    path: '/api/revenuecat',
    why: 'RevenueCat\'s subscription webhook, authorised by a shared secret. Refusing it loses a purchase or an expiry event and RevenueCat\'s retry schedule is its own, so a per-address ceiling here would trade a billing-state bug for a load saving we do not need. The body ceiling is the scoped webhookJsonParser and the identity check is the shared secret; the backstop is the volume ceiling.',
  },
  {
    path: '/api/email-events',
    why: 'Resend\'s delivery webhook, Svix-signed over the RAW bytes. Same reasoning as RevenueCat: a refused bounce notification is a suppression list that silently stops being true. emailWebhookParser gives it the raw body it needs.',
  },
  {
    path: '/api/health',
    why: 'GET only, and defended by shape rather than by a counter: the answer is cached for HEALTH_CACHE_MS and concurrent misses share one in-flight probe, so however hard it is polled the database sees at most one SELECT 1 per 5 seconds. Railway polls it, so a limiter here could take a healthy instance out of rotation.',
  },
  {
    path: '(unmatched paths -> the 404 handler)',
    why: 'Not a mount at all, which is exactly why it was missed: anything matching no router falls through to the 404 handler, and until globalBackstopLimiter existed that path had no ceiling of any kind. It is cheap per request, but "cheap and unbounded" is the shape of every load problem this file catalogues.',
  },
];

/** Directories the standing scanner sweeps. Adding one here is enough. */
const SWEPT = ['routes', 'services', 'utils', 'sockets', 'middleware', 'config'];
const SWEPT_FILES = ['server.js'];

module.exports = { INVENTORY, LIMITERS, UNLIMITED_MOUNTS, SWEPT, SWEPT_FILES };
