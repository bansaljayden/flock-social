'use strict';

module.exports = function withEnv(vars, fn) {
  const put = (values) => {
    for (const [k, v] of Object.entries(values)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  };
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  put(vars);
  const out = fn();
  if (out && typeof out.then === 'function') return out.finally(() => put(saved));
  put(saved);
  return out;
};
