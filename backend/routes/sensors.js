const express = require('express');
const crypto = require('crypto');
const { body, param, query, validationResult } = require('express-validator');
const pool = require('../config/database');
const { authenticate } = require('../middleware/auth');
// Shape before content — see validators/shape.js. Nothing a sensor sends is
// ever legitimately structured.
const { scalarOnly } = require('../validators/shape');
// Table monitoring: the `tables` string a reading may carry, and what is done with it.
const {
  MAX_TABLES_LENGTH, readTables, tableCounts, noteIgnoredTables, applyTableReading, applySilentReading,
} = require('../services/sensorTables');
const tableHistory = require('../services/tableHistory');
// Dropped, never refused, like `tables`; the contract is at the top of that file.
const sensorCameraLooks = require('../services/sensorCameraLooks');
// The table routes are a Roost feature, gated the way requireVenueTier gates.
const { checkVenueTier } = require('../services/venueEntitlements');

const router = express.Router();

// The Pi is untrusted hardware: it sits in a bar, on someone else's wifi, and anyone who
// walks off with it owns its API key.

// One IR beam break per ~500ms is the physical ceiling of the hardware, so even a 60s
// interval cannot honestly produce more than ~120.
const MAX_IR_PER_READING = 10000;
// A doorway sensor sees a doorway, not a stadium.
const MAX_THERMAL = 1000;
// 140 dB is a jet engine at 30m. The client clamps to the same ceiling.
const MAX_NOISE_DB = 140;
// The occupancy estimate (people inside now, and the plausible range around it) is worked
// out on the device from the doorway in/out count and the thermal count.
const MAX_OCCUPANCY = 5000;
// Typical stay, from Little's law on the device. A day is the ceiling; the
// device sends null, not 0, when too few people arrived to say.
const MIN_DWELL_MINUTES = 1;
const MAX_DWELL_MINUTES = 1440;
// How far back a device may backfill after an outage.
const MAX_BACKFILL_HOURS = 48;
// Tolerance for a device clock running slightly ahead of ours.
const MAX_CLOCK_SKEW_MS = 2 * 60 * 1000;
// A reading older than this is a backfill (buffer flush), not a live push.
const BACKFILL_THRESHOLD_MS = 60 * 1000;
// How recent a row must be to be served as the venue's live occupancy by GET
// /:placeId/current.
const CURRENT_READING_MAX_AGE_MINUTES = 15;
const CURRENT_READING_MAX_AGE_MS = CURRENT_READING_MAX_AGE_MINUTES * 60 * 1000;
// Minimum spacing between accepted rows from one device that could move the live figure.
const MIN_LIVE_GAP_SECONDS = 2;
// A key longer than this is not one of ours; don't hand it to the database.
const MAX_API_KEY_LENGTH = 512;

// A presented key that even LOOKS like a stored digest is never compared as a literal —
// see the note in findDeviceByApiKey.
const DIGEST_FORM = /^sha256:/i;

// The whole ingest is one statement, because every statement is a network round trip and
// the database is not on this machine.
const INGEST_SQL = `
  WITH device AS (
    SELECT id, device_id, venue_place_id, is_active
      FROM sensor_devices
     WHERE api_key = $1 OR api_key = $2
     LIMIT 1
  ),
  writer AS (
    SELECT id, device_id, venue_place_id
      FROM device
     WHERE is_active
       AND $3::boolean
       AND ($4::varchar IS NULL OR device_id = $4::varchar)
  ),
  dup AS (
    SELECT v.recorded_at
      FROM venue_sensor_data v, writer w
     WHERE $5::boolean
       AND v.sensor_device_id = w.device_id
       AND v.recorded_at = $6::timestamptz
     LIMIT 1
  ),
  touch AS (
    UPDATE sensor_devices s
       SET last_seen_at = NOW()
      FROM writer w
     WHERE s.id = w.id
       AND (EXISTS (SELECT 1 FROM dup)
            OR NOT $7::boolean
            OR s.last_seen_at IS NULL
            OR s.last_seen_at <= NOW() - $8::interval)
    RETURNING s.id
  ),
  ins AS (
    INSERT INTO venue_sensor_data
      (venue_place_id, ir_beam_count, thermal_headcount, noise_db, sensor_device_id, recorded_at,
       occupancy, occupancy_low, occupancy_high, dwell_minutes,
       tables_total, tables_occupied, tables_waiting, tables_to_clear)
    SELECT w.venue_place_id, $9::integer, $10::integer, $11::numeric, w.device_id,
           COALESCE($6::timestamptz, NOW()),
           $12::integer, $13::integer, $14::integer, $15::integer,
           $16::integer, $17::integer, $18::integer, $19::integer
      FROM writer w
     WHERE NOT EXISTS (SELECT 1 FROM dup)
       AND (NOT $7::boolean OR EXISTS (SELECT 1 FROM touch))
    ON CONFLICT (sensor_device_id, recorded_at) DO NOTHING
    RETURNING recorded_at
  ),
  raced AS (
    SELECT COALESCE($6::timestamptz, NOW()) AS recorded_at
      FROM writer
     WHERE NOT EXISTS (SELECT 1 FROM dup)
       AND (NOT $7::boolean OR EXISTS (SELECT 1 FROM touch))
       AND NOT EXISTS (SELECT 1 FROM ins)
  )
  SELECT d.id, d.device_id, d.venue_place_id, d.is_active,
         COALESCE((SELECT recorded_at FROM dup), (SELECT recorded_at FROM raced)) AS duplicate_of,
         (SELECT recorded_at FROM ins) AS recorded_at,
         (SELECT MAX(t.updated_at) FROM sensor_table_states t WHERE t.sensor_device_id = d.device_id) AS tables_updated_at
    FROM device d`;

