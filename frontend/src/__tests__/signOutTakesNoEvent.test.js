const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(SRC, ...p), 'utf8').replace(/\r\n/g, '\n');
// Comments out, so a comment that quotes the old line does not count.
const codeOnly = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

function sourceFiles(dir = SRC, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, out);
    else if (/\.jsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

test('the dashboard\'s Sign out asks first, and calls onLogout with nothing', () => {
  const dash = read('screens', 'VenueDashboard.js');
  expect(dash).toContain(`<button aria-label="Sign out" className="hit44" onClick={() => { if (window.confirm('Sign out of Flock?')) onLogout(); }}`);
});

test('nothing hands onLogout straight to onClick', () => {
  const offenders = sourceFiles().filter((f) => /onClick=\{\s*onLogout\s*\}/.test(codeOnly(fs.readFileSync(f, 'utf8'))));
  expect(offenders.map((f) => path.relative(SRC, f))).toEqual([]);
});

describe('App.js keeps only a string as the sign-out sentence', () => {
  const APP = read('App.js');
  // The same lift signOutClearsDevice.test.js makes of this prop.
  const expr = APP.match(/onLogout=\{((?:[^{}]|\{[^{}]*\})*)\}/);
  const adapter = (endSession) => new Function('endSession', `return ${expr[1]};`)(endSession);

  const call = (note) => {
    const endSession = jest.fn();
    adapter(endSession)(note);
    return endSession.mock.calls;
  };

  test('the adapter was found', () => {
    expect(expr).toBeTruthy();
    expect(expr[1]).toMatch(/typeof note === 'string'/);
  });

  test('a click event signs out with no sentence', () => {
    const clickEvent = { type: 'click', nativeEvent: {}, target: {}, currentTarget: {}, preventDefault() {} };
    expect(call(clickEvent)).toEqual([['', { specific: false }]]);
  });

  test('nothing signs out with no sentence', () => {
    expect(call(undefined)).toEqual([['', { specific: false }]]);
  });

  test('a sentence is kept, and counts as a named reason', () => {
    expect(call('Your account was deleted.')).toEqual([['Your account was deleted.', { specific: true }]]);
  });
});
