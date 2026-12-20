// Serving (mlPredictor.sportsFeatureValues) and training both read ml_sports_events, and
// a table nobody refreshes serves "no game" on game nights.

// Requiring this module does nothing: no .env load, no pool, no request.
const { sleep } = require('./config');

// Read at call time, not at load, so a key set after the module loaded
// (tests, or a process that loads .env later) is the one used.
function apiKey() {
  return process.env.SPORTSDB_API_KEY || '';
}

const BASE = 'https://www.thesportsdb.com/api/v1/json';
const PAUSE_MS = 250;
// The hourly collector refreshes when the newest row is older than this.
const FRESH_HOURS = 20;
const REFRESH_BUDGET_MS = 3 * 60 * 1000;

// The five Philadelphia pro teams from the RETRAIN.md scope.
const TRACKED = [
  { key: 'eagles', search: 'Philadelphia Eagles', league: 'NFL', code: 'NFL' },
  { key: 'sixers', search: 'Philadelphia 76ers', league: 'NBA', code: 'NBA' },
  { key: 'phillies', search: 'Philadelphia Phillies', league: 'MLB', code: 'MLB' },
  { key: 'flyers', search: 'Philadelphia Flyers', league: 'NHL', code: 'NHL' },
  // league is SportsDB's exact strLeague for matching; code is what the table stores.
  { key: 'union', search: 'Philadelphia Union', league: 'American Major League Soccer', code: 'MLS' },
  // both schools carry NCAA Division 1 football (their rivalry is the
  // biggest sports event in that market). College BASKETBALL coverage is
  // patchy on this tier (no Villanova hoops at all), so it stays out until
  // it can be verified the way these were. searchteams matches the short
  // names, not the mascot forms.
  { key: 'lehigh_fb', search: 'Lehigh', league: 'NCAA Division 1', code: 'NCAAF' },
  { key: 'lafayette_fb', search: 'Lafayette', league: 'NCAA Division 1', code: 'NCAAF' },
];

// Seasons whose games can overlap the corpus (Mar 10 to Aug 29 2026 weekly window,
// realtime Mar to May 2026) plus the season now in progress.
const DEFAULT_SEASONS = {
  NFL: ['2025', '2026'],
  NBA: ['2025-2026', '2026-2027'],
  MLB: ['2026'],
  NHL: ['2025-2026', '2026-2027'],
  'American Major League Soccer': ['2026'],
  // One big league-wide fetch, filtered to the two tracked schools locally.
  // 2026 only: the 2025 college season predates the corpus window entirely.
  'NCAA Division 1': ['2026'],
};

// The seasons in play on a given date, computed so they never go stale the way a
// hardcoded list does.
function currentSeasons(league, now = new Date()) {
  const y = now.getUTCFullYear();
  const month = now.getUTCMonth() + 1;
  if (league === 'NFL' || league === 'NCAA Division 1') return String(month >= 3 ? y : y - 1);
  if (league === 'NBA' || league === 'NHL') return month >= 7 ? `${y}-${y + 1}` : `${y - 1}-${y}`;
  return String(y);
}

// One request's whole life, headers AND body.
const REQUEST_TIMEOUT_MS = 15000;

// The whole refresh's budget, set by refreshSportsSchedules for the length of one call.
let activeDeadline = Infinity;

async function get(pathAndQuery) {
  if (Date.now() > activeDeadline) throw new Error('SportsDB refresh ran out of its time budget');
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const res = await fetch(`${BASE}/${apiKey()}/${pathAndQuery}`, { signal });
  if (!res.ok) throw new Error(`SportsDB ${res.status} on ${pathAndQuery}`);
  return res.json();
}

async function resolveTeam(t, pauseMs = PAUSE_MS) {
  const data = await get(`searchteams.php?t=${encodeURIComponent(t.search)}`);
  const teams = data.teams || [];
  const hit = teams.find((x) => x.strTeam === t.search && x.strLeague === t.league);
  if (!hit) {
    throw new Error(`Could not resolve ${t.search} in ${t.league} (got: ${teams.map((x) => `${x.strTeam}/${x.strLeague}`).join(', ') || 'nothing'})`);
  }
  let stadiumLat = null;
  let stadiumLon = null;
  if (hit.idVenue) {
    await sleep(pauseMs);
    try {
      const vd = await get(`lookupvenue.php?id=${encodeURIComponent(hit.idVenue)}`);
      const venue = (vd.venues || [])[0];
      const parsed = parseStrMap(venue?.strMap);
      if (parsed) {
        stadiumLat = parsed.lat;
        stadiumLon = parsed.lon;
      }
    } catch (err) {
      // A missing venue record costs the distance feature for this team's
      // home games, not the run.
      console.warn(`[ML:Sports] venue lookup failed for ${t.search}: ${err.message}`);
    }
  }
  return {
    ...t,
    teamId: hit.idTeam,
    leagueId: hit.idLeague,
    stadium: hit.strStadium || null,
    stadiumLat,
    stadiumLon,
  };
}

