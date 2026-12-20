if (require.main === module) require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env') });

const { Pool } = require('pg');
const { fetchWeeklyForecast } = require('./bestTimeService');
const { configuredKey } = require('../../services/besttimeAccount');
const { describeError, describeDbError } = require('./logSafe');
const { bestTimeDayToJsDay, getLocalTime, getSeason, sleep, withCorpusWriteLock } = require('./config');

if (!process.env.DATABASE_URL && process.env.PGHOST) {
  const host = process.env.PGHOST;
  const port = process.env.PGPORT || 5432;
  const user = process.env.PGUSER || 'postgres';
  const pass = process.env.PGPASSWORD || '';
  const db = process.env.PGDATABASE || 'railway';
  process.env.DATABASE_URL = `postgresql://${user}:${pass}@${host}:${port}/${db}`;
}

// Same rule config/database.js states at length: an explicit PGSSLMODE wins, because
// whoever set it knew the endpoint.
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSLMODE === 'disable' ? false : { rejectUnauthorized: false },
});

// The hour axis — read this before touching the INSERT below.
const BESTTIME_DAY_START_HOUR = 6;

// The value written into ml_training_data.hour_axis by this collector.
const HOUR_AXIS_VENUE_LOCAL = 'venue_local';

// (slot, JS day the BestTime day is labelled with) -> venue-local (hour, day).
function bestTimeSlotToLocal(slot, jsDayOfWeek) {
  const shifted = slot + BESTTIME_DAY_START_HOUR;
  return {
    hour: shifted % 24,
    dayOfWeek: shifted >= 24 ? (jsDayOfWeek + 1) % 7 : jsDayOfWeek,
  };
}

// The venue's own wall clock is used, matching collectRealtime.js
// (config.getLocalTime(tz).month).
function venueCalendar(venue, at) {
  try {
    if (venue && venue.timezone) {
      const local = getLocalTime(venue.timezone, at);
      if (Number.isInteger(local.month) && local.month >= 1 && local.month <= 12) {
        return { month: local.month, season: local.season };
      }
    }
  } catch (_) { /* unusable timezone: fall through to UTC rather than skip the venue */ }
  const month = (at ? new Date(at) : new Date()).getUTCMonth() + 1;
  return { month, season: getSeason(month) };
}

// The column normally arrives with migration 023 (db/migrate.js runs on every boot).
async function ensureAxisColumn() {
  await pool.query(`ALTER TABLE ml_training_data ADD COLUMN IF NOT EXISTS hour_axis VARCHAR(16)`);
}

// Same for the stamp an unanswered by-name lookup leaves (stampFailedAsk), which arrives
// with migration 125 and which ORDER_BY_STALEST and NAME_UNANSWERED_LAST name.
async function ensureNameUnansweredColumn() {
  await pool.query('ALTER TABLE ml_venues ADD COLUMN IF NOT EXISTS besttime_name_unanswered_at TIMESTAMPTZ');
}

// So this checks and refuses. Without it, Postgres raises 42P10 ("no unique or
// exclusion constraint matching the ON CONFLICT specification") once per venue,
// the per-venue catch logs it as a batch insert error, and a run of thousands of
// venues reports "0 rows inserted" thousands of times without ever saying why.
const WEEKLY_SLOT_INDEX = 'ml_training_data_weekly_slot_uniq';
async function requireSlotIndex(client, indexName) {
  const { rows } = await client.query(
    `SELECT i.indisvalid
       FROM pg_class c
       JOIN pg_index i ON i.indexrelid = c.oid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = $1`,
    [indexName]
  );
  if (rows.length === 0) {
    throw new Error(
      `${indexName} does not exist on this database. Migration `
      + '024_ml_training_data_unique_slot.sql creates it (and collapses the duplicate rows it '
      + 'forbids); it runs on server boot. Boot the backend against this database first — '
      + 'without the index the ON CONFLICT clause in this collector has nothing to hit.'
    );
  }
  if (rows[0].indisvalid === false) {
    throw new Error(
      `${indexName} exists but is INVALID — a CREATE INDEX CONCURRENTLY died partway. `
      + 'It still enforces itself on every insert and is ignored by the planner. Re-run migration '
      + '024 (delete its row from schema_migrations and boot); its cleanup block drops and rebuilds it.'
    );
  }
}

