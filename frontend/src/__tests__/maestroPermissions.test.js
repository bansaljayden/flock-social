/** The permission block in the demo flows, pinned to what Maestro will accept. */
const fs = require('fs');
const path = require('path');

const MAESTRO = path.join(__dirname, '..', '..', '.maestro');
const FLOWS = ['demo-person.yaml', 'demo-venue.yaml'];

// maestro-ios-driver/src/main/kotlin/util/LocalSimulatorUtils.kt
const LOCATION_VALUES = ['always', 'inuse', 'never', 'unset'];
// Everything else is routed through applesimutils, which takes these three.
const ORDINARY_VALUES = ['allow', 'deny', 'unset'];

const read = (f) => fs.readFileSync(path.join(MAESTRO, f), 'utf8');

function permissionsIn(text) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^\s*permissions:\s*$/.test(l));
  if (start === -1) return null;
  const indent = lines[start].match(/^\s*/)[0].length;
  const out = {};
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*(#.*)?$/.test(line)) continue;
    if (line.match(/^\s*/)[0].length <= indent) break;
    const m = line.match(/^\s*([A-Za-z0-9_.]+):\s*(\S+)\s*$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

describe.each(FLOWS)('%s launch permissions', (flow) => {
  const perms = permissionsIn(read(flow));

  test('has a permission block at all', () => {
    expect(perms).not.toBeNull();
    expect(Object.keys(perms).length).toBeGreaterThan(0);
  });

  test('location is granted, and with a value the driver accepts', () => {
    expect(perms.location).toBeDefined();
    expect(LOCATION_VALUES).toContain(perms.location);
    expect(perms.location).not.toBe('never');
    expect(perms.location).not.toBe('unset');
  });

  test('every other permission uses a value applesimutils accepts', () => {
    Object.entries(perms).forEach(([name, value]) => {
      if (name === 'location') return;
      expect(ORDINARY_VALUES).toContain(value);
    });
  });
});
