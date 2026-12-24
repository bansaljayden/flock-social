'use strict';

const TRANSACTION = /^(BEGIN|COMMIT|ROLLBACK)|pg_advisory_xact_lock/i;

// Answers the app's queries from the test's own [pattern, answer] pairs, first match first,
// and logs each one. `current` returns the test's handlers and log as they are at that moment.
// An answer returns a pg result, an Error to refuse with, or nothing for no rows. A query no
// pair matches is refused, unless `loose`.
function scriptPool(pool, current, { loose = false, locks = null } = {}) {
  const empty = () => ({ rows: [], rowCount: 0 });

  async function answer(sql, params, unscripted) {
    const text = String(sql).replace(/\s+/g, ' ').trim();
    const { handlers, log } = current();
    log?.push({ sql: text, params: params || [] });
    for (const [re, fn] of handlers) {
      if (!re.test(text)) continue;
      const out = await fn(params || [], text);
      if (out instanceof Error) throw out;
      return out === undefined ? empty() : out;
    }
    if (loose || unscripted?.(text)) return empty();
    throw new Error(`unscripted query: ${text.slice(0, 160)}`);
  }

  pool.query = (sql, params) => (typeof sql === 'object' ? answer(sql.text, sql.values) : answer(sql, params));
  pool.connect = async () => ({
    query: (sql, params) => answer(sql, params, (text) => TRANSACTION.test(text) || locks?.test(text)),
    release: () => {},
  });
}

module.exports = { scriptPool };
