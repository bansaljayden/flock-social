// Nightly context snapshots — the why-layer's memory of the day.

const pool = require('../config/database');
const { getWeather } = require('./weatherService');
const { CITIES } = require('../scripts/ml/config');
const { instantForWallClock } = require('../utils/venueZone');

const NIGHT_CONTEXT_INTERVAL_MS = 30 * 60 * 1000;
// Against the shared WX_DAILY of 950: one city 17-34/day (2-4%), two cities 34-68 (4-7%),
// five cities 85-170 (9-18%).
const SNAPSHOT_START_HOUR = 7;
const SNAPSHOT_END_HOUR = 23; // inclusive; 07:00-23:59 local
const EVENTS_WINDOW_DAYS = 8;
const MAX_EVENT_PAGES = 5; // same cap as collectEvents.fetchCityWindow

// Default ON: absent, empty, or anything not an explicit "off" enables it.
function nightContextEnabled() {
  const v = String(process.env.NIGHT_CONTEXT_ENABLED ?? '').trim().toLowerCase();
  return !['false', '0', 'off', 'no'].includes(v);
}

const NC_TM_DAILY = 200;
let ncTmDayKey = new Date().toISOString().slice(0, 10);
let ncTmDayCount = 0;

function allowTmCall() {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== ncTmDayKey) { ncTmDayKey = today; ncTmDayCount = 0; }
  if (ncTmDayCount >= NC_TM_DAILY) return false;
  ncTmDayCount++; // charged BEFORE the fetch — an aborted paid call still bills
  return true;
}

// CITIES carries each key's IANA zone; Intl gives the local date and hour without
// trusting the server's own timezone.
function cityWallClock(timeZone, at) {
  try {
    const dtf = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit',
    });
    const f = {};
    for (const p of dtf.formatToParts(at)) f[p.type] = p.value;
    const hour = parseInt(f.hour, 10);
    if (!f.year || !f.month || !f.day || Number.isNaN(hour)) return null;
    return { night: `${f.year}-${f.month}-${f.day}`, hour: hour === 24 ? 0 : hour };
  } catch {
    return null;
  }
}

async function resolveCities() {
  const keys = new Set();
  try {
    const { rows } = await pool.query(
      `SELECT DISTINCT v.city
         FROM venue_profiles vp
         JOIN ml_venues v ON v.google_place_id = vp.google_place_id
        WHERE vp.verified = true`
    );
    for (const r of rows) {
      if (CITIES[r.city]) keys.add(r.city);
      else console.warn(`[NightContext] city ${r.city} not in CITIES config — skipped`);
    }
  } catch (err) {
    console.error('[NightContext] city lookup failed:', err.message);
  }
  const extra = String(process.env.NIGHT_CONTEXT_CITIES || '').split(',');
  for (const raw of extra) {
    const k = raw.trim();
    if (!k) continue;
    if (CITIES[k]) keys.add(k);
    else console.warn(`[NightContext] NIGHT_CONTEXT_CITIES key ${k} not in CITIES config — skipped`);
  }
  return [...keys];
}

// Rides getWeather completely: its cache, its coalescing, its daily/minute ceilings, its
// null-on-anything-wrong contract.
async function snapshotWeather(cityKey, clock) {
  if (clock.hour < SNAPSHOT_START_HOUR || clock.hour > SNAPSHOT_END_HOUR) return false;
  const { lat, lon } = CITIES[cityKey];
  const reading = await getWeather(lat, lon);
  if (!reading) return false;
  // Latest reading inside the hour wins: a 17:35 refresh replaces 17:05.
  // Both are actuals for hour 17; fresher is strictly better.
  await pool.query(
    `INSERT INTO night_context
       (city, night, hour, temp, feels_like, humidity, wind_speed,
        conditions, condition_code, is_raining, observed_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, to_timestamp($11 / 1000.0))
     ON CONFLICT (city, night, hour) DO UPDATE SET
       temp = EXCLUDED.temp,
       feels_like = EXCLUDED.feels_like,
       humidity = EXCLUDED.humidity,
       wind_speed = EXCLUDED.wind_speed,
       conditions = EXCLUDED.conditions,
       condition_code = EXCLUDED.condition_code,
       is_raining = EXCLUDED.is_raining,
       observed_at = EXCLUDED.observed_at`,
    [cityKey, clock.night, clock.hour,
     reading.temp, reading.feelsLike, reading.humidity, reading.windSpeed,
     String(reading.conditions || '').slice(0, 100), reading.conditionId,
     reading.isRaining, reading.fetchedAt]
  );
  return true;
}

// If the derivation ever changes, change BOTH.
const TM_BASE = 'https://app.ticketmaster.com/discovery/v2/events.json';