// What the statement is told when this request must not write: nothing but the
// key. The guard interval is still a real interval so $8 always binds cleanly.
const NO_FILING = null;

function ingestParams(digest, legacy, filing) {
  const gap = `${MIN_LIVE_GAP_SECONDS} seconds`;
  if (!filing) {
    return [digest, legacy, false, null, false, null, false, gap, null, null, null, null, null, null, null,
      null, null, null, null];
  }
  return [
    digest, legacy, true,
    filing.claimedDeviceId,
    filing.clientSupplied,
    filing.recordedAt,
    filing.affectsLiveFigure,
    gap,
    filing.irBeamCount,
    filing.thermalHeadcount,
    filing.noiseDb,
    filing.occupancy,
    filing.occupancyLow,
    filing.occupancyHigh,
    filing.dwellMinutes,
    filing.tablesTotal,
    filing.tablesOccupied,
    filing.tablesWaiting,
    filing.tablesToClear,
  ];
}

// Every other field is judged exactly as before.
function setTablesAside(result) {
  const all = result.array();
  const errors = all.filter((e) => !(e.location === 'body' && e.path === 'tables'));
  return { errors, tablesRefused: errors.length !== all.length };
}

// An absent optional field is null, never undefined: node-postgres binds both
// as NULL, but the parameter array is what the tests pin.
const intOrNull = (v) => (v === undefined || v === null || v === '' ? null : Number(v));

/** The occupancy estimate as it will be stored. */
function occupancyEstimate(b) {
  const occupancy = intOrNull(b.occupancy);
  let low = intOrNull(b.occupancy_low);
  let high = intOrNull(b.occupancy_high);
  const unusable = occupancy === null
    || (low !== null && low > occupancy)
    || (high !== null && occupancy > high);
  if (unusable) { low = null; high = null; }
  return { occupancy, occupancyLow: low, occupancyHigh: high, dwellMinutes: intOrNull(b.dwell_minutes) };
}

/**
 * Look up a sensor device by presented API key, and, when the handler passes a `filing`,
 * file that reading in the same statement (see INGEST_SQL above).
 */
async function findDeviceByApiKey(apiKey, filing = NO_FILING) {
  const digest = 'sha256:' + crypto.createHash('sha256').update(apiKey, 'utf8').digest('hex');
  // Same parameter twice when the legacy branch is withdrawn, so the statement
  // keeps one shape and one plan — a bad key still costs what a good one costs.
  const legacy = DIGEST_FORM.test(apiKey) ? digest : apiKey;
  const result = await pool.query(INGEST_SQL, ingestParams(digest, legacy, filing));
  return result.rows[0] || null;
}

// The live broadcast, run AFTER the response has been written.
function broadcastReading(req, device, body, filing, recordedAt) {
  try {
    const io = req.app.get('io');
    if (!io) return;
    io.to(`venue:${device.venue_place_id}`).emit('venue_sensor_update', {
      venue_place_id: device.venue_place_id,
      ir_beam_count: body.ir_beam_count,
      thermal_headcount: body.thermal_headcount,
      noise_db: body.noise_db,
      // What was STORED, not what was sent: a band dropped as out of order
      // must not reach the venue card through the live push either.
      occupancy: filing.occupancy,
      occupancy_low: filing.occupancyLow,
      occupancy_high: filing.occupancyHigh,
      dwell_minutes: filing.dwellMinutes,
      recorded_at: recordedAt,
    });
  } catch (err) {
    console.error('Sensor broadcast failed after the reading was stored:', err.message);
  }
}

/** Resolve the timestamp a reading should be filed under. */
function resolveRecordedAt(raw, nowMs) {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, recordedAt: null, clientSupplied: false };
  }
  // This is the time-forgery guard, so it settles its own input rather than trusting the
  // chain in front of it to have done so.
  if (typeof raw !== 'string') {
    return { ok: false, reason: 'recorded_at is not a usable timestamp' };
  }
  const parsed = Date.parse(raw);
  if (Number.isNaN(parsed)) {
    return { ok: false, reason: 'recorded_at is not a usable timestamp' };
  }
  if (parsed > nowMs + MAX_CLOCK_SKEW_MS) {
    return { ok: false, reason: 'recorded_at is in the future; check the device clock' };
  }
  if (parsed < nowMs - MAX_BACKFILL_HOURS * 3600 * 1000) {
    return { ok: false, reason: `recorded_at is more than ${MAX_BACKFILL_HOURS}h old` };
  }
  return { ok: true, recordedAt: new Date(parsed), clientSupplied: true };
}

