// Set the harvested venues' curves aside, and put them back for the ship step.
require('dotenv').config();
const { Pool } = require('pg');
const { withCorpusWriteLock } = require('./config');

const LIVE = 'ml_venue_baselines';
const SET_ASIDE = 'ml_venue_baselines_set_aside';
const BUILDING = 'ml_venue_baselines_keep';
const LOCK_TIMEOUT_MS = 5000;
// The client may pause between statements for milliseconds; past this the
// server ends the session and every lock it holds.
const IDLE_TIMEOUT_MS = 15000;
// The swap message itself is catalog renames and one check.
const SWAP_STATEMENT_TIMEOUT_MS = 10000;
const RESTORE_CHUNK_PLACES = 2000;
// A place is set aside only when its venue is a harvested one.
const HARVESTED_PLACE = (alias) => `EXISTS (
    SELECT 1 FROM ml_venues hv
     WHERE hv.google_place_id = ${alias}.google_place_id
       AND hv.besttime_status = 'harvested')`;

const DEPENDENTS_SQL = `
  SELECT 'view or rule ' || r.ev_class::regclass::text AS what
    FROM pg_depend d JOIN pg_rewrite r ON r.oid = d.objid
   WHERE d.refobjid = $1::regclass AND d.classid = 'pg_rewrite'::regclass AND r.ev_class <> $1::regclass
  UNION ALL
  SELECT 'trigger ' || tgname FROM pg_trigger WHERE tgrelid = $1::regclass AND NOT tgisinternal
  UNION ALL
  SELECT 'foreign key ' || conname FROM pg_constraint
   WHERE contype = 'f' AND (conrelid = $1::regclass OR confrelid = $1::regclass)
  UNION ALL
  SELECT 'row security policy ' || polname FROM pg_policy WHERE polrelid = $1::regclass
  UNION ALL
  SELECT 'publication ' || p.pubname FROM pg_publication_rel pr JOIN pg_publication p ON p.oid = pr.prpubid
   WHERE pr.prrelid = $1::regclass`;

// The live table's indexes, as Postgres prints them, and which one is the key.
const INDEXES_SQL = `
  SELECT c.relname AS name, pg_get_indexdef(i.indexrelid) AS def, i.indisprimary AS primary_key
    FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
   WHERE i.indrelid = $1::regclass
   ORDER BY c.relname`;

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

// The same index, on the new table, under a name of its own until the swap.
function indexOn(def, oldName, newName) {
  const re = new RegExp(`^CREATE (UNIQUE )?INDEX ${oldName} ON (public\\.)?${LIVE} `);
  if (!re.test(def)) throw new Error(`unexpected index definition: ${def}`);
  return def.replace(re, (m, unique) => `CREATE ${unique || ''}INDEX ${newName} ON ${BUILDING} `);
}

async function tableExists(db, name) {
  const { rows: [r] } = await db.query('SELECT to_regclass($1) IS NOT NULL AS present', [name]);
  return r.present;
}

async function survey(db) {
  if (await tableExists(db, SET_ASIDE)) {
    return { refused: `${SET_ASIDE} already exists: the curves were set aside before. --restore puts them back.` };
  }
  const { rows: dependents } = await db.query(DEPENDENTS_SQL, [LIVE]);
  if (dependents.length) {
    return { refused: `${LIVE} has dependents a rename would carry with it: ${dependents.map((d) => d.what).join(', ')}` };
  }
  // The new table is created by this connection's role with no grants or
  // storage options of its own, so the old one must have none either.
  const { rows: [meta] } = await db.query(`
    SELECT pg_get_userbyid(c.relowner) = current_user AS owned, c.relacl IS NULL AS no_grants,
           c.reloptions IS NULL AS no_options
      FROM pg_class c WHERE c.oid = $1::regclass`, [LIVE]);
  if (!meta.owned || !meta.no_grants || !meta.no_options) {
    return { refused: `${LIVE} has another owner, grants or storage options the new table would not carry` };
  }
  const { rows: indexes } = await db.query(INDEXES_SQL, [LIVE]);
  // A join, not a subquery per row: google_place_id is unique in ml_venues, so
  // no slot is counted twice.
  const { rows: [counts] } = await db.query(`
    SELECT COUNT(*)::bigint AS total, COUNT(*) FILTER (WHERE hv.google_place_id IS NULL)::bigint AS kept
      FROM ${LIVE} b
      LEFT JOIN ml_venues hv ON hv.google_place_id = b.google_place_id AND hv.besttime_status = 'harvested'`);
  const { rows: [size] } = await db.query(
    `SELECT pg_size_pretty(pg_total_relation_size($1::regclass)) AS table_size,
            pg_size_pretty(pg_database_size(current_database())) AS database_size`, [LIVE]);
  return { indexes, total: Number(counts.total), kept: Number(counts.kept), ...size };
}

