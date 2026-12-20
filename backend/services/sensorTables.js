'use strict';
// What each table at a venue is doing, from the Flux box.

const pool = require('../config/database');
// Held as a module object, not destructured: tests replace pushAlways, and a
// destructured copy would keep calling the original.
const pushHelper = require('./pushHelper');
// The plan rule the table routes enforce, asked before a table alert too.
const venueEntitlements = require('./venueEntitlements');

const MAX_TABLES = 40;
const MAX_TABLE_NUMBER = 200;
const MAX_TABLE_PEOPLE = 30;
// The unit caps A at a day, so anything above it was not written by one.
const MAX_STATE_SECONDS = 86400;
const MIN_TABLE_SEATS = 1;
const MAX_TABLE_SEATS = 30;
// The contract's ceiling, and the pattern below is never asked to look at a megabyte.
const MAX_TABLES_LENGTH = 800;

// One entry, in canonical decimal only: no sign, no leading zero, no exponent, no space.
const TABLE_ENTRY = String.raw`[1-9]\d{0,2}:(?:0|[1-9]\d?):[fswc]:(?:0|[1-9]\d{0,4})(?::[1-9]\d?)?`;
const TABLES_SHAPE = new RegExp(`^${TABLE_ENTRY}(?:;${TABLE_ENTRY}){0,${MAX_TABLES - 1}}$`);

// The words the owner's dashboard is given for each letter, so no client has
// to carry the box's alphabet.
const STATE_WORDS = Object.freeze({ f: 'free', s: 'seated', w: 'waiting', c: 'needs_clearing' });

function parseTables(raw) {
  if (typeof raw !== 'string') return { ok: false, reason: 'not a string' };
  if (raw.length === 0) return { ok: false, reason: 'empty' };
  if (raw.length > MAX_TABLES_LENGTH) return { ok: false, reason: `longer than ${MAX_TABLES_LENGTH} characters` };
  if (!TABLES_SHAPE.test(raw)) return { ok: false, reason: 'not N:P:S:A entries joined by semicolons' };

  const tables = [];
  let previous = 0;
  for (const entry of raw.split(';')) {
    const [n, p, state, a, c] = entry.split(':');
    const number = Number(n);
    const people = Number(p);
    const seconds = Number(a);
    const seats = c === undefined ? null : Number(c);
    if (number > MAX_TABLE_NUMBER) return { ok: false, reason: `a table number above ${MAX_TABLE_NUMBER}` };
    // Strictly ascending is what makes the numbers unique, and a repeated
    // number would ask the state writer to set one row twice in one statement.
    if (number <= previous) return { ok: false, reason: 'table numbers not strictly ascending' };
    if (people > MAX_TABLE_PEOPLE) return { ok: false, reason: `a head count above ${MAX_TABLE_PEOPLE}` };
    if (seconds > MAX_STATE_SECONDS) return { ok: false, reason: `a state age above ${MAX_STATE_SECONDS} seconds` };
    if (seats !== null && (seats < MIN_TABLE_SEATS || seats > MAX_TABLE_SEATS)) {
      return { ok: false, reason: `a seat count outside ${MIN_TABLE_SEATS}-${MAX_TABLE_SEATS}` };
    }
    tables.push({ number, people, state, seconds, seats });
    previous = number;
  }
  return { ok: true, tables };
}

/** What the ingest makes of the field. */
function readTables(value, refusedByValidator) {
  if (refusedByValidator) {
    return { tables: null, ignored: `not one string of at most ${MAX_TABLES_LENGTH} characters` };
  }
  // Absent, or an explicit null: a unit with no table zones, or older firmware.
  if (value === undefined || value === null) return { tables: null, ignored: null };
  const parsed = parseTables(value);
  return parsed.ok ? { tables: parsed.tables, ignored: null } : { tables: null, ignored: parsed.reason };
}

/** The four counts stored on the reading, for the "tables in use by hour" chart. */
function tableCounts(tables) {
  if (!tables) return { tablesTotal: null, tablesOccupied: null, tablesWaiting: null, tablesToClear: null };
  let occupied = 0;
  let waiting = 0;
  let toClear = 0;
  for (const t of tables) {
    if (t.state === 's' || t.state === 'w') occupied += 1;
    if (t.state === 'w') waiting += 1;
    if (t.state === 'c') toClear += 1;
  }
  return { tablesTotal: tables.length, tablesOccupied: occupied, tablesWaiting: waiting, tablesToClear: toClear };
}

// Two log lines, each once an hour per key at most.
const NOTE_INTERVAL_MS = 60 * 60 * 1000;
const NOTE_MAX_KEYS = 1000;
const ignoredNotedAt = new Map();
const clashNotedAt = new Map();

