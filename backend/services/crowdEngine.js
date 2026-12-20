// The venue's own clock from its IANA zone, for venueLocalNow and the hours of
// generateHourlyForecast. Pure (Intl only).
const { validTimeZone, clockInZone, zoneHourSlots } = require('../utils/venueZone');


// The old cuts ran one notch hot: red fired at 61+, about 35% of open hours.
function getLabel(score) {
  if (score <= 20) return 'Quiet';
  if (score <= 39) return 'Not Busy';
  if (score <= 69) return 'Steady';
  if (score <= 84) return 'Busy';
  return 'Packed';
}

//   1. THE TRAINED MODEL RAN. services/mlPredictor.js published
//      metadata.training_metrics.within_15 as `confidence`, which is a figure
//      somebody actually measured on a holdout. That claim is earned.

// Deliberately the same literal the ladder starts from (calculateCrowdScore reads this
// constant), so the two cannot drift apart.
const TIME_ONLY_CONFIDENCE = 20;

// Bands are assertions; this turns one into a description of the typical case, which is
// what a category curve actually knows.
function hedgeLabel(label) {
  if (typeof label !== 'string' || !label) return label;
  return `Usually ${label.toLowerCase()}`;
}

// Layer 1, the collectors: both now write and declare hour_axis 'venue_local'.
//
//   3.0.0-starling replaced it (2026-11-28): 2.8.0's recipe trained on real
//     readings only, through 2026-09-28, with the objective reg:absoluteerror.
//
// TURN THIS BACK TO false if the served artifact is ever rolled back to a
// pre-2026-08-18 model, because then the weights are on the old axis again.
const ML_BASELINE_AXIS_VERIFIED = true;

// THE NO-CURVE FALLBACK'S METHOD. services/mlPredictor.js serves it, behind
// CROWD_NO_CURVE_FALLBACK, for a venue with no curve of its own: the shipped
// artifact's category_baselines value for the venue's category, weekday and
// hour. One name for it, defined here beside the rule that decides what it may
// claim, and read by the predictor that produces it.
const NO_CURVE_FALLBACK_METHOD = 'rule_engine_category_table';

function describePredictionSupport(predictionMethod, verifiedReports) {
  const reports = Number.isFinite(verifiedReports) ? verifiedReports : 0;
  if (reports >= MIN_CALIBRATION_REPORTERS) {
    return { basis: 'user_reports', supported: true, confidenceMeans: 'input_completeness' };
  }
  if (predictionMethod === 'ml' && ML_BASELINE_AXIS_VERIFIED) {
    return { basis: 'model_holdout', supported: true, confidenceMeans: 'measured_accuracy' };
  }
  if (predictionMethod === 'ml') {
    // Kept so that rollback degrades to honesty automatically.
    return { basis: 'model_unverified_axis', supported: false, confidenceMeans: 'input_completeness' };
  }
  // NO_CURVE_FALLBACK_METHOD lands here too: what is typical for the venue's
  // category at this hour, for a venue with no curve of its own. A category
  // prior like the rule engine's, so it is hedged the same way ("Usually
  // busy") and claims nothing about this building. Until 2026-11-27 the
  // integer beside it was the table's own within-15; 2.8.0-starling's table
  // was measured on readings the data provider generated from its own weekly
  // forecast, so mlPredictor publishes the input-completeness ladder for it,
  // and that is what it means. The table served since 3.0.0-starling was
  // measured on real readings (mlPredictor NO_CURVE_FALLBACK_MEASURED), and
  // the ladder is still what is published beside it.
  return { basis: 'category_pattern', supported: false, confidenceMeans: 'input_completeness' };
}

// Which arithmetic made a model-path number, for the words that attribute it.
function describeServedArithmetic(result) {
  if (!result) return null;
  if (result.predictionMethod === NO_CURVE_FALLBACK_METHOD) return 'category_typical';
  if (result.predictionMethod !== 'ml') return null;
  const nowcast = result.nowcast;
  if (nowcast && nowcast.weight >= 1 && Number.isInteger(nowcast.lagHours) && nowcast.lagHours >= 1) {
    return `live_reading_${nowcast.lagHours}h`;
  }
  if (result.serveMode === 'curve_offset') {
    const live = Array.isArray(result.dataSourcesUsed) && result.dataSourcesUsed.includes('recent_live_readings');
    return live ? 'venue_pattern_live' : 'venue_pattern';
  }
  if (nowcast) return 'model_live';
  if (result.offsetChangedBySwitch === true) return result.recentDeviation ? 'model_live' : 'model_alone';
  return null;
}

// What made the number a surface actually publishes, which is not always the number the
// predictor served.
function describePublishedArithmetic(result, { reportsBlended = false, ownerReading = false } = {}) {
  if (ownerReading) return null;
  const served = describeServedArithmetic(result);
  if (!served) return null;
  return reportsBlended ? `${served}_adjusted` : served;
}

// So `confidenceMeans` ships beside it and says which of the two it is.
//
// training_metrics_by_population.realtime_served.within_15 on v2.6.0-starling
// (33.3%), on 2.8.0-starling the 37.4% measured on real readings, not that
// artifact's served slice (92.6%, mostly readings the data provider generated
// from its own weekly forecast), and on 3.0.0-starling the 38.1% measured the
// same way, not its served slice (53.5%) or its blended figure (98.1%). The blended figure over all training rows
// (87.3%, then 96.8%) is still not this number and still must not become it:
// that population is mostly weekly rows whose label equals the baseline by
// construction, so its hit rate measures the corpus rather than the model.
function publishedConfidence(engineConfidence, _support, feedbackBoost = 0) {
  const raw = Number(engineConfidence);
  const base = Number.isFinite(raw) ? raw : 0;
  const boost = Number.isFinite(Number(feedbackBoost)) ? Number(feedbackBoost) : 0;
  return Math.max(0, Math.min(100, Math.round(base + boost)));
}

// The label a payload should print, given the support behind it.
function publishedLabel(score, support) {
  const label = getLabel(score);
  return support.supported ? label : hedgeLabel(label);
}

// A venue at 65 printed "Busy" in amber and one at 75 printed "Busy" in red: same word,
// two colours, from the same card component.
function getLevel(score) {
  // Derived from the label bands (re-cut 2026-08-28 with the ladder above):
  // calm = Quiet and Not Busy, moderate = Steady, busy = Busy and Packed.
  const s = Number.isFinite(score) ? score : 0;
  if (s <= 39) return 'calm';
  if (s <= 69) return 'moderate';
  return 'busy';
}

function isWeekend(day) {
  return day === 5 || day === 6; // Fri or Sat
}

// Both primitives tolerate a non-array `types`. Routes sanitize the shape
// (routes/crowd.js filters to string arrays), but this engine is also the
// cold-start fallback called with venue objects from several shapes, and a
// string or object here used to THROW from inside scoring (`types.some is not
// a function`) — a crashed prediction where the worst acceptable outcome is a
// less-informed one. Not an array = no type information, same as absent.
function isIndoor(types) {
  if (!Array.isArray(types) || !types.length) return true;
  return types.some(t => ['restaurant', 'bar', 'night_club', 'cafe', 'movie_theater', 'bowling_alley', 'shopping_mall', 'juice_shop', 'diner', 'american_restaurant', 'fast_food_restaurant', 'gym', 'fitness_center', 'library', 'museum', 'steak_house', 'seafood_restaurant', 'sushi_restaurant', 'italian_restaurant', 'mexican_restaurant', 'indian_restaurant', 'chinese_restaurant', 'japanese_restaurant', 'korean_restaurant', 'thai_restaurant', 'vietnamese_restaurant', 'french_restaurant', 'mediterranean_restaurant', 'pizza_restaurant', 'hamburger_restaurant', 'ice_cream_shop', 'bakery', 'dessert_shop', 'ramen_restaurant', 'barbecue_restaurant'].includes(t));
}

function hasType(types, ...targets) {
  if (!Array.isArray(types)) return false;
  return targets.some(t => types.includes(t));
}

// Google returns granular types — map them to behavioral categories
function isCafeLike(types) {
  return hasType(types, 'cafe', 'juice_shop', 'smoothie_shop', 'juice_bar', 'tea_house', 'coffee_shop');
}

function isDinerLike(types) {
  return hasType(types, 'diner', 'breakfast_restaurant', 'brunch_restaurant');
}

function isFastFoodLike(types) {
  return hasType(types, 'fast_food_restaurant', 'meal_takeaway', 'hamburger_restaurant');
}

function isSteakhouseLike(types) {
  return hasType(types, 'steak_house', 'barbecue_restaurant');
}

function isFineDining(types, priceLevel) {
  return (priceLevel >= 3 && hasType(types, 'restaurant', 'steak_house', 'seafood_restaurant', 'french_restaurant', 'italian_restaurant', 'japanese_restaurant', 'mediterranean_restaurant'));
}

function isBrunchSpot(types) {
  return hasType(types, 'brunch_restaurant', 'breakfast_restaurant') || isDinerLike(types);
}

function isSushiLike(types) {
  return hasType(types, 'sushi_restaurant', 'japanese_restaurant');
}

function isSeafoodLike(types) {
  return hasType(types, 'seafood_restaurant');
}

function isPizzaLike(types) {
  return hasType(types, 'pizza_restaurant');
}

function isMexicanLike(types) {
  return hasType(types, 'mexican_restaurant', 'taco_shop');
}

function isAsianLike(types) {
  return hasType(types, 'chinese_restaurant', 'korean_restaurant', 'thai_restaurant', 'vietnamese_restaurant', 'ramen_restaurant', 'indian_restaurant');
}

function isDessertLike(types) {
  return hasType(types, 'ice_cream_shop', 'bakery', 'dessert_shop', 'dessert_restaurant');
}