// POST /api/sensors/data
// Pi sensor unit pushes a reading. Auth via x-api-key header (NOT JWT).
//
// `ir_beam_count: [10]` satisfies isInt, `noise_db: ["85.5"]` satisfies isFloat,
// `recorded_at: ["2026-…"]` satisfies isISO8601. The value then stays an array
// in req.body and node-postgres serialises it as an array literal against
// INTEGER / DECIMAL(5,2) columns — 22P02, a 500 on the one endpoint whose whole
// job is to keep answering while a Pi in a bar retries. Worse for the model:
// resolveRecordedAt's guards below all run on `raw`, and Date.parse(["…"])
// stringifies, so the clock rules were reading a shape they were never written
// for. Shape first, on every field.
router.post('/data',
  scalarOnly(body('ir_beam_count'), 'ir_beam_count').isInt({ min: 0, max: MAX_IR_PER_READING })
    .withMessage(`ir_beam_count must be an integer 0-${MAX_IR_PER_READING}`),
  scalarOnly(body('thermal_headcount'), 'thermal_headcount').isInt({ min: 0, max: MAX_THERMAL })
    .withMessage(`thermal_headcount must be 0-${MAX_THERMAL}`),
  scalarOnly(body('noise_db'), 'noise_db').isFloat({ min: 0, max: MAX_NOISE_DB })
    .withMessage(`noise_db must be 0-${MAX_NOISE_DB}`),
  // A device with no clock must never be refused; that is the whole reason the field is
  // optional.
  scalarOnly(body('recorded_at').optional({ nullable: true, checkFalsy: true }), 'recorded_at').isISO8601()
    .withMessage('recorded_at must be an ISO 8601 timestamp'),
  body('device_id').optional({ nullable: true }).isString().isLength({ min: 1, max: 100 })
    .withMessage('device_id must be 1-100 characters'),
  scalarOnly(body('dry_run').optional({ nullable: true }), 'dry_run').isBoolean().withMessage('dry_run must be a boolean'),
  // The occupancy estimate: optional and nullable, because older firmware sends none of
  // it and newer firmware sends null for what it cannot yet say.
  scalarOnly(body('occupancy').optional({ nullable: true }), 'occupancy').isInt({ min: 0, max: MAX_OCCUPANCY })
    .withMessage(`occupancy must be an integer 0-${MAX_OCCUPANCY}`),
  scalarOnly(body('occupancy_low').optional({ nullable: true }), 'occupancy_low').isInt({ min: 0, max: MAX_OCCUPANCY })
    .withMessage(`occupancy_low must be an integer 0-${MAX_OCCUPANCY}`),
  scalarOnly(body('occupancy_high').optional({ nullable: true }), 'occupancy_high').isInt({ min: 0, max: MAX_OCCUPANCY })
    .withMessage(`occupancy_high must be an integer 0-${MAX_OCCUPANCY}`),
  scalarOnly(body('dwell_minutes').optional({ nullable: true }), 'dwell_minutes')
    .isInt({ min: MIN_DWELL_MINUTES, max: MAX_DWELL_MINUTES })
    .withMessage(`dwell_minutes must be an integer ${MIN_DWELL_MINUTES}-${MAX_DWELL_MINUTES}`),
  // Table monitoring: one string, shape first like every field here.
  scalarOnly(body('tables').optional({ nullable: true }), 'tables').isString()
    .isLength({ max: MAX_TABLES_LENGTH })
    .withMessage(`tables must be a string of at most ${MAX_TABLES_LENGTH} characters`),
  async (req, res) => {
    try {
      const apiKey = req.headers['x-api-key'];
      if (!apiKey || typeof apiKey !== 'string') {
        return res.status(401).json({ error: 'Missing x-api-key header' });
      }
      if (apiKey.length > MAX_API_KEY_LENGTH) {
        return res.status(401).json({ error: 'Invalid API key' });
      }

      // None of it is REPORTED yet: the order in which refusals are answered is unchanged
      // and starts after the statement, with authentication.
      const { errors, tablesRefused } = setTablesAside(validationResult(req));
      const claimedDeviceId = req.body.device_id;
      // Parsed only once the rest of the body has passed: a body that is about
      // to be refused stores nothing, tables included.
      const tableField = errors.length === 0
        ? readTables(req.body.tables, tablesRefused)
        : { tables: null, ignored: null };
      // The camera's looks, the same way: parsed only for a body that passed,
      // and a bad list or entry is dropped, never a 400.
      const lookField = errors.length === 0
        ? sensorCameraLooks.readCameraLooks(req.body.camera_looks, Date.now())
        : { looks: null, ignored: null };

      // The key, the activation and the device_id are still checked, so this still
      // answers the only question the installer is asking.
      const dryRun = req.body.dry_run === true || req.body.dry_run === 'true'
        || req.body.dry_run === 1 || req.body.dry_run === '1';

      const nowMs = Date.now();
      // Only a body that passed validation is resolved: this is the
      // time-forgery guard and it is only ever handed a settled shape.
      const stamp = errors.length === 0 ? resolveRecordedAt(req.body.recorded_at, nowMs) : null;

      // isBackfill: do subscribers hear about it (60 seconds)? affectsLiveFigure: will
      // GET /:placeId/current serve it (15 minutes)?
      let filing = NO_FILING;
      if (errors.length === 0 && !dryRun && stamp.ok
          // A device_id that is present but not a string can never be this
          // device's own, so it is refused below and must not write.
          && (!claimedDeviceId || typeof claimedDeviceId === 'string')) {
        const { recordedAt, clientSupplied } = stamp;
        filing = {
          claimedDeviceId: claimedDeviceId || null,
          clientSupplied,
          recordedAt,
          isBackfill: clientSupplied && recordedAt.getTime() < nowMs - BACKFILL_THRESHOLD_MS,
          affectsLiveFigure: !clientSupplied
            || recordedAt.getTime() > nowMs - CURRENT_READING_MAX_AGE_MS,
          irBeamCount: req.body.ir_beam_count,
          thermalHeadcount: req.body.thermal_headcount,
          noiseDb: req.body.noise_db,
          ...occupancyEstimate(req.body),
          tables: tableField.tables,
          ...tableCounts(tableField.tables),
        };
      }

      // Authenticate before reporting validation errors, so an unauthenticated caller
      // cannot use this endpoint to probe what shape a reading takes.
      const device = await findDeviceByApiKey(apiKey, filing);
      if (!device) return res.status(401).json({ error: 'Invalid API key' });
      if (!device.is_active) return res.status(403).json({ error: 'Device deactivated' });

      if (errors.length > 0) return res.status(400).json({ error: errors[0].msg });

      if (req.body.device_id && req.body.device_id !== device.device_id) {
        // Strip control characters before logging an attacker-supplied string:
        // a newline in here would let the caller forge extra log lines.
        const claimed = String(req.body.device_id).replace(/[^\x20-\x7e]/g, '?').slice(0, 100);
        console.error(
          `Sensor device_id mismatch: key belongs to ${device.device_id}, payload claimed ${claimed}`
        );
        return res.status(403).json({ error: 'device_id does not match this API key' });
      }

      if (dryRun) {
        return res.status(200).json({ success: true, dry_run: true, device_id: device.device_id });
      }

      if (!stamp.ok) return res.status(400).json({ error: stamp.reason });

      // Every refusal above wrote nothing: each one is also a reason `filing` stayed
      // empty or `writer` matched no row.
      if (device.duplicate_of) {
        return res.status(201).json({ success: true, recorded_at: device.duplicate_of, duplicate: true });
      }

      if (!device.recorded_at) {
        // Nothing was written and it was not a duplicate, which only the flood
        // guard can cause, and only on a row the app would show as current.
        if (!filing.affectsLiveFigure) {
          throw new Error('sensor ingest wrote nothing for an unthrottled reading');
        }
        // Say HOW LONG, in the header and in the body.
        res.set('Retry-After', String(MIN_LIVE_GAP_SECONDS));
        return res.status(429).json({
          error: 'Readings are arriving too fast for this device',
          retry_after_seconds: MIN_LIVE_GAP_SECONDS,
        });
      }

      // The reading is stored and committed; answer now.
      res.status(201).json({ success: true, recorded_at: device.recorded_at });

      // Only a live reading is "what is happening now".
      if (!filing.isBackfill) broadcastReading(req, device, req.body, filing, device.recorded_at);

      // The live floor, for the venue's owner. Same window as the live figure
      // (affectsLiveFigure, not isBackfill): a reading /current would serve is
      // the newest word on the tables too, and an older one is history. Not
      // awaited, never throws: both calls log their own failures, and the
      // device already has its answer. Nothing of it reaches the public
      // broadcast above; venue:{placeId} is a room anyone can join. A live
      // reading with no tables string is a word on the floor as well: silence
      // long enough forgets the unit's rows (SILENCE in sensorTables.js). A
      // string that was sent and ignored is not silence, it is the bug the
      // log names below, and the rows stay.
      if (filing.affectsLiveFigure) {
        if (filing.tables) applyTableReading(device, filing.tables, device.recorded_at);
        else if (!tableField.ignored) applySilentReading(device, device.recorded_at);
      }

      if (tableField.ignored) {
        try {
          noteIgnoredTables(device.device_id, tableField.ignored);
        } catch (err) {
          console.error('Sensor tables note failed after the reading was stored:', err.message);
        }
      }

      // The camera's looks, for any reading newly stored (backfill included: a look is
      // history wherever it lands).
      if (lookField.looks) sensorCameraLooks.storeCameraLooks(device, lookField.looks);
      if (lookField.ignored) {
        try {
          sensorCameraLooks.noteIgnoredCameraLooks(device.device_id, lookField.ignored);
        } catch (err) {
          console.error('Sensor camera looks note failed after the reading was stored:', err.message);
        }
      }
    } catch (err) {
      console.error('Sensor data ingest error:', err);
      res.status(500).json({ error: 'Failed to ingest sensor data' });
    }
  }
);