// Whether a line may be written for `key` now, and the note that it was.
function noteOnceAnHour(notes, key, now) {
  const last = notes.get(key);
  if (last !== undefined && now - last < NOTE_INTERVAL_MS) return false;
  // Deleted and set again, so the map's own order stays oldest note first and
  // the bound below always drops the note that matters least.
  notes.delete(key);
  while (notes.size >= NOTE_MAX_KEYS) {
    notes.delete(notes.keys().next().value);
  }
  notes.set(key, now);
  return true;
}

function noteIgnoredTables(deviceId, reason, now = Date.now()) {
  if (!noteOnceAnHour(ignoredNotedAt, deviceId, now)) return false;
  // The reason, never the value: the value is whatever the device (or whoever
  // holds its key) chose to send, and a log line is not a place to replay it.
  console.warn(
    `Sensor ${deviceId}: a reading's tables value was ignored (${reason}). The reading was stored without it. `
    + 'Logged at most once an hour per device.'
  );
  return true;
}

/** Say that two units at a place report the same table number(s). */
function noteTableClash(placeId, clashes, now = Date.now()) {
  if (!noteOnceAnHour(clashNotedAt, placeId, now)) return false;
  const units = [...new Set(clashes.flatMap((c) => [c.shown, c.hidden]))].sort();
  const numbers = [...new Set(clashes.map((c) => c.table_no))].sort((a, b) => a - b);
  console.warn(
    `Venue ${placeId}: units ${units.join(', ')} report the same table number${numbers.length > 1 ? 's' : ''} `
    + `(${numbers.join(', ')}); the newer row is shown. Set TABLE_NUMBER_START on one box so they number apart. `
    + 'Logged at most once an hour per place.'
  );
  return true;
}

// One row per table, replaced by every live reading.
const TABLES_STALE_AFTER_MINUTES = 3;

const inFlight = new Set();

const TABLE_WRITE_LOCK_SQL = "SELECT pg_advisory_xact_lock(hashtext('sensor_tables:' || $1::text))";

const TABLE_STATES_SQL = `
  WITH reading AS (
    SELECT LEAST($3::timestamptz, NOW()) AS as_of
  ),
  incoming AS (
    SELECT t.table_no, t.people, t.state, t.seconds, t.seats
      FROM unnest($4::smallint[], $5::smallint[], $6::text[], $7::integer[], $8::smallint[])
           AS t(table_no, people, state, seconds, seats)
  ),
  gate AS (
    SELECT NOT EXISTS (
      SELECT 1 FROM sensor_table_states s, reading r
       WHERE s.sensor_device_id = $1::varchar AND s.updated_at > r.as_of
    ) AS fresh
  ),
  prior AS (
    SELECT s.table_no, s.state, s.updated_at FROM sensor_table_states s WHERE s.sensor_device_id = $1::varchar
  ),
  gone AS (
    DELETE FROM sensor_table_states s
     USING gate g
     WHERE g.fresh
       AND s.sensor_device_id = $1::varchar
       AND s.table_no <> ALL ($4::smallint[])
  ),
  saved AS (
    INSERT INTO sensor_table_states AS s
           (sensor_device_id, table_no, venue_place_id, people, state, state_since, updated_at, seats)
    SELECT $1::varchar, i.table_no, $2::varchar, i.people, i.state,
           r.as_of - i.seconds * INTERVAL '1 second', r.as_of, i.seats
      FROM incoming i, reading r, gate g
     WHERE g.fresh
    ON CONFLICT (sensor_device_id, table_no) DO UPDATE
       SET venue_place_id = EXCLUDED.venue_place_id,
           people = EXCLUDED.people,
           state = EXCLUDED.state,
           state_since = EXCLUDED.state_since,
           updated_at = EXCLUDED.updated_at,
           seats = COALESCE(EXCLUDED.seats, s.seats)
     WHERE s.updated_at <= EXCLUDED.updated_at
    RETURNING s.table_no, s.state, s.state_since
  )
  SELECT v.table_no, v.state, p.state AS prior_state, p.updated_at AS prior_updated_at,
         GREATEST(1, FLOOR(EXTRACT(EPOCH FROM (r.as_of - v.state_since)) / 60))::int AS minutes
    FROM saved v
   CROSS JOIN reading r
    LEFT JOIN prior p ON p.table_no = v.table_no
   ORDER BY v.table_no`;