function isBarLike(types) {
  return hasType(types, 'bar', 'wine_bar', 'cocktail_bar', 'sports_bar', 'pub', 'brewery', 'beer_garden');
}

function isSportsBar(types) {
  return hasType(types, 'sports_bar');
}

function isBreweryLike(types) {
  return hasType(types, 'brewery', 'beer_garden');
}

function formatHour(h) {
  const hour24 = ((h % 24) + 24) % 24;
  if (hour24 === 0) return '12 AM';
  if (hour24 < 12) return `${hour24} AM`;
  if (hour24 === 12) return '12 PM';
  return `${hour24 - 12} PM`;
}


function getPopularityTier(reviewCount) {
  if (!reviewCount || reviewCount <= 0) return { tier: 'unknown', base: 0, multiplier: 1.0 };
  if (reviewCount >= 10000) return { tier: 'landmark', base: 22, multiplier: 1.45 };
  if (reviewCount >= 5000) return { tier: 'destination', base: 20, multiplier: 1.35 };
  if (reviewCount >= 2000) return { tier: 'very_popular', base: 17, multiplier: 1.25 };
  if (reviewCount >= 1000) return { tier: 'popular', base: 14, multiplier: 1.18 };
  if (reviewCount >= 500) return { tier: 'well_known', base: 11, multiplier: 1.12 };
  if (reviewCount >= 200) return { tier: 'established', base: 8, multiplier: 1.06 };
  if (reviewCount >= 100) return { tier: 'moderate', base: 5, multiplier: 1.0 };
  if (reviewCount >= 50) return { tier: 'small', base: 3, multiplier: 0.95 };
  return { tier: 'new', base: 1, multiplier: 0.9 };
}


function getTimeFactor(dayOfWeek, hour) {
  // Friday (5) or Saturday (6)
  if (dayOfWeek === 5 || dayOfWeek === 6) {
    if (hour >= 21 && hour <= 23) return 30;
    if (hour >= 18 && hour <= 20) return 28;
    if (hour >= 12 && hour <= 14) return 18;
    if (hour >= 9 && hour <= 11) return 8;
    if (hour >= 0 && hour <= 5) return 3;
    return 12;
  }

  // Thursday (4)
  if (dayOfWeek === 4) {
    if (hour >= 21 && hour <= 23) return 24;
    if (hour >= 18 && hour <= 20) return 22;
    return 10;
  }

  // Sunday (0)
  if (dayOfWeek === 0) {
    if (hour >= 10 && hour <= 13) return 20;
    if (hour >= 18 && hour <= 20) return 15;
    return 5;
  }

  // Mon-Wed (1-3)
  if (hour >= 11 && hour <= 13) return 15;
  if (hour >= 18 && hour <= 20) return 18;
  if (hour >= 21 && hour <= 23) return 10;
  if (hour >= 14 && hour <= 17) return 3;
  if (hour >= 6 && hour <= 10) return 5;
  return 2;
}

function getRatingFactor(rating) {
  // Coerce first, then gate on finiteness.
  const r = Number(rating);
  if (!r || !Number.isFinite(r)) return 0;
  // Continuous: 3.0 → 0, 4.0 → 6, 4.5 → 9, 5.0 → 12
  return Math.min(12, Math.max(0, Math.round((r - 3.0) * 6)));
}


