// What is on near a person in the coming week: verified venues' own events, and what is listed for
// places nobody runs on Flock (services/listedNights.js).
const { metresBetween } = require('../utils/searchRowDedupe');
const { listedNightsAt, listedPlace, listedPlaces, venuesRunHere } = require('./listedNights');
const { upcomingEventsAt } = require('./upcomingVenueEvents');
const { startOfEvent } = require('../utils/venueEventDate');
const { venueEventIsOver21 } = require('../utils/over21');
const { DEFAULT_VENUE_TIMEZONE } = require('../utils/venueZone');

const NEAR_METRES = 30 * 1000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const MOST = 40;

/**
 * All that is still to come around `at` ({ lat, lng }), a weekly night by its next date: { place, e }.
 * Soonest day first, then the nearest place, then the earliest hour.
 */
async function nightsAround(at, { viewerId = null, now = new Date() } = {}) {
  const from = { latitude: at.lat, longitude: at.lng };
  const withDistance = (place) => ({ ...place, metres: metresBetween(from, { latitude: place.lat, longitude: place.lng }) });
  const isNear = (place) => place.metres <= NEAR_METRES;

  const run = await venuesRunHere();
  const runIds = new Set(run.map((v) => v.place_id));
  // A venue whose spot is not on file yet is in its listed town, when it has one.
  const own = run.map((v) => {
    const listed = listedPlace(v.place_id);
    const spot = Number.isFinite(v.lat) && Number.isFinite(v.lng) ? v : listed;
    return spot && withDistance({ id: v.place_id, name: v.name, town: listed ? listed.town : null, lat: spot.lat, lng: spot.lng });
  }).filter((v) => v && isNear(v));
  const events = own.length > 0 ? await upcomingEventsAt(own.map((v) => v.id), { viewerId, now }) : [];
  const listed = listedPlaces().filter((p) => !runIds.has(p.id)).map(withDistance).filter(isNear);

  const nights = [
    ...own.flatMap((place) => events.filter((e) => e.place_id === place.id).map((e) => ({ place, e }))),
    ...listed.flatMap((place) => listedNightsAt(place.id, now).map((e) => ({ place, e }))),
  ];
  const hour = (e) => e.starts_at || '99:99';
  return nights.sort((a, b) => a.e.event_date.localeCompare(b.e.event_date) || a.place.metres - b.place.metres || hour(a.e).localeCompare(hour(b.e)));
}

/** The first of them in the coming week. One about drinks is for somebody we know is 21. */
async function nightsNear(at, { viewerId = null, over21 = false, now = new Date() } = {}) {
  const before = new Date(now.getTime() + WEEK_MS).toISOString().slice(0, 10);
  // Every listed place is on New York's clock. Another venue's is not on file, and the app leaves out
  // what has begun there.
  const begun = ({ place, e }) => {
    const start = listedPlace(place.id) && startOfEvent(e, DEFAULT_VENUE_TIMEZONE, now);
    return start !== null && start <= now.getTime();
  };
  const nights = (await nightsAround(at, { viewerId, now }))
    .filter((night) => night.e.event_date < before && !begun(night) && (over21 || !venueEventIsOver21(night.e)));
  return nights.slice(0, MOST).map(({ place, e: { id: _id, ...event } }) => ({
    ...event,
    place_id: place.id,
    name: place.name,
    ...(place.town ? { town: place.town } : {}),
  }));
}

module.exports = { nightsAround, nightsNear, NEAR_METRES };