// A reading is only "current" if it is recent.

router.get('/:placeId/current',
  authenticate,
  param('placeId').isString().isLength({ min: 1, max: 255 }).withMessage('placeId required'),
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });

      const { placeId } = req.params;

      const reading = await pool.query(
        `SELECT venue_place_id, ir_beam_count, thermal_headcount, noise_db,
                occupancy, occupancy_low, occupancy_high, dwell_minutes,
                sensor_device_id, recorded_at
           FROM venue_sensor_data
          WHERE venue_place_id = $1
            AND recorded_at > NOW() - INTERVAL '1 minute' * $2
          ORDER BY recorded_at DESC
          LIMIT 1`,
        [placeId, CURRENT_READING_MAX_AGE_MINUTES]
      );

      // COUNT(DISTINCT user_id): one account checking in repeatedly must not
      // inflate the public "check-ins in the last hour" occupancy signal.
      const checkins = await pool.query(
        `SELECT COUNT(DISTINCT user_id)::int AS count
         FROM venue_checkins
         WHERE venue_place_id = $1 AND user_id IS NOT NULL AND created_at > NOW() - INTERVAL '1 hour'`,
        [placeId]
      );

      res.json({
        sensor_data: reading.rows[0] || null,
        recent_checkins: checkins.rows[0]?.count || 0,
      });
    } catch (err) {
      console.error('Get current sensor data error:', err);
      res.status(500).json({ error: 'Failed to fetch sensor data' });
    }
  }
);

