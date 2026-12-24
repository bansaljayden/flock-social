const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const BACKEND = path.join(__dirname, '..');

// Every module-scope Map in the API, and what stops it growing without limit.
// "drained" means an entry is deleted when the request or job it stands for settles.
const CACHES = {
  'config/database.js guardVerdicts': '1000 texts of at most 16384 characters, then no more are remembered',
  'routes/ai.js birdieSearchCache': '500, oldest first, 5 min',
  'routes/ai.js birdieSearchInflight': 'drained',
  'routes/auth.js loginFailures': '20k, least consumed first',
  'routes/auth.js oauthNonces': '20k, soonest to expire first, 10 min',
  'routes/auth.js oauthTokensUsed': '20k, soonest to expire first, at most 70 min',
  'routes/auth.js underageAttempts': 'email 18k and ip 2k, each class evicting only its own',
  'routes/auth.js warnedEvictions': '20k, soonest to expire first, 10 min',
  'routes/availability.js lastPulsePushByRecipient': '20k, oldest first',
  'routes/availability.js lastPulsePushBySender': '20k, oldest first',
  'routes/badge.js badgeIpHits': '5k, least consumed first',
  'routes/badge.js cache': '500, oldest first, 15 min',
  'routes/budget.js reminderCooldowns': '10k, oldest first',
  'routes/checkin.js anonTapBudget': '5k, least consumed first',
  'routes/checkin.js tapCache': '10k, oldest first',
  'routes/crowd.js crowdCache': '200, oldest first, 10 min',
  'routes/events.js eventCache': '100, oldest first',
  'routes/events.js inflight': 'drained',
  'routes/flocks.js lastInvitePush': '20k, oldest first',
  'routes/flocks.js rsvpWindows': '5000, oldest closed first',
  'routes/friends.js previewPasses': '20k, oldest written first',
  'routes/moderation.js reportHourly': 'signed-in ids only; expired entries swept above 5k',
  'routes/ogCard.js drawnCards': '64, oldest first',
  'routes/ogCard.js familyRanges': 'one per family in FALLBACK_FAMILIES',
  'routes/ogCard.js rendering': 'drained, at most 18',
  'routes/pro.js syncQueues': 'drained',
  'routes/publicCrowd.js cache': '500, soonest to expire first',
  'routes/publicCrowd.js demoReveals': '5k of at most 3 ids, yesterday first, then least consumed',
  'routes/publicCrowd.js ipHits': '5k, least consumed first',
  'routes/revenuecat.js PREMIUM_BY_EVENT': 'fixed table',
  'routes/revenuecat.js syncQueues': 'drained',
  'routes/safety.js cancelWrites': '5k, oldest first',
  'routes/safety.js contactWrites': '5k, oldest first',
  'routes/safety.js shareCooldowns': '5k, oldest first',
  'routes/safety.js testEmailLog': 'signed-in ids only; expired entries swept above 5k',
  'routes/venueDashboard.js intelCache': '500, oldest first',
  'routes/venueDashboard.js recentPromotionViews': '20k, oldest first',
  'routes/venueSearch.js deadPhotoRefs': '5000, oldest first',
  'routes/venueSearch.js healedPlaces': '5000, oldest first',
  'routes/venueSearch.js inflight': 'drained',
  'routes/venueSearch.js photoCache': '32 MB, 2 MB an entry, least recently used first',
  'routes/venueSearch.js photoInflight': 'drained',
  'routes/venueSearch.js photoIpHits': '5k, least consumed first',
  'routes/venueSearch.js venueCache': '750, oldest first',
  'routes/waitlist.js ipHourly': 'addresses; expired entries swept above 5k',
  'server.js moneyWatchPaged': 'one per checkMoneyLeg call in the source',
  'server.js moneyWatchSaid': 'eight literal keys',
  'server.js socketConnections': 'addresses; expired entries swept above 10k',
  'services/advisorFacts.js ZONE_FORMATTERS': '64, oldest first',
  'services/birdieUsage.js geminiUserSpend': '20k, least consumed first',
  'services/birdieUsage.js userRateLimits': '20k, least consumed first',
  'services/emailService.js alarmPaged': 'one per alarm class in the source',
  'services/emailService.js alarmSaid': '2k, other days first',
  'services/emailService.js recipientCounts': '5k, expired first',
  'services/emailSuppression.js cache': '5k, expired first, then cleared',
  'services/forecastUsage.js usage': 'one per caller this month; an hourly sweep drops the last month',
  'services/mlPredictor.js baselineCache': '2000, oldest first, 24 h',
  'services/mlPredictor.js baselineMissCache': '2000, oldest first, 24 h',
  'services/mlPredictor.js curveCache': '50, oldest first, 10 min',
  'services/mlPredictor.js curveInflight': 'drained',
  'services/mlPredictor.js curveInflightState': 'drained',
  'services/mlPredictor.js curvePresenceCache': '2000, oldest first, 24 h',
  'services/mlPredictor.js deviationCache': '2000, oldest first, 5 min',
  'services/mlPredictor.js eventCache': '500, oldest first',
  'services/mlPredictor.js eventInflight': 'drained',
  'services/mlPredictor.js eventRangeInflight': 'drained',
  'services/mlPredictor.js feedbackCache': '2000, oldest first, 1 h',
  'services/mlPredictor.js neighborCache': '2000, oldest first, 24 h',
  'services/mlPredictor.js neighborInflight': 'drained',
  'services/mlPredictor.js selfBaselineCache': '2000, oldest first, 24 h',
  'services/mlPredictor.js slowNoted': 'three literal keys',
  'services/moneyHub.js externalCache': 'one settled answer per source',
  'services/photoStore.js lastLoggedAt': 'three literal keys',
  'services/placeDetailsCache.js detailsCache': '500, oldest first',
  'services/placeDetailsCache.js detailsInflight': 'drained',
  'services/placeDetailsCache.js gonePlaceIds': '2000, oldest first',
  'services/placeDetailsCache.js photosInflight': 'drained',
  'services/poiPlaceResolver.js inflight': 'drained',
  'services/poiPlaceResolver.js poiCache': '5000, oldest first',
  'services/proBilling.js checkoutQueues': 'drained',
  'services/proBilling.js priceCache': 'one per configured plan, 10 min',
  'services/pushHelper.js lastPushSent': 'swept every 5 min',
  'services/pushHelper.js sosAlarmCopies': '1000, oldest first, 30 min',
  'services/pushHelper.js sosCorrections': '5000, least recently corrected first',
  'services/pushHelper.js sosSlots': 'drained, at most 5000; past that a push goes out unregistered',
  'services/roostDayReader.js READINGS': '32, oldest first',
  'services/sensorCameraLooks.js notedAt': '1000, oldest first',
  'services/sensorTables.js clashNotedAt': '1000, oldest first',
  'services/sensorTables.js ignoredNotedAt': '1000, oldest first',
  'services/usageStore.js pending': 'drained by every flush',
  'services/weatherService.js inFlight': 'drained',
  'services/weatherService.js weatherCache': '1000, oldest first, 30 min',
  'services/weatherService.js wxUserHits': '20k, least consumed first',
  'sockets/handlers.js dmShareCounts': 'drained when the last share or socket ends',
  'sockets/handlers.js flockPinHolders': 'drained when the last share or socket ends',
  'sockets/handlers.js relayedNotifications': '20k, then new ones are refused',
  'sockets/handlers.js roomUsers': '8 sockets a user, 50 rooms a socket; empty rooms are deleted',
  'sockets/handlers.js shareEndMarks': 'marks older than 10 min swept above 5k',
  'sockets/handlers.js socketBuckets': 'drained on disconnect',
  'sockets/handlers.js userBuckets': 'signed-in ids only; expired entries swept above 5k',
  'sockets/handlers.js userSockets': 'capped per user; drained on disconnect',
  'utils/blocks.js blockCache': '5000, oldest first',
  'utils/places.js knownVenueCache': '5000, unknown venues first',
  'utils/placesBudget.js userHits': '20k, least consumed first',
  'utils/relationships.js relationshipCache': '5000, oldest first',
  'utils/sanitize.js RAW_TEXT_END': 'fixed table',
  'utils/serverFault.js faults': '500 routes of at most 1000 timestamps, oldest first',
  'utils/serverFault.js jobs': 'one per call site in the source',
};