function getVenueContextBonus(types, dayOfWeek, hour, priceLevel, reviews) {
  if (!types || !types.length) return 0;

  const weekend = isWeekend(dayOfWeek);
  const thursdayPlus = dayOfWeek >= 4 && dayOfWeek <= 6; // Thu-Sat
  const sunday = dayOfWeek === 0;
  let bonus = 0;

  // ─── STEAKHOUSES & BBQ ───
  // Popular steakhouses at 7-9 PM are almost always booked out
  if (isSteakhouseLike(types)) {
    if (hour >= 19 && hour <= 21 && weekend) bonus += 20;
    else if (hour >= 18 && hour <= 21 && thursdayPlus) bonus += 16;
    else if (hour >= 18 && hour <= 20) bonus += 12; // Even weekday dinners are solid
    else if (hour >= 12 && hour <= 13 && weekend) bonus += 8; // Weekend lunch
    else if (hour >= 12 && hour <= 13) bonus += 4; // Weekday lunch
    else if (hour >= 14 && hour <= 17) bonus += -10; // Dead afternoon
    else if (hour >= 22) bonus += -5; // Winding down
    else if (hour <= 11) bonus += -12; // Most aren't open

    // Expensive steakhouses are even more packed
    if (priceLevel >= 3 && hour >= 18 && hour <= 21) bonus += 8;
    return bonus;
  }

  // ─── FINE DINING (price 3-4, any cuisine) ───
  // These are reservation-heavy, packed at prime dinner, dead off-hours
  if (isFineDining(types, priceLevel)) {
    if (hour >= 19 && hour <= 21 && weekend) bonus += 22;
    else if (hour >= 18 && hour <= 21 && thursdayPlus) bonus += 18;
    else if (hour >= 18 && hour <= 20) bonus += 14; // Weekday dinner
    else if (hour >= 12 && hour <= 13) bonus += (weekend ? 6 : 8); // Weekday business lunch
    else if (hour >= 14 && hour <= 17) bonus += -12;
    else if (hour <= 11) bonus += -15;
    return bonus;
  }

  // ─── SUSHI RESTAURANTS ───
  // Prime dinner time 6:30-9, weekend is crazy for popular spots
  if (isSushiLike(types)) {
    if (hour >= 18 && hour <= 21 && weekend) bonus += 18;
    else if (hour >= 18 && hour <= 20 && thursdayPlus) bonus += 14;
    else if (hour >= 18 && hour <= 20) bonus += 10;
    else if (hour >= 12 && hour <= 13) bonus += 6; // Lunch specials
    else if (hour >= 14 && hour <= 17) bonus += -10;
    else if (hour <= 11) bonus += -12;
    // Expensive sushi = even busier at dinner
    if (priceLevel >= 3 && hour >= 18 && hour <= 21) bonus += 6;
    return bonus;
  }

  // ─── SEAFOOD ───
  // Weekend dinner is king, Friday especially
  if (isSeafoodLike(types)) {
    if (hour >= 18 && hour <= 21 && dayOfWeek === 5) bonus += 20; // Friday seafood
    else if (hour >= 18 && hour <= 21 && weekend) bonus += 18;
    else if (hour >= 18 && hour <= 20 && thursdayPlus) bonus += 14;
    else if (hour >= 18 && hour <= 20) bonus += 10;
    else if (hour >= 11 && hour <= 13 && sunday) bonus += 10; // Sunday brunch/lunch
    else if (hour >= 12 && hour <= 13) bonus += 5;
    else if (hour >= 14 && hour <= 17) bonus += -10;
    else if (hour <= 11) bonus += -12;
    return bonus;
  }

  // ─── MEXICAN / TACO ───
  // Happy hour 4-6 is a thing, dinner 7-9, late night on weekends
  if (isMexicanLike(types)) {
    if (hour >= 19 && hour <= 21 && weekend) bonus += 16;
    else if (hour >= 16 && hour <= 18 && thursdayPlus) bonus += 12; // Happy hour
    else if (hour >= 18 && hour <= 20) bonus += 10;
    // Weekday midnight is untouched and still takes the early-hours penalty.
    else if ((hour >= 22 || hour === 0) && weekend) bonus += 8;
    else if (hour >= 11 && hour <= 13) bonus += 6; // Lunch
    else if (hour >= 14 && hour <= 15) bonus += -8;
    else if (hour <= 10) bonus += -10;
    // Cheap Mexican = packed at lunch
    if (priceLevel <= 1 && hour >= 11 && hour <= 13) bonus += 6;
    return bonus;
  }

  // ─── PIZZA ───
  // Dinner peak, late night on weekends, family lunch on weekends
  if (isPizzaLike(types)) {
    if (hour >= 18 && hour <= 20 && weekend) bonus += 14;
    else if (hour >= 21 && hour <= 23 && weekend) bonus += 10; // Late night pizza
    else if (hour >= 18 && hour <= 20) bonus += 10;
    else if (hour >= 11 && hour <= 13 && weekend) bonus += 8; // Family lunch
    else if (hour >= 11 && hour <= 13) bonus += 6;
    else if (hour >= 14 && hour <= 17) bonus += -6;
    else if (hour <= 10) bonus += -10;
    // Cheap pizza = always busy
    if (priceLevel <= 1 && hour >= 11 && hour <= 21) bonus += 4;
    return bonus;
  }

  // ─── ASIAN (Chinese, Korean, Thai, Vietnamese, Ramen, Indian) ───
  // Dinner is king, lunch specials draw crowds
  if (isAsianLike(types)) {
    if (hour >= 18 && hour <= 20 && weekend) bonus += 16;
    else if (hour >= 18 && hour <= 20) bonus += 12;
    else if (hour >= 11 && hour <= 13) bonus += (priceLevel <= 1 ? 10 : 6); // Cheap lunch = packed
    else if (hour >= 21 && hour <= 22 && weekend) bonus += 6;
    else if (hour >= 14 && hour <= 17) bonus += -8;
    else if (hour <= 10) bonus += -10;
    // Korean BBQ, hot pot — weekend dinner is an EVENT
    if (hasType(types, 'korean_restaurant') && hour >= 18 && hour <= 21 && weekend) bonus += 6;
    return bonus;
  }

  // ─── DESSERT / ICE CREAM / BAKERY ───
  // Afternoon and evening, weekends especially, weather dependent
  if (isDessertLike(types)) {
    if (hour >= 14 && hour <= 17 && weekend) bonus += 14;
    else if (hour >= 19 && hour <= 21 && weekend) bonus += 12;
    else if (hour >= 14 && hour <= 17) bonus += 8;
    else if (hour >= 19 && hour <= 21) bonus += 6;
    else if (hour >= 7 && hour <= 9 && hasType(types, 'bakery')) bonus += 8; // Morning bakery
    else if (hour >= 10 && hour <= 13) bonus += 3;
    else if (hour >= 22 || hour <= 6) bonus += -12;
    return bonus;
  }

  // ─── BRUNCH SPOTS / BREAKFAST ───
  // Sunday brunch is INSANE for popular spots, Saturday too
  if (isBrunchSpot(types)) {
    if (hour >= 9 && hour <= 12 && sunday) bonus += 20;
    else if (hour >= 9 && hour <= 12 && dayOfWeek === 6) bonus += 18;
    else if (hour >= 7 && hour <= 9 && !weekend) bonus += 12; // Weekday breakfast rush
    else if (hour >= 10 && hour <= 13 && weekend) bonus += 16;
    else if (hour >= 10 && hour <= 13) bonus += 8;
    else if (hour >= 14 && hour <= 16) bonus += -8;
    else if (hour >= 17 && hour <= 20) bonus += -5;
    else if (hour >= 21 || hour <= 6) bonus += -15;
    return bonus;
  }

  // ─── SPORTS BARS ───
  // Game nights (especially weekends), Thursday night football
  if (isSportsBar(types)) {
    if (hour >= 18 && hour <= 23 && weekend) bonus += 18;
    else if (hour >= 18 && hour <= 22 && dayOfWeek === 4) bonus += 16; // Thursday night
    else if (hour >= 12 && hour <= 16 && sunday) bonus += 14; // Sunday football
    else if (hour >= 18 && hour <= 22) bonus += 8;
    else if (hour >= 11 && hour <= 13) bonus += 4; // Lunch
    else if (hour >= 6 && hour <= 10) bonus += -12;
    return bonus;
  }

  // ─── BREWERIES & BEER GARDENS ───
  // Thu-Sat evening is prime, weekend afternoons are popular
  if (isBreweryLike(types)) {
    if (hour >= 17 && hour <= 21 && weekend) bonus += 16;
    else if (hour >= 14 && hour <= 16 && weekend) bonus += 12; // Weekend afternoon hangs
    else if (hour >= 17 && hour <= 21 && thursdayPlus) bonus += 14;
    else if (hour >= 17 && hour <= 20) bonus += 6;
    else if (hour >= 12 && hour <= 14) bonus += 3;
    else if (hour >= 22) bonus += -5;
    else if (hour <= 11) bonus += -12;
    return bonus;
  }

  // ─── BARS / NIGHTLIFE (generic) ───
  if (isBarLike(types)) {
    if (weekend && hour >= 22) bonus += 18;
    else if (weekend && hour >= 21) bonus += 15;
    else if (weekend && hour >= 18 && hour <= 20) bonus += 10;
    else if (thursdayPlus && hour >= 21) bonus += 14;
    else if (hour >= 22) bonus += 12;
    else if (hour >= 21) bonus += 10;
    else if (hour >= 17 && hour <= 20) bonus += 5; // Happy hour
    else if (hour >= 6 && hour <= 16) bonus += -12;
    else if (hour >= 0 && hour <= 5) bonus += -5;
    return bonus;
  }

  // ─── NIGHTCLUBS ───
  if (hasType(types, 'night_club')) {
    if (weekend && hour >= 23) bonus += 22;
    else if (weekend && hour >= 22) bonus += 20;
    else if (weekend && hour >= 21) bonus += 14;
    else if (thursdayPlus && hour >= 22) bonus += 16;
    else if (hour >= 22) bonus += 12;
    else if (hour >= 0 && hour <= 2) bonus += (weekend ? 18 : 8);
    else if (hour >= 3 && hour <= 17) bonus += -15;
    return bonus;
  }

  // ─── FAST FOOD ───
  // Lunch rush is massive, especially cheap popular ones
  if (isFastFoodLike(types)) {
    if (hour >= 11 && hour <= 13 && !weekend) bonus += 14; // Weekday lunch rush
    else if (hour >= 11 && hour <= 13 && weekend) bonus += 10;
    else if (hour >= 18 && hour <= 20) bonus += 8;
    // Late night drive-thru, same dead comparison and the same fix as the
    // late-night branch in the bar scorer above. Weekday midnight is untouched.
    else if ((hour >= 22 || hour === 0) && weekend) bonus += 6;
    else if (hour >= 7 && hour <= 9) bonus += 4; // Breakfast
    else if (hour >= 14 && hour <= 17) bonus += -6;
    else if (hour >= 21 && !weekend) bonus += -8;
    // Cheap + popular fast food = ALWAYS a line at peak
    if (priceLevel <= 1 && reviews >= 500 && hour >= 11 && hour <= 13) bonus += 6;
    return bonus;
  }

  // ─── CAFES / COFFEE SHOPS ───
  if (isCafeLike(types)) {
    if (hour >= 7 && hour <= 9 && !weekend) bonus += 14; // Weekday morning rush
    else if (hour >= 8 && hour <= 10 && weekend) bonus += 10; // Chill weekend morning
    else if (hour >= 10 && hour <= 12) bonus += 5;
    else if (hour >= 13 && hour <= 15) bonus += 2; // Afternoon work crowd
    else if (hour >= 16 && hour <= 17) bonus += -6;
    else if (hour >= 20) bonus += -15;
    else if (hour <= 6) bonus += -15;
    return bonus;
  }

  // ─── GENERIC RESTAURANTS (catch-all) ───
  if (hasType(types, 'restaurant')) {
    if (hour >= 18 && hour <= 20 && weekend) bonus += 16;
    else if (hour >= 18 && hour <= 20) bonus += 12;
    else if (hour >= 21 && hour <= 22 && weekend) bonus += 8;
    else if (hour >= 11 && hour <= 13 && weekend) bonus += 6;
    else if (hour >= 11 && hour <= 13) bonus += 4;
    else if (hour >= 14 && hour <= 17) bonus += -10;
    else if (hour >= 0 && hour <= 10) bonus += -10;

    // Expensive restaurants on weekend nights = packed
    if (priceLevel >= 3 && hour >= 18 && hour <= 21 && weekend) bonus += 10;
    // Expensive weekday lunch = business crowd
    else if (priceLevel >= 3 && hour >= 11 && hour <= 13 && !weekend) bonus += 6;
    // Cheap restaurants = steady all day, packed at peaks
    if (priceLevel <= 1 && hour >= 11 && hour <= 20) bonus += 4;
    return bonus;
  }

  // ─── MOVIE THEATERS ───
  if (hasType(types, 'movie_theater')) {
    if (weekend && hour >= 18 && hour <= 22) bonus += 14;
    if (weekend && hour >= 13 && hour <= 17) bonus += 8;
    if (hour >= 18 && hour <= 21) bonus += 6;
    if (hour >= 6 && hour <= 11) bonus += -12;
    return bonus;
  }

  // ─── SHOPPING MALLS ───
  if (hasType(types, 'shopping_mall')) {
    if (weekend && hour >= 12 && hour <= 17) bonus += 16;
    if (weekend && hour >= 10 && hour <= 11) bonus += 10;
    if (weekend && hour >= 18 && hour <= 20) bonus += 8;
    if (hour >= 12 && hour <= 14) bonus += 8;
    if (hour >= 15 && hour <= 17) bonus += 5;
    if (hour >= 21 || hour <= 9) bonus += -12;
    return bonus;
  }

  // ─── GYMS ───
  if (hasType(types, 'gym', 'fitness_center')) {
    if (hour >= 6 && hour <= 8 && !weekend) bonus += 12;
    if (hour >= 17 && hour <= 19 && !weekend) bonus += 15;
    if (hour >= 9 && hour <= 11 && weekend) bonus += 10;
    if (hour >= 12 && hour <= 14) bonus += 3;
    if (hour >= 22 || hour <= 5) bonus += -15;
    return bonus;
  }

  // ─── LIBRARIES & MUSEUMS ───
  if (hasType(types, 'library', 'museum')) {
    if (weekend && hour >= 11 && hour <= 15) bonus += 10;
    if (hour >= 11 && hour <= 14) bonus += 6;
    if (hour >= 18 || hour <= 8) bonus += -12;
    return bonus;
  }

  // ─── PARKS ───
  if (hasType(types, 'park')) {
    if (weekend && hour >= 10 && hour <= 16) bonus += 12;
    if (hour >= 10 && hour <= 16) bonus += 5;
    if (hour >= 20 || hour <= 6) bonus += -10;
    return bonus;
  }

  return 0;
}


