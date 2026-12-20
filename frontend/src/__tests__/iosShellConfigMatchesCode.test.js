// The iOS shell configuration must describe the app that actually exists.
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(REPO, ...p), 'utf8');

const IOS_APP = ['frontend', 'ios', 'App', 'App'];

const infoPlist = read(...IOS_APP, 'Info.plist');
const entitlements = read(...IOS_APP, 'App.entitlements');
const privacyManifest = read(...IOS_APP, 'PrivacyInfo.xcprivacy');

const capConfigTs = read('frontend', 'capacitor.config.ts');
const pbxproj = read('frontend', 'ios', 'App', 'App.xcodeproj', 'project.pbxproj');
const codemagic = read('codemagic.yaml');

const app = read('frontend', 'src', 'App.js')
  + read('frontend', 'src', 'screens', 'ChatDetail.js')
  + read('frontend', 'src', 'screens', 'DmDetail.js')
  + read('frontend', 'src', 'screens', 'RevenueScreen.js');
// The only file that touches the address book.
const contactsService = read('frontend', 'src', 'services', 'contacts.js');
const geolocationService = read('frontend', 'src', 'services', 'geolocation.js');
const billing = read('backend', 'routes', 'billing.js');
const firebaseService = read('backend', 'services', 'firebaseService.js');
const appDelegate = read(...IOS_APP, 'AppDelegate.swift');
const pkg = JSON.parse(read('frontend', 'package.json'));

// Two of the files under ios/ are GENERATED, not tracked.
const GENERATED_JSON = path.join(REPO, ...IOS_APP, 'capacitor.config.json');
const GENERATED_XML = path.join(REPO, ...IOS_APP, 'config.xml');
const hasGeneratedConfig = fs.existsSync(GENERATED_JSON) && fs.existsSync(GENERATED_XML);
const generatedConfig = () => JSON.parse(fs.readFileSync(GENERATED_JSON, 'utf8'));
const generatedXml = () => fs.readFileSync(GENERATED_XML, 'utf8');
const NEEDS_SYNC = 'SKIPPED, ios/App/App/capacitor.config.json and'
  + ' ios/App/App/config.xml are absent: `npx cap sync ios` generates them and'
  + ' gitignore excludes them, so they cannot exist in a fresh clone. Run the'
  + ' sync to make this check run';
/** Name decorator: a skipped check says in the report what did not run, and why. */
const g = (name) => (hasGeneratedConfig ? name : `${name} [${NEEDS_SYNC}]`);
const testGenerated = hasGeneratedConfig ? test : test.skip;

if (!hasGeneratedConfig) {
  // eslint-disable-next-line no-console
  console.warn(
    `[iosShellConfig] ${NEEDS_SYNC}. The generated-config drift checks did NOT run.`
  );
}

// The SVG/XLink XML namespaces are URIs that identify a vocabulary; no implementation
// ever resolves them.
const XML_NAMESPACE = /https?:\/\/www\.w3\.org\/[^'"`\s>]*/g;
const withoutXmlns = app.replace(XML_NAMESPACE, '');

const stripComments = (xml) => xml.replace(/<!--[\s\S]*?-->/g, '');

const plistKeys = (xml) =>
  [...stripComments(xml).matchAll(/<key>([^<]+)<\/key>/g)].map((m) => m[1]);

// Entitlement keys are reverse-DNS, so the dots have to be escaped or the
// pattern quietly matches a key it was not asked about.
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The <string> immediately following <key>name</key>, or null. */
const plistString = (xml, name) => {
  const m = stripComments(xml).match(
    new RegExp(`<key>${esc(name)}</key>\\s*<string>([\\s\\S]*?)</string>`)
  );
  return m ? m[1] : null;
};

/** The <string> members of the <array> immediately following <key>name</key>. */
const plistArray = (xml, name) => {
  const m = stripComments(xml).match(
    new RegExp(`<key>${esc(name)}</key>\\s*<array>([\\s\\S]*?)</array>`)
  );
  if (!m) return null;
  return [...m[1].matchAll(/<string>([\s\S]*?)<\/string>/g)].map((s) => s[1]);
};

const hasKey = (xml, name) => plistKeys(xml).includes(name);

// The files have to parse at all.
describe('the shell config files are well formed', () => {
  // These four files are the ones nothing else in the repo parses.
  const parses = (xml) => {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const error = doc.querySelector('parsererror');
    expect(error && error.textContent).toBeFalsy();
  };

  test.each([
    ['Info.plist', infoPlist],
    ['App.entitlements', entitlements],
    ['PrivacyInfo.xcprivacy', privacyManifest],
  ])('%s parses as XML', (name, xml) => parses(xml));

  testGenerated(g('the generated config.xml parses as XML'), () => parses(generatedXml()));

  test.each([
    ['Info.plist', infoPlist],
    ['App.entitlements', entitlements],
  ])('%s is a balanced plist with no duplicate keys', (name, xml) => {
    expect(xml).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>/);
    expect(xml).toMatch(/<plist version="1\.0">[\s\S]*<\/plist>\s*$/);

    const body = stripComments(xml);
    const count = (re) => (body.match(re) || []).length;
    expect(count(/<dict>/g)).toBe(count(/<\/dict>/g));
    expect(count(/<array>/g)).toBe(count(/<\/array>/g));
    expect(count(/<key>/g)).toBe(count(/<\/key>/g));
    expect(count(/<string>/g)).toBe(count(/<\/string>/g));

    // A duplicate key is legal XML and silently wins or loses depending on the
    // parser, which is the worst possible failure mode for an entitlement.
    const keys = plistKeys(xml);
    expect(keys).toHaveLength(new Set(keys).size);
  });

  testGenerated(g('the generated config.xml is balanced'), () => {
    expect(generatedXml()).toMatch(/<widget[\s\S]*<\/widget>\s*$/);
  });

  testGenerated(g('the generated capacitor.config.json is valid JSON'), () => {
    expect(() => generatedConfig()).not.toThrow();
  });
});