// Every createUserBudget, by its `name`. probeBudget.js bounds each at 20k accounts.
const BUDGETS = [
  'routes/checkin.js venue-checkin',
  'routes/events.js ticketmaster',
  'routes/flocks.js flock-invite',
  'routes/friends.js contact-sync',
  'routes/friends.js friend-probe',
  'routes/friends.js phone-lookup',
  'routes/moderation.js block-probe',
  'routes/users.js card-probe',
  'routes/users.js search-probe',
  'services/mlPredictor.js crowd-events',
  'services/mlPredictor.js crowd-neighbors',
  'services/mlPredictor.js crowd-venue-lookup',
  'services/noDeviceEmail.js no-device-email-sender',
  'utils/visionBudget.js vision-safesearch',
];

function scan(declaration) {
  const files = ['routes', 'services', 'utils', 'sockets', 'middleware', 'config']
    .flatMap((dir) => fs.readdirSync(path.join(BACKEND, dir)).filter((f) => f.endsWith('.js')).map((f) => `${dir}/${f}`))
    .concat('server.js');
  return files.flatMap((file) =>
    [...fs.readFileSync(path.join(BACKEND, file), 'utf8').matchAll(declaration)].map((m) => `${file} ${m[1]}`));
}

test('every module-scope Map is listed with what bounds it', () => {
  assert.deepStrictEqual(scan(/^const ([A-Za-z_$][\w$]*) = new Map\(/gm).sort(), Object.keys(CACHES).sort(),
    'A new Map needs a row in CACHES above. If a request can choose its keys, give it a maximum size and an '
    + 'eviction order first (least consumed first when it holds a count, never clear()), and put a budget on '
    + 'whatever a miss costs: a cache never bounds a key space the caller controls.');
});

test('every per-account budget is listed', () => {
  assert.deepStrictEqual(scan(/createUserBudget\(\{[\s\S]{0,200}?name: '([^']+)'/g).sort(), BUDGETS.slice().sort());
});
