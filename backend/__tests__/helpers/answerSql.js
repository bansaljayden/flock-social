'use strict';

// `script` is a list of [pattern, rows or a function of (params, sql)]. A statement no
// pattern matches is an error, so a test cannot pass on a query it never expected.
module.exports = async function answerSql(script, log, sql, params) {
  const flat = String(sql).replace(/\s+/g, ' ').trim();
  log?.push({ sql: flat, params });
  for (const [re, answer] of script) {
    if (!re.test(flat)) continue;
    const out = typeof answer === 'function' ? await answer(params || [], flat) : answer;
    if (out instanceof Error) throw out;
    if (Array.isArray(out)) return { rows: out };
    return out === undefined ? { rows: [], rowCount: 0 } : out;
  }
  throw new Error(`unscripted query: ${flat.slice(0, 160)}`);
};