function getPricePopularityBonus(priceLevel, reviews, dayOfWeek, hour, types) {
  if (priceLevel == null || !reviews) return 0;

  const weekend = isWeekend(dayOfWeek);
  const dinnerTime = hour >= 18 && hour <= 21;
  const lunchTime = hour >= 11 && hour <= 13;
  let bonus = 0;

  // ─── HIGH-END (price 3-4) ───
  if (priceLevel >= 3) {
    if (reviews >= 2000 && dinnerTime && weekend) bonus += 12; // Destination + prime time
    else if (reviews >= 1000 && dinnerTime && weekend) bonus += 10;
    else if (reviews >= 500 && dinnerTime && weekend) bonus += 7;
    else if (reviews >= 2000 && dinnerTime) bonus += 8; // Weekday but popular
    else if (reviews >= 1000 && dinnerTime) bonus += 6;
    else if (reviews >= 500 && lunchTime && !weekend) bonus += 5; // Business lunch

    // Low reviews + expensive = exclusive, quieter
    if (reviews < 100 && dinnerTime) bonus += -5;
    if (reviews < 50) bonus += -8;
  }

  // ─── BUDGET (price 0-1) ───
  if (priceLevel <= 1) {
    // Cheap + very popular = always a line
    if (reviews >= 2000 && (dinnerTime || lunchTime)) bonus += 10;
    else if (reviews >= 1000 && (dinnerTime || lunchTime)) bonus += 8;
    else if (reviews >= 500 && lunchTime) bonus += 6; // Lunch rush at cheap spots
    else if (reviews >= 500 && dinnerTime) bonus += 5;

    // Cheap + late night + popular = college crowd
    if (reviews >= 500 && hour >= 22 && weekend) bonus += 6;
  }

  // ─── MID-RANGE (price 2) ───
  if (priceLevel === 2) {
    if (reviews >= 2000 && dinnerTime && weekend) bonus += 8;
    else if (reviews >= 1000 && dinnerTime) bonus += 5;
    else if (reviews >= 500 && lunchTime) bonus += 4;
  }

  return bonus;
}


function getWeatherFactor(weather, types) {
  if (!weather) return 0;

  let modifier = 0;
  const indoor = isIndoor(types);

  if (weather.isRaining) {
    if (hasType(types, 'park')) modifier += -15;
    else if (indoor) modifier += 5;
    else modifier += -5;
  }

  if (weather.temp > 95 || weather.temp < 20) {
    modifier += indoor ? 5 : -10;
  } else if (weather.temp >= 65 && weather.temp <= 80 && !weather.isRaining) {
    modifier += 5;
    // Perfect weather boosts outdoor venues
    if (hasType(types, 'park', 'beer_garden')) modifier += 5;
  }

  if (weather.windSpeed > 25) {
    if (!indoor) modifier += -8;
  }

  // Hot weather boosts ice cream / dessert
  if (weather.temp > 85 && isDessertLike(types)) modifier += 8;

  return Math.max(-15, Math.min(15, modifier));
}


function calculateCrowdScore(venue, weather, timestamp) {
  // Accept Date, ISO string, or nothing — callers pass all three.
  const ts = timestamp instanceof Date ? timestamp : (timestamp ? new Date(timestamp) : new Date());
  const dayOfWeek = ts.getDay();
  const hour = ts.getHours();

  const types = venue.types || [];
  const reviews = venue.user_ratings_total || 0;
  const priceLevel = venue.price_level;

  // Get popularity tier — this determines both the base and the multiplier
  const pop = getPopularityTier(reviews);

  // Individual factors
  const time = getTimeFactor(dayOfWeek, hour);
  const rating = getRatingFactor(venue.rating);
  const venueContext = getVenueContextBonus(types, dayOfWeek, hour, priceLevel, reviews);
  const pricePopBonus = getPricePopularityBonus(priceLevel, reviews, dayOfWeek, hour, types);
  const weatherMod = getWeatherFactor(weather, types);

  // Combine: base is lower, but factors are more differentiated
  // Popularity multiplier amplifies the time-sensitive factors for popular venues
  const timeSensitiveFactors = venueContext + pricePopBonus;
  const amplifiedFactors = Math.round(timeSensitiveFactors * pop.multiplier);

  // Differentiation comes from the real inputs (time, reviews/popularity, rating,
  // venue-type context, weather).
  const rawScore = 8 + time + pop.base + rating + amplifiedFactors + weatherMod;
  const score = Math.max(0, Math.min(100, Math.round(rawScore)));

  // Confidence based on data quality.
  let confidence = TIME_ONLY_CONFIDENCE; // time/day always available

  // Review count is the strongest confidence signal
  if (reviews >= 5000) confidence += 30;
  else if (reviews >= 2000) confidence += 25;
  else if (reviews >= 1000) confidence += 20;
  else if (reviews >= 500) confidence += 16;
  else if (reviews >= 200) confidence += 12;
  else if (reviews >= 100) confidence += 8;
  else if (reviews >= 50) confidence += 5;
  else if (reviews > 0) confidence += 2;

  // Rating precision (more reviews = more reliable rating)
  if (venue.rating != null) {
    if (reviews >= 500) confidence += 10;
    else if (reviews >= 100) confidence += 6;
    else confidence += 3;
  }

  // Venue type helps scoring accuracy
  if (types.length >= 3) confidence += 8;
  else if (types.length > 0) confidence += 4;

  // Price level is a useful signal
  if (priceLevel != null) confidence += 3;

  // Weather data adds real-time accuracy
  if (weather) confidence += 15;

  confidence = Math.min(95, confidence);

  const dataSourcesUsed = ['google_places', 'time_patterns'];
  if (weather) dataSourcesUsed.push('weather');

  return {
    score,
    label: getLabel(score),
    confidence,
    factors: { time, popularity: pop.base, rating, venueContext: amplifiedFactors, weather: weatherMod },
    dataSourcesUsed,
  };
}


function generateHourlyForecast(venue, weather, startHour, count, baseTimestamp) {
  const hours = count || 12;
  const start = startHour != null ? startHour : new Date().getHours();
  const forecast = [];

  // Use provided base timestamp (already timezone-adjusted) or create one
  const base = baseTimestamp ? new Date(baseTimestamp) : new Date();
  base.setHours(start, 0, 0, 0);

  // THE VENUE'S OWN HOURS WHEN IT HAS A ZONE (venue.timeZone, the same field
  // mlPredictor reads). `base + i hours` counts hours on a clock that never
  // changes, so on 2027-03-14 a strip from 1 AM EST drew 1, 2 and 3 AM and 2 AM
  // does not exist there: services/crowdAlerts.js takes its next three hours
  // from this strip, and its peak could name that 2 AM. With the zone the hours
  // are the ones the venue's clock shows (utils/venueZone.js zoneHourSlots, the
  // walk the model's strip makes): 1, 3 and 4 AM that night, and the repeated
  // 1 AM once in the autumn. The label is read off each scored timestamp. A
  // venue with no usable zone keeps the old walk exactly.
  const zone = validTimeZone(venue && venue.timeZone);
  const zoned = zone ? zoneHourSlots(base, hours, zone) : [];

  for (let i = 0; i < (zoned.length || hours); i++) {
    const ts = zoned.length ? zoned[i].ts : new Date(base.getTime() + i * 60 * 60 * 1000);

    const result = calculateCrowdScore(venue, weather, ts);
    forecast.push({
      hour: formatHour(zoned.length ? ts.getHours() : start + i),
      score: result.score,
      label: result.label,
      // Skew fix (c), 2026-08-19: every hourly entry names the engine that
      // scored it. This function IS the rule engine, so the tag is constant --
      // it exists so a strip mixing sources is visible in the payload, and so
      // direct callers (services/crowdAlerts.js) ship the same shape
      // mlPredictor.predictHourlyForecast does.
      predictionMethod: 'rule_engine',
      // The ordering axis, and always null here: this function is the category
      // prior, and a category prior has no popular-times curve behind it. The
      // field is present rather than absent so orderingAxis sees an explicit
      // "no baseline" and falls the whole candidate set back to model scores,
      // instead of a missing key that could read as an unset one.
      baselineScore: null,
      eventsObserved: false,
      eventsUnavailableReason: 'not_attempted',
    });
  }

  return forecast;
}


const OWNER_CAPACITY_MAX = 20000;
function ownerCapacityMax(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= OWNER_CAPACITY_MAX ? n : null;
}

// `ownerCapacity` (optional) is a verified owner's own figure
// (ownerReports.getOwnerCapacity).
function estimateCapacity(venue, score, ownerCapacity) {
  const owned = ownerCapacityMax(ownerCapacity);
  if (owned !== null) {
    const s = Math.max(0, Math.min(100, Number(score) || 0));
    return { current: Math.round(owned * s / 100), max: owned, source: 'owner' };
  }
  const types = venue.types || [];
  const reviews = venue.user_ratings_total || 0;
  let max;

  // This is DEFERRED.md section 3's third bullet, now closed. It is NOT
  // mlPredictor.guessCategory, which tests night_club first on purpose: that
  // one feeds the model a trained category and has to match how the corpus was
  // labelled (cf820a9). The model's label and the rule engine's room can
  // legitimately differ; the three numbers on one card cannot.
  if (isSportsBar(types)) {
    max = reviews >= 2000 ? 250 : reviews >= 1000 ? 180 : reviews >= 500 ? 120 : 60;
  } else if (isBreweryLike(types)) {
    max = reviews >= 2000 ? 200 : reviews >= 1000 ? 150 : reviews >= 500 ? 100 : 50;
  } else if (isBarLike(types)) {
    max = reviews >= 1000 ? 200 : reviews >= 500 ? 120 : 60;
  } else if (hasType(types, 'night_club')) {
    max = reviews >= 2000 ? 400 : reviews >= 1000 ? 300 : reviews >= 500 ? 200 : 100;
  } else if (isSteakhouseLike(types)) {
    max = reviews >= 2000 ? 180 : reviews >= 1000 ? 120 : reviews >= 500 ? 80 : 50;
  } else if (isDinerLike(types)) {
    max = reviews >= 1000 ? 120 : reviews >= 500 ? 80 : reviews >= 100 ? 50 : 30;
  } else if (isFastFoodLike(types)) {
    max = reviews >= 2000 ? 150 : reviews >= 500 ? 100 : reviews >= 100 ? 60 : 35;
  } else if (hasType(types, 'restaurant')) {
    max = reviews >= 5000 ? 250 : reviews >= 2000 ? 200 : reviews >= 500 ? 120 : reviews >= 100 ? 60 : 40;
  } else if (isCafeLike(types)) {
    max = reviews >= 500 ? 80 : reviews >= 100 ? 40 : 25;
  } else if (isDessertLike(types)) {
    max = reviews >= 1000 ? 60 : reviews >= 500 ? 40 : 20;
  } else if (hasType(types, 'shopping_mall')) {
    max = reviews >= 5000 ? 2000 : reviews >= 2000 ? 1000 : reviews >= 500 ? 500 : 200;
  } else if (hasType(types, 'gym', 'fitness_center')) {
    max = reviews >= 1000 ? 200 : reviews >= 500 ? 120 : reviews >= 100 ? 60 : 30;
  } else if (hasType(types, 'library', 'museum')) {
    max = reviews >= 2000 ? 300 : reviews >= 500 ? 150 : reviews >= 100 ? 80 : 40;
  } else if (hasType(types, 'movie_theater')) {
    max = reviews >= 2000 ? 400 : reviews >= 500 ? 200 : 100;
  } else {
    max = reviews >= 1000 ? 150 : reviews >= 200 ? 80 : 40;
  }

  return { current: Math.round(max * score / 100), max };
}


