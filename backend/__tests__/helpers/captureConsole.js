'use strict';

module.exports = function captureConsole() {
  const real = { log: console.log, warn: console.warn, error: console.error };
  const lines = [];
  const push = (...a) => lines.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
  Object.assign(console, { log: push, warn: push, error: push });
  return { text: () => lines.join('\n'), restore: () => Object.assign(console, real) };
};
