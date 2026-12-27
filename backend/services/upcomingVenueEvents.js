// A verified venue's upcoming events, as people see them: on its card (routes/venueDashboard.js), on
// its /plan/ page, which someone with no account opens (routes/venueSearch.js), and near them on the
// Nest (services/nightsNear.js).
const pool = require('../config/database');
const { eventTimeMinutes, firstUpcomingDay, isUpcoming, soonestFirst } = require('../utils/venueEventDate');
const { dateAfterEvent, dayOfOwnEvent } = require('./listedWeeks');

const two = (n) => String(n).padStart(2, '0');

// - An event typed as free text by the old editor ("Friday") is never shown: nobody can say which
//   Friday.
// - One this viewer reported is gone for them at once, and for everyone once a moderator takes it
//   down. Someone with no account has no viewerId.
// - One that repeats carries its next date, and next_date when the one after it is not a week later: null on
//   its last. starts_at is there when the typed time can be read.
async function upcomingEventsAt(placeIds, { viewerId = null, now = new Date() } = {}) {
  const { rows } = await pool.query(
    `SELECT e.id, e.google_place_id, e.title, e.event_date, e.event_time, e.repeats_weekly, e.last_date FROM venue_events e
     JOIN venue_profiles vp ON vp.user_id = e.venue_user_id
       AND vp.google_place_id = e.google_place_id
       AND vp.verified = true
     JOIN users ou ON ou.id = vp.user_id AND ou.is_banned IS NOT TRUE
     WHERE e.google_place_id = ANY($1::text[])
       AND COALESCE(e.is_hidden, false) = false
       AND e.owner_deleted_at IS NULL
       AND btrim(e.event_date) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       AND (e.repeats_weekly OR btrim(e.event_date) >= $2)
       AND NOT EXISTS (
         SELECT 1 FROM content_reports cr
         WHERE cr.content_type = 'venue_event' AND cr.content_id = e.id AND cr.reporter_id = $3::int
       )
     ORDER BY btrim(e.event_date) ASC, e.created_at ASC, e.id ASC
     LIMIT 50 * cardinality($1::text[])`,
    [placeIds, firstUpcomingDay(now), viewerId]
  );
  return soonestFirst(rows.flatMap((e) => {
    const day = dayOfOwnEvent(e, now);
    if (!isUpcoming(day, now)) return [];
    const mins = eventTimeMinutes(e.event_time);
    return [{
      place_id: e.google_place_id,
      id: e.id,
      title: e.title,
      event_date: day,
      event_time: e.event_time,
      ...(mins === null ? {} : { starts_at: `${two(Math.floor(mins / 60))}:${two(mins % 60)}` }),
      ...(e.repeats_weekly === true ? { repeats_weekly: true, ...dateAfterEvent(e, day) } : {}),
    }];
  }));
}

async function upcomingVenueEvents(placeId, options) {
  const events = await upcomingEventsAt([placeId], options);
  return events.map(({ place_id: _, ...event }) => event);
}

module.exports = { upcomingEventsAt, upcomingVenueEvents };