function mapEventType(classifications) {
  if (!classifications || !classifications.length) return 'other';
  const seg = (classifications[0].segment?.name || '').toLowerCase();
  if (seg.includes('music')) return 'music';
  if (seg.includes('sport')) return 'sports';
  if (seg.includes('arts') || seg.includes('theatre')) return 'arts';
  if (seg.includes('family')) return 'family';
  return 'other';
}

// `generalInfo.capacity` is a field a promoter fills in on Ticketmaster's side.
const MAX_EVENT_ATTENDANCE = 250000;

function estimateAttendance(event) {
  const venues = event._embedded?.venues || [];
  for (const v of venues) {
    const raw = parseInt(v.generalInfo?.capacity, 10) ||
                parseInt(v.boxOfficeInfo?.capacity, 10) || 0;
    const cap = Number.isFinite(raw) ? Math.min(raw, MAX_EVENT_ATTENDANCE) : 0;
    if (cap > 0) return cap;
  }
  const type = mapEventType(event.classifications);
  const venueName = (venues[0]?.name || '').toLowerCase();
  const isArena = venueName.includes('arena') || venueName.includes('stadium') ||
                  venueName.includes('center') || venueName.includes('centre') ||
                  venueName.includes('garden') || venueName.includes('field');
  if (type === 'sports') return isArena ? 25000 : 5000;
  if (type === 'music') {
    if (isArena) return 20000;
    if (venueName.includes('theater') || venueName.includes('theatre')) return 3000;
    return 500;
  }
  if (type === 'arts') return 1500;
  if (type === 'family') return 1000;
  return 500;
}

function estimateEndHour(startHour, type) {
  const durations = { music: 3, sports: 3, arts: 2, family: 3, other: 3 };
  return (startHour + (durations[type] || 3)) % 24;
}