// heuristicFallback.test.js now sweeps every branch at every score, and scans this file's
// string literals.
function estimateWait(score, types, priceLevel) {
  // Steakhouses — reservation culture, long waits without one
  if (isSteakhouseLike(types)) {
    if (score < 40) return 'Walk-in OK';
    if (score <= 69) return '10-20 min';
    if (score <= 84) return '30-45 min';
    return '45+ min, reserve ahead';
  }

  // The priceLevel argument was accepted by this function but never forwarded,
  // so isFineDining saw undefined, `undefined >= 3` was false, and this branch
  // was unreachable: every fine-dining venue fell through to the generic
  // table-wait strings ("35+ min" instead of "Reservation needed"). Callers
  // (routes/crowd.js) have always passed venue.price_level here.
  if (isFineDining(types, priceLevel)) {
    if (score < 40) return 'Walk-in likely';
    if (score <= 69) return '15-25 min';
    if (score <= 84) return '30-60 min';
    return 'Reservation needed';
  }

  if (isBarLike(types)) {
    if (score < 50) return 'No wait';
    if (score <= 69) return '~5 min';
    if (score <= 84) return '5-10 min';
    return '10-15 min';
  }

  if (hasType(types, 'night_club')) {
    if (score < 40) return 'No wait';
    if (score <= 69) return '5-10 min';
    if (score <= 84) return '15-30 min';
    return '30-60 min';
  }

  // Cafes, juice shops, smoothie shops — quick service
  if (isCafeLike(types)) {
    if (score < 50) return 'No wait';
    if (score <= 69) return '~3 min';
    if (score <= 84) return '5-10 min';
    return '10-15 min';
  }

  // Fast food — quick turnover
  if (isFastFoodLike(types)) {
    if (score < 40) return 'No wait';
    if (score <= 69) return '~3 min';
    if (score <= 84) return '5-10 min';
    return '10-15 min';
  }

  // Diners — counter + table service, faster than fine dining
  if (isDinerLike(types)) {
    if (score < 40) return 'No wait';
    if (score <= 55) return '~5 min';
    if (score <= 69) return '5-15 min';
    if (score <= 84) return '15-25 min';
    return '25+ min';
  }

  // Dessert / ice cream — line based
  if (isDessertLike(types)) {
    if (score < 40) return 'No line';
    if (score <= 69) return '~3 min';
    if (score <= 84) return '5-10 min';
    return '10-20 min';
  }

  // Shopping malls — no real "wait", describe crowd level
  if (hasType(types, 'shopping_mall')) {
    if (score < 30) return 'Uncrowded';
    if (score <= 50) return 'Light crowds';
    if (score <= 69) return 'Moderate crowds';
    if (score <= 84) return 'Crowded';
    return 'Very crowded';
  }

  // Gyms — equipment wait
  if (hasType(types, 'gym', 'fitness_center')) {
    if (score < 40) return 'Equipment open';
    if (score <= 69) return 'Some equipment in use';
    if (score <= 84) return 'Most equipment busy';
    return 'Packed, expect waits';
  }

  // Libraries, museums — space availability
  if (hasType(types, 'library', 'museum')) {
    if (score < 40) return 'Plenty of space';
    if (score <= 69) return 'Some seats taken';
    if (score <= 84) return 'Getting full';
    return 'Very full';
  }

  // Movie theaters — ticket line
  if (hasType(types, 'movie_theater')) {
    if (score < 40) return 'No line';
    if (score <= 69) return 'Short line';
    if (score <= 84) return '10-15 min line';
    return '15-30 min line';
  }

  // Generic restaurants: table waits
  if (score < 40) return 'No wait';
  if (score <= 55) return '~5 min';
  if (score <= 69) return '10-20 min';
  if (score <= 84) return '20-35 min';
  return '35+ min';
}


// closeHour 24 is midnight (the callers already map close.hour 0 to 24), which keeps a 10
// AM - 12 AM day a normal, non-wrapping window.
function beforeClose(hour, close, closeMinute) {
  if (close == null) return true;
  if (hour < close) return true;
  return hour === close && (closeMinute || 0) > 0;
}

function hourInWindow(h, openHour, closeHour, closeMinute) {
  const hour = ((h % 24) + 24) % 24;
  const open = ((openHour % 24) + 24) % 24;
  const close = closeHour === 24 ? 24 : ((closeHour % 24) + 24) % 24;
  if (close > open) return hour >= open && beforeClose(hour, close, closeMinute); // same-day window
  if (close === open) return true;                          // treat as open round the clock
  return hour >= open || beforeClose(hour, close, closeMinute); // wraps past midnight
}

function windowsForDay(venue, day) {
  const map = venue && venue.hoursByDay;
  if (!map || day == null) return undefined;
  const key = ((Math.trunc(day) % 7) + 7) % 7;
  const list = map[key];
  return Array.isArray(list) ? list : undefined;
}

// Is this venue open at (day, hour) on its own wall clock?
function isOpenAt(venue, h, day) {
  const hour = ((Math.trunc(h) % 24) + 24) % 24;
  const today = windowsForDay(venue, day);
  if (today === undefined) {
    return isOpenHour(hour, venue?.types, venue?.openHour, venue?.closeHour, venue?.closeMinute);
  }
  for (const w of today) {
    const open = ((w.open % 24) + 24) % 24;
    const close = w.close === 24 ? 24 : ((w.close % 24) + 24) % 24;
    if (close === open) return true;                                  // round the clock
    if (close < open) { if (hour >= open) return true; continue; }     // pre-midnight half
    if (hour >= open && beforeClose(hour, close, w.closeMinute)) return true;
  }
  // Yesterday's overnight window spilling into this morning.
  const prev = windowsForDay(venue, (Math.trunc(day) - 1)) || [];
  for (const w of prev) {
    const open = ((w.open % 24) + 24) % 24;
    const close = w.close === 24 ? 24 : ((w.close % 24) + 24) % 24;
    if (close < open && beforeClose(hour, close, w.closeMinute)) return true;
  }
  return false;
}

// Google sends an always-open place as one period with no close, split service as two periods
// for a day, and a closed day as nothing. Every day gets an entry here; an empty one is closed.
function buildHoursByDay(periods) {
  if (!Array.isArray(periods) || !periods.length) return null;
  const byDay = { 0: [], 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] };
  let alwaysOpen = false;

  for (const pd of periods) {
    const day = pd?.open?.day;
    const open = pd?.open?.hour;
    if (!Number.isInteger(day) || day < 0 || day > 6) continue;
    if (!Number.isInteger(open)) continue;
    if (!pd.close) { alwaysOpen = true; continue; } // Google's "open 24 hours"
    let close = pd.close.hour;
    if (!Number.isInteger(close)) continue;
    const closeMinute = Number.isInteger(pd.close.minute) ? pd.close.minute : 0;
    // Midnight close is 24, not 0, so a 10 AM - 12 AM day stays a normal
    // window instead of looking like an overnight wrap.
    if (close === 0 && closeMinute === 0) close = 24;
    byDay[day].push({ open, close, closeMinute });
  }

  if (alwaysOpen) {
    for (let d = 0; d < 7; d++) byDay[d] = [{ open: 0, close: 24, closeMinute: 0 }];
  }
  return byDay;
}

// `day` is the venue's weekday; a caller without one gets the map and no today.
function venueHoursForDay(periods, day) {
  const hoursByDay = buildHoursByDay(periods);
  const key = (typeof day === 'number' && Number.isFinite(day)) ? ((Math.trunc(day) % 7) + 7) % 7 : null;
  const hoursToday = hoursByDay && key != null ? (hoursByDay[key] || []) : [];
  const first = hoursToday[0] || null;
  return {
    hoursByDay,
    hoursToday,
    openHour: first ? first.open : null,
    closeHour: first ? first.close : null,
    closeMinute: first ? first.closeMinute : 0,
  };
}

function isOpenHour(h, types, openHour, closeHour, closeMinute) {
  // Use real hours from Google if available
  if (openHour != null && closeHour != null) return hourInWindow(h, openHour, closeHour, closeMinute);
  if (hasType(types, 'bar', 'night_club') || isBarLike(types)) return (h >= 16 || h <= 2);
  if (isDinerLike(types)) return (h >= 6 && h <= 21);
  if (isFastFoodLike(types)) return (h >= 6 && h <= 23);
  if (hasType(types, 'restaurant') || isSteakhouseLike(types) || isSushiLike(types) || isSeafoodLike(types)) return (h >= 11 && h <= 22);
  if (isCafeLike(types)) return (h >= 6 && h <= 21);
  if (isDessertLike(types)) return (h >= 10 && h <= 22);
  if (hasType(types, 'shopping_mall')) return (h >= 10 && h <= 21);
  if (hasType(types, 'gym', 'fitness_center')) return (h >= 5 && h <= 23);
  if (hasType(types, 'library', 'museum')) return (h >= 9 && h <= 18);
  if (hasType(types, 'park')) return (h >= 6 && h <= 21);
  return (h >= 8 && h <= 23);
}