// The plan (Pro Package 100) admits 100 NEW venues a calendar month, and every venue
// without a besttime_venue_id is a by-name lookup that spends one.
function createdAfterFrom(argv) {
  const arg = argv.find((a) => a.startsWith('--created-after='));
  if (!arg) return { at: null };
  const raw = arg.slice('--created-after='.length);
  const at = new Date(raw);
  if (!raw || Number.isNaN(at.getTime())) {
    return { error: `--created-after must be a date or timestamp, got "${raw}".` };
  }
  return { at };
}

// the venues real users were served a crowd score for in the last 60 days come
// first, most served first, then the rest by reviews. Every one of those
// serves went out on the rule engine because the venue has no curve, and an
// admission is what moves it onto the model (measured 2026-09-08: 1.82 points
// of MAE and 11.4 of within-10 between the two). On 2026-10-06 the served
// venues among the retry-eligible misses sat at ranks 3 to 217 by reviews, so a
// month spent by reviews alone reached few of them. The ORDER BY is one of two
// fixed strings; nothing from argv is spliced into the SQL.
const NAME_UNANSWERED_LAST = `CASE WHEN besttime_attempted_at IS NULL
                                    OR besttime_name_unanswered_at > besttime_attempted_at
                                  THEN besttime_name_unanswered_at END ASC NULLS FIRST`;
const ORDER_BY_REVIEWS = `${NAME_UNANSWERED_LAST}, review_count DESC NULLS LAST, id`;
const ORDER_BY_SERVED = `${NAME_UNANSWERED_LAST},
                         (SELECT COUNT(*) FROM served_predictions sp
                           WHERE sp.venue_place_id = ml_venues.google_place_id
                             AND sp.served_at > NOW() - INTERVAL '60 days') DESC,
                         review_count DESC NULLS LAST, id`;

// stampFailedAsk writes the failure stamps; a key-level failure ends the run
// with that venue unstamped. GREATEST skips a NULL and is NULL only when all
// three are, so a venue with none comes before all of them: one never asked
// and with no curve.
const ORDER_BY_STALEST =
  'GREATEST(last_collected_at, besttime_attempted_at, besttime_name_unanswered_at) ASC NULLS FIRST, id';

function selectionOptions(argv) {
  const orderArg = argv.find((a) => a.startsWith('--order='));
  const order = orderArg ? orderArg.slice('--order='.length) : null;
  if (order !== null && order !== 'reviews' && order !== 'served' && order !== 'stalest') {
    return { error: `--order must be "reviews", "served" or "stalest", got "${order}".` };
  }
  return {
    withoutWeekly: argv.includes('--without-weekly'),
    orderBy: order === 'reviews' ? ORDER_BY_REVIEWS
      : order === 'served' ? ORDER_BY_SERVED
        : order === 'stalest' ? ORDER_BY_STALEST
          : 'city, id',
  };
}

// No single run can admit more than the plan allows in a month, so a --max-new
// above it is refused here rather than handed to BestTime to refuse halfway.
const PLAN_MONTHLY_ADMISSIONS = 100;