async function setAside(pool, { commit = false, log = console.log } = {}) {
  const client = await pool.connect();
  let broken = false;
  try {
    // A dry run writes nothing, and reads under the lock any SELECT takes, so
    // ordinary reads and writes go on beside it.
    await client.query(commit ? 'BEGIN' : 'BEGIN READ ONLY');
    await client.query(`SET LOCAL lock_timeout = ${LOCK_TIMEOUT_MS}`);
    await client.query(`SET LOCAL idle_in_transaction_session_timeout = ${IDLE_TIMEOUT_MS}`);
    // The writers of both tables wait from here to COMMIT; their readers never
    // do until the exclusive lock below. Venues first, always in this order.
    if (commit) {
      await client.query('LOCK TABLE ml_venues IN SHARE MODE');
      await client.query(`LOCK TABLE ${LIVE} IN SHARE MODE`);
    }
    const s = await survey(client);
    if (s.refused) {
      await client.query('ROLLBACK');
      return { ok: false, refused: s.refused };
    }
    log(`[SetAside] ${LIVE}: ${s.total} rows (${s.table_size}; database ${s.database_size}); `
      + `${s.kept} belong to places that are not harvested venues and stay, ${s.total - s.kept} are set aside.`);
    if (!commit) {
      await client.query('ROLLBACK');
      return { ok: true, dryRun: true, total: s.total, kept: s.kept, indexes: s.indexes.map((i) => i.name) };
    }
    await client.query(`CREATE TABLE ${BUILDING} (LIKE ${LIVE} INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING STORAGE INCLUDING COMMENTS)`);
    const copied = await client.query(`INSERT INTO ${BUILDING} SELECT b.* FROM ${LIVE} b WHERE NOT ${HARVESTED_PLACE('b')}`);
    if (copied.rowCount !== s.kept) throw new Error(`copied ${copied.rowCount} rows, counted ${s.kept}`);
    const renames = [];
    for (const idx of s.indexes) {
      const temp = `${idx.name}_keep`;
      if (idx.primary_key) {
        const cols = /\((.*)\)$/.exec(idx.def)[1];
        await client.query(`ALTER TABLE ${BUILDING} ADD CONSTRAINT ${quoteIdent(temp)} PRIMARY KEY (${cols})`);
      } else {
        await client.query(indexOn(idx.def, idx.name, quoteIdent(temp)));
      }
      renames.push(idx);
    }
    await client.query(`ANALYZE ${BUILDING}`);
    const { rows: [oids] } = await client.query(
      'SELECT $1::regclass::oid::text AS old_oid, $2::regclass::oid::text AS new_oid', [LIVE, BUILDING]);
    if (!/^\d+$/.test(oids.old_oid) || !/^\d+$/.test(oids.new_oid)) throw new Error('unexpected table identities');
    // A failure anywhere skips the rest of the message and leaves the transaction to roll
    // back below.
    const swap = [
      `SET LOCAL statement_timeout = ${SWAP_STATEMENT_TIMEOUT_MS}`,
      `LOCK TABLE ${LIVE} IN ACCESS EXCLUSIVE MODE`,
      `ALTER TABLE ${LIVE} RENAME TO ${SET_ASIDE}`,
      ...renames.map((idx) => `ALTER INDEX ${quoteIdent(idx.name)} RENAME TO ${quoteIdent(`${idx.name}_set_aside`)}`),
      `ALTER TABLE ${BUILDING} RENAME TO ${LIVE}`,
      ...renames.map((idx) => `ALTER INDEX ${quoteIdent(`${idx.name}_keep`)} RENAME TO ${quoteIdent(idx.name)}`),
      `DO $$ BEGIN
         IF '${LIVE}'::regclass::oid <> ${oids.new_oid} OR '${SET_ASIDE}'::regclass::oid <> ${oids.old_oid} THEN
           RAISE EXCEPTION 'after the swap the names do not point where they should';
         END IF;
       END $$`,
      'COMMIT',
    ];
    await client.query(swap.join(';\n'));
    log(`[SetAside] Done: ${LIVE} holds ${s.kept} rows; ${SET_ASIDE} holds all ${s.total} as they stood.`);
    return { ok: true, total: s.total, kept: s.kept, indexes: renames.map((i) => i.name) };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => { broken = true; });
    throw err;
  } finally {
    client.release(broken || undefined);
  }
}