//   1. The recommendation could point BACKWARDS. Callers hand this function a
//      24-hour forecast that starts at 6 AM, and it scanned all 24 entries with
//      no idea what time it was, so at 8:49 PM the quietest hour of the whole
//      day (4 PM) won. Telling someone to go five hours ago is worse than
//      saying nothing. Every candidate now has to sit AFTER the venue's current
//      hour.

// This is the smallest difference in a PUBLISHED score this file treats as a real
// difference rather than model noise.
const TIE_MARGIN = 5;

// Measured, not argued: scripts/ml/HOUR-RANKING-EVAL.md, 35,052 hour pairs
// inside a venue-night on the v2.6.0-STARLING holdout gate slice. Ordering two
// hours whose TRUE separation is under 10 points is 53.2% right for the model
// and 53.8% for the popular-times baseline. That is a coin flip, and 21% of
// all pairs sit there. Above 20 points both predictors reach ~67%.
const HOUR_ORDERING_MIN_GAP = 10;

const NO_WINDOW_LEFT = 'No good window left today';
// Said when there ARE open hours ahead but nothing separates them by more than
// HOUR_ORDERING_MIN_GAP. Naming one of them would be naming noise.
const NO_QUIET_HOUR = 'No quiet hour stands out';

// The SHAPE is a different question with a different answer. On within-night
// hour pairs the trained delta layer orders hours 62.7% right and the baseline
// curve alone orders the same pairs 63.1% right; a venue-block bootstrap of
// model minus baseline is -0.49pp, CI95 [-0.88, -0.12], negative in every gap
// bucket (HOUR-RANKING-EVAL.md sections 2 and 4). The delta layer is not
// merely useless for ordering hours, it is significantly slightly negative. So
// every "which hour is better" decision in this file ranks on the baseline
// curve, and the model keeps the number on the dial.
//
// Entries carry `baselineScore` when mlPredictor produced them (the SMOOTHED
// anchor the delta is added to — services/mlPredictor.js getBaseline, the same
// quantity the evaluation's baseline arm used, not the raw popular_times cell).
// The axis is chosen for the WHOLE candidate set at once and never mixed: half
// a ranking on one number and half on another is a third predictor nobody
// measured. Rule-engine hours have no baseline, so a set containing one falls
// back to model scores entirely, which is the old behaviour and is still what
// the hedge above protects.
//
// Production serves an hour with no fresh reading as round(curve + 0.85 x the
// venue's trailing offset): one shift for every hour of the strip, so ranking
// later hours on that number orders them exactly as the curve does (on the
// month of live readings, 2026-09-09..10-08, 67.83% against 67.86% of
// within-night pairs; the difference is the clamp at 0 and 100). Where the
// two differ is "go later instead of now": the card's number for now is the
// venue's reading an hour old when there is one, and that is a far better
// account of now than the curve's point. Comparing it with later hours on the
// same scale (their curve plus the shift) put the named hour really quieter
// 75.4% of the time against 69.5% for curve against curve, +5.9 points
// (venue-block CI95 [5.5, 6.3]), speaking about as often (41.2% of decisions
// against 41.6%) and naming an hour 18.5 points quieter instead of 12.8
// (scripts/ml/HOUR-RANKING-EVAL.md section 10). `servedShift` is that shift,
// read off any hour the curve + offset arithmetic made (numberSource
// venue_pattern or venue_pattern_live) and clear of the clamp, or null when
// no hour was made that way (the model serving, a rule-engine strip, a strip
// with every switch off), and then "now" is the curve's point as before.
const CURVE_OFFSET_SOURCES = new Set(['venue_pattern', 'venue_pattern_live']);
function servedCurveShift(entries) {
  if (!Array.isArray(entries)) return null;
  for (const e of entries) {
    if (!e || !CURVE_OFFSET_SOURCES.has(e.numberSource)) continue;
    const score = Number(e.score);
    const base = Number(e.baselineScore);
    if (!Number.isFinite(score) || !Number.isFinite(base) || !(base > 0)) continue;
    if (score <= 0 || score >= 100) continue;
    return score - Math.max(0, Math.min(100, Math.round(base)));
  }
  return null;
}

function orderingAxis(entries) {
  const usable = Array.isArray(entries) && entries.length
    && entries.every(e => Number.isFinite(Number(e && e.baselineScore))
                          && Number(e.baselineScore) > 0);
  return {
    basis: usable ? 'baseline' : 'model',
    valueOf: usable
      ? (e) => Number(e.baselineScore)
      : (e) => Number(e && e.score),
    servedShift: usable ? servedCurveShift(entries) : null,
  };
}

function dayOffsetForIndex(startHour, i) {
  return Math.floor((startHour + i) / 24);
}

// "7 PM" -> 19, and null for anything that is not an hour label. The strict
// twin of parseHourLabel below, which answers 12 for a label it cannot read.
function strictHourLabel(label) {
  if (typeof label !== 'string') return null;
  const m = label.match(/^(\d{1,2})\s*(AM|PM)$/i);
  if (!m) return null;
  const h = parseInt(m[1], 10);
  if (h < 1 || h > 12) return null;
  const pm = m[2].toUpperCase() === 'PM';
  if (h === 12) return pm ? 12 : 0;
  return pm ? h + 12 : h;
}

// Which hour, and which day, each strip entry is, read off the entries' own labels.
function stripClock(hourlyForecast, fallbackStartHour) {
  const list = Array.isArray(hourlyForecast) ? hourlyForecast : [];
  const hours = list.map((e) => strictHourLabel(e && e.hour));
  if (list.length && hours.every((h) => h != null)) {
    let day = 0;
    return hours.map((hour, i) => {
      if (i > 0 && hour < hours[i - 1]) day += 1;
      return { hour, dayOffset: day };
    });
  }
  const start = Number.isInteger(fallbackStartHour)
    ? (((fallbackStartHour % 24) + 24) % 24)
    : parseHourLabel(list[0] && list[0].hour);
  return list.map((_, i) => ({ hour: (start + i) % 24, dayOffset: dayOffsetForIndex(start, i) }));
}

// Bars and clubs are the core case here, and calling their quiet stretch "Tomorrow 2 AM"
// reads as a different evening.
function sameNightOffset(nowHour, hour, calendarOffset) {
  const evening = (((nowHour % 24) + 24) % 24) >= 18;
  const small = (((hour % 24) + 24) % 24) <= 5;
  return (calendarOffset === 1 && evening && small) ? 0 : calendarOffset;
}

function withDayPrefix(label, dayOffset) {
  if (dayOffset === 1) return `Tomorrow ${label}`;
  if (dayOffset > 1) return `In ${dayOffset} days, ${label}`;
  return label;
}

// The single place "go now" becomes words.
function nowCopy(currentScore, rushAhead, restLevels = []) {
  // A Steady 65 is a normal evening and may honestly be called good.
  if (currentScore > 84) {
    const rest = restLevels.filter((n) => Number.isFinite(n));
    if (rest.length && rest.every((n) => n > 84)) return 'Packed now, and it stays that way';
    if (rest.length && rest.every((n) => n > 69)) return 'Packed now, and busy the rest of the day';
    return 'Packed now';
  }
  if (currentScore > 69) return "Now, but it's busy";
  if (rushAhead) return 'Now, before the rush';
  return 'Now is good';
}

// The small hours before 6 count as late, not early: 1 AM is the end of a night out,
// never the start of a day.
const EARLIEST_SUGGESTED_HOUR = 6;
function suggestableHour(hour, latestHour) {
  if (latestHour == null) return true;
  const h = ((Math.trunc(hour) % 24) + 24) % 24;
  return h >= EARLIEST_SUGGESTED_HOUR && h <= latestHour;
}

