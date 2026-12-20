// Until now one surface showed them, the venue page (GET
// /api/venue-dashboard/public-promotions/:placeId), and its rules lived inside that
// route.
const pool = require('../config/database');
const { isPlaceIdShaped } = require('./places');
const { promotionIsOver21, viewerKnownOver21, viewersKnownOver21 } = require('./over21');

const DEALS_PER_VENUE = 100;
// The most places one batch reads. A vote has a handful of options and a
// Birdie search returns eight; this only bounds a caller that passes more.
const MAX_BATCH_PLACES = 50;

// The columns a deal is served with, which are the columns the venue page has always
// answered with.
const DEAL_COLUMNS = 'p.id, p.title, p.description, p.time_slot, p.days';
const SERVED_DEAL_JOINS = `FROM venue_promotions p
       JOIN venue_profiles vp ON vp.user_id = p.venue_user_id
         AND vp.google_place_id = p.google_place_id
         AND vp.verified = true
       JOIN users ou ON ou.id = vp.user_id AND ou.is_banned IS NOT TRUE`;
const SERVED_DEAL_FILTER = 'p.active = true AND COALESCE(p.is_hidden, false) = false';
// Newest first. The id breaks a tie: two deals written in one transaction share
// a created_at, and without it the two statements could list them differently.
const DEAL_ORDER = 'p.created_at DESC, p.id DESC';

const ONE_VENUE_DEALS_SQL = `SELECT ${DEAL_COLUMNS} ${SERVED_DEAL_JOINS}
       WHERE p.google_place_id = $1 AND ${SERVED_DEAL_FILTER}
       ORDER BY ${DEAL_ORDER}
       LIMIT ${DEALS_PER_VENUE}`;

const MANY_VENUE_DEALS_SQL = `SELECT d.id, d.title, d.description, d.time_slot, d.days, d.google_place_id FROM (
         SELECT ${DEAL_COLUMNS}, p.google_place_id,
                ROW_NUMBER() OVER (PARTITION BY p.google_place_id ORDER BY ${DEAL_ORDER}) AS deal_rank
         ${SERVED_DEAL_JOINS}
         WHERE p.google_place_id = ANY($1::text[]) AND ${SERVED_DEAL_FILTER}
       ) d
       WHERE d.deal_rank <= ${DEALS_PER_VENUE}
       ORDER BY d.google_place_id, d.deal_rank`;

// The place ids worth asking about: real place ids (the venue page refuses any
// other with a 400, so no other can have a page), each once, in the order given.
function askablePlaceIds(placeIds) {
  const out = [];
  for (const id of Array.isArray(placeIds) ? placeIds : []) {
    if (isPlaceIdShaped(id) && !out.includes(id)) out.push(id);
    if (out.length === MAX_BATCH_PLACES) break;
  }
  return out;
}

// Every deal each place serves to anyone, before the 21 rule, as a Map from place id to
// its deals in the venue page's order.
async function servableDeals(placeIds, db = pool) {
  const ids = askablePlaceIds(placeIds);
  const byPlace = new Map();
  if (ids.length === 0) return byPlace;
  if (ids.length === 1) {
    const { rows } = await db.query(ONE_VENUE_DEALS_SQL, [ids[0]]);
    if (rows.length) byPlace.set(ids[0], rows);
    return byPlace;
  }
  const { rows } = await db.query(MANY_VENUE_DEALS_SQL, [ids]);
  for (const { google_place_id: placeId, ...deal } of rows) {
    if (!byPlace.has(placeId)) byPlace.set(placeId, []);
    byPlace.get(placeId).push(deal);
  }
  return byPlace;
}

const hasDrinkDeal = (byPlace) => [...byPlace.values()].some((deals) => deals.some(promotionIsOver21));

// What a viewer sees of `byPlace`: all of it when we know they are 21, otherwise every
// deal but the drink deals.
function dealsSeenBy(byPlace, knownOver21) {
  if (knownOver21) return byPlace;
  const seen = new Map();
  for (const [placeId, deals] of byPlace) {
    const kept = deals.filter((d) => !promotionIsOver21(d));
    if (kept.length) seen.set(placeId, kept);
  }
  return seen;
}

// The deals each place shows ONE viewer, as a Map from place id to deals.
// `viewer` is { userId }. The venue page calls this with its one place id.
async function activeDealsForVenues(placeIds, viewer, { db = pool, now = new Date() } = {}) {
  const byPlace = await servableDeals(placeIds, db);
  if (!hasDrinkDeal(byPlace)) return byPlace;
  return dealsSeenBy(byPlace, await viewerKnownOver21(db, viewer ? viewer.userId : null, now));
}

// Answers a function from a viewer's id to that viewer's Map; an id not in `userIds`
// reads as not known to be 21.
async function activeDealsForViewers(placeIds, userIds, { db = pool, now = new Date() } = {}) {
  const byPlace = await servableDeals(placeIds, db);
  if (!hasDrinkDeal(byPlace)) return () => byPlace;
  const over21 = await viewersKnownOver21(db, userIds, now);
  const withoutDrinks = dealsSeenBy(byPlace, false);
  return (userId) => (over21.has(Number(userId)) ? byPlace : withoutDrinks);
}

// The newest deal the viewer may see, as its title and when it runs.
function leadDeal(deals) {
  const d = Array.isArray(deals) ? deals[0] : null;
  if (!d || typeof d.title !== 'string' || !d.title.trim()) return null;
  const words = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  return { title: d.title.trim(), time_slot: words(d.time_slot), days: words(d.days) };
}

// leadDeal for every place in a Map from activeDealsForVenues or a viewer's
// answer from activeDealsForViewers. A place with no deal is absent.
function leadDeals(byPlace) {
  const out = new Map();
  for (const [placeId, deals] of byPlace instanceof Map ? byPlace : []) {
    const d = leadDeal(deals);
    if (d) out.set(placeId, d);
  }
  return out;
}

module.exports = {
  DEALS_PER_VENUE,
  MAX_BATCH_PLACES,
  ONE_VENUE_DEALS_SQL,
  MANY_VENUE_DEALS_SQL,
  activeDealsForVenues,
  activeDealsForViewers,
  leadDeal,
  leadDeals,
};