// AVG skips NULLs, so an hour in which only some readings carried an estimate averages
// those, and an hour with none reads NULL (the app then charts thermal for it).
router.get('/:placeId/history',
  authenticate,
  param('placeId').isString().isLength({ min: 1, max: 255 }).withMessage('placeId required'),
  query('hours').optional().isInt({ min: 1, max: 168 }).withMessage('hours must be 1-168'),
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });

      const { placeId } = req.params;
      const hours = parseInt(req.query.hours, 10) || 24;

      const result = await pool.query(
        `SELECT
           date_trunc('hour', recorded_at) AS recorded_at,
           ROUND(AVG(thermal_headcount))::int AS thermal_headcount,
           LEAST(SUM(ir_beam_count), 2147483647)::int AS ir_beam_count,
           ROUND(AVG(noise_db)::numeric, 2) AS noise_db,
           ROUND(AVG(occupancy))::int AS occupancy,
           ROUND(AVG(occupancy_low))::int AS occupancy_low,
           ROUND(AVG(occupancy_high))::int AS occupancy_high,
           ROUND(AVG(dwell_minutes))::int AS dwell_minutes,
           COUNT(*)::int AS sample_count,
           -- [sum, non-null count] per averaged figure. A live reading is
           -- folded into this hour on the client (frontend/src/lib/
           -- sensorHistory.js); from the rounded average and the row count it
           -- drifted (every fold rounded away a steady change) and divided by
           -- readings that carried no value for that figure.
           json_build_object(
             'thermal_headcount', json_build_array(SUM(thermal_headcount), COUNT(thermal_headcount)),
             'noise_db', json_build_array(SUM(noise_db), COUNT(noise_db)),
             'occupancy', json_build_array(SUM(occupancy), COUNT(occupancy)),
             'occupancy_low', json_build_array(SUM(occupancy_low), COUNT(occupancy_low)),
             'occupancy_high', json_build_array(SUM(occupancy_high), COUNT(occupancy_high)),
             'dwell_minutes', json_build_array(SUM(dwell_minutes), COUNT(dwell_minutes))
           ) AS totals
         FROM venue_sensor_data
         WHERE venue_place_id = $1
           AND recorded_at >= NOW() - INTERVAL '1 hour' * $2
         GROUP BY date_trunc('hour', recorded_at)
         ORDER BY recorded_at ASC`,
        [placeId, hours]
      );

      res.json({ readings: result.rows });
    } catch (err) {
      console.error('Get sensor history error:', err);
      res.status(500).json({ error: 'Failed to fetch sensor history' });
    }
  }
);