// Structured answer: the copy plus which forecast entry it points at, so a chart can
// highlight the same hour the sentence names.
function recommendBestTime(hourlyForecast, venue, peakStartIdx, peakEndIdx, isOpen, options = {}) {
  const nothing = {
    text: NO_WINDOW_LEFT, hourLabel: null, index: -1, dayOffset: 0,
    orderingBasis: null, orderingMinGap: HOUR_ORDERING_MIN_GAP,
  };
  if (!hourlyForecast || !hourlyForecast.length) return nothing;

  const startHour = parseHourLabel(hourlyForecast[0].hour);
  const clock = stripClock(hourlyForecast);
  // The venue's weekday, when the caller knows it.
  const currentDay = options.currentDay != null
    ? ((Math.trunc(options.currentDay) % 7) + 7) % 7
    : null;
  const openAt = (h, calendarOffset) =>
    isOpenAt(venue, h, currentDay != null ? currentDay + calendarOffset : null);

  // Where the venue's current hour sits in this forecast.
  let nowIdx = 0;
  let nowHour = startHour;
  if (options.currentHour != null) {
    nowHour = ((Math.trunc(options.currentHour) % 24) + 24) % 24;
    nowIdx = -1;
    for (let i = 0; i < hourlyForecast.length; i++) {
      if (clock[i].hour === nowHour) { nowIdx = i; break; }
    }
  }

  // The score the card is showing. Falling back to the forecast entry keeps
  // older callers working, but it is the caller's job to keep these equal.
  const currentScore = options.currentScore != null
    ? options.currentScore
    : hourlyForecast[Math.max(0, nowIdx)].score;

  const nowDay = clock[Math.max(0, nowIdx)].dayOffset;
  const openNow = isOpen != null ? isOpen : openAt(nowHour, 0);

  const nowEntry = hourlyForecast[Math.max(0, nowIdx)];

  // The quietest hour of a bowling night is often midnight or 1 AM, and Birdie relayed it
  // to a 16-year-old as the time to go.
  const latestHour = Number.isInteger(options.latestHour) ? options.latestHour : null;
  const nowSuggestable = suggestableHour(nowHour, latestHour) && (latestHour == null || nowHour < latestHour);

  const ahead = [];
  for (let i = nowIdx + 1; i < hourlyForecast.length; i++) {
    const h = parseHourLabel(hourlyForecast[i].hour);
    const calendarOffset = clock[i].dayOffset - nowDay;
    if (!openAt(h, calendarOffset)) continue;
    ahead.push({
      index: i,
      hour: h,
      score: hourlyForecast[i].score,
      baselineScore: hourlyForecast[i].baselineScore,
      // Which arithmetic made the hour, so orderingAxis can read the shift.
      numberSource: hourlyForecast[i].numberSource,
      label: hourlyForecast[i].hour,
      dayOffset: sameNightOffset(nowHour, h, calendarOffset),
      inPeak: peakStartIdx != null && i >= peakStartIdx && i <= peakEndIdx,
    });
  }
  // The hours a time may be suggested at: every open hour ahead, unless a
  // latest hour is set.
  const candidates = ahead.filter((e) => suggestableHour(e.hour, latestHour));

  // One axis for the whole decision, chosen over the hours it will actually compare.
  const axis = orderingAxis(openNow === false || !nowSuggestable ? candidates : [nowEntry, ...candidates]);
  const rank = axis.valueOf;
  // What "now" is worth on the ordering axis.
  const nowRank = axis.basis !== 'baseline' ? currentScore
    : (axis.servedShift !== null && Number.isFinite(Number(currentScore))
      ? Number(currentScore) - axis.servedShift
      : rank(nowEntry));

  const quietest = (list) => list.reduce((a, b) => (rank(b) < rank(a) ? b : a), list[0]);
  // Every open hour left today, for what "the rest of the day" claims, and
  // the ones a time may be suggested at, for the decision.
  const restOfToday = ahead.filter(e => e.dayOffset === 0);
  const openToday = candidates.filter(e => e.dayOffset === 0);
  const todayPicks = openToday.filter(e => !e.inPeak);
  const laterPicks = candidates.filter(e => e.dayOffset > 0 && !e.inPeak);
  const pick = (e) => ({
    text: withDayPrefix(e.label, e.dayOffset),
    hourLabel: e.label,
    index: e.index,
    dayOffset: e.dayOffset,
    orderingBasis: axis.basis,
    orderingMinGap: HOUR_ORDERING_MIN_GAP,
  });
  const stayPut = (rushAhead) => ({
    text: nowCopy(currentScore, rushAhead, restOfToday.map((e) => e.score)),
    hourLabel: null,
    index: Math.max(0, nowIdx),
    dayOffset: 0,
    orderingBasis: axis.basis,
    orderingMinGap: HOUR_ORDERING_MIN_GAP,
  });
  // Open hours exist but nothing separates them by more than the measured coin-flip
  // floor.
  const noStandout = () => ({
    text: NO_QUIET_HOUR,
    hourLabel: null,
    index: Math.max(0, nowIdx),
    dayOffset: 0,
    orderingBasis: axis.basis,
    orderingMinGap: HOUR_ORDERING_MIN_GAP,
  });

  // Naming the quietest of a shortlist when there is no "now" to measure against.
  const nameQuietest = (pool) => {
    if (!pool.length) return nothing;
    const best = quietest(pool);
    if (pool.length === 1) return pick(best);
    const worst = pool.reduce((a, b) => (rank(b) > rank(a) ? b : a), pool[0]);
    if (rank(worst) - rank(best) < HOUR_ORDERING_MIN_GAP) return noStandout();
    return pick(best);
  };

  // Shut right now, or past the latest hour a time may be named at: "now" can
  // never be the answer.
  if (openNow === false || !nowSuggestable) {
    return nameQuietest(todayPicks.length ? todayPicks : laterPicks);
  }

  if (todayPicks.length) {
    const best = quietest(todayPicks);
    // The whole "go at 9 instead of now" claim, and the only place it is made.
    if (rank(best) < nowRank - HOUR_ORDERING_MIN_GAP) return pick(best);
    return stayPut(false);
  }

  // Open hours are left today, but all of them are the peak. Going now beats
  // waiting for the rush, and the copy says which it is.
  if (openToday.length) return stayPut(true);

  // Open now and nothing open after this hour: it is this hour or another day.
  if (currentScore <= 69) {
    return {
      text: 'Now, they close soon', hourLabel: null, index: Math.max(0, nowIdx), dayOffset: 0,
      orderingBasis: axis.basis, orderingMinGap: HOUR_ORDERING_MIN_GAP,
    };
  }
  return nameQuietest(laterPicks);
}

function findBestTime(hourlyForecast, venue, peakStartIdx, peakEndIdx, isOpen, options) {
  return recommendBestTime(hourlyForecast, venue, peakStartIdx, peakEndIdx, isOpen, options).text;
}

// THE ZONE, WHEN THE VENUE HAS ONE (2026-09-25). `timeZone` is Google's IANA
// name for the venue (utils/venueZone.js). The offset is a snapshot from when
// the payload was fetched, and payloads are cached: a Place Details entry for
// ten minutes, a public demo card for twenty, a search result on a phone for as
// long as the list stays open. Read across the venue's own clock change, the
// snapshot is an hour wrong for as long as that copy lives. The zone is right
// at any instant, so it wins when it is usable, and the offset stays the
// fallback for a venue with none. The result also says which offset was in
// force, so a payload publishing the clock can publish the offset that made it.
const MIN_UTC_OFFSET_MINUTES = -720;  // UTC-12:00
const MAX_UTC_OFFSET_MINUTES = 840;   // UTC+14:00

function venueLocalNow(utcOffsetMinutes, now, timeZone) {
  const zone = timeZone != null ? validTimeZone(timeZone) : null;
  if (zone) {
    const at = now ? new Date(now) : new Date();
    const clock = Number.isNaN(at.getTime()) ? null : clockInZone(at.getTime(), zone);
    if (clock) return clock;
  }
  if (utcOffsetMinutes == null) return null;
  const offset = Number(utcOffsetMinutes);
  if (!Number.isFinite(offset)) return null;
  if (offset < MIN_UTC_OFFSET_MINUTES || offset > MAX_UTC_OFFSET_MINUTES) return null;
  const base = now ? new Date(now) : new Date();
  if (Number.isNaN(base.getTime())) return null;
  const shifted = new Date(base.getTime() + offset * 60000);
  if (Number.isNaN(shifted.getTime())) return null;
  return { hour: shifted.getUTCHours(), day: shifted.getUTCDay(), utcOffsetMinutes: offset };
}

// Days to add to a date on weekday `fromDay` to reach the NEAREST date whose weekday is
// `toDay`.
function weekdayOffset(fromDay, toDay) {
  const from = ((Math.trunc(fromDay) % 7) + 7) % 7;
  const to = ((Math.trunc(toDay) % 7) + 7) % 7;
  const diff = (to - from + 7) % 7;
  return diff > 3 ? diff - 7 : diff;
}

function parseHourLabel(label) {
  if (!label) return 12;
  const parts = label.match(/^(\d+)\s*(AM|PM)$/i);
  if (!parts) return 12;
  let h = parseInt(parts[1], 10);
  const ampm = parts[2].toUpperCase();
  if (ampm === 'AM' && h === 12) h = 0;
  else if (ampm === 'PM' && h !== 12) h += 12;
  return h;
}

// No minimum-gap hedge here, deliberately.

function findPeakTime(hourlyForecast, venue, options = {}) {
  if (!hourlyForecast || !hourlyForecast.length) return { text: '', startIdx: 0, endIdx: 0 };

  const types = venue?.types || [];
  const startHour = parseHourLabel(hourlyForecast[0].hour);
  // Each entry's day off its label, as in recommendBestTime (stripClock).
  const clock = stripClock(hourlyForecast);
  const startDay = options.startDay != null
    ? ((Math.trunc(options.startDay) % 7) + 7) % 7
    : null;
  const openAt = (h, i) => isOpenAt(
    venue,
    h,
    startDay != null ? startDay + clock[i].dayOffset : null
  );

  // The candidate set first, THEN the axis over it.
  const considered = [];
  for (let i = 0; i < hourlyForecast.length; i++) {
    const h = parseHourLabel(hourlyForecast[i].hour);
    if (types.length && !openAt(h, i)) continue;
    considered.push(hourlyForecast[i]);
  }
  const rank = orderingAxis(considered.length ? considered : hourlyForecast).valueOf;

  let maxScore = -1;
  let maxIndex = 0;

  for (let i = 0; i < hourlyForecast.length; i++) {
    const h = parseHourLabel(hourlyForecast[i].hour);
    if (types.length && !openAt(h, i)) continue;

    if (rank(hourlyForecast[i]) > maxScore) {
      maxScore = rank(hourlyForecast[i]);
      maxIndex = i;
    }
  }

  let endIndex = maxIndex;
  for (let i = maxIndex + 1; i < hourlyForecast.length; i++) {
    const h = parseHourLabel(hourlyForecast[i].hour);
    if (types.length && !openAt(h, i)) break;
    if (Math.abs(rank(hourlyForecast[i]) - maxScore) <= 3) {
      endIndex = i;
    } else {
      break;
    }
  }

  // Say which day rather than printing a bare "1 PM" that reads as one that already
  // passed.
  const startLabel = withDayPrefix(
    hourlyForecast[maxIndex].hour,
    sameNightOffset(startHour, parseHourLabel(hourlyForecast[maxIndex].hour), clock[maxIndex].dayOffset)
  );
  let text;
  if (endIndex > maxIndex) {
    const endLabel = hourlyForecast[endIndex].hour;
    text = `${startLabel} - ${endLabel}`;
  } else {
    text = startLabel;
  }

  return { text, startIdx: maxIndex, endIdx: endIndex };
}


