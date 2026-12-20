/** Crowd alerts opt-out — the client half of the pre-peak push switch. */

import { pullSettings } from '../services/userSettings';

const fs = require('fs');
const path = require('path');

// The crowdAlertsOn initializer this suite compiles and runs stayed in App.js, so both
// files are read: the initializer resolves in the first, the row in the second.
const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'ProfileSettings.js'), 'utf8');
const SETTINGS = fs.readFileSync(
  path.join(__dirname, '..', 'services', 'userSettings.js'),
  'utf8'
);

function jsonRes(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (h) => (String(h).toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null) },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function initialToggleValue() {
  const m = APP.match(/const \[crowdAlertsOn, setCrowdAlertsOn\] = useState\(\(\) => (.*?)\);/);
  expect(m).not.toBeNull();
  // eslint-disable-next-line no-new-func
  return new Function('localStorage', `return (${m[1]});`)(window.localStorage);
}

beforeEach(() => {
  global.fetch = jest.fn();
  localStorage.clear();
});


describe('the settings row', () => {
  it('is a Toggle labeled exactly "Crowd alerts", wired to the crowd-alerts state', () => {
    expect(APP).toContain(
      '<Toggle label="Crowd alerts" on={crowdAlertsOn} onChange={() => setCrowdAlertsEnabled(!crowdAlertsOn)} />'
    );
  });

  it('carries no description line under the label', () => {
    expect(APP).not.toContain("A heads up before your flock's venue gets busy");
  });

  it('lives inside the Push Notifications card, after the permission row', () => {
    const cardAt = APP.indexOf('Push notifications</span>');
    const rowAt = APP.indexOf('<Toggle label="Crowd alerts"');
    // The next card is the Flock Pro row.
    const nextCardAt = APP.indexOf('<ProRow ');
    expect(cardAt).toBeGreaterThan(-1);
    expect(rowAt).toBeGreaterThan(cardAt);
    expect(nextCardAt).toBeGreaterThan(rowAt);
  });

  it('label and description claim nothing broader than crowd alerts, with no em dash', () => {
    const start = APP.indexOf('Crowd alerts</span>');
    expect(start).toBeGreaterThan(-1);
    const row = APP.slice(start, APP.indexOf('</div>', APP.indexOf('<Toggle label="Crowd alerts"')));
    expect(row).not.toContain('—');
    // The switch controls one push type; a broad label would promise more
    // than it ships.
    expect(row).not.toContain('Notifications');
  });
});


describe('the "false"-string landmine', () => {
  it('the initializer compares against the string, never truthiness', () => {
    expect(APP).toContain(
      "useState(() => localStorage.getItem('flock_crowd_alerts') !== 'false')"
    );
  });

  it("a settings store containing the STRING 'false' initializes the toggle OFF", () => {
    // This is the exact round-trip: pullSettings writes String(false), and 'false' is
    // truthy, so a truthiness reader would show the switch ON for a user who turned it
    // off.
    localStorage.setItem('flock_crowd_alerts', 'false');
    expect(initialToggleValue()).toBe(false);
  });

  it('an ABSENT key initializes the toggle ON, matching the backend default', () => {
    expect(localStorage.getItem('flock_crowd_alerts')).toBeNull();
    expect(initialToggleValue()).toBe(true);
  });

  it("the STRING 'true' initializes the toggle ON", () => {
    localStorage.setItem('flock_crowd_alerts', 'true');
    expect(initialToggleValue()).toBe(true);
  });

  it("the settings-loaded adoption compares String(s.crowdAlerts) !== 'false'", () => {
    // Second reader, same rule: a pull on another device broadcasts the raw
    // server value (boolean OR string) through flock-settings-loaded.
    expect(APP).toContain("String(s.crowdAlerts) !== 'false'");
    expect(APP).toContain('setCrowdAlertsOn(on);');
  });
});


describe('sync wiring', () => {
  it('crowdAlerts is a registered synced key mapped to flock_crowd_alerts', () => {
    expect(SETTINGS).toContain("crowdAlerts: 'flock_crowd_alerts',");
  });

  it('flipping the switch writes localStorage and queues the sync, house pattern', () => {
    // Same shape as setSafetyEnabled: explicit 'true'/'false' strings both directions;
    // toggling back ON writes 'true' rather than removing the key.
    expect(APP).toContain("lsSet('flock_crowd_alerts', on ? 'true' : 'false');");
    expect(APP).toContain("queueSync({ crowdAlerts: on ? 'true' : 'false' });");
  });

  it('a server-side false lands locally as the string the readers expect, and reads OFF', async () => {
    localStorage.setItem('flockToken', 't');
    global.fetch.mockResolvedValue(jsonRes({
      settings: { crowdAlerts: false }, // opted out on another device
    }));
    const settings = await pullSettings();
    expect(settings).not.toBeNull();
    expect(localStorage.getItem('flock_crowd_alerts')).toBe('false');
    // ...and the App.js initializer reads that store as OFF.
    expect(initialToggleValue()).toBe(false);
  });

  it('a first-time sync pushes a local opt-out up to the account', async () => {
    localStorage.setItem('flockToken', 't');
    localStorage.setItem('flock_crowd_alerts', 'false');
    global.fetch
      .mockResolvedValueOnce(jsonRes({ settings: {} })) // GET: server empty
      .mockResolvedValueOnce(jsonRes({ settings: {} })); // PATCH echo
    await pullSettings();
    expect(global.fetch).toHaveBeenCalledTimes(2);
    const [, patchOpts] = global.fetch.mock.calls[1];
    expect(patchOpts.method).toBe('PATCH');
    // 'false' is one of backend wantsCrowdAlerts' OFF_VALUES, so this exact
    // string is enough to stop the push server-side.
    expect(JSON.parse(patchOpts.body).crowdAlerts).toBe('false');
  });
});
