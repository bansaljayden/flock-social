// Home games near a venue tonight, as facts. Nothing here says a game makes a place
// busier: the ablation found no lift.

const pool = require('../config/database');

const MARKET_KM = 60;
const HOME_NEAR_KM = 10;
const GAMES_CACHE_MS = 15 * 60 * 1000;
// A game stops being "tonight" once it is plausibly over: start plus four hours covers
// every league we track, extra innings included.
const GAME_OVER_MS = 4 * 60 * 60 * 1000;
const ARENAS_CACHE_MS = 12 * 60 * 60 * 1000;

// team_key (ml_sports_events) to the name a card prints.
const TEAM_NAMES = {
  eagles: 'Eagles',
  sixers: 'Sixers',
  phillies: 'Phillies',
  flyers: 'Flyers',
  union: 'Union',
  lehigh_fb: 'Lehigh',
  lafayette_fb: 'Lafayette',
};

let gamesCache = { date: null, rows: [], at: 0 };
let arenasCache = { arenas: [], at: 0 };

function easternDate(now) {
  // en-CA renders YYYY-MM-DD, which matches event_local_date's ::text form.
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(now);
}

function kmBetween(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

async function arenaSet() {
  const fresh = Date.now() - arenasCache.at < ARENAS_CACHE_MS;
  if (fresh && arenasCache.arenas.length) return arenasCache.arenas;
  const { rows } = await pool.query(
    `SELECT DISTINCT venue_lat, venue_lon FROM ml_sports_events
      WHERE is_home = true AND venue_lat IS NOT NULL AND venue_lon IS NOT NULL`
  );
  arenasCache = { arenas: rows.map((r) => [Number(r.venue_lat), Number(r.venue_lon)]), at: Date.now() };
  return arenasCache.arenas;
}

async function gamesForToday(now) {
  const date = easternDate(now);
  if (gamesCache.date === date && Date.now() - gamesCache.at < GAMES_CACHE_MS) {
    return gamesCache.rows;
  }
  const { rows } = await pool.query(
    `SELECT team_key, is_home, venue_name, venue_lat, venue_lon, event_utc, raw_status
       FROM ml_sports_events
      WHERE event_local_date = $1`,
    [date]
  );
  gamesCache = { date, rows, at: Date.now() };
  return rows;
}

async function gameNightFor(lat, lon, now = new Date()) {
  try {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const all = await gamesForToday(now);
    const games = all.filter((g) => {
      if (/cancel|postpon/i.test(String(g.raw_status || ''))) return false;
      if (g.event_utc) {
        const t = new Date(g.event_utc).getTime();
        if (Number.isFinite(t) && now.getTime() > t + GAME_OVER_MS) return false;
      }
      return true;
    });
    if (!games.length) return null;

    const arenas = await arenaSet();
    if (!arenas.length) return null;
    const inMarket = arenas.some(([alat, alon]) => kmBetween(lat, lon, alat, alon) <= MARKET_KM);
    if (!inMarket) return null;

    const teams = [];
    for (const g of games) {
      const name = TEAM_NAMES[g.team_key] || null;
      if (name && !teams.includes(name)) teams.push(name);
    }
    if (!teams.length) return null;

    let homeGame = null;
    for (const g of games) {
      if (!g.is_home || g.venue_lat == null || g.venue_lon == null) continue;
      const d = kmBetween(lat, lon, Number(g.venue_lat), Number(g.venue_lon));
      if (d <= MARKET_KM && (!homeGame || d < homeGame.distanceKm)) {
        homeGame = {
          team: TEAM_NAMES[g.team_key] || 'Home team',
          venueName: g.venue_name || null,
          distanceKm: Math.round(d * 10) / 10,
        };
      }
    }

    return { teams, homeGame };
  } catch (err) {
    // A garnish, never a dependency: the card ships without the line.
    return null;
  }
}

module.exports = { gameNightFor, kmBetween, HOME_NEAR_KM };
module.exports.__test = {
  reset() {
    gamesCache = { date: null, rows: [], at: 0 };
    arenasCache = { arenas: [], at: 0 };
  },
};