function parseStrMap(raw) {
  const str = String(raw || '').trim();
  let m = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/.exec(str);
  if (m) return { lat: parseFloat(m[1]), lon: parseFloat(m[2]) };
  m = /^(\d+)°(\d+)′(?:(\d+(?:\.\d+)?)″)?([NS])\s+(\d+)°(\d+)′(?:(\d+(?:\.\d+)?)″)?([EW])$/.exec(str);
  if (m) {
    const lat = (parseInt(m[1], 10) + parseInt(m[2], 10) / 60 + (parseFloat(m[3]) || 0) / 3600) * (m[4] === 'S' ? -1 : 1);
    const lon = (parseInt(m[5], 10) + parseInt(m[6], 10) / 60 + (parseFloat(m[7]) || 0) / 3600) * (m[8] === 'W' ? -1 : 1);
    return { lat, lon };
  }
  return null;
}

// The stored date and time are the MARKET's (America/New_York), derived from the UTC
// instant whenever one exists.
const MARKET_DATE_FMT = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' });
const MARKET_TIME_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/New_York', hour12: false,
  hour: '2-digit', minute: '2-digit', second: '2-digit',
});

function eventInstant(ev) {
  // strTimestamp is the UTC instant when present.
  if (ev.strTimestamp) {
    const d = new Date(ev.strTimestamp.endsWith('Z') ? ev.strTimestamp : `${ev.strTimestamp}Z`);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return null;
}

// seasonsFor(league) answers the seasons to pull for a SportsDB league name.
async function refreshSportsSchedules(pool, seasonsFor, log = console.log, { pauseMs = PAUSE_MS, budgetMs = Infinity } = {}) {
  activeDeadline = Date.now() + budgetMs;
  try {
    return await refreshWithinBudget(pool, seasonsFor, log, pauseMs);
  } finally {
    activeDeadline = Infinity;
  }
}

async function refreshWithinBudget(pool, seasonsFor, log, pauseMs) {
  const resolved = [];
  for (const t of TRACKED) {
    resolved.push(await resolveTeam(t, pauseMs));
    await sleep(pauseMs);
  }
  log('[ML:Sports] Teams resolved:');
  for (const t of resolved) {
    log(`  ${t.key}: ${t.teamId} (${t.league}), arena ${t.stadium} @ ${t.stadiumLat},${t.stadiumLon}`);
  }

  const byLeague = new Map();
  for (const t of resolved) {
    if (!byLeague.has(t.leagueId)) byLeague.set(t.leagueId, { league: t.league, code: t.code, teams: [] });
    byLeague.get(t.leagueId).teams.push(t);
  }

  let written = 0;
  for (const [leagueId, entry] of byLeague) {
    const seasons = seasonsFor(entry.league) || [];
    for (const season of seasons) {
      const data = await get(`eventsseason.php?id=${leagueId}&s=${encodeURIComponent(season)}`);
      await sleep(pauseMs);
      const events = data.events || [];
      log(`[ML:Sports] ${entry.league} ${season}: ${events.length} league events fetched.`);
      for (const ev of events) {
        for (const t of entry.teams) {
          const isHome = ev.idHomeTeam === t.teamId;
          const isAway = ev.idAwayTeam === t.teamId;
          if (!isHome && !isAway) continue;
          const instant = eventInstant(ev);
          const marketDate = instant ? MARKET_DATE_FMT.format(instant) : (ev.dateEventLocal || ev.dateEvent || null);
          const marketTime = instant ? MARKET_TIME_FMT.format(instant) : (ev.strTimeLocal || ev.strTime || null);
          await pool.query(
            `INSERT INTO ml_sports_events
               (sportsdb_event_id, league, season, team_key, is_home, opponent,
                event_utc, event_local_date, event_local_time, venue_name,
                venue_lat, venue_lon, raw_status)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
             ON CONFLICT (sportsdb_event_id) DO UPDATE SET
               event_utc = EXCLUDED.event_utc,
               event_local_date = EXCLUDED.event_local_date,
               event_local_time = EXCLUDED.event_local_time,
               venue_name = EXCLUDED.venue_name,
               venue_lat = EXCLUDED.venue_lat,
               venue_lon = EXCLUDED.venue_lon,
               raw_status = EXCLUDED.raw_status,
               collected_at = NOW()`,
            [
              // Two tracked teams meeting each other is one event id; the suffix keeps
              // one row per team perspective without inventing a second real event.
              `${ev.idEvent}:${t.key}`,
              entry.code,
              season,
              t.key,
              isHome,
              isHome ? ev.strAwayTeam : ev.strHomeTeam,
              instant,
              marketDate,
              marketTime,
              ev.strVenue || (isHome ? t.stadium : null),
              isHome ? t.stadiumLat : null,
              isHome ? t.stadiumLon : null,
              ev.strStatus || null,
            ]
          );
          written++;
        }
      }
    }
  }
  const { rows } = await pool.query('SELECT COUNT(*)::int AS n, MIN(event_local_date) AS lo, MAX(event_local_date) AS hi FROM ml_sports_events');
  log(`[ML:Sports] Done. ${written} rows upserted this run; table holds ${rows[0].n} (${rows[0].lo} to ${rows[0].hi}).`);
  return { written, total: rows[0].n };
}

// The daily refresh, called at the end of every hourly collector run.
async function refreshSportsIfDue(pool, { now = new Date(), log = console.log, pauseMs = PAUSE_MS } = {}) {
  try {
    if (!apiKey()) {
      log('[ML:Sports] Schedule refresh skipped: SPORTSDB_API_KEY is not set on this service.');
      return { status: 'no_key' };
    }
    // The table's overall newest row is not enough: a refresh that wrote the NFL and then
    // failed on the NBA would look fresh for a day while the NBA stayed stale.
    const { rows } = await pool.query('SELECT league, MAX(collected_at) AS last FROM ml_sports_events GROUP BY league');
    const lastByLeague = new Map(rows.map((r) => [r.league, r.last ? new Date(r.last) : null]));
    const expected = [...new Set(TRACKED.map((t) => t.code))];
    let stalest = null;
    for (const code of expected) {
      const last = lastByLeague.get(code);
      const age = last ? (now.getTime() - last.getTime()) / 3600000 : Infinity;
      if (stalest == null || age > stalest.age) stalest = { code, age };
    }
    if (stalest && stalest.age < FRESH_HOURS) {
      log(`[ML:Sports] Schedule refresh skipped: every league refreshed within ${stalest.age.toFixed(1)}h (refreshes after ${FRESH_HOURS}h).`);
      return { status: 'fresh', ageHours: stalest.age };
    }
    log(`[ML:Sports] Schedule refresh due (${stalest.age === Infinity ? `${stalest.code} has no rows` : `${stalest.code} last refreshed ${stalest.age.toFixed(1)}h ago`}).`);
    const result = await refreshSportsSchedules(pool, (league) => [currentSeasons(league, now)], log, { pauseMs, budgetMs: REFRESH_BUDGET_MS });
    return { status: 'refreshed', ...result };
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    try {
      log(`[ML:Sports] Schedule refresh failed, crowd collection unaffected: ${message}`);
    } catch (_) {
      // A logger that throws must not turn a swallowed failure into a thrown one.
    }
    return { status: 'error', error: message };
  }
}

async function cli() {
  require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env') });
  if (!process.env.DATABASE_URL && process.env.PGHOST) {
    const host = process.env.PGHOST;
    const port = process.env.PGPORT || 5432;
    const user = process.env.PGUSER || 'postgres';
    const pass = process.env.PGPASSWORD || '';
    const db = process.env.PGDATABASE || 'railway';
    process.env.DATABASE_URL = `postgresql://${user}:${pass}@${host}:${port}/${db}`;
  }

  if (!apiKey()) {
    console.error('[ML:Sports] SPORTSDB_API_KEY not set (backend/.env).');
    process.exitCode = 1;
    return;
  }

  const verifyOnly = process.argv.includes('--verify');
  const seasonsArg = process.argv.find((a) => a.startsWith('--seasons='));

  if (verifyOnly) {
    // One request, no writes: proves the key is live and premium.
    const t = await resolveTeam(TRACKED[1]);
    console.log(`[ML:Sports] Key OK. Resolved ${t.search}: team ${t.teamId}, league ${t.leagueId} (${t.league}), arena "${t.stadium}" at ${t.stadiumLat},${t.stadiumLon}.`);
    return;
  }

  const { Pool } = require('pg');
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });

  const seasonsFor = seasonsArg
    ? () => seasonsArg.split('=')[1].split(',')
    : (league) => DEFAULT_SEASONS[league] || [];
  try {
    await refreshSportsSchedules(pool, seasonsFor);
  } finally {
    await pool.end();
  }
}

module.exports = {
  currentSeasons, refreshSportsSchedules, refreshSportsIfDue,
  parseStrMap, TRACKED, DEFAULT_SEASONS, FRESH_HOURS,
};

if (require.main === module) {
  cli().catch((err) => {
    console.error('[ML:Sports] Fatal:', err.message);
    process.exitCode = 1;
  });
}
