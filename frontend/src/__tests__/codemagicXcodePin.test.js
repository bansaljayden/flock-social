/** Both iOS workflows build with one pinned Xcode 27 version, not `latest` or `edge`. */
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..', '..');
const yaml = fs.readFileSync(path.join(REPO, 'codemagic.yaml'), 'utf8').replace(/\r\n/g, '\n');
const pins = yaml.split('\n').filter((l) => /^\s+xcode:/.test(l)).map((l) => l.trim());

test('every workflow that builds the app pins an Xcode 27 version', () => {
  expect(pins.length).toBeGreaterThanOrEqual(2);
  for (const line of pins) expect(line).toMatch(/^xcode: 27\.\d+\b/);
});

test('every workflow pins the same version', () => {
  const versions = new Set(pins.map((l) => l.match(/^xcode: (\S+)/)[1]));
  expect([...versions]).toHaveLength(1);
});

test('no workflow builds with latest or edge', () => {
  expect(yaml).not.toMatch(/^\s+xcode: (latest|edge)\b/m);
});

test('the iOS 27 SDK is only pinned while the shell has a scene manifest and a scene delegate', () => {
  const app = path.join(REPO, 'frontend', 'ios', 'App', 'App');
  const plist = fs.readFileSync(path.join(app, 'Info.plist'), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  expect(plist).toMatch(/<key>UIApplicationSceneManifest<\/key>/);
  expect(fs.existsSync(path.join(app, 'SceneDelegate.swift'))).toBe(true);
});