// GET /api/sensors/:placeId/status: is the hardware at this venue alive?
router.get('/:placeId/status',
  authenticate,
  param('placeId').isString().isLength({ min: 1, max: 255 }).withMessage('placeId required'),
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });

      const { placeId } = req.params;

      // venue_profiles.user_id is UNIQUE (migration 001), so this is one row at most and
      // it is the caller's own claim on this place_id.
      const owns = await pool.query(
        'SELECT 1 FROM venue_profiles WHERE user_id = $1 AND google_place_id = $2 AND verified = true LIMIT 1',
        [req.user.id, placeId]
      );
      if (owns.rows.length === 0) {
        return res.status(403).json({ error: 'Sensor status is for the verified owner of this venue.' });
      }

      // api_key is never selected here, in either form.
      const devices = await pool.query(
        `SELECT device_id, device_name, is_active, last_seen_at, deployed_at,
                FLOOR(EXTRACT(EPOCH FROM (NOW() - last_seen_at)))::int AS seconds_since_last_seen,
                (last_seen_at IS NOT NULL
                  AND last_seen_at > NOW() - INTERVAL '1 minute' * $2) AS online
           FROM sensor_devices
          WHERE venue_place_id = $1
          ORDER BY device_id ASC`,
        [placeId, CURRENT_READING_MAX_AGE_MINUTES]
      );

      res.json({
        devices: devices.rows,
        // The window the app's own occupancy card uses, so a client never has
        // to hardcode a second copy of it and watch the two drift apart.
        online_within_minutes: CURRENT_READING_MAX_AGE_MINUTES,
      });
    } catch (err) {
      console.error('Get sensor status error:', err);
      res.status(500).json({ error: 'Failed to fetch sensor status' });
    }
  }
);

// None of them returns anything about a person.

// The /status gate, shared by both table routes: is the caller's claim on this place a
// VERIFIED one.
async function isVerifiedOwner(callerId, placeId) {
  const owns = await pool.query(
    'SELECT 1 FROM venue_profiles WHERE user_id = $1 AND google_place_id = $2 AND verified = true LIMIT 1',
    [callerId, placeId]
  );
  return owns.rows.length > 0;
}

const NOT_THE_OWNER = { error: 'Table monitoring is for the verified owner of this venue.' };

// The Tables tab is a Roost feature, and a gate that lives only in the dashboard is one
// any client can walk past, so these routes ask too.
const HAS_TABLES_SQL = `SELECT 1 FROM sensor_table_states WHERE venue_place_id = $1 LIMIT 1`;

// Resolves to null when the caller may read tables, or to the 403 body.
async function tablesPlanRefusal(callerId, placeId) {
  const plan = await checkVenueTier(callerId, 'pro');
  if (plan.ok) return null;
  if (plan.unavailable) return plan.body;
  const has = await pool.query(HAS_TABLES_SQL, [placeId]);
  return { ...plan.body, has_tables: has.rows.length > 0 };
}

// Resolves to true when the handler may go on; otherwise the refusal has been written.
async function ownerMayReadTables(req, res) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    res.status(400).json({ error: errors.array()[0].msg });
    return false;
  }
  const { placeId } = req.params;
  if (!(await isVerifiedOwner(req.user.id, placeId))) {
    res.status(403).json(NOT_THE_OWNER);
    return false;
  }
  const refusal = await tablesPlanRefusal(req.user.id, placeId);
  if (refusal) {
    res.status(403).json(refusal);
    return false;
  }
  return true;
}

// Every owner table route names its place the same way.
const placeIdParam = () => param('placeId').isString().isLength({ min: 1, max: 255 }).withMessage('placeId required');

// GET /api/sensors/:placeId/tables: what each table is doing now.
router.get('/:placeId/tables',
  authenticate,
  placeIdParam(),
  async (req, res) => {
    try {
      if (!(await ownerMayReadTables(req, res))) return;
      res.json(await tableHistory.ownerFloor(req.params.placeId));
    } catch (err) {
      console.error('Get table floor error:', err);
      res.status(500).json({ error: 'Failed to fetch tables' });
    }
  }
);

// { hours: [{ hour, occupied, total }], timeZone }, oldest first: one row per
// hour that has at least one reading with tables, occupied the average count
// of tables with a party at them (one decimal), total the tables watched that
// hour. The hours are absolute instants; the browser folds them into averages
// by local hour of day. timeZone is the venue's IANA zone when the server
// knows it (the corpus row, services/tableHistory.js) and null when it does
// not, so the dashboard can fold on the venue's clock where it has nothing
// better and say which clock it used. Readings with no tables (older
// firmware, an ignored string) are left out rather than counted as an empty
// floor.
const TABLE_HOURS_SQL = `
  SELECT hour,
         ROUND(SUM(occupied), 1) AS occupied,
         SUM(total) AS total
    FROM (
      SELECT date_trunc('hour', recorded_at) AS hour,
             sensor_device_id,
             AVG(tables_occupied)::numeric AS occupied,
             MAX(tables_total) AS total
        FROM venue_sensor_data
       WHERE venue_place_id = $1
         AND recorded_at >= NOW() - INTERVAL '7 days'
         AND tables_total > 0
       GROUP BY 1, 2
    ) per_unit
   GROUP BY hour
   ORDER BY hour`;

