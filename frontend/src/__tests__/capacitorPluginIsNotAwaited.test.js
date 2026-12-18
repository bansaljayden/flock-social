/**
 * A CAPACITOR PLUGIN MUST NEVER BE THE VALUE A PROMISE RESOLVES WITH.
 *
 * registerPlugin hands back a proxy that answers every property with a bridge
 * call, `then` included. A promise resolved with one therefore takes it for
 * another promise, calls `Plugin.then()` and waits for it, and nothing ever
 * answers. Three loaders did this (`import(...).then((m) => m.Contacts)`), and
 * on every iPhone the Contacts tab loaded for ever, each location request sat
 * out a three second silence before WebKit answered it, and the chat's message
 * box stayed under the keyboard.
 *
 * The suites were green because their stand-in plugins were plain objects,
 * which have no `then`. The stand-ins here are made by the real
 * registerPlugin.
 *
 * HOW TO RUN
 *   cd frontend && CI=true npx react-scripts test capacitorPluginIsNotAwaited --watchAll=false
 */
import { registerPlugin } from '@capacitor/core';

const fs = require('fs');
const path = require('path');

const mockContactsHalf = {
  checkPermissions: jest.fn(),
  requestPermissions: jest.fn(),
  getContacts: jest.fn(),
};
const mockGeoHalf = {
  checkPermissions: jest.fn(),
  getCurrentPosition: jest.fn(),
  watchPosition: jest.fn(),
  clearWatch: jest.fn(),
};

jest.mock('@capacitor-community/contacts', () => ({
  Contacts: jest.requireActual('@capacitor/core').registerPlugin('ContactsUnderTest', { web: () => mockContactsHalf }),
}));
jest.mock('@capacitor/geolocation', () => ({
  Geolocation: jest.requireActual('@capacitor/core').registerPlugin('GeolocationUnderTest', { web: () => mockGeoHalf }),
}));

const contacts = require('../services/contacts');
const geolocation = require('../services/geolocation');

const settled = (promise, ms = 400) => Promise.race([
  promise.then((value) => ({ value }), (error) => ({ error })),
  new Promise((resolve) => setTimeout(() => resolve('still waiting'), ms)),
]);

describe('run against plugins made by registerPlugin', () => {
  let wasNative;
  beforeEach(() => {
    wasNative = window.Capacitor.isNativePlatform;
    window.Capacitor.isNativePlatform = () => true;
    mockContactsHalf.checkPermissions.mockReset();
    mockContactsHalf.getContacts.mockReset();
    mockGeoHalf.checkPermissions.mockReset();
    mockGeoHalf.getCurrentPosition.mockReset();
  });
  afterEach(() => { window.Capacitor.isNativePlatform = wasNative; });

  test('the trap is real: a promise resolved with a plugin never settles', async () => {
    const quiet = (event) => event.preventDefault();
    window.addEventListener('unhandledrejection', quiet);
    const Plugin = registerPlugin('TrapUnderTest', { web: () => ({ then: () => new Promise(() => {}) }) });
    expect(await settled(Promise.resolve().then(() => Plugin), 100)).toBe('still waiting');
    window.removeEventListener('unhandledrejection', quiet);
  });

  test('the address book is read', async () => {
    mockContactsHalf.checkPermissions.mockResolvedValue({ contacts: 'granted' });
    mockContactsHalf.getContacts.mockResolvedValue({ contacts: [{ phones: [{ type: 'mobile', number: '202-555-0101' }] }] });
    const out = await settled(contacts.readContactPhoneNumbers());
    expect(out).toMatchObject({ value: { numbers: ['202-555-0101'], permission: 'granted' } });
  });

  test('a contacts plugin that says nothing ends in an error the screen can show', async () => {
    jest.useFakeTimers();
    try {
      mockContactsHalf.checkPermissions.mockReturnValue(new Promise(() => {}));
      const read = contacts.readContactPhoneNumbers().catch((err) => err);
      for (let i = 0; i < 30; i += 1) await Promise.resolve();
      jest.advanceTimersByTime(contacts.PERMISSION_WINDOW_MS);
      expect(await read).toMatchObject({ code: 'unavailable' });
    } finally {
      jest.useRealTimers();
    }
  });

  test('a book the plugin never hands over ends the same way, and a slow one is still read', async () => {
    jest.useFakeTimers();
    try {
      mockContactsHalf.checkPermissions.mockResolvedValue({ contacts: 'granted' });
      mockContactsHalf.getContacts.mockReturnValue(new Promise(() => {}));
      const silent = contacts.readContactPhoneNumbers().catch((err) => err);
      for (let i = 0; i < 30; i += 1) await Promise.resolve();
      jest.advanceTimersByTime(contacts.READ_WINDOW_MS);
      expect(await silent).toMatchObject({ code: 'unavailable' });

      let hand;
      mockContactsHalf.getContacts.mockReturnValue(new Promise((resolve) => { hand = resolve; }));
      const slow = contacts.readContactPhoneNumbers();
      for (let i = 0; i < 30; i += 1) await Promise.resolve();
      jest.advanceTimersByTime(contacts.READ_WINDOW_MS - 1000);
      hand({ contacts: [{ phones: [{ type: 'mobile', number: '202-555-0101' }] }] });
      expect(await slow).toMatchObject({ numbers: ['202-555-0101'], permission: 'granted' });
    } finally {
      jest.useRealTimers();
    }
  });

  test('a location comes from the plugin, not from the fallback after a silence', async () => {
    const fix = { coords: { latitude: 40.62, longitude: -75.37, accuracy: 12 } };
    mockGeoHalf.checkPermissions.mockResolvedValue({ location: 'granted' });
    mockGeoHalf.getCurrentPosition.mockResolvedValue(fix);
    const out = await settled(new Promise((resolve, reject) => {
      geolocation.getCurrentPosition(resolve, reject, { timeout: 10000 });
    }));
    expect(out).toEqual({ value: fix });
  });
});