// One row per seating (sensor_table_seatings, migration 131), written in the floor's
// transaction, after the floor, from the change each table made with this reading.
const TABLE_SEATINGS_SQL = `
  WITH reading AS (
    SELECT LEAST($3::timestamptz, NOW()) AS as_of
  ),
  incoming AS (
    SELECT t.table_no, t.prior_state, t.state, t.people, t.seconds, t.prior_updated_at
      FROM unnest($4::smallint[], $5::text[], $6::text[], $7::smallint[], $8::integer[], $9::timestamptz[])
           AS t(table_no, prior_state, state, people, seconds, prior_updated_at)
  ),
  moved AS (
    UPDATE sensor_table_seatings g
       SET left_at = GREATEST(g.seated_at, r.as_of)
      FROM reading r
     WHERE g.sensor_device_id = $1::varchar
       AND g.left_at IS NULL
       AND g.venue_place_id <> $2::varchar
    RETURNING g.id
  ),
  open_now AS (
    SELECT o.id, o.table_no
      FROM sensor_table_seatings o
     WHERE o.sensor_device_id = $1::varchar AND o.left_at IS NULL
       AND o.venue_place_id = $2::varchar
  ),
  opened AS (
    INSERT INTO sensor_table_seatings (sensor_device_id, table_no, venue_place_id, seated_at, party_max, waited)
    SELECT $1::varchar, i.table_no, $2::varchar,
           r.as_of - i.seconds * INTERVAL '1 second', i.people, i.state = 'w'
      FROM incoming i, reading r
     WHERE i.state IN ('s', 'w')
       AND NOT EXISTS (SELECT 1 FROM open_now o WHERE o.table_no = i.table_no)
    RETURNING id
  ),
  continued AS (
    UPDATE sensor_table_seatings g
       SET party_max = GREATEST(g.party_max, i.people),
           waited = g.waited OR i.state = 'w'
      FROM open_now o
      JOIN incoming i ON i.table_no = o.table_no
     WHERE g.id = o.id
       AND i.state IN ('s', 'w')
    RETURNING g.id
  ),
  closed AS (
    UPDATE sensor_table_seatings g
       SET left_at = GREATEST(g.seated_at, LEAST(
                              CASE WHEN i.state = 'c' THEN r.as_of - i.seconds * INTERVAL '1 second' ELSE r.as_of END,
                              COALESCE(i.prior_updated_at + INTERVAL '2 minutes', r.as_of))),
           cleared_at = CASE WHEN i.state = 'f'
                             THEN GREATEST(g.seated_at, LEAST(r.as_of, COALESCE(i.prior_updated_at + INTERVAL '2 minutes', r.as_of)))
                             ELSE g.cleared_at END
      FROM open_now o
     CROSS JOIN reading r
      LEFT JOIN incoming i ON i.table_no = o.table_no
     WHERE g.id = o.id
       AND (i.table_no IS NULL OR i.state IN ('f', 'c'))
    RETURNING g.id
  ),
  cleared AS (
    UPDATE sensor_table_seatings g
       SET cleared_at = r.as_of
      FROM reading r
     WHERE g.cleared_at IS NULL
       AND g.id IN (
         SELECT (SELECT c.id
                   FROM sensor_table_seatings c
                  WHERE c.sensor_device_id = $1::varchar
                    AND c.venue_place_id = $2::varchar
                    AND c.table_no = i.table_no
                    AND c.left_at IS NOT NULL
                  ORDER BY c.left_at DESC, c.id DESC
                  LIMIT 1)
           FROM incoming i
          WHERE i.prior_state = 'c' AND i.state = 'f')
    RETURNING g.id
  )
  SELECT (SELECT COUNT(*) FROM moved)::int AS moved,
         (SELECT COUNT(*) FROM opened)::int AS opened,
         (SELECT COUNT(*) FROM continued)::int AS continued,
         (SELECT COUNT(*) FROM closed)::int AS closed,
         (SELECT COUNT(*) FROM cleared)::int AS cleared`;

function seatingParams(device, tables, recordedAt, written) {
  const sent = new Map(tables.map((t) => [t.number, t]));
  const rows = written.map((w) => ({ ...sent.get(Number(w.table_no)), number: Number(w.table_no), prior: w.prior_state, priorUpdatedAt: w.prior_updated_at, state: w.state }));
  return [
    device.device_id,
    device.venue_place_id,
    recordedAt,
    rows.map((r) => r.number),
    rows.map((r) => (r.prior == null ? null : r.prior)),
    rows.map((r) => r.state),
    rows.map((r) => r.people),
    rows.map((r) => r.seconds),
    rows.map((r) => (r.priorUpdatedAt == null ? null : r.priorUpdatedAt)),
  ];
}

