/** Two people on one plan press SOS: neither alarm may hide the other or take it down. */
import fs from 'fs';
import path from 'path';
import { afterStandDown, alarmStillStands, withAlarm } from '../lib/safetyAlarms';

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');
const T = (m) => new Date(Date.UTC(2026, 11, 26, 20, m)).toISOString();
const ann = { userId: '1', name: 'Ann', lat: null, lng: null, at: T(0) };
const ben = { userId: '2', name: 'Ben', lat: 1, lng: 2, at: T(1) };

// App.js's own live listeners and its Dismiss, run on a list held here.
function phone() {
  const between = (from, to) => APP.slice(APP.indexOf(from) + from.length, APP.indexOf(to, APP.indexOf(from)));
  const alarmBody = between('const unsub = onSafetyAlert((data) => {', '\n    });\n    return unsub;');
  const clearBody = between('const unsub = onSafetyAlertCancelled((data) => {', '\n    });\n    return unsub;');
  const dismiss = /const dismissSafetyAlert = (.*);\n/.exec(APP)[1];
  const p = { alarms: [], said: [] };
  const run = (body, data) => {
    const deps = {
      data, withAlarm, afterStandDown, alarmStillStands,
      safetyAlertsRef: { current: p.alarms },
      safetyAlert: p.alarms[0] || null,
      setSafetyAlerts: (next) => { p.alarms = next(p.alarms); },
      closePlanChooser: () => {}, closeMapsChooser: () => {}, noteSafetyStandDown: () => {},
      showToast: (text) => p.said.push(text),
    };
    // eslint-disable-next-line no-new-func
    new Function(...Object.keys(deps), body)(...Object.values(deps));
  };
  p.sos = (id, name, at, extra) => run(alarmBody, { fromUserId: id, fromUserName: name, at, ...extra });
  p.ok = (id, name, at) => run(clearBody, { fromUserId: id, fromUserName: name, at });
  p.dismiss = () => run(`(${dismiss})();`);
  p.shown = () => (p.alarms[0] ? p.alarms[0].name : null);
  return p;
}

test("the second person's all-clear leaves the first person's alarm on screen", () => {
  const p = phone();
  p.sos(1, 'Ann', T(0), { latitude: 40.7, longitude: -74 });
  p.sos(2, 'Ben', T(1));
  expect(p.shown()).toBe('Ben');
  p.ok(2, 'Ben', T(2));
  expect(p.shown()).toBe('Ann');
  expect(p.alarms[0].lat).toBe(40.7);
  expect(p.said).toEqual(['Ben says they are OK']);
  p.ok(1, 'Ann', T(3));
  expect(p.shown()).toBeNull();
});

test('closing one alarm by hand shows the other', () => {
  const p = phone();
  p.sos(1, 'Ann', T(0));
  p.sos(2, 'Ben', T(1));
  p.dismiss();
  expect(p.shown()).toBe('Ann');
  p.dismiss();
  expect(p.shown()).toBeNull();
});

test("a person's later alarm replaces only their own, and an older all-clear leaves it up", () => {
  const moved = { ...ann, lat: 3, lng: 4, at: T(5) };
  const both = withAlarm([ben, ann], moved);
  expect(both).toEqual([moved, ben]);
  expect(alarmStillStands(both, '1', T(4))).toBe(true);
  expect(afterStandDown(both, '1', T(4))).toEqual(both);
  expect(afterStandDown(both, '1', T(6))).toEqual([ben]);
});