describe('every NS*UsageDescription is one the app actually needs', () => {
  const usageKeys = () => plistKeys(infoPlist).filter((k) => /UsageDescription$/.test(k));

  test('the plist declares exactly the six purpose strings the shell needs', () => {
    // Five are exercised by code.
    expect(usageKeys().sort()).toEqual([
      'NSCameraUsageDescription',
      'NSContactsUsageDescription',
      'NSLocationAlwaysAndWhenInUseUsageDescription',
      'NSLocationWhenInUseUsageDescription',
      'NSPhotoLibraryAddUsageDescription',
      'NSPhotoLibraryUsageDescription',
    ]);
  });

  test('a camera string is present exactly while something opens the camera', () => {
    // Two independent call sites, both getUserMedia inside the web view.
    const scannerSource = read('frontend', 'src', 'components', 'QrScanner.js');
    const viewfinder = /navigator\.mediaDevices\.getUserMedia\(/.test(app);
    const qrScanner = /new Html5Qrcode\(/.test(scannerSource) && /<QrScanner\b/.test(app);
    const opensCamera = viewfinder || qrScanner;

    expect(opensCamera).toBe(hasKey(infoPlist, 'NSCameraUsageDescription'));
    // Both are expected to be live today; if one is deleted, the string below
    // has to stop describing it.
    expect(viewfinder).toBe(true);
    expect(qrScanner).toBe(true);
  });

  test('a photo library string is present exactly while an image file input exists', () => {
    const picks = (app.match(/type="file" accept="image\/\*"/g) || []).length;
    expect(picks > 0).toBe(hasKey(infoPlist, 'NSPhotoLibraryUsageDescription'));

    // The three pickers the string describes: profile picture, flock chat, DM.
    expect(picks).toBe(3);
    for (const handler of [
      'handlePhotoUpload',
      'handleChatImageSelect',
      'handleDmImageSelect',
    ]) {
      expect(app).toContain(handler);
    }
    expect(app).not.toContain('handleVenueLogoUpload');
  });

  test('a photo-library-add string is present exactly while an image goes to the share sheet', () => {
    // A long-press Save to Photos on a chat photo is the same write.
    const appJs = read('frontend', 'src', 'App.js');
    const recapStart = appJs.indexOf('const shareNightRecap');
    expect(recapStart).toBeGreaterThan(-1);
    const recap = appJs.slice(recapStart, appJs.indexOf('}, [recapSharing, showToast]);', recapStart));
    const sharesImage = /new File\(\[blob\],[^)]*type:\s*'image\/png'/.test(recap)
      && /navigator\.share\(\{\s*files:\s*\[file\]/.test(recap);
    expect(sharesImage).toBe(true);
    expect(hasKey(infoPlist, 'NSPhotoLibraryAddUsageDescription')).toBe(sharesImage);

    // The string names a save the person chooses, and the button it names is
    // on screen under that label.
    const add = plistString(infoPlist, 'NSPhotoLibraryAddUsageDescription');
    expect(add).toMatch(/only when you choose/);
    expect(add).toContain('Share the night');
    expect(read('frontend', 'src', 'screens', 'FlockDetail.js')).toContain("'Share the night'");
  });

  test('a location string is present exactly while the client reads location', () => {
    const readsLocation =
      /navigator\.geolocation\.(getCurrentPosition|watchPosition)\(/.test(geolocationService)
      || /Geolocation\.(getCurrentPosition|watchPosition)\(/.test(geolocationService);
    expect(readsLocation).toBe(hasKey(infoPlist, 'NSLocationWhenInUseUsageDescription'));
    // And the app has to actually be wired to it, or the string above would be
    // describing a module nothing calls.
    expect(app).toMatch(/from '\.\/services\/geolocation'/);
    expect(app).not.toMatch(/navigator\.geolocation\./);
  });

  test('no purpose string promises stories while the client has no story surface', () => {
    // Same condition legalPagesMatchCode.test.js uses for the policy pages.
    expect(app).not.toMatch(/\bgetStories\b/);
    expect(app).not.toMatch(/\bcreateStory\b|\bpostStory\b|\bdeleteStory\b/);

    for (const key of usageKeys()) {
      expect(plistString(infoPlist, key)).not.toMatch(/\bstor(y|ies)\b/i);
    }
  });

  test('each purpose string names a specific use, in a sentence a user reads', () => {
    for (const key of usageKeys()) {
      const s = plistString(infoPlist, key);
      expect(s).not.toBeNull();

      // Apple rejects strings that restate the permission without saying what the app
      // does with it.
      expect(s.length).toBeGreaterThan(60);
      expect(s.startsWith('Flock')).toBe(true);
      expect(s.trim().endsWith('.')).toBe(true);

      // house rules: no em dashes in user-visible copy, and a permission prompt
      // is about as user-visible as text gets.
      expect(s).not.toMatch(/[—–]/);

      // Vague boilerplate Apple calls out by name.
      expect(s).not.toMatch(/to (provide|improve|enhance) (a |your )?(better )?(user )?experience/i);
      expect(s).not.toMatch(/\bfor app functionality\b|\bis required\b|\bneeds access\b/i);
    }
  });

  test('the camera and photo strings name only surfaces that exist', () => {
    const camera = plistString(infoPlist, 'NSCameraUsageDescription');
    const photos = plistString(infoPlist, 'NSPhotoLibraryUsageDescription');

    // Every noun these strings use has to be a real surface.
    expect(app).toContain("openCameraViewfinder('flock')");
    expect(app).toContain("openCameraViewfinder('dm')");
    const scannerSource = read('frontend', 'src', 'components', 'QrScanner.js');
    expect(scannerSource).toMatch(/const code = friendCodeFrom\([\s\S]{0,600}latest\.current\.onAdd\(code\)/);
    expect(app).toMatch(/onAdd=\{addFromScanner\}/);
    expect(app).toMatch(/const addFromScanner = useCallback\(async \(code\) => \{[\s\S]{0,200}await sendFriendCode\(code\)/);
    expect(app).toMatch(/const sendFriendCode = useCallback\(async \(code\) => \{[^}]{0,600}?const data = await addFriendByCode\(code\);/);

    for (const s of [camera, photos]) {
      expect(s).toMatch(/flock chat/i);
      expect(s).toMatch(/direct message/i);
      // Both reach the profile picture, so both say so.
      expect(s).toMatch(/profile/i);
      expect(s).not.toMatch(/venue/i);
    }
    expect(camera).toMatch(/scan/i);
  });

  test('the camera string covers the file inputs too, not just getUserMedia', () => {
    // A camera string that described only the in-app viewfinder would under-describe the
    // permission.
    const pickerHandlers = ['handlePhotoUpload'];
    for (const handler of pickerHandlers) expect(app).toContain(handler);
    // No picker pins itself to the library with capture=, so every one can
    // open the camera.
    expect(app).not.toMatch(/accept="image\/\*"\s+capture=/);

    const camera = plistString(infoPlist, 'NSCameraUsageDescription');
    expect(camera).toMatch(/profile/i);
  });
});

describe('the permissions that are absent are absent for a reason', () => {
  test('no microphone string: every getUserMedia call asks for audio: false', () => {
    const calls = [...app.matchAll(/navigator\.mediaDevices\.getUserMedia\(([^)]*)\)/g)];
    expect(calls.length).toBeGreaterThan(0);
    for (const [, args] of calls) expect(args).toMatch(/audio:\s*false/);
    expect(hasKey(infoPlist, 'NSMicrophoneUsageDescription')).toBe(false);
  });

  test('the contacts string is present exactly while native code reads contacts', () => {
    // Both directions, the way the rest of this file works.
    const declaresPlugin = Object.keys(pkg.dependencies).includes('@capacitor-community/contacts');
    const readsContacts = /Contacts\.getContacts\(/.test(contactsService)
      && /Contacts\.requestPermissions\(/.test(contactsService);
    expect(declaresPlugin).toBe(true);
    expect(readsContacts).toBe(true);
    expect(hasKey(infoPlist, 'NSContactsUsageDescription')).toBe(declaresPlugin && readsContacts);
  });

  test('the contacts string promises phone numbers only, and the projection keeps that promise', () => {
    // The string tells the user nothing but phone numbers leaves the phone.
    const projections = [...contactsService.matchAll(/getContacts\(\{\s*projection:\s*\{([^}]*)\}/g)];
    expect(projections.length).toBeGreaterThan(0);
    for (const [, fields] of projections) {
      expect(fields).toMatch(/phones:\s*true/);
      for (const forbidden of ['name', 'emails', 'image', 'note', 'postalAddresses', 'organization', 'birthday', 'urls']) {
        expect(fields).not.toMatch(new RegExp(`${forbidden}\s*:\s*true`));
      }
    }
    const contacts = plistString(infoPlist, 'NSContactsUsageDescription');
    expect(contacts).toMatch(/phone number/i);
    expect(contacts).toMatch(/not stored/i);
  });

  test('nothing writes to the address book, so there is no write path to describe', () => {
    // createContact and deleteContact are on the plugin and are not called.
    expect(contactsService).not.toMatch(/Contacts\.createContact\(|Contacts\.deleteContact\(/);
  });

  test('the contacts prompt cannot fire on launch', () => {
    // iOS asks once per install.
    const topLevelCall = /^\s*(await\s+)?(Contacts\.requestPermissions|readContactPhoneNumbers|syncContacts)\(/m;
    expect(topLevelCall.test(contactsService)).toBe(false);
    expect(contactsService).toMatch(/export async function readContactPhoneNumbers\(/);
  });

  test('the always-location string is the text Apple mandates, and nothing asks for always authorization', () => {
    expect(Object.keys(pkg.dependencies)).toContain('@capacitor/geolocation');

    // Read the whole installed iOS tree rather than one named file, so a
    // version bump that moves the code cannot quietly retire this check.
    const pluginIos = path.join(REPO, 'frontend', 'node_modules', '@capacitor', 'geolocation', 'ios');
    const swift = [];
    (function walk(dir) {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (e.name.endsWith('.swift')) swift.push(fs.readFileSync(full, 'utf8'));
      }
    })(pluginIos);
    expect(swift.length).toBeGreaterThan(0);
    const pluginSource = swift.join('\n');
    expect(pluginSource).toMatch(/requestLocationAuthorisation\(type: \.whenInUse\)/);
    expect(pluginSource).not.toMatch(/requestAlwaysAuthorization|\.always\b/);
    expect(geolocationService).not.toMatch(/requestPermissions|authorizationRequest/);
    // The always-and-when-in-use string exists only because Apple demands it when the
    // plugin binary references the API (ITMS-90683 on build 28).
    expect(hasKey(infoPlist, 'NSLocationAlwaysAndWhenInUseUsageDescription')).toBe(true);
    const always = infoPlist.match(/<key>NSLocationAlwaysAndWhenInUseUsageDescription<\/key>\s*<string>([^<]+)<\/string>/);
    expect(always).not.toBeNull();
    expect(always[1]).toMatch(/only while the app is open/);
    expect(always[1]).toMatch(/does not track you in the background/);
    expect(hasKey(infoPlist, 'NSLocationAlwaysUsageDescription')).toBe(false);
  });

  test('no calendar or NFC string: both features are plain HTTP, not native frameworks', () => {
    // getCalendarEvents / getNfcCheckin are REST calls in services/api.js, and NFC
    // check-in is a tag that opens a URL.
    expect(Object.keys(pkg.dependencies).join(' ')).not.toMatch(/calendar|nfc/i);
    expect(hasKey(infoPlist, 'NSCalendarsUsageDescription')).toBe(false);
    expect(hasKey(infoPlist, 'NFCReaderUsageDescription')).toBe(false);
  });

  test('no tracking string: nothing links the AppTrackingTransparency framework', () => {
    expect(pbxproj).not.toMatch(/AppTrackingTransparency/);
    expect(hasKey(infoPlist, 'NSUserTrackingUsageDescription')).toBe(false);
  });
});

// LSApplicationQueriesSchemes, against the code that builds the URLs.
describe('the queried URL schemes are exactly the ones the app can open', () => {
  // routes/billing.js is the only place in the product that produces a custom
  // scheme; App.js only ever builds https URLs.
  const builtSchemes = () =>
    [...billing.matchAll(/deepLink:\s*`([a-z][a-z0-9+.-]*):\/\//gi)].map((m) => m[1].toLowerCase());

  test('the plist lists every scheme billing.js builds, and nothing else', () => {
    const declared = plistArray(infoPlist, 'LSApplicationQueriesSchemes');
    expect(declared).not.toBeNull();
    expect([...new Set(declared)].sort()).toEqual([...new Set(builtSchemes())].sort());
  });

  test('the set is venmo and cashapp, and Zelle is deliberately not in it', () => {
    expect([...new Set(builtSchemes())].sort()).toEqual(['cashapp', 'venmo']);

    // Zelle has no shared scheme: it lives inside each bank's own app, so the route ships
    // written instructions instead of a link.
    expect(billing).toMatch(/method:\s*'zelle'[\s\S]{0,200}deepLink:\s*null/);
    expect(plistArray(infoPlist, 'LSApplicationQueriesSchemes')).not.toContain('zelle');
  });

  test('App.js itself introduces no custom scheme of its own', () => {
    // If it ever does, that scheme needs to join the array above.
    const literals = [...withoutXmlns.matchAll(/['"`]([a-z][a-z0-9+.-]*):\/\//gi)]
      .map((m) => m[1].toLowerCase());
    expect([...new Set(literals)].sort()).toEqual(['https']);
  });
});

// Background modes, against the payload the backend actually sends.
describe('background modes trace to real push behaviour', () => {
  test('no remote-notification mode while every push is an alert push', () => {
    // The mode is only earned by a push that wakes the app, which means content-available
    // in the aps payload.
    expect(firebaseService).toMatch(/'apns-push-type':\s*'alert'/);
    expect(firebaseService).not.toMatch(/content-available|contentAvailable/);

    const modes = plistArray(infoPlist, 'UIBackgroundModes') || [];
    expect(modes).not.toContain('remote-notification');
    expect(hasKey(infoPlist, 'UIBackgroundModes')).toBe(false);
  });

  test('no location background mode, and the app never asks to run in the background', () => {
    const modes = plistArray(infoPlist, 'UIBackgroundModes') || [];
    expect(modes).toEqual([]);
  });

  test('alert push still has everything it needs: the entitlement and the token bridge', () => {
    // Removing the background mode must not be mistaken for removing push.
    expect(plistString(entitlements, 'aps-environment')).toBe('production');
    expect(appDelegate).toMatch(/didRegisterForRemoteNotificationsWithDeviceToken/);
    expect(appDelegate).toMatch(/capacitorDidRegisterForRemoteNotifications/);
    expect(Object.keys(pkg.dependencies)).toContain('@capacitor-firebase/messaging');
  });
});

// Entitlements versus what is actually provisioned.
describe('entitlements match the shipping code and the signing pipeline', () => {
  test('Sign in with Apple is entitled exactly while the button ships', () => {
    const buttonShips =
      /import AppleSignInButton/.test(read('frontend', 'src', 'components', 'auth', 'LoginScreen.js')) &&
      /<AppleSignInButton/.test(read('frontend', 'src', 'components', 'auth', 'LoginScreen.js'));

    expect(buttonShips).toBe(hasKey(entitlements, 'com.apple.developer.applesignin'));
    // Guideline 4.8: it is required wherever Google sign-in is offered, so the
    // entitlement is not the thing to delete when signing fails.
    expect(buttonShips).toBe(true);
    expect(plistArray(entitlements, 'com.apple.developer.applesignin')).toEqual(['Default']);
  });

  test('aps-environment matches the profile type Codemagic fetches', () => {
    // production is correct for an App Store distribution profile and wrong for
    // a development one, so the two have to be read together.
    expect(codemagic).toMatch(/--type IOS_APP_STORE/);
    expect(plistString(entitlements, 'aps-environment')).toBe('production');
  });

  test('every associated domain entitled is one the deployment actually answers for', () => {
    const domains = [...entitlements.matchAll(/<string>applinks:([^<]+)<\/string>/g)].map((m) => m[1]);
    expect(hasKey(entitlements, 'com.apple.developer.associated-domains')).toBe(true);
    expect(domains.sort()).toEqual(['flockcorp.com', 'www.flockcorp.com']);

    // The other half, in this repo: the file exists and the path Apple fetches
    // is rewritten to it. A rewrite that stops matching is invisible on device.
    expect(fs.existsSync(path.join(REPO, 'frontend', 'api', 'apple-app-site-association.js'))).toBe(true);
    const vercel = JSON.parse(read('frontend', 'vercel.json'));
    expect(vercel.rewrites).toContainEqual({
      source: '/.well-known/apple-app-site-association',
      destination: '/api/apple-app-site-association',
    });

    // The association names TEAM.bundleid, so a bundle id change has to reach
    // this file too or the association matches no app that exists.
    expect(read('frontend', 'api', 'apple-app-site-association.js'))
      .toContain('${teamId}.com.flockcorp.flock');
  });

  test('the only URL scheme declared is the one Google Sign-In hands back', () => {
    // What is still pinned is the shape.
    expect(hasKey(infoPlist, 'CFBundleURLTypes')).toBe(true);
    const schemes = plistArray(infoPlist, 'CFBundleURLSchemes');
    expect(schemes).toEqual([expect.stringMatching(/^com\.googleusercontent\.apps\./)]);
    expect(stripComments(infoPlist)).not.toMatch(/<string>flock<\/string>/);

    // The native button reads the UNreversed id from this env var, and hides
    // itself when the var is missing, so the two are one setting in two files.
    expect(read('frontend', 'src', 'components', 'auth', 'useGoogleAuth.js'))
      .toContain('REACT_APP_GOOGLE_IOS_CLIENT_ID');
  });

  test('the project signs with this entitlements file in both configurations', () => {
    const refs = (pbxproj.match(/CODE_SIGN_ENTITLEMENTS = App\/App\.entitlements;/g) || []).length;
    expect(refs).toBe(2); // Debug and Release
  });
});

describe('App Transport Security has no exceptions to justify', () => {
  test('no ATS key at all, and in particular no blanket arbitrary loads', () => {
    expect(hasKey(infoPlist, 'NSAppTransportSecurity')).toBe(false);
    expect(stripComments(infoPlist)).not.toMatch(/NSAllowsArbitraryLoads/);
  });

  testGenerated(g('the Cordova whitelist in the generated config.xml grants nothing'), () => {
    /* <access origin="*"/> is stock Capacitor template boilerplate and is not an ATS
       exception. */
    const xml = generatedXml();
    expect(xml).toMatch(/<access origin="\*" \/>/);
    const deps = Object.keys(pkg.dependencies);
    expect(deps.filter((d) => /^cordova-plugin-whitelist$/.test(d))).toEqual([]);
    expect(xml).not.toMatch(/<allow-navigation/);
    expect(xml).not.toMatch(/<allow-intent/);
  });
});

// The three Capacitor configs, which is the drift shape this repo produces.
const PLUGIN_CLASSES = {
  '@capacitor-community/apple-sign-in': 'SignInWithApple',
  '@capacitor-community/contacts': 'ContactsPlugin',
  '@capacitor-firebase/app': 'FirebaseAppPlugin',
  '@capacitor-firebase/messaging': 'FirebaseMessagingPlugin',
  '@capacitor/app': 'AppPlugin',
  '@capacitor/haptics': 'HapticsPlugin',
  // Every call goes through services/geolocation.js, which uses navigator.geolocation on
  // the web.
  '@capacitor/geolocation': 'GeolocationPlugin',
  /* Every other entry here is a Swift class name, so do not "correct" this one to match
     the others' spelling by guessing. */
  '@capacitor/keyboard': 'KeyboardPlugin',
  '@capgo/capacitor-social-login': 'SocialLoginPlugin',
  '@revenuecat/purchases-capacitor': 'PurchasesPlugin',
};

describe('capacitor.config.ts and the copy under ios/ agree', () => {
  // The bundled copy wins at runtime, so a stale one would silently override the source
  // of truth.
  testGenerated.each(['appId', 'appName', 'webDir'])(
    g('%s matches'),
    (key) => {
      const value = generatedConfig()[key];
      expect(value).toBeTruthy();
      expect(capConfigTs).toMatch(new RegExp(`${key}:\\s*'${esc(value)}'`));
    }
  );

  testGenerated(g('the ios block matches'), () => {
    const json = generatedConfig();
    expect(json.ios.scrollEnabled).toBe(false);
    expect(json.ios.backgroundColor).toBe('#0b1a2e');
  });

  // The same two values, read from the file that IS tracked.
  test('capacitor.config.ts still declares the ios block the shell depends on', () => {
    expect(capConfigTs).toMatch(/scrollEnabled:\s*false/);
    expect(capConfigTs).toMatch(/backgroundColor:\s*'#0b1a2e'/);
  });

  testGenerated(g('the experimental SwiftPM package options match'), () => {
    const opts = generatedConfig().experimental.ios.spm.packageOptions;
    expect(Object.keys(opts).sort()).toEqual(['@capacitor-firebase/app', '@capacitor-firebase/messaging']);
    for (const name of Object.keys(opts)) {
      expect(opts[name].symlink).toBe(true);
      expect(capConfigTs).toContain(`'${name}'`);
    }
  });

  test('SocialLogin bundles Google only', () => {
    // This block is not cosmetic: the plugin's own sync hook reads it and comments the
    // unwanted SDKs out of its Package.swift.
    expect(capConfigTs).toMatch(/SocialLogin:\s*\{[\s\S]*?facebook:\s*false/);
    expect(hasKey(infoPlist, 'NSUserTrackingUsageDescription')).toBe(false);
  });

  testGenerated(g('the bundled copy says SocialLogin bundles Google only too'), () => {
    expect(generatedConfig().plugins.SocialLogin.providers).toEqual({
      google: true, facebook: false, apple: false, twitter: false,
    });
  });

  test('the status bar launches with light glyphs, and the app restyles it through SystemBars', () => {
    // 'DARK' is Capacitor's word for a dark background, which is what the splash and the
    // sign-in screen are.
    expect(capConfigTs).toMatch(/SystemBars:\s*\{\s*style:\s*'DARK',?\s*\}/);
    // setStyle is a no-op unless the view controller owns the status bar.
    expect(infoPlist).toMatch(/<key>UIViewControllerBasedStatusBarAppearance<\/key>\s*<true\/>/);
    // SystemBars ships inside @capacitor/core, so there is no plugin package
    // for the dependency check below to find, and none was added.
    expect(pkg.dependencies['@capacitor/core']).toBeTruthy();
    expect(Object.keys(pkg.dependencies).filter((d) => /status-?bar|system-?bars/i.test(d))).toEqual([]);
    // The runtime side: reached by a dynamic import behind the native-shell
    // guard, so the web build never defines window.Capacitor from here.
    const systemBars = read('frontend', 'src', 'services', 'systemBars.js');
    expect(systemBars).toMatch(/import\('@capacitor\/core'\)/);
    expect(systemBars).not.toMatch(/^import .* from '@capacitor\/core'/m);
    expect(systemBars).toMatch(/if \(!isNativeShell\(\)\) return;/);
  });

  test('every Capacitor plugin dependency has a declared plugin class', () => {
    // Everything in package.json that is a Capacitor plugin, less the three packages that
    // are the runtime itself rather than plugins.
    const NOT_PLUGINS = ['@capacitor/core', '@capacitor/cli', '@capacitor/ios'];
    const installed = Object.keys(pkg.dependencies).filter(
      (d) => /^@(capacitor(-community|-firebase)?|capgo)\//.test(d) || /-capacitor$/.test(d)
    ).filter((d) => !NOT_PLUGINS.includes(d));

    expect(installed.sort()).toEqual(Object.keys(PLUGIN_CLASSES).sort());
  });

  testGenerated(g('the generated packageClassList covers every plugin dependency'), () => {
    expect([...generatedConfig().packageClassList].sort()).toEqual(
      Object.values(PLUGIN_CLASSES).sort()
    );
  });
});

// The privacy manifest, against the native code that is actually linked.

// Apple's required-reason categories, with the symbols that put code in each
// (developer.apple.com, "Describing use of required reason API").
const REQUIRED_REASON_APIS = {
  NSPrivacyAccessedAPICategoryUserDefaults: /\b(?:NS)?UserDefaults\b/,
  NSPrivacyAccessedAPICategoryFileTimestamp:
    /\b(?:creationDate|modificationDate|fileModificationDate|contentModificationDateKey|creationDateKey|getattrlist|getattrlistbulk|fgetattrlist|getattrlistat)\b|\b(?:stat|fstat|fstatat|lstat)\s*\(/,
  NSPrivacyAccessedAPICategorySystemBootTime: /\b(?:systemUptime|mach_absolute_time)\b/,
  NSPrivacyAccessedAPICategoryDiskSpace:
    /\b(?:volumeAvailableCapacity\w*|volumeTotalCapacity\w*|systemFreeSize|systemSize|statfs|statvfs|fstatfs|fstatvfs)\b/,
  NSPrivacyAccessedAPICategoryActiveKeyboards: /\bactiveInputModes\b/,
};

// The reason codes Apple accepts per category, from the same page.
const ALLOWED_REASONS = {
  NSPrivacyAccessedAPICategoryUserDefaults: ['CA92.1', '1C8F.1', 'C56D.1', 'AC6B.1'],
  NSPrivacyAccessedAPICategoryFileTimestamp: ['DDA9.1', 'C617.1', '3B52.1', '0A2A.1'],
  NSPrivacyAccessedAPICategorySystemBootTime: ['35F9.1', '8FFB.1', '3D61.1'],
  NSPrivacyAccessedAPICategoryDiskSpace: ['85F4.1', 'E174.1', '7D9E.1', 'B728.1'],
  NSPrivacyAccessedAPICategoryActiveKeyboards: ['3EC4.1', '54BD.1'],
};

// Apple's NSPrivacyCollectedDataType and purpose enumerations, verbatim. Note
// the lower-case "or" in PhotosorVideos, which is Apple's spelling.
const APPLE_DATA_TYPES = [
  'Name', 'EmailAddress', 'PhoneNumber', 'PhysicalAddress', 'OtherUserContactInfo',
  'Health', 'Fitness', 'PaymentInfo', 'CreditInfo', 'OtherFinancialInfo',
  'PreciseLocation', 'CoarseLocation', 'SensitiveInfo', 'Contacts',
  'EmailsOrTextMessages', 'PhotosorVideos', 'AudioData', 'GameplayContent',
  'CustomerSupport', 'OtherUserContent', 'BrowsingHistory', 'SearchHistory',
  'UserID', 'DeviceID', 'PurchaseHistory', 'ProductInteraction', 'AdvertisingData',
  'OtherUsageData', 'CrashData', 'PerformanceData', 'OtherDiagnosticData',
  'EnvironmentScanning', 'Hands', 'Head', 'OtherDataTypes',
].map((t) => `NSPrivacyCollectedDataType${t}`);
const APPLE_PURPOSES = [
  'ThirdPartyAdvertising', 'DeveloperAdvertising', 'Analytics',
  'ProductPersonalization', 'AppFunctionality', 'Other',
].map((p) => `NSPrivacyCollectedDataTypePurpose${p}`);

/** A plist element as a plain value; a dict that repeats a key throws. */
const plistValue = (el) => {
  switch (el.tagName) {
    case 'dict': {
      const out = {};
      const kids = [...el.children];
      for (let i = 0; i < kids.length; i += 2) {
        const key = kids[i].textContent;
        if (kids[i].tagName !== 'key') throw new Error(`dict entry ${i} is <${kids[i].tagName}>, not <key>`);
        if (Object.prototype.hasOwnProperty.call(out, key)) throw new Error(`duplicate key ${key}`);
        out[key] = plistValue(kids[i + 1]);
      }
      return out;
    }
    case 'array': return [...el.children].map(plistValue);
    case 'string': return el.textContent;
    case 'true': return true;
    case 'false': return false;
    case 'integer': return Number(el.textContent);
    default: throw new Error(`unexpected plist element <${el.tagName}>`);
  }
};
const parsePlist = (xml) => {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  expect(doc.documentElement.tagName).toBe('plist');
  return plistValue(doc.documentElement.firstElementChild);
};

// Every native source file the App binary links: each plugin's ios/ tree (its
// test targets excluded, they never link) plus the app's own AppDelegate.
const NATIVE_SOURCE = /\.(swift|m|mm|h|c)$/;
const nativeSources = () => {
  const files = [];
  const walk = (dir, owner) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!/Tests?$/.test(e.name)) walk(full, owner);
      } else if (NATIVE_SOURCE.test(e.name)) {
        files.push({ owner, file: path.relative(REPO, full), text: fs.readFileSync(full, 'utf8') });
      }
    }
  };
  for (const pkgName of Object.keys(PLUGIN_CLASSES)) {
    const iosDir = path.join(REPO, 'frontend', 'node_modules', ...pkgName.split('/'), 'ios');
    const before = files.length;
    walk(iosDir, pkgName);
    // A package that moved its sources would otherwise make this scan pass
    // on nothing.
    if (files.length === before) throw new Error(`${pkgName} has no native sources under ios/`);
  }
  files.push({ owner: 'App', file: path.join(...IOS_APP, 'AppDelegate.swift'), text: appDelegate });
  return files;
};
// Comments are prose, and one plugin's comment says "Save the JSON string to
// UserDefaults"; a category is used when CODE names the API.
const withoutComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

describe('the privacy manifest ships, and declares what the linked code does', () => {
  test('PrivacyInfo.xcprivacy is in the App target\'s Copy Bundle Resources phase, once', () => {
    // A manifest that is not a bundle resource is a file in the repository
    // and nothing else: Apple reads it from the .app.
    const refs = [...pbxproj.matchAll(/(\w{24}) \/\* PrivacyInfo\.xcprivacy \*\/ = \{isa = PBXFileReference;[^}]*\bpath = PrivacyInfo\.xcprivacy;[^}]*\};/g)];
    expect(refs).toHaveLength(1);
    const refId = refs[0][1];
    const builds = [...pbxproj.matchAll(new RegExp(`(\\w{24}) /\\* PrivacyInfo\\.xcprivacy in Resources \\*/ = \\{isa = PBXBuildFile; fileRef = ${refId} `, 'g'))];
    expect(builds).toHaveLength(1);
    const buildId = builds[0][1];

    // The file reference sits in the App group, whose path is App/, so it
    // resolves to ios/App/App/PrivacyInfo.xcprivacy, the file read above.
    const appGroup = pbxproj.match(/\/\* App \*\/ = \{\s*isa = PBXGroup;\s*children = \(([\s\S]*?)\);\s*path = App;/);
    expect(appGroup).not.toBeNull();
    expect(appGroup[1]).toContain(`${refId} /* PrivacyInfo.xcprivacy */`);

    const target = pbxproj.match(/\/\* App \*\/ = \{\s*isa = PBXNativeTarget;[\s\S]*?buildPhases = \(([\s\S]*?)\);/);
    expect(target).not.toBeNull();
    const resourcesPhaseId = target[1].match(/(\w{24}) \/\* Resources \*\//)[1];
    const phase = pbxproj.match(new RegExp(`${resourcesPhaseId} /\\* Resources \\*/ = \\{\\s*isa = PBXResourcesBuildPhase;[\\s\\S]*?files = \\(([\\s\\S]*?)\\);`));
    expect(phase).not.toBeNull();
    expect(phase[1]).toContain(`${buildId} /* PrivacyInfo.xcprivacy in Resources */`);
  });

  test('the manifest uses only Apple\'s keys, types, purposes and reason codes', () => {
    const manifest = parsePlist(privacyManifest);
    expect(Object.keys(manifest).sort()).toEqual([
      'NSPrivacyAccessedAPITypes', 'NSPrivacyCollectedDataTypes',
      'NSPrivacyTracking', 'NSPrivacyTrackingDomains',
    ]);
    // No tracking, so no tracking domains; the ATT assertions above agree.
    expect(manifest.NSPrivacyTracking).toBe(false);
    expect(manifest.NSPrivacyTrackingDomains).toEqual([]);

    const seen = new Set();
    for (const entry of manifest.NSPrivacyCollectedDataTypes) {
      expect(Object.keys(entry).sort()).toEqual([
        'NSPrivacyCollectedDataType', 'NSPrivacyCollectedDataTypeLinked',
        'NSPrivacyCollectedDataTypePurposes', 'NSPrivacyCollectedDataTypeTracking',
      ]);
      expect(APPLE_DATA_TYPES).toContain(entry.NSPrivacyCollectedDataType);
      expect(seen.has(entry.NSPrivacyCollectedDataType)).toBe(false);
      seen.add(entry.NSPrivacyCollectedDataType);
      expect(typeof entry.NSPrivacyCollectedDataTypeLinked).toBe('boolean');
      expect(entry.NSPrivacyCollectedDataTypeTracking).toBe(false);
      expect(entry.NSPrivacyCollectedDataTypePurposes.length).toBeGreaterThan(0);
      for (const p of entry.NSPrivacyCollectedDataTypePurposes) expect(APPLE_PURPOSES).toContain(p);
    }

    for (const entry of manifest.NSPrivacyAccessedAPITypes) {
      expect(Object.keys(entry).sort()).toEqual(['NSPrivacyAccessedAPIType', 'NSPrivacyAccessedAPITypeReasons']);
      const allowed = ALLOWED_REASONS[entry.NSPrivacyAccessedAPIType];
      expect(allowed).toBeDefined();
      expect(entry.NSPrivacyAccessedAPITypeReasons.length).toBeGreaterThan(0);
      for (const r of entry.NSPrivacyAccessedAPITypeReasons) expect(allowed).toContain(r);
    }
  });

  test('every required-reason API the linked native code calls is declared, and nothing else is', () => {
    const used = {};
    for (const { owner, file, text } of nativeSources()) {
      const code = withoutComments(text);
      for (const [category, re] of Object.entries(REQUIRED_REASON_APIS)) {
        if (re.test(code)) (used[category] ||= []).push(`${owner}: ${file}`);
      }
    }
    // The scan has to see the calls that made this manifest necessary, or it
    // is proving nothing.
    expect((used.NSPrivacyAccessedAPICategoryUserDefaults || []).join('\n'))
      .toMatch(/@capacitor-community\/apple-sign-in/);
    expect((used.NSPrivacyAccessedAPICategoryUserDefaults || []).join('\n'))
      .toMatch(/@capgo\/capacitor-social-login/);

    const declared = parsePlist(privacyManifest).NSPrivacyAccessedAPITypes
      .map((e) => e.NSPrivacyAccessedAPIType);
    // Left side: what the binary calls.
    expect(Object.keys(used).sort()).toEqual([...declared].sort());
  });

  test('the collected data types are the App Privacy answers, and each one has code behind it', () => {
    const collected = Object.fromEntries(
      parsePlist(privacyManifest).NSPrivacyCollectedDataTypes.map((e) => [
        e.NSPrivacyCollectedDataType.replace('NSPrivacyCollectedDataType', ''),
        { linked: e.NSPrivacyCollectedDataTypeLinked, purposes: e.NSPrivacyCollectedDataTypePurposes.map((p) => p.replace('NSPrivacyCollectedDataTypePurpose', '')).sort() },
      ])
    );
    // The same grid as the App Privacy answers in App Store Connect.
    const AF = ['AppFunctionality'];
    expect(collected).toEqual({
      Name: { linked: true, purposes: AF },
      EmailAddress: { linked: true, purposes: AF },
      PhoneNumber: { linked: true, purposes: AF },
      OtherFinancialInfo: { linked: true, purposes: AF },
      PreciseLocation: { linked: true, purposes: AF },
      Contacts: { linked: true, purposes: AF },
      PhotosorVideos: { linked: true, purposes: AF },
      OtherUserContent: { linked: true, purposes: AF },
      UserID: { linked: true, purposes: ['Analytics', 'AppFunctionality'] },
      DeviceID: { linked: true, purposes: AF },
      ProductInteraction: { linked: true, purposes: ['Analytics'] },
      CrashData: { linked: false, purposes: AF },
    });

    // The crash row's code: the app posts the report the person chose to send,
    // and the server keeps it with no account attached.
    expect(read('frontend', 'src', 'services', 'crashReport.js')).toMatch(/\/api\/client-crash/);
    const crashRoute = read('backend', 'routes', 'clientCrash.js');
    expect(crashRoute).not.toMatch(/\bauthenticate\b/);
    expect(crashRoute).not.toMatch(/req\.user\b/);
    expect(crashRoute).toMatch(/RETENTION_DAYS = 90/);

    expect(hasKey(infoPlist, 'NSLocationWhenInUseUsageDescription')).toBe(true);
    expect(hasKey(infoPlist, 'NSCameraUsageDescription')).toBe(true);
    expect(hasKey(infoPlist, 'NSPhotoLibraryUsageDescription')).toBe(true);
    expect(hasKey(infoPlist, 'NSContactsUsageDescription')).toBe(true);
    expect(hasKey(entitlements, 'aps-environment')).toBe(true);
    expect(read('frontend', 'src', 'index.js')).toMatch(/import\('posthog-js'\)/);
  });
});

// Identity, version handling and deployment target, against codemagic.yaml.
describe('bundle identity and versioning agree across every file that states them', () => {
  const BUNDLE_ID = 'com.flockcorp.flock';

  test('the bundle id is the same in the three tracked places it appears', () => {
    expect(capConfigTs).toContain(`appId: '${BUNDLE_ID}'`);
    expect(pbxproj).toContain(`PRODUCT_BUNDLE_IDENTIFIER = ${BUNDLE_ID};`);
    expect(codemagic).toContain(`BUNDLE_ID: "${BUNDLE_ID}"`);
  });

  testGenerated(g('the generated ios copy carries the same bundle id'), () => {
    expect(generatedConfig().appId).toBe(BUNDLE_ID);
  });

  test('Info.plist takes version and build number from the build settings', () => {
    // Hardcoding either here is the classic way to ship a build number App
    // Store Connect has already seen; codemagic.yaml rewrites the pbxproj.
    expect(plistString(infoPlist, 'CFBundleShortVersionString')).toBe('$(MARKETING_VERSION)');
    expect(plistString(infoPlist, 'CFBundleVersion')).toBe('$(CURRENT_PROJECT_VERSION)');
    expect(pbxproj).toMatch(/MARKETING_VERSION = [\d.]+;/);
    expect(pbxproj).toMatch(/CURRENT_PROJECT_VERSION = \d+;/);
    expect(codemagic).toMatch(/CURRENT_PROJECT_VERSION = \$NEXT/);
  });

  testGenerated(g('the version in the generated config.xml is inert and does not pretend otherwise'), () => {
    /* Cordova would use this attribute; Capacitor does not, so the 1.0.0 here is template
       default rather than a version anybody ships. */
    const xml = generatedXml();
    expect(xml).toMatch(/version="1\.0\.0"/);
    expect(pbxproj).toMatch(/MARKETING_VERSION = /);
  });

  test('codemagic archives the project, scheme and entitlements that exist here', () => {
    expect(codemagic).toContain('XCODE_PROJECT: "ios/App/App.xcodeproj"');
    expect(codemagic).toContain('XCODE_SCHEME: "App"');
    expect(pbxproj).toContain('INFOPLIST_FILE = App/Info.plist;');
    expect(fs.existsSync(path.join(REPO, 'frontend', 'ios', 'App', 'App.xcodeproj'))).toBe(true);
  });

  test('the deployment target is one Capacitor 8 supports', () => {
    const targets = [...new Set((pbxproj.match(/IPHONEOS_DEPLOYMENT_TARGET = ([\d.]+);/g) || []))];
    expect(targets).toHaveLength(1); // one value across every configuration
    const version = Number(targets[0].match(/([\d.]+)/)[1]);
    expect(version).toBeGreaterThanOrEqual(14);
  });
});

// Presentation claims the app has to be able to honour.
describe('the declared device and orientation support is real', () => {
  test('portrait only, because every screen is a single portrait column', () => {
    expect(plistArray(infoPlist, 'UISupportedInterfaceOrientations')).toEqual([
      'UIInterfaceOrientationPortrait',
    ]);
    // Declaring iPad would put the app in front of a reviewer on a device the
    // layout has never been built for.
    expect(pbxproj).toMatch(/TARGETED_DEVICE_FAMILY = 1;/);
    expect(pbxproj).not.toMatch(/TARGETED_DEVICE_FAMILY = "1,2";/);
  });

  test('export compliance is declared, so it is not asked on every upload', () => {
    expect(stripComments(infoPlist)).toMatch(/<key>ITSAppUsesNonExemptEncryption<\/key>\s*<false\/>/);
  });

  test('the export exemption is earned: nothing shipped performs its own crypto', () => {
    // a crypto library joins the runtime dependencies, or 2.
    const CRYPTO_DEP =
      /crypto|cipher|sodium|forge|sjcl|nacl|jsencrypt|openpgp|aes-js|bcrypt|argon2/i;
    for (const dep of Object.keys(pkg.dependencies)) {
      expect(dep).not.toMatch(CRYPTO_DEP);
    }

    // Every shipped source file. Tests are excluded because they may spell
    // the very patterns they hunt (this file does).
    const files = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === '__tests__') continue;
        const p = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(p);
        else if (/\.(js|jsx|ts|tsx)$/.test(entry.name) && !/\.test\.\w+$/.test(entry.name)) {
          files.push(p);
        }
      }
    };
    walk(path.join(REPO, 'frontend', 'src'));
    expect(files.length).toBeGreaterThan(30); // the walk found the real tree

    const CRYPTO_CALL =
      /crypto\.subtle|CryptoJS|createCipher|createDecipher|createSign\(|\bpbkdf2\b|\bscrypt\b/;
    for (const f of files) {
      // Object form so a failure names the file instead of printing "true".
      expect({ file: path.relative(REPO, f), callsCrypto: CRYPTO_CALL.test(fs.readFileSync(f, 'utf8')) })
        .toEqual({ file: path.relative(REPO, f), callsCrypto: false });
    }
  });

  test('both storyboards the plist names actually exist', () => {
    // A storyboard named here and missing from the bundle is a launch crash,
    // and the first thing a reviewer would see.
    const dir = path.join(REPO, 'frontend', 'ios', 'App', 'App', 'Base.lproj');
    for (const key of ['UILaunchStoryboardName', 'UIMainStoryboardFile']) {
      const name = plistString(infoPlist, key);
      expect(name).toBeTruthy();
      expect(fs.existsSync(path.join(dir, `${name}.storyboard`))).toBe(true);
    }
  });

  test('the shipped WebView is not inspectable', () => {
    // Capacitor turns on Web Inspector when the CAPACITOR_DEBUG info key reads exactly
    // the string "true" (CapacitorBridge.swift).
    expect(plistString(infoPlist, 'CAPACITOR_DEBUG')).toBe('$(CAPACITOR_DEBUG)');
    expect(pbxproj).not.toMatch(/CAPACITOR_DEBUG\s*=\s*(true|YES)/i);
  });
});

describe('the build stops on the failures that used to ship green', () => {
  const signingCheck = () => {
    const step = codemagic.split(/^ {6}- name: /m).find((s) => /App\.entitlements/.test(s.split('\n')[0]));
    return step || '';
  };

  const plistStep = () => {
    const step = codemagic.split(/^ {6}- name: /m).find((s) => /GoogleService-Info\.plist/.test(s.split('\n')[0]));
    return step || '';
  };

  test('the archive is not the first thing that reads the fetched profile', () => {
    // Enabling a capability on the App ID invalidates every existing provisioning
    // profile.
    const order = ['fetch-signing-files', 'App.entitlements', 'build-ipa'];
    let at = -1;
    for (const marker of order) {
      const next = codemagic.indexOf(marker, at + 1);
      expect({ marker, found: next > at }).toEqual({ marker, found: true });
      at = next;
    }
  });

  test('the entitlement list is read from App.entitlements, not typed into the yaml', () => {
    // A hardcoded list is a list that stops being true the next time this app
    // declares a capability, and it stops being true silently.
    const step = signingCheck();
    expect(step).toContain('ios/App/App/App.entitlements');
    expect(step).toMatch(/security cms -D/);
    expect(step).toMatch(/application-identifier/);
    expect(step).toMatch(/exit 1/);
    expect(step).toMatch(/SIGNING CHECK FAILED/);
    expect(step).toMatch(/DO NOT delete the entitlement/);
    // No key name appears in anything the shell EXECUTES: the check must not know which
    // entitlements exist.
    const executable = step
      .split('\n')
      .filter((l) => !/^\s*#/.test(l) && !/^\s*echo\b/.test(l))
      .join('\n');
    for (const key of plistKeys(entitlements)) {
      expect({ key, hardcodedInYaml: executable.includes(key) }).toEqual({ key, hardcodedInYaml: false });
    }
  });

  test('a build with no push configuration stops instead of shipping to TestFlight', () => {
    // The placeholder GoogleService-Info.plist archives, signs, installs and runs.
    expect(codemagic).toMatch(/app_store_connect:\s*\n\s*auth:\s*integration/);
    expect(codemagic).toContain('PUSH CHECK FAILED');
    expect(codemagic).toContain('ALLOW_PUSHLESS_BUILD');
    // The placeholder still exists, but only behind the explicit override.
    const placeholderAt = codemagic.indexOf('invalid-placeholder');
    const overrideAt = codemagic.indexOf('ALLOW_PUSHLESS_BUILD');
    expect(placeholderAt).toBeGreaterThan(overrideAt);
  });

  test('a decoded push plist is checked for the bundle id it belongs to', () => {
    // A plist for another Firebase iOS app decodes perfectly, lints perfectly,
    // and registers APNs tokens that are accepted and never delivered to.
    expect(codemagic).toMatch(/plutil -lint/);
    expect(codemagic).toMatch(/Print :BUNDLE_ID/);
    expect(codemagic).toMatch(/PLIST_BUNDLE" != "\$BUNDLE_ID/);
  });

  test('the push plist is checked for the Firebase PROJECT, not only the app', () => {
    // The bundle id says the plist belongs to an app called com.flockcorp.flock.
    expect(codemagic).toMatch(/Print :PROJECT_ID/);
    expect(codemagic).toMatch(/PLIST_PROJECT" != "\$REACT_APP_FIREBASE_PROJECT_ID/);
    // Only when the web variable is actually set. The REACT_APP_FIREBASE_* six
    // are optional, and an absent one is not evidence of a mismatch.
    expect(codemagic).toMatch(/-z "\$\{REACT_APP_FIREBASE_PROJECT_ID:-\}"/);
  });

  test('a build where that comparison never ran does not print a line that says it did', () => {
    // A skipped check that reads as a passed one is the same invisible failure the whole
    // step exists to end, moved into the build log.
    const step = plistStep();
    expect(step).toMatch(/PROJECT_VERDICT=/);
    expect(step).toMatch(/WHICH NOTHING HERE CHECKED/);
    // Both branches feed the same line, so the closing message can never claim
    // more than the branch that produced it.
    expect(step).toMatch(/Firebase \$PROJECT_VERDICT\. PUSH IS ON IN THIS BUILD/);
    expect(step).not.toMatch(/Firebase project '\$PLIST_PROJECT'\. PUSH IS ON/);
  });

  test('the override that skips push cannot be tripped by a loose truthy value', () => {
    // Exact string, so TRUE, 1, yes and on all leave the stop armed. This is the
    // one variable in the group whose job is to let a broken build through.
    expect(codemagic).toMatch(/"\$\{ALLOW_PUSHLESS_BUILD:-\}" != "true"/);
  });

  test('every installed profile for this bundle id is checked, not the first one found', () => {
    const step = signingCheck();
    expect(step).not.toMatch(/MATCH="\$p";\s*break/);
    expect(step).toMatch(/FOUND=\$\(\(FOUND \+ 1\)\)/);
    expect(step).toMatch(/STALE=\$\(\(STALE \+ 1\)\)/);
    expect(step).toMatch(/\[ "\$STALE" -gt 0 \]/);
    expect(step).toMatch(/\[ "\$FOUND" -eq 0 \]/);
  });

  test('a profile is not called good because the list of entitlements to check was empty', () => {
    // The same defect as the one above, one level down.
    const step = signingCheck();
    expect(step).toMatch(/\[ -z "\$WANTED" \]/);
    // And it stops the build rather than warning, because a warning here is the
    // green build with dead push that this whole block of checks exists to end.
    const guardAt = step.indexOf('[ -z "$WANTED" ]');
    const loopAt = step.indexOf('for p in "$PROFILE_DIR"');
    expect(guardAt).toBeGreaterThan(-1);
    expect(guardAt).toBeLessThan(loopAt);
    expect(step.slice(guardAt, loopAt)).toMatch(/exit 1/);
  });
});

// The build environment the iOS shell needs has to be written down.
describe('every REACT_APP_ variable the shell reads is documented', () => {
  const envExample = read('frontend', '.env.example');

  const shippedSources = () => {
    const files = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === '__tests__') continue;
        const p = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(p);
        else if (/\.(js|jsx|ts|tsx)$/.test(entry.name) && !/\.test\.\w+$/.test(entry.name)) files.push(p);
      }
    };
    walk(path.join(REPO, 'frontend', 'src'));
    return files;
  };

  test('frontend/.env.example names every variable src actually reads', () => {
    // Following that instruction produced a green iOS build with no Google sign-in button
    // and no error anywhere.
    const used = new Set();
    for (const f of shippedSources()) {
      const src = fs.readFileSync(f, 'utf8');
      for (const m of src.matchAll(/process\.env\.(REACT_APP_[A-Z0-9_]+)/g)) used.add(m[1]);
    }
    expect(used.size).toBeGreaterThan(5); // the scan found the real tree

    const undocumented = [...used].filter((v) => !new RegExp(`^${v}=`, 'm').test(envExample)).sort();
    expect(undocumented).toEqual([]);
  });

  test('codemagic still points at that file rather than repeating the list', () => {
    expect(codemagic).toContain('frontend/.env.example');
  });
});