function newVenueCheck(venues, argv) {
  const byName = venues.filter((v) => !v.besttime_venue_id).length;
  if (byName === 0) return { byName, refusal: null };
  const arg = argv.find((a) => a.startsWith('--max-new='));
  const raw = arg ? arg.slice('--max-new='.length) : '';
  const maxNew = arg && /^\d+$/.test(raw) ? Number(raw) : null;
  if (arg && !(maxNew > 0)) {
    return { byName, refusal: '--max-new must be a positive integer.' };
  }
  if (maxNew !== null && maxNew > PLAN_MONTHLY_ADMISSIONS) {
    return {
      byName,
      refusal: `--max-new=${maxNew} is more than the plan's ${PLAN_MONTHLY_ADMISSIONS} new-venue admissions a month.`,
    };
  }
  if (maxNew !== null && byName <= maxNew) return { byName, refusal: null };
  const head = `REFUSED: ${byName} of these venues have no BestTime id, so each is a by-name `
    + `lookup that spends one of the plan's ${PLAN_MONTHLY_ADMISSIONS} new-venue admissions a month. `
    + (arg ? `That is more than --max-new=${maxNew}. ` : '');
  // Suggest a --max-new only when it could be honoured.
  const next = byName > PLAN_MONTHLY_ADMISSIONS
    ? 'No single run can admit that many. To admit the venues people asked about, run '
      + 'addDemandVenues.js --commit, which stages them and prints the exact command.'
    : `Narrow the scope (--created-after=..., --city=..., --limit=...) or pass --max-new=${byName} `
      + 'to spend them on purpose.';
  return { byName, refusal: head + next };
}

// The run's credit ceiling: 2,500 unless --max-credits= names another, in digits only.
const DEFAULT_MAX_CREDITS = 2500;
function maxCreditsFrom(argv) {
  const arg = argv.find((a) => a.startsWith('--max-credits='));
  if (!arg) return { value: DEFAULT_MAX_CREDITS };
  const raw = arg.slice('--max-credits='.length);
  const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(value) || value <= 0) {
    return { error: `--max-credits must be a positive integer, got "${raw}".` };
  }
  return { value };
}