router.get('/:placeId/tables/hours',
  authenticate,
  placeIdParam(),
  async (req, res) => {
    try {
      if (!(await ownerMayReadTables(req, res))) return;
      const { placeId } = req.params;
      const [result, timeZone] = await Promise.all([
        pool.query(TABLE_HOURS_SQL, [placeId]),
        tableHistory.venueTimeZone(placeId),
      ]);
      res.json({
        hours: result.rows.map((r) => ({
          hour: new Date(r.hour).toISOString(),
          // numeric arrives from pg as a string, so the chart is handed numbers.
          occupied: Number(r.occupied),
          total: Number(r.total),
        })),
        timeZone,
      });
    } catch (err) {
      console.error('Get table hours error:', err);
      res.status(500).json({ error: 'Failed to fetch table hours' });
    }
  }
);

// GET /api/sensors/:placeId/tables/camera-looks?day=YYYY-MM-DD: how often the table
// camera looked on one day, today unless asked.
router.get('/:placeId/tables/camera-looks',
  authenticate,
  placeIdParam(),
  scalarOnly(query('day').optional(), 'day').matches(/^\d{4}-\d{2}-\d{2}$/).isISO8601({ strict: true })
    .withMessage('day must be a date, YYYY-MM-DD'),
  async (req, res) => {
    try {
      if (!(await ownerMayReadTables(req, res))) return;
      const { placeId } = req.params;
      const zone = await tableHistory.venueTimeZone(placeId);
      res.json(await sensorCameraLooks.cameraLooksDay(placeId, req.query.day || null, zone));
    } catch (err) {
      console.error('Get camera looks error:', err);
      res.status(500).json({ error: 'Failed to fetch camera looks' });
    }
  }
);

// { days, seatings, turn_minutes: { median, by_hour: [{ dow, hour, median,
//   seatings }] }, waited_share, clear_minutes_median, full_hours: [{ dow,
//   hour, share }], timeZone }. A turn is a party's time at a table, a clear
// the time from its leaving to the table cleared, waited_share the share of
// seatings whose party waited past the unit's wait limit, and full_hours the
// hours of the week when every table was in use in at least half the
// readings, counted only once an hour has readings on four dates and ten in
// all (services/tableHistory.js says why; a window under four weeks has
// none). dow is 0-6 (0 Sunday) and hour 0-23 on the venue's zone when the
// server knows it, else UTC, and timeZone is then null (the IANA name
// otherwise, as /tables/hours says it). Every median and the share are null
// under twenty closed seatings (services/tableHistory.js says why), so the
// dashboard can say "not yet known" instead of a number built on six tables.
router.get('/:placeId/tables/stats',
  authenticate,
  placeIdParam(),
  scalarOnly(query('days').optional(), 'days').isInt({ min: tableHistory.STATS_DAYS_MIN, max: tableHistory.STATS_DAYS_MAX })
    .withMessage(`days must be ${tableHistory.STATS_DAYS_MIN}-${tableHistory.STATS_DAYS_MAX}`),
  async (req, res) => {
    try {
      if (!(await ownerMayReadTables(req, res))) return;
      const days = parseInt(req.query.days, 10) || tableHistory.TURN_WINDOW_DAYS;
      res.json(await tableHistory.tableStats(req.params.placeId, days));
    } catch (err) {
      console.error('Get table stats error:', err);
      res.status(500).json({ error: 'Failed to fetch table stats' });
    }
  }
);

// { updated_at, stale, by_party: [{ party, open_now, minutes, table }] } for
// parties of 2, 4, 6 and 8, over the tables of the units heard from inside
// the stale window. A table fits a party when its seats (the unit's count,
// else the largest party seen there) are at least the party; a table with
// neither fits up to four and above that nobody knows. open_now is true when
// a free table is known to fit, with minutes 0 and that table's number; null
// when tables are free but none is known to fit and one might, with minutes
// null and table the lowest such table; else false, with minutes until the
// soonest likely_free_at among the seated tables known to fit and that
// table's number, both null when no such table or no turn-time history yet.
router.get('/:placeId/tables/waits',
  authenticate,
  placeIdParam(),
  async (req, res) => {
    try {
      if (!(await ownerMayReadTables(req, res))) return;
      res.json(await tableHistory.tableWaits(req.params.placeId));
    } catch (err) {
      console.error('Get table waits error:', err);
      res.status(500).json({ error: 'Failed to fetch table waits' });
    }
  }
);

// GET /api/sensors/:placeId/tables/incoming: the plans coming to the venue, each with the
// table that best fits it.
router.get('/:placeId/tables/incoming',
  authenticate,
  placeIdParam(),
  async (req, res) => {
    try {
      if (!(await ownerMayReadTables(req, res))) return;
      res.json(await tableHistory.tableIncoming(req.params.placeId));
    } catch (err) {
      console.error('Get table incoming error:', err);
      res.status(500).json({ error: 'Failed to fetch incoming plans' });
    }
  }
);