/** Write one live reading's tables, and the seatings they open, continue and close. */
async function storeTableStates(device, tables, recordedAt) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(TABLE_WRITE_LOCK_SQL, [device.device_id]);
    const { rows } = await client.query(TABLE_STATES_SQL, [
      device.device_id,
      device.venue_place_id,
      recordedAt,
      tables.map((t) => t.number),
      tables.map((t) => t.people),
      tables.map((t) => t.state),
      tables.map((t) => t.seconds),
      // null where the entry carried no seat count; the upsert keeps the old one.
      tables.map((t) => (t.seats === undefined ? null : t.seats)),
    ]);
    if (rows.length > 0) {
      await client.query('SAVEPOINT history');
      try {
        await client.query(TABLE_SEATINGS_SQL, seatingParams(device, tables, recordedAt, rows));
      } catch (err) {
        // The floor commits without this reading's history (THE HISTORY
        // above); the next reading carries on from the open seatings.
        await client.query('ROLLBACK TO SAVEPOINT history');
        console.error(`Table history for ${device.device_id} failed after the reading was stored; the floor was kept:`, err.message);
      }
    }
    await client.query('COMMIT');
    return rows;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// A live reading with no `tables` from a unit that has table rows.
const SILENT_UNIT_MINUTES = 10;
const SILENT_UNIT_SQL = `
  WITH gone AS (
    DELETE FROM sensor_table_states s
     WHERE s.sensor_device_id = $1::varchar
       AND s.updated_at < LEAST($2::timestamptz, NOW()) - ($3::int * INTERVAL '1 minute')
    RETURNING s.table_no, s.updated_at
  )
  UPDATE sensor_table_seatings g
     SET left_at = GREATEST(g.seated_at, LEAST($2::timestamptz, NOW(), gone.updated_at + INTERVAL '2 minutes'))
    FROM gone
   WHERE g.sensor_device_id = $1::varchar
     AND g.table_no = gone.table_no
     AND g.left_at IS NULL`;

/**
 * Forget a unit's table rows once a live reading without tables finds them older than
 * SILENT_UNIT_MINUTES.
 */
function applySilentReading(device, recordedAt) {
  const lastWrite = device.tables_updated_at;
  if (!lastWrite) return null;
  const asOf = Math.min(new Date(recordedAt).getTime(), Date.now());
  if (new Date(lastWrite).getTime() >= asOf - SILENT_UNIT_MINUTES * 60 * 1000) return null;
  const run = (async () => {
    await pool.query(SILENT_UNIT_SQL, [device.device_id, recordedAt, SILENT_UNIT_MINUTES]);
  })().catch((err) => {
    console.error(`Table states for ${device.device_id} could not be forgotten after the reading was stored:`, err.message);
  });
  inFlight.add(run);
  run.then(() => inFlight.delete(run));
  return run;
}

// A table that stays waiting across fifty readings is told once, not fifty times.
//
// Claimed in push_debounce, not a Map: a Map is per process, so it is empty
// after every deploy and a second server instance would keep a copy of its
// own, each allowing an alert of its own. sweepPushMaintenance keeps a row
// there for an hour, longer than the window, so the window and the table
// agree. Claimed only once every refusal (no push service, no verified owner,
// the switch off, no Roost) has passed, so a refused alert does not burn it.
const ALERT_STATES = new Set(['w', 'c']);
const TABLE_ALERT_WINDOW_MINUTES = 15;
const TABLE_ALERT_VENUE_WINDOW_MINUTES = 2;
const TABLE_ALERT_MAX_AGE_MS = TABLES_STALE_AFTER_MINUTES * 60 * 1000;
const TABLE_ALERT_CLAIM_SQL = `
  INSERT INTO push_debounce (debounce_key, sent_at)
  VALUES ($1, NOW())
  ON CONFLICT (debounce_key) DO UPDATE
     SET sent_at = NOW()
   WHERE push_debounce.sent_at < NOW() - ($2::int * INTERVAL '1 minute')
  RETURNING debounce_key`;

// One row at most: the partial unique index on venue_profiles allows a single
// VERIFIED claim per place.
const VENUE_OWNER_SQL = `
  SELECT user_id, notification_prefs
    FROM venue_profiles
   WHERE google_place_id = $1 AND verified = true
   LIMIT 1`;

// Absent means on, false means off. A value that is not an object (a legacy
// row) is "never touched", which is on, the same as an empty object.
function wantsTableAlerts(prefs) {
  if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) return true;
  return prefs.tables !== false;
}