function toTmDate(date) {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

async function fetchEventPage(lat, lon, startDt, endDt, page) {
  const params = new URLSearchParams({
    apikey: process.env.TICKETMASTER_API_KEY,
    latlong: `${lat},${lon}`,
    radius: '30',
    unit: 'km',
    startDateTime: startDt,
    endDateTime: endDt,
    size: '200',
    page: String(page),
    sort: 'date,asc',
  });
  // Same 15s deadline as collectEvents: a hung Ticketmaster must not stall the sweep.
  const response = await fetch(`${TM_BASE}?${params}`, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) {
    throw new Error(`Ticketmaster ${response.status} ${response.statusText}`);
  }
  const data = await response.json();
  return {
    events: data._embedded?.events || [],
    totalPages: data.page?.totalPages || 0,
  };
}

async function upsertEvents(events, cityKey) {
  let written = 0;
  let writeError;
  for (const e of events) {
    const venueLat = parseFloat(e._embedded?.venues?.[0]?.location?.latitude) || null;
    const venueLng = parseFloat(e._embedded?.venues?.[0]?.location?.longitude) || null;
    if (!venueLat || !venueLng) continue;
    const localDate = e.dates?.start?.localDate || null;
    if (!localDate) continue;
    const localTime = e.dates?.start?.localTime || '19:00:00';
    // Two failures in one expression.
    const parsedHour = parseInt(localTime.split(':')[0], 10);
    const startHour = Number.isInteger(parsedHour) && parsedHour >= 0 && parsedHour <= 23
      ? parsedHour
      : 19;
    const type = mapEventType(e.classifications);
    try {
      await pool.query(
        `INSERT INTO ml_events (ticketmaster_id, name, city, venue_name, venue_lat, venue_lng,
           event_date, event_start_hour, event_end_hour, event_type, estimated_attendance)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (ticketmaster_id) DO UPDATE SET
           name = EXCLUDED.name,
           event_date = EXCLUDED.event_date,
           event_start_hour = EXCLUDED.event_start_hour,
           event_end_hour = EXCLUDED.event_end_hour,
           estimated_attendance = EXCLUDED.estimated_attendance`,
        // ticketmaster_id is VARCHAR(255) and the other two vendor strings are
        // already clipped to their columns; the id was the one that was not.
        [String(e.id || '').substring(0, 255), (e.name || '').substring(0, 500), cityKey,
         (e._embedded?.venues?.[0]?.name || '').substring(0, 255),
         venueLat, venueLng, localDate, startHour, estimateEndHour(startHour, type),
         type, estimateAttendance(e)]
      );
      written++;
    } catch (err) {
      console.error(`[NightContext] ml_events upsert failed for ${e.id}:`, err.message);
      writeError ||= err;
    }
  }
  // Keep the successful upserts, but release the day's claim if any write
  // failed. Otherwise a transient database error suppresses retries all day.
  if (writeError) throw writeError;
  return written;
}

async function snapshotEvents(cityKey, clock) {
  // Key check BEFORE the claim: claiming a run we cannot make would mark the
  // night done and silence tomorrow's retry.
  if (!process.env.TICKETMASTER_API_KEY) {
    if (!warnedNoTmKey) {
      console.warn('[NightContext] TICKETMASTER_API_KEY not set — event snapshots off');
      warnedNoTmKey = true;
    }
    return false;
  }

  const { rowCount } = await pool.query(
    `INSERT INTO night_context_runs (city, night, kind)
     VALUES ($1, $2, 'events')
     ON CONFLICT DO NOTHING`,
    [cityKey, clock.night]
  );
  if (rowCount !== 1) return false; // another tick, instance, or deploy already has today

  try {
    const { lat, lon, tz } = CITIES[cityKey];
    // Resolve each midnight on its own clock: today's offset need not be midnight's, and
    // eight local days can span 191 or 193 elapsed hours.
    const [year, month, day] = clock.night.split('-').map(Number);
    const startMs = instantForWallClock({ year, month, day, hour: 0 }, tz, -Infinity);
    const endMs = instantForWallClock({ year, month, day: day + EVENTS_WINDOW_DAYS, hour: 0 }, tz, -Infinity);
    if (startMs == null || endMs == null) throw new Error(`no event window for ${cityKey}`);
    const windowStart = new Date(startMs);
    const windowEnd = new Date(endMs);

    let written = 0;
    let page = 0;
    let totalPages = 1;
    while (page < totalPages && page < MAX_EVENT_PAGES) {
      if (!allowTmCall()) throw new Error('night-context Ticketmaster ledger exhausted');
      const result = await fetchEventPage(lat, lon, toTmDate(windowStart), toTmDate(windowEnd), page);
      written += await upsertEvents(result.events, cityKey);
      totalPages = result.totalPages;
      page++;
    }

    await pool.query(
      `UPDATE night_context_runs SET ok = true, ran_at = NOW()
        WHERE city = $1 AND night = $2 AND kind = 'events'`,
      [cityKey, clock.night]
    );
    console.log(`[NightContext] ${cityKey} ${clock.night}: ${written} events snapshotted`);
    return true;
  } catch (err) {
    console.error(`[NightContext] event snapshot failed for ${cityKey}:`, err.message);
    // Release the claim so the next tick retries; without this one blip
    // blanks the whole night. Bounded by the day ledger above.
    try {
      await pool.query(
        `DELETE FROM night_context_runs
          WHERE city = $1 AND night = $2 AND kind = 'events' AND ok = false`,
        [cityKey, clock.night]
      );
    } catch (delErr) {
      console.error('[NightContext] claim release failed:', delErr.message);
    }
    return false;
  }
}

// Registered by server.js on NIGHT_CONTEXT_INTERVAL_MS.
let sweepInFlight = false;
let warnedNoTmKey = false;

async function runNightContextSweep(now) {
  if (!nightContextEnabled()) return;
  if (sweepInFlight) return;
  sweepInFlight = true;
  const at = now instanceof Date ? now : new Date();
  try {
    const cities = await resolveCities();
    for (const cityKey of cities) {
      const clock = cityWallClock(CITIES[cityKey].tz, at);
      if (!clock) {
        console.warn(`[NightContext] no wall clock for ${cityKey} — skipped`);
        continue;
      }
      try {
        await snapshotEvents(cityKey, clock);
      } catch (err) {
        console.error(`[NightContext] events sweep error for ${cityKey}:`, err.message);
      }
      try {
        await snapshotWeather(cityKey, clock);
      } catch (err) {
        console.error(`[NightContext] weather sweep error for ${cityKey}:`, err.message);
      }
    }
  } catch (err) {
    console.error('[NightContext] sweep failed:', err?.message || err);
  } finally {
    sweepInFlight = false;
  }
}

// Non-consuming read of this job's own Ticketmaster day ledger, for the admin cost panel
// (services/costModel.js).
function nightContextBudgetStatus() {
  return {
    day: ncTmDayKey,
    globalUsed: ncTmDayCount,
    globalRemaining: Math.max(0, NC_TM_DAILY - ncTmDayCount),
    limits: { globalDaily: NC_TM_DAILY },
    inMemory: true,
  };
}

module.exports = {
  runNightContextSweep,
  nightContextEnabled,
  NIGHT_CONTEXT_INTERVAL_MS,
  nightContextBudgetStatus,
};

// Test hooks only — process-wide in-memory state needs a clean start per case.
// Nothing in the server calls this.
module.exports.__test = {
  reset() {
    sweepInFlight = false;
    warnedNoTmKey = false;
    ncTmDayCount = 0;
    ncTmDayKey = new Date().toISOString().slice(0, 10);
  },
  forceTmLedger(dayKey, count) { ncTmDayKey = dayKey; ncTmDayCount = count; },
  tmSpent: () => ncTmDayCount,
  cityWallClock,
  SNAPSHOT_START_HOUR,
  SNAPSHOT_END_HOUR,
  NC_TM_DAILY,
};