describe('no loader in src hands a plugin to a promise', () => {
  const SRC = path.join(__dirname, '..');
  const files = [];
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((entry) => {
    const at = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name !== '__tests__') walk(at); } else if (/\.jsx?$/.test(entry.name)) files.push(at);
  });
  walk(SRC);

  // `import('@capacitor/x').then((m) => m.X)`, with or without a fallback, a
  // block body or a destructured argument, on one line or several.
  const BARE = /import\(\s*(?:\/\*[\s\S]*?\*\/\s*)?['"]@(?:capacitor|capacitor-community|capacitor-firebase|capgo|revenuecat)[^'"]*['"]\s*\)\s*\.then\(\s*(?:\(\s*(\w+)\s*\)|(\w+))\s*=>\s*(?:\{\s*return\s+)?(?:\1|\2)\.[A-Z]\w*\s*(?:\|\||\?\?|[);,}])/;
  const BARE_DESTRUCTURED = /import\(\s*['"]@(?:capacitor|capacitor-community|capacitor-firebase|capgo|revenuecat)[^'"]*['"]\s*\)\s*\.then\(\s*\(\s*\{\s*(\w+)\s*\}\s*\)\s*=>\s*(?:\{\s*return\s+)?\1\s*[);,}|?]/;
  // An async function that returns what it took off `window.Capacitor.Plugins`.
  const FROM_REGISTRY = /return\s+[\w.?]*Plugins\??\.[A-Z]\w*\s*;/;

  test('the patterns catch the lines that shipped', () => {
    expect(BARE.test("import('@capacitor-community/contacts').then((m) => m.Contacts);")).toBe(true);
    expect(BARE.test("import('@capacitor/geolocation')\n      .then((mod) => mod.Geolocation || null)")).toBe(true);
    expect(BARE_DESTRUCTURED.test("import('@capacitor/app').then(({ App }) => App)")).toBe(true);
    expect(FROM_REGISTRY.test('return cap.Plugins.Keyboard;')).toBe(true);
    expect(BARE.test("import('@capgo/capacitor-social-login').then((m) => m.SocialLogin?.logout({}))")).toBe(false);
    expect(BARE_DESTRUCTURED.test("import('@capacitor-firebase/messaging').then(({ FirebaseMessaging }) => FirebaseMessaging.deleteToken())")).toBe(false);
  });

  test('and nothing in src matches them', () => {
    expect(files.length).toBeGreaterThan(100);
    const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const guilty = files.filter((file) => {
      const src = strip(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'));
      return BARE.test(src) || BARE_DESTRUCTURED.test(src) || FROM_REGISTRY.test(src);
    }).map((file) => path.relative(SRC, file));
    expect(guilty).toEqual([]);
  });
});