// The copy, exactly. `minutes` is whole minutes since the party arrived (the
// seated timer the unit keeps for s and w), never less than 1.
function tableAlertCopy(change) {
  const title = `Table ${change.table_no}`;
  if (change.state === 'w') {
    const minutes = Math.max(1, Math.floor(Number(change.minutes)) || 1);
    return { title, body: `Seated ${minutes} min and nobody has stopped by yet.` };
  }
  return { title, body: "The party left and the table hasn't been cleared." };
}

// The tables in a write that changed INTO a state worth telling the owner about.
function alertWorthy(written) {
  return written.filter((r) => r.prior_state != null && r.prior_state !== r.state && ALERT_STATES.has(r.state));
}

// Whether a reading is recent enough to alert from (ONLY FROM A RECENT READING
// above). A stamp a little ahead of this clock is recent.
function recentEnoughToAlert(recordedAt, now = Date.now()) {
  return now - new Date(recordedAt).getTime() <= TABLE_ALERT_MAX_AGE_MS;
}

async function alertOwner(device, changes) {
  try {
    // No push service, no work: nothing is read and no claim is spent on a push
    // that cannot go anywhere.
    if (!pushHelper.isPushConfigured()) return;
    const owner = await pool.query(VENUE_OWNER_SQL, [device.venue_place_id]);
    if (owner.rows.length === 0) return;
    const { user_id: ownerId, notification_prefs: prefs } = owner.rows[0];
    if (!wantsTableAlerts(prefs)) return;
    const plan = await venueEntitlements.checkVenueTier(ownerId, 'pro');
    if (!plan.ok) return;

    const venueKey = `table_alert:venue:${device.venue_place_id}`;
    for (const change of changes) {
      let spentTheVenueWindow = false;
      try {
        const key = `table_alert:${device.device_id}:${change.table_no}:${change.state}`;
        const claim = await pool.query(TABLE_ALERT_CLAIM_SQL, [key, TABLE_ALERT_WINDOW_MINUTES]);
        if (claim.rowCount === 0) continue;
        // The venue's one push per window. Refused: the rest of this reading
        // would be refused by the same row, so nothing more is tried.
        const venue = await pool.query(TABLE_ALERT_CLAIM_SQL, [venueKey, TABLE_ALERT_VENUE_WINDOW_MINUTES]);
        if (venue.rowCount === 0) return;
        spentTheVenueWindow = true;
        const { title, body } = tableAlertCopy(change);
        await pushHelper.pushAlways(ownerId, title, body, {
          type: 'table_alert',
          table: String(change.table_no),
          state: STATE_WORDS[change.state],
        });
      } catch (err) {
        console.error(`Table alert for ${device.device_id} table ${change.table_no} failed:`, err.message);
      }
      // Sent or not, the window went to this table; the rest are on the
      // dashboard.
      if (spentTheVenueWindow) return;
    }
  } catch (err) {
    console.error(`Table alerts for ${device.device_id} failed:`, err.message);
  }
}

/**
 * Apply a stored live reading's tables to the floor, then, if the reading is recent,
 * alert the owner about any table that changed into waiting or needs clearing.
 */
function applyTableReading(device, tables, recordedAt) {
  const run = (async () => {
    const written = await storeTableStates(device, tables, recordedAt);
    if (!recentEnoughToAlert(recordedAt)) return;
    const changes = alertWorthy(written);
    if (changes.length > 0) await alertOwner(device, changes);
  })().catch((err) => {
    console.error(`Table states for ${device.device_id} failed after the reading was stored:`, err.message);
  });
  inFlight.add(run);
  run.then(() => inFlight.delete(run));
  return run;
}

module.exports = {
  MAX_TABLES,
  MAX_TABLE_NUMBER,
  MAX_TABLE_PEOPLE,
  MAX_STATE_SECONDS,
  MIN_TABLE_SEATS,
  MAX_TABLE_SEATS,
  MAX_TABLES_LENGTH,
  STATE_WORDS,
  parseTables,
  readTables,
  tableCounts,
  noteIgnoredTables,
  noteTableClash,
  applyTableReading,
  applySilentReading,
  SILENT_UNIT_MINUTES,
  wantsTableAlerts,
  tableAlertCopy,
  TABLE_ALERT_WINDOW_MINUTES,
  TABLE_ALERT_VENUE_WINDOW_MINUTES,
  TABLE_ALERT_MAX_AGE_MS,
  TABLES_STALE_AFTER_MINUTES,
  // Test seams: the log throttles are process-global state, and the floor is
  // written after the answer.
  _resetIgnoredNotes: () => { ignoredNotedAt.clear(); clashNotedAt.clear(); },
  _settled: () => Promise.allSettled([...inFlight]),
};
