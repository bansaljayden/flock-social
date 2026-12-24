'use strict';

// A pool client that logs and answers BEGIN, COMMIT and ROLLBACK, and hands the rest on.
module.exports = (dispatch, log) => ({
  query: (sql, params) => {
    if (!/^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(sql)) return dispatch(sql, params);
    log?.push({ sql: String(sql).trim(), params: null });
    return Promise.resolve({ rows: [], rowCount: 0 });
  },
  release: () => {},
});