// The set-aside curves of every place the live table holds no slot for, a
// chunk of places per transaction.
async function restore(pool, { chunkPlaces = RESTORE_CHUNK_PLACES, log = console.log } = {}) {
  if (!(await tableExists(pool, SET_ASIDE))) return { ok: false, refused: `${SET_ASIDE} does not exist: nothing was set aside.` };
  const { rows: places } = await pool.query(`
    SELECT DISTINCT s.google_place_id
      FROM ${SET_ASIDE} s
     WHERE NOT EXISTS (SELECT 1 FROM ${LIVE} b WHERE b.google_place_id = s.google_place_id)
     ORDER BY 1`);
  let restored = 0;
  for (let i = 0; i < places.length; i += chunkPlaces) {
    const chunk = places.slice(i, i + chunkPlaces).map((r) => r.google_place_id);
    const res = await withCorpusWriteLock(pool, async (client) => {
      await client.query(`LOCK TABLE ${LIVE} IN SHARE ROW EXCLUSIVE MODE`);
      return client.query(`
        INSERT INTO ${LIVE} (google_place_id, day_of_week, hour, baseline, source, updated_at)
        SELECT s.google_place_id, s.day_of_week, s.hour, s.baseline, s.source, s.updated_at
          FROM ${SET_ASIDE} s
         WHERE s.google_place_id = ANY($1::text[])
           AND NOT EXISTS (SELECT 1 FROM ${LIVE} b WHERE b.google_place_id = s.google_place_id)
        ON CONFLICT DO NOTHING`, [chunk]);
    });
    restored += res.rowCount;
  }
  log(`[SetAside] Restored ${restored} slots for ${places.length} places; ${SET_ASIDE} is left as it was.`);
  return { ok: true, places: places.length, restored };
}

async function main() {
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.PGSSLMODE === 'disable' ? false : { rejectUnauthorized: false },
  });
  try {
    const result = process.argv.includes('--restore')
      ? await restore(pool)
      : await setAside(pool, { commit: process.argv.includes('--commit') });
    if (!result.ok) {
      console.error(`[SetAside] REFUSED: ${result.refused}`);
      process.exitCode = 1;
    } else if (result.dryRun) {
      console.log(`[SetAside] Dry run, nothing written. Indexes the new table would get: ${result.indexes.join(', ')}. `
        + 'Run again with --commit to swap.');
    }
  } finally {
    await pool.end();
  }
}

module.exports = { setAside, restore, LIVE, SET_ASIDE, LOCK_TIMEOUT_MS };

if (require.main === module) {
  main().catch((err) => {
    console.error('[SetAside] FAILED:', err.message);
    process.exit(1);
  });
}