const CROWD_LEVEL_TO_SCORE = { 1: 20, 2: 50, 3: 80 };

// The widest two reports can disagree: level 1 (20) against level 3 (80).
const FEEDBACK_SCORE_SPAN = 80 - 20;

//     Be precise about what `verified` buys, because it is not uniform (see
//     VERIFIED_PRESENCE_SQL in routes/feedback.js). One of its two branches is
//     an HMAC-signed NFC tap at the venue inside three hours, which really is
//     physical presence. The other is accepted membership in a non-cancelled
//     flock that met at that venue within twelve hours and has at least two
//     accepted members (or, for a plan locked in by an hour after it began,
//     from its start until noon the next day at the venue, for a reporter who
//     had accepted by then beside at least one other member: the plan window
//     of 2026-11-06, the same two-account evidence over a longer morning) — good
//     evidence about real users, but self-assertable
//     by two cooperating accounts, since a flock's venue_id is client-supplied.
const MIN_CALIBRATION_REPORTERS = 3;

// The most any ONE report may move the published score, in points, ONCE calibration is
// live for that venue and hour.
const MAX_SINGLE_REPORT_LEVERAGE = 5;

// A report is evidence about how busy a place is, and that evidence goes stale.
const CALIBRATION_MAX_AGE_MS = 28 * 24 * 60 * 60 * 1000;

function calibrationRowTime(row) {
  const t = row.created_at;
  if (t == null) return null;
  const ms = t instanceof Date ? t.getTime() : Date.parse(t);
  return Number.isFinite(ms) ? ms : null;
}

// THE ROW CARRIES user_id AND created_at. It did not always: routes/crowd.js
// selected `crowd_level, predicted_score` and nothing else, so both protections
// here degraded to "keep every row" in production while looking enforced in
// this file. All three calibration SELECTs now project `user_id, created_at`
// and bound the age in SQL with `created_at > NOW() - INTERVAL '28 days'`, and
// the single-venue read additionally collapses to `DISTINCT ON (user_id)
// ... ORDER BY user_id, created_at DESC` so its LIMIT 50 means fifty reporters
// rather than fifty rows one account can own.
function usableCalibrationReports(feedbackRows, nowMs) {
  const cutoff = nowMs - CALIBRATION_MAX_AGE_MS;
  const byReporter = new Map();
  const unattributed = [];

  for (const row of feedbackRows) {
    if (!row || typeof row !== 'object') continue;
    // A row we cannot read is not evidence.
    const score = CROWD_LEVEL_TO_SCORE[row.crowd_level];
    if (score === undefined) continue;

    const at = calibrationRowTime(row);
    if (at != null && at < cutoff) continue;

    if (row.user_id == null) {
      unattributed.push({ score, at });
      continue;
    }
    const key = String(row.user_id);
    const prev = byReporter.get(key);
    // Newest wins. With no timestamps to compare, first seen wins, which is
    // the newest row on the single-venue path (ORDER BY created_at DESC).
    if (!prev || (at != null && (prev.at == null || at > prev.at))) {
      byReporter.set(key, { score, at });
    }
  }

  return [...byReporter.values(), ...unattributed];
}

function buildCalibrationAdjustment(feedbackRows, engineScore, options = {}) {
  const unchanged = (reportCount) => ({
    adjustedScore: engineScore,
    feedbackUsed: false,
    reportCount,
    minReports: MIN_CALIBRATION_REPORTERS,
  });

  if (!Array.isArray(feedbackRows) || feedbackRows.length === 0) return unchanged(0);
  const engine = (typeof engineScore === 'number'
    || (typeof engineScore === 'string' && engineScore.trim() !== ''))
    ? Number(engineScore)
    : NaN;
  if (!Number.isFinite(engine)) return unchanged(0);

  const reports = usableCalibrationReports(
    feedbackRows,
    Number.isFinite(options.now) ? options.now : Date.now()
  );
  const n = reports.length;
  if (n < MIN_CALIBRATION_REPORTERS) return unchanged(n);

  let sum = 0;
  for (const r of reports) sum += r.score;
  const feedbackScore = sum / n;

  // Weight feedback more as reports accumulate...
  let ladderWeight;
  if (n <= 5) ladderWeight = 0.30;
  else if (n <= 10) ladderWeight = 0.50;
  else if (n <= 20) ladderWeight = 0.65;
  else ladderWeight = 0.75;

  // ...but never so much that one of those reporters is worth more than
  // MAX_SINGLE_REPORT_LEVERAGE points on their own.
  const weight = Math.min(ladderWeight, (MAX_SINGLE_REPORT_LEVERAGE * n) / FEEDBACK_SCORE_SPAN);

  const adjustedScore = Math.max(0, Math.min(100, Math.round(
    engine * (1 - weight) + feedbackScore * weight
  )));

  return {
    adjustedScore,
    feedbackUsed: true,
    reportCount: n,
    minReports: MIN_CALIBRATION_REPORTERS,
    feedbackWeight: weight,
    avgFeedbackScore: Math.round(feedbackScore),
    predictionDrift: Math.round(feedbackScore - engine),
  };
}


function findQuieterAlternatives(venues, currentScore, weather, timestamp, limit) {
  const max = limit || 2;
  const scored = venues.map(v => {
    const result = calculateCrowdScore(v, weather, timestamp);
    return {
      placeId: v.place_id,
      name: v.name,
      score: result.score,
      label: result.label,
    };
  });

  return scored
    .filter(v => v.score < currentScore)
    .sort((a, b) => a.score - b.score)
    .slice(0, max);
}

module.exports = {
  calculateCrowdScore,
  generateHourlyForecast,
  estimateCapacity,
  ownerCapacityMax,
  estimateWait,
  findBestTime,
  // same decision as findBestTime, but it also hands back WHICH
  // forecast entry it named so a chart can highlight that exact bar.
  recommendBestTime,
  // Which hours a time may be suggested at under recommendBestTime's
  // `latestHour`, so a caller that trims a forecast to them uses the same rule.
  suggestableHour,
  EARLIEST_SUGGESTED_HOUR,
  findPeakTime,
  // routes/crowd.js now scores every alternative through
  // mlPredictor.predictBusyness, the same predictor and the same calibration as
  // GET /api/crowd/:placeId, and its comment records that.
  findQuieterAlternatives,
  buildCalibrationAdjustment,
  TIE_MARGIN,
  HOUR_ORDERING_MIN_GAP,
  // Exported so anything that has to rank hours OUTSIDE this file uses the same
  // all-or-nothing axis choice instead of a second copy of the rule that could
  // drift from it. One such caller is still outstanding: the owner dashboard's
  // weekly evening peak (routes/venueDashboard.js, the `evening.reduce` in
  // GET /intelligence) still picks its peak hour off model scores. See section
  // 9.6 of scripts/ml/HOUR-RANKING-EVAL.md.
  orderingAxis,
  servedCurveShift,
  // The two sentences the best-time line prints when it refuses to name an
  // hour, exported so a test pins the strings this file actually ships.
  NO_WINDOW_LEFT,
  NO_QUIET_HOUR,
  // The calibration guard rails, exported so a route, a client string or a test
  // states the same numbers this file enforces instead of a second copy of them.
  MIN_CALIBRATION_REPORTERS,
  MAX_SINGLE_REPORT_LEVERAGE,
  CALIBRATION_MAX_AGE_MS,
  CROWD_LEVEL_TO_SCORE,
  getLabel,
  // colour bands derived from the label bands, so "Busy" is never
  // amber on one card and red on the next.
  getLevel,
  describePredictionSupport,
  describeServedArithmetic,
  describePublishedArithmetic,
  // The no-curve fallback's predictionMethod, so the predictor that serves it
  // and every surface that branches on it read one spelling.
  NO_CURVE_FALLBACK_METHOD,
  publishedConfidence,
  publishedLabel,
  hedgeLabel,
  TIME_ONLY_CONFIDENCE,
  // Exported so the retrain that fixes the corpus can flip one flag and see
  // every test that depends on it move together.
  ML_BASELINE_AXIS_VERIFIED,
  // The server runs UTC and the visitor may be three time zones from the venue; neither
  // clock is the one the doors run on.
  venueLocalNow,
  // Each strip entry's hour and day off its own label, for any caller that
  // walks a strip bar by bar (the per-bar open flags in routes/crowd.js and
  // routes/publicCrowd.js). A spring-forward strip has no 2 AM entry, so
  // "start hour plus index" is an hour off for every entry after it.
  stripClock,
  // the range that makes an offset an offset, exported so
  // routes/crowd.js bounds the body field against ONE definition rather than a
  // second copy of the same two numbers.
  MIN_UTC_OFFSET_MINUTES,
  MAX_UTC_OFFSET_MINUTES,
  // exported so anything else that needs an open/closed check uses
  // the wrap-aware helper instead of re-deriving `h >= open && h <= close`.
  hourInWindow,
  isOpenHour,
  // day-aware openness. hoursByDay knows Mondays are dark and that
  // 11 AM - 2 PM plus 5 - 10 PM is two windows, not one 11 AM - 2 PM day.
  isOpenAt,
  buildHoursByDay,
  venueHoursForDay,
  weekdayOffset,
};