async function collectWeekly() {
  await ensureAxisColumn();
  await ensureNameUnansweredColumn();
  await requireSlotIndex(pool, WEEKLY_SLOT_INDEX);
  // Support --city=lehigh, --exclude-cities=beijing,foo, and --limit=10 flags
  const cityArg = process.argv.find(a => a.startsWith('--city='));
  const excludeArg = process.argv.find(a => a.startsWith('--exclude-cities='));
  const limitArg = process.argv.find(a => a.startsWith('--limit='));
  const cityFilter = cityArg ? cityArg.split('=')[1] : null;
  const excludeCities = excludeArg ? excludeArg.split('=')[1].split(',').map(s => s.trim()).filter(Boolean) : [];
  const limitFilter = limitArg ? parseInt(limitArg.split('=')[1], 10) : null;

  const skipCollected = process.argv.includes('--skip-collected');
  const skipAttempted = process.argv.includes('--skip-attempted') || skipCollected;
  const retry404 = process.argv.includes('--retry-404');
  const retryAfterArg = process.argv.find((a) => a.startsWith('--retry-404-after-days='));
  const retryAfterRaw = retryAfterArg ? retryAfterArg.slice('--retry-404-after-days='.length) : '30';
  // Capped at ten years: past that the question is meaningless, and a number
  // past Postgres's integer range would reach the SELECT and fail there.
  if (!/^\d{1,4}$/.test(retryAfterRaw) || Number(retryAfterRaw) > 3650) {
    console.error(`[ML:Weekly] --retry-404-after-days must be a whole number of days from 0 to 3650, got "${retryAfterRaw}".`);
    process.exitCode = 1;
    await pool.end();
    return;
  }
  const retryAfterDays = Number(retryAfterRaw);
  // This is the flag the two paid collection windows run under.
  const onlyFound = process.argv.includes('--only-found');
  if (onlyFound && skipCollected) {
    console.error('[ML:Weekly] --only-found and --skip-collected select opposite sets. Pick one.');
    process.exit(1);
  }

  const createdAfter = createdAfterFrom(process.argv);
  const selection = selectionOptions(process.argv);
  const credits = maxCreditsFrom(process.argv);
  const argError = createdAfter.error || selection.error || credits.error;
  if (argError) {
    console.error(`[ML:Weekly] ${argError}`);
    process.exitCode = 1;
    await pool.end();
    return;
  }

  // A blank key is no key, as besttimeAccount reads it.
  if (!configuredKey()) {
    console.error('[ML:Weekly] BESTTIME_API_KEY is not set. Without it every venue would be '
      + 'stamped as asked and none asked, so nothing runs.');
    process.exitCode = 1;
    await pool.end();
    return;
  }

  let query = 'SELECT * FROM ml_venues WHERE is_active = true';
  const params = [];
  if (cityFilter) {
    params.push(cityFilter);
    query += ` AND city = $${params.length}`;
  }
  if (excludeCities.length > 0) {
    params.push(excludeCities);
    query += ` AND city <> ALL($${params.length})`;
  }
  if (skipCollected) {
    query += ' AND besttime_venue_id IS NULL';
  }
  if (onlyFound) {
    query += ' AND besttime_venue_id IS NOT NULL';
  }
  if (skipAttempted && !retry404) {
    query += ' AND besttime_attempted_at IS NULL';
  }
  if (skipAttempted && retry404) {
    // A 404 is BestTime answering "found, but not enough visitor volume to forecast".
    params.push(retryAfterDays);
    query += ` AND (besttime_attempted_at IS NULL
                 OR besttime_attempted_at < NOW() - make_interval(days => $${params.length}))`;
  }
  if (createdAfter.at) {
    params.push(createdAfter.at.toISOString());
    query += ` AND created_at >= $${params.length}`;
  }
  if (selection.withoutWeekly) {
    query += ` AND NOT EXISTS (SELECT 1 FROM ml_training_data t
                WHERE t.venue_id = ml_venues.id AND t.collection_mode = 'weekly')`;
  }
  query += ` ORDER BY ${selection.orderBy}`;
  if (limitFilter) {
    params.push(limitFilter);
    query += ` LIMIT $${params.length}`;
  }

  const { rows: venues } = await pool.query(query, params);

  const admissions = newVenueCheck(venues, process.argv);
  if (admissions.refusal) {
    console.error(`[ML:Weekly] ${admissions.refusal}`);
    process.exitCode = 1;
    await pool.end();
    return;
  }
  if (admissions.byName > 0) {
    console.log(`[ML:Weekly] ${admissions.byName} by-name lookups: each spends one of this month's 100 new-venue admissions.`);
  }

  // The bill, said out loud before the first call: by-id refreshes are 1
  // credit, by-name first-time lookups are 2, and a 404 still bills 1.
  const estCredits = venues.reduce((sum, v) => sum + (v.besttime_venue_id ? 1 : 2), 0);
  console.log(`[ML:Weekly] Estimated credits this run: ~${estCredits} `
    + `(Basic metered ~$${(estCredits * 0.04).toFixed(2)}, Pro metered ~$${(estCredits * 0.009).toFixed(2)}).`);

  // The same hard ceiling collectRealtime has, because an estimate printed a moment
  // before the money leaves is a receipt, not a guard.
  const maxCredits = credits.value;
  if (estCredits > maxCredits) {
    console.error(
      `[ML:Weekly] REFUSED: this run would spend ~${estCredits} credits `
      + `against a ceiling of ${maxCredits}. On Basic metered that is `
      + `$${(estCredits * 0.04).toFixed(2)}; on Pro metered about `
      + `$${(estCredits * 0.009).toFixed(2)}. Narrow the scope (--city=..., `
      + `--only-found, --limit=...) or raise the ceiling on purpose with `
      + `--max-credits=${estCredits}.`
    );
    process.exitCode = 1;
    await pool.end();
    return;
  }
  console.log(`[ML:Weekly] Starting weekly collection for ${venues.length} venues${cityFilter ? ` (city: ${cityFilter})` : ''}${limitFilter ? ` (limit: ${limitFilter})` : ''}...`);

  let totalRows = 0;
  let newRows = 0;
  let skipped = 0;

  // Resilient query helper — retries up to 3× on transient pg pool errors (ECONNRESET /
  // ETIMEDOUT / connection terminated).
  const safeQuery = async (sql, params) => {
    let lastErr;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try { return await pool.query(sql, params); }
      catch (err) {
        lastErr = err;
        const transient = /ETIMEDOUT|ECONNRESET|terminated|connection|EAI_AGAIN|ENOTFOUND/i.test(err.code || err.message || '');
        if (!transient || attempt === 3) throw err;
        const backoff = 1000 * attempt;
        console.warn(`  DB error (attempt ${attempt}/3): ${describeDbError(err)} — retrying in ${backoff}ms`);
        await sleep(backoff);
      }
    }
    throw lastErr;
  };

  // A venue whose ask drew a 503 or failed on the way is stamped all the same, because
  // --order=stalest reads the stamp.
  const stampFailedAsk = async (venue) => {
    try {
      if (venue.besttime_venue_id) {
        await safeQuery(
          `UPDATE ml_venues SET besttime_attempted_at = NOW()
            WHERE id = $1 AND besttime_venue_id = $2`,
          [venue.id, venue.besttime_venue_id]
        );
      } else {
        await safeQuery(
          `UPDATE ml_venues SET besttime_name_unanswered_at = NOW()
            WHERE id = $1 AND besttime_venue_id IS NULL`,
          [venue.id]
        );
      }
    } catch (err) {
      console.error(`  Could not stamp the attempt: ${describeDbError(err)}`);
    }
  };

  let consecutiveErrors = 0;
  // Throttles are counted apart from errors (see the catch block below), and
  // any answer from BestTime starts the count over.
  let consecutiveThrottles = 0;
  for (let i = 0; i < venues.length; i++) {
    const venue = venues[i];
    console.log(`[ML:Weekly] (${i + 1}/${venues.length}) ${venue.name} [${venue.city}]`);

    try {
      // Fetch BestTime weekly forecast
      const forecast = await fetchWeeklyForecast(venue.name, venue.address, venue.besttime_venue_id);
      consecutiveThrottles = 0;
      if (!forecast) {
        await safeQuery(
          `UPDATE ml_venues
           SET besttime_attempted_at = NOW(),
               besttime_status = COALESCE(besttime_status, '404')
           WHERE id = $1`,
          [venue.id]
        );
        console.log('  Skipped — no BestTime data (marked 404)');
        skipped++;
        consecutiveErrors = 0;
        await sleep(1000);
        continue;
      }

      // Every write below is conditioned on the row still holding exactly this id,
      // because the repair script can take it away mid-run.
      const claimedId = venue.besttime_venue_id || forecast.venueId || null;

      // Update besttime_venue_id if we got one + mark found
      if (forecast.venueId && !venue.besttime_venue_id) {
        // The forecast was already paid for by the lookup that revealed the
        // id; what is refused is storing it twice. The venue is left unmapped
        // and marked rather than retried forever: besttime_status = 'duplicate'
        // is the same vocabulary scripts/ml/repairBestTimeDiscoveredVenues.js
        // writes on the losing row of an existing pair, so a later reader has
        // one word to look for. The run continues; this is not a per-venue
        // failure.
        let holder = null;
        try {
          holder = await withCorpusWriteLock(pool, async (client) => {
            const { rows } = await client.query(
              `SELECT id, name, google_place_id FROM ml_venues
                WHERE besttime_venue_id = $1 AND id <> $2
                LIMIT 1`,
              [forecast.venueId, venue.id]
            );
            if (rows[0]) {
              await client.query(
                `UPDATE ml_venues
                 SET besttime_attempted_at = NOW(),
                     besttime_status = 'duplicate'
                 WHERE id = $1`,
                [venue.id]
              );
              return rows[0];
            }
            await client.query(
              `UPDATE ml_venues
               SET besttime_venue_id = $1,
                   besttime_attempted_at = NOW(),
                   besttime_status = 'found'
               WHERE id = $2`,
              [forecast.venueId, venue.id]
            );
            return null;
          });
        } catch (err) {
          if (err.code !== '23505') throw err;
          await safeQuery(
            `UPDATE ml_venues
             SET besttime_attempted_at = NOW(),
                 besttime_status = 'duplicate'
             WHERE id = $1`,
            [venue.id]
          );
          const { rows } = await safeQuery(
            'SELECT id, name, google_place_id FROM ml_venues WHERE besttime_venue_id = $1',
            [forecast.venueId]
          );
          holder = rows[0] || { id: '?', name: 'another row', google_place_id: '?' };
        }
        if (holder) {
          console.warn(
            `  BestTime resolved this to ${forecast.venueId}, already held by ml_venues `
            + `${holder.id} (${holder.name}, ${holder.google_place_id}). `
            + 'Left unmapped and marked duplicate; storing it would file the same forecast under a second parent.'
          );
          skipped++;
          consecutiveErrors = 0;
          // Paced as well: the lookup that revealed the id was a call.
          await sleep(1000);
          continue;
        }
      } else {
        await safeQuery(
          `UPDATE ml_venues
           SET besttime_attempted_at = NOW(),
               besttime_status = 'found'
           WHERE id = $1 AND besttime_venue_id IS NOT DISTINCT FROM $2`,
          [venue.id, claimedId]
        );
      }

      const weather = null;

      // Month and season DO survive: a typical week collected in August genuinely
      // describes August.
      const calendar = venueCalendar(venue);

      // Insert 168 rows (7 days × 24 hours) — batched into a single multi-row INSERT
      let venueRows = 0;
      let venueNew = 0;
      // Set by the batch insert's catch; read by the no-rows check below.
      let insertFailed = false;
      const params = [];
      const valueRows = [];
      // The slot -> (day, hour) transform is a rotation of the 168-cell week, so
      // a well-formed forecast cannot produce the same cell twice. A vendor
      // response that repeats a day CAN, and `ON CONFLICT ... DO UPDATE` raises
      // 21000 ("cannot affect row a second time") when one statement hits the
      // same key twice — which would throw away the whole venue's week over a
      // vendor glitch. Keep the first occurrence of each cell instead.
      const seenCells = new Set();
      let duplicateCells = 0;
      for (const day of forecast.days) {
        const jsDayOfWeek = bestTimeDayToJsDay(day.dayInt);
        // `slot` is BestTime's array index, NOT an hour. See "The hour axis" above.
        for (let slot = 0; slot < day.hours.length && slot < 24; slot++) {
          const busyness = day.hours[slot];
          if (busyness == null) continue;
          const local = bestTimeSlotToLocal(slot, jsDayOfWeek);
          const cell = `${local.dayOfWeek}:${local.hour}`;
          if (seenCells.has(cell)) { duplicateCells++; continue; }
          seenCells.add(cell);
          // Built from the row's own values so the placeholder numbering cannot
          // drift out of step with the column list when a column is added.
          const rowParams = [
            venue.id, local.dayOfWeek, local.hour,
            calendar.month, calendar.season,
            venue.venue_category, venue.price_level, venue.rating, venue.review_count,
            weather?.temp ?? null, weather?.humidity ?? null, weather?.windSpeed ?? null,
            weather?.conditions ?? null, weather?.conditionId ?? null, weather?.isRaining ?? null,
            Math.max(0, Math.min(100, busyness)), forecast.epochAnalysis,
            false, 'no_observation_date',
            null, null, null, null, null, null, null,
          ];
          const base = params.length;
          params.push(...rowParams);
          valueRows.push(
            `($${base + 1}, 'weekly', '${HOUR_AXIS_VENUE_LOCAL}', `
            + rowParams.slice(1).map((_, k) => `$${base + 2 + k}`).join(', ')
            + ')'
          );
        }
      }
      if (duplicateCells > 0) {
        console.warn(`  ${duplicateCells} repeated (day, hour) cells in the forecast — kept the first of each`);
      }
      // Set when the venue was retired or unmapped by the repair between this
      // run's SELECT and the write; read by the skip below the insert.
      let vanished = false;
      if (valueRows.length > 0) {
        try {
          // THE CONFLICT TARGET IS REAL NOW. This clause used to be a bare
          // `ON CONFLICT DO NOTHING` with no arbiter, and no unique index
          // existed for it to hit — so every re-run stacked another full copy of
          // the venue's week and the log line still said "168 rows inserted".
          //
          // Under the corpus write lock, with the venue re-resolved first. The
          // venue list was read once at the top of this run and a run is
          // minutes to hours. scripts/ml/repairBestTimeDiscoveredVenues.js may
          // since have deleted this row (a `bt_` twin, whose ml_training_data
          // rows cascade with it) or taken its mapping away (a real place
          // sharing an id with another). An insert against a deleted row fails
          // its foreign key after the credit is spent; one that lands just
          // before the delete is cascaded away with it; one under an unmapped
          // row files the keeper's forecast under a second name again. So the
          // row's existence and its id are checked inside the same transaction
          // as the write, under the lock the repair also takes per group, and
          // the answer cannot change before COMMIT.
          const res = await withCorpusWriteLock(pool, async (client) => {
            const { rows: still } = await client.query(
              'SELECT 1 FROM ml_venues WHERE id = $1 AND besttime_venue_id IS NOT DISTINCT FROM $2',
              [venue.id, claimedId]
            );
            if (still.length === 0) return null;
            const written = await client.query(
            `INSERT INTO ml_training_data
              (venue_id, collection_mode, hour_axis, day_of_week, hour, month, season,
               venue_category, price_level, rating, review_count,
               temperature, humidity, wind_speed, weather_condition, weather_condition_code,
               is_raining, busyness_pct, besttime_epoch,
               events_observed, events_unavailable_reason,
               event_nearby, has_nearby_event, total_nearby_events, total_nearby_attendance,
               nearest_event_attendance, nearest_event_distance_km, nearest_event_type)
             VALUES ${valueRows.join(', ')}
             ON CONFLICT (venue_id, day_of_week, hour)
               WHERE collection_mode = 'weekly' AND hour_axis = 'venue_local'
             DO UPDATE SET
               hour_axis              = EXCLUDED.hour_axis,
               month                  = EXCLUDED.month,
               season                 = EXCLUDED.season,
               venue_category         = EXCLUDED.venue_category,
               price_level            = EXCLUDED.price_level,
               rating                 = EXCLUDED.rating,
               review_count           = EXCLUDED.review_count,
               temperature            = EXCLUDED.temperature,
               humidity               = EXCLUDED.humidity,
               wind_speed             = EXCLUDED.wind_speed,
               weather_condition      = EXCLUDED.weather_condition,
               weather_condition_code = EXCLUDED.weather_condition_code,
               is_raining             = EXCLUDED.is_raining,
               busyness_pct           = EXCLUDED.busyness_pct,
               besttime_epoch         = EXCLUDED.besttime_epoch,
               events_observed        = EXCLUDED.events_observed,
               events_unavailable_reason = EXCLUDED.events_unavailable_reason,
               -- The four event columns the INSERT above names. They were
               -- missing here, so the invariant three lines up ("every
               -- non-key column of the INSERT must appear below") was stated
               -- and broken: a re-collection flipped events_observed to the
               -- new honest value while the SQL defaults false/false/0/0
               -- survived beside it, recreating the exact pairing migration
               -- 045 exists to end and silently undoing
               -- repairFabricatedEventAbsence on any weekly row it touched.
               event_nearby           = EXCLUDED.event_nearby,
               has_nearby_event       = EXCLUDED.has_nearby_event,
               total_nearby_events    = EXCLUDED.total_nearby_events,
               total_nearby_attendance = EXCLUDED.total_nearby_attendance,
               -- ...and the three that were missing from the list above as
               -- well, which is the other half of the same defect: a refreshed
               -- weekly row kept whatever enrichment had been written to it
               -- while events_observed beside it was reset to the honest false.
               nearest_event_attendance = EXCLUDED.nearest_event_attendance,
               nearest_event_distance_km = EXCLUDED.nearest_event_distance_km,
               nearest_event_type     = EXCLUDED.nearest_event_type,
               collected_at           = NOW()
             RETURNING (xmax = 0) AS inserted`,
            params
            );
            // The stamp commits with the rows, in this transaction and under this lock,
            // as the harvest's does (harvestVenueFilter.js).
            if (written.rows.length > 0) {
              await client.query('UPDATE ml_venues SET last_collected_at = NOW() WHERE id = $1', [venue.id]);
            }
            return written;
          });
          if (!res) {
            vanished = true;
          } else {
            // The old log said "168 rows inserted" for a run that inserted nothing, which
            // is the same class of untruth that let the missing unique index hide for so
            // long.
            venueRows = res.rows.length;
            venueNew = res.rows.filter((r) => r.inserted).length;
          }
        } catch (err) {
          console.error(`  Batch insert error: ${describeDbError(err)}`);
          insertFailed = true;
        }
      }

      if (vanished) {
        // The keeper of that id is collected on its own turn.
        console.warn(`  ml_venues ${venue.id} no longer holds ${claimedId} (retired or unmapped by the venue repair mid-run); forecast not stored`);
        skipped++;
        consecutiveErrors = 0;
        await sleep(1000);
        continue;
      }

      totalRows += venueRows;
      newRows += venueNew;
      console.log(`  ${venueRows} rows written (${venueNew} new, ${venueRows - venueNew} refreshed)`);

      // last_collected_at is a claim about DATA.
      if (insertFailed || venueRows === 0) {
        consecutiveErrors++;
        console.error(`  [NO ROWS WRITTEN ${consecutiveErrors}] ${venue.name}: `
          + 'last_collected_at left unset so a later pass can retry this venue');
        if (consecutiveErrors >= 10) {
          console.error('\n[ML:Weekly] Ten venues in a row wrote nothing. Stopping.');
          break;
        }
        // Deliberately NOT `continue`: the pacing sleep is below, and skipping
        // it would lift the rate limit exactly when the run is going wrong.
      } else {
        consecutiveErrors = 0;
      }

      // One call per second, a fifth of BestTime's stated 300 a minute.
      await sleep(1000);
    } catch (err) {
      if (err.fatal) {
        console.error(`  [FATAL] ${describeError(err)} — aborting run immediately`);
        break;
      }
      await stampFailedAsk(venue);
      // A 503 is BestTime asking for space, so it gets its OWN budget.
      const throttled = err && /503/.test(String(err.message || ''));
      if (throttled) {
        consecutiveThrottles++;
        console.error(`  [THROTTLED ${consecutiveThrottles}/40] waiting 60s`);
        if (consecutiveThrottles >= 40) {
          console.error('  40 consecutive throttles, BestTime is not letting us in, bailing');
          break;
        }
        await sleep(60000);
        continue;
      }
      // Per-venue errors must NOT kill the run. Log, count, sleep, continue.
      consecutiveErrors++;
      console.error(`  [PER-VENUE ERROR ${consecutiveErrors}] ${describeError(err)}`);
      if (consecutiveErrors >= 10) {
        console.error('  10 consecutive errors — bailing to avoid burning slots');
        break;
      }
      await sleep(2000);
    }
  }

  console.log(`\n[ML:Weekly] Done. ${totalRows} rows written `
    + `(${newRows} new, ${totalRows - newRows} refreshed in place). ${skipped} venues skipped.`);
  await pool.end();
}

async function run() {
  await collectWeekly();
}

module.exports = {
  run,
  bestTimeSlotToLocal,
  createdAfterFrom,
  maxCreditsFrom,
  newVenueCheck,
  selectionOptions,
  venueCalendar,
  requireSlotIndex,
  BESTTIME_DAY_START_HOUR,
  HOUR_AXIS_VENUE_LOCAL,
  WEEKLY_SLOT_INDEX,
};

// Allow direct execution
if (require.main === module) {
  run().catch(err => {
    console.error(`[ML:Weekly] Fatal error: ${describeError(err)}`);
    pool.end();
    process.exit(1);
  });
}