// { show_in_app, alerts }: whether the venue's tables are shown in the Flock
// app (venue_profiles.tables_in_app, migration 131) and whether the owner is
// pushed when a table starts waiting or needs clearing (notification_prefs
// key `tables`, the switch services/sensorTables.js reads before every
// alert). Both default to true. NOT behind the plan gate, on purpose: a free
// venue with tables may hide them from the app, and may silence alerts it is
// not sent anyway. The verified owner only, decided by the statement itself:
// no row for the caller and the place is the owner refusal.
router.get('/:placeId/tables/settings',
  authenticate,
  placeIdParam(),
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });
      const settings = await tableHistory.readTableSettings(req.user.id, req.params.placeId);
      if (!settings) return res.status(403).json(NOT_THE_OWNER);
      res.json(settings);
    } catch (err) {
      console.error('Get table settings error:', err);
      res.status(500).json({ error: 'Failed to fetch table settings' });
    }
  }
);

function switchValue(v) {
  if (v === undefined || v === null) return null;
  return v === true;
}

router.put('/:placeId/tables/settings',
  authenticate,
  placeIdParam(),
  scalarOnly(body('show_in_app').optional({ nullable: true }), 'show_in_app').isBoolean({ strict: true })
    .withMessage('show_in_app must be true or false'),
  scalarOnly(body('alerts').optional({ nullable: true }), 'alerts').isBoolean({ strict: true })
    .withMessage('alerts must be true or false'),
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });
      const showInApp = switchValue(req.body.show_in_app);
      const alerts = switchValue(req.body.alerts);
      if (showInApp === null && alerts === null) {
        return res.status(400).json({ error: 'Send show_in_app or alerts, true or false.' });
      }
      const settings = await tableHistory.writeTableSettings(req.user.id, req.params.placeId, { showInApp, alerts });
      if (!settings) return res.status(403).json(NOT_THE_OWNER);
      res.json(settings);
    } catch (err) {
      console.error('Put table settings error:', err);
      res.status(500).json({ error: 'Failed to save table settings' });
    }
  }
);

// Any signed-in user. { open, total, party, fits_now, wait_minutes,
// busy_hours: [{ dow, hour }], timeZone, updated_at, stale }: how many tables
// are free of how many (the units heard from inside the stale window),
// whether a party of `party` (1-30, 2 unless asked) can sit now (true, false,
// or null when tables are free but none is known to seat the party and one
// might), how long it likely waits otherwise (null without history, and null
// whenever fits_now is not false), the hours of the week the tables are
// usually all taken (the stats route's full_hours over 28 days, dow and hour
// only) and the IANA zone those hours are on, null when they are UTC. NEVER a
// table number, a per-table state or a unit id: the app is read by everyone,
// and which table a party is at is the owner's business. A venue with no
// fresh floor (none inside 24 hours) and a venue whose owner turned "show
// tables in the Flock app" off are both a 404 in the same words, so the two
// cannot be told apart from outside. Rate limited in server.js
// (tablesPublicLimiter), like the other public venue reads.
const NO_TABLE_DATA = { error: 'No table data for this venue.' };

const partyQuery = () => scalarOnly(query('party').optional({ nullable: true }), 'party')
  .isInt({ min: 1, max: tableHistory.PUBLIC_PARTY_MAX })
  .withMessage(`party must be 1-${tableHistory.PUBLIC_PARTY_MAX}`);

router.get('/:placeId/tables/summary',
  authenticate,
  placeIdParam(),
  partyQuery(),
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });
      const { placeId } = req.params;
      const party = parseInt(req.query.party, 10) || tableHistory.PUBLIC_PARTY_DEFAULT;
      const summaries = await tableHistory.publicSummaries([placeId], party);
      if (!Object.prototype.hasOwnProperty.call(summaries, placeId)) return res.status(404).json(NO_TABLE_DATA);
      res.json(summaries[placeId]);
    } catch (err) {
      console.error('Get table summary error:', err);
      res.status(500).json({ error: 'Failed to fetch table summary' });
    }
  }
);

router.post('/tables/summaries',
  authenticate,
  body('place_ids').isArray({ min: 1, max: tableHistory.SUMMARIES_MAX_PLACES })
    .withMessage(`place_ids must be an array of 1-${tableHistory.SUMMARIES_MAX_PLACES} place ids`),
  body('place_ids.*').isString().isLength({ min: 1, max: 255 }).withMessage('each place id must be a string'),
  scalarOnly(body('party').optional({ nullable: true }), 'party')
    .isInt({ min: 1, max: tableHistory.PUBLIC_PARTY_MAX })
    .withMessage(`party must be 1-${tableHistory.PUBLIC_PARTY_MAX}`),
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });
      const party = parseInt(req.body.party, 10) || tableHistory.PUBLIC_PARTY_DEFAULT;
      res.json({ summaries: await tableHistory.publicSummaries(req.body.place_ids, party) });
    } catch (err) {
      console.error('Post table summaries error:', err);
      res.status(500).json({ error: 'Failed to fetch table summaries' });
    }
  }
);

module.exports = router;
