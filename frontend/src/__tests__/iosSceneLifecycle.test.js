/**
 * The shell follows the UIScene lifecycle, and its parts have to agree.
 *
 * An app built with the iOS 27 SDK does not launch on iOS 27 without it, and
 * each part below fails in its own quiet way when it is wrong: a manifest that
 * names a class the project does not compile is a black screen, a delegate
 * that builds no window is a black screen, and a delegate that drops a URL
 * means an invite link opens the app and then nothing happens. The web build
 * is green through all of them, and a Mac is not part of the development loop
 * here, so the agreement is checked from the files.
 *
 * codemagicXcodePin.test.js holds the other half: which Xcode builds this.
 */
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(REPO, ...p), 'utf8').replace(/\r\n/g, '\n');
const IOS = ['frontend', 'ios', 'App'];

// Comment-blind on purpose: every one of these files explains itself at
// length, and a check that matched inside a comment would pass on prose.
const plist = read(...IOS, 'App', 'Info.plist').replace(/<!--[\s\S]*?-->/g, '');
const swiftCode = (text) => text.replace(/^\s*\/\/.*$/gm, '');
const sceneDelegate = swiftCode(read(...IOS, 'App', 'SceneDelegate.swift'));
const appDelegate = swiftCode(read(...IOS, 'App', 'AppDelegate.swift'));
const pbxproj = read(...IOS, 'App.xcodeproj', 'project.pbxproj');
const packageSwift = swiftCode(read(...IOS, 'CapApp-SPM', 'Package.swift'));
const pkg = JSON.parse(read('frontend', 'package.json'));
const lock = JSON.parse(read('frontend', 'package-lock.json'));

/** The manifest's own <dict>, found by counting nesting, not by a lazy match. */
const sceneManifest = (() => {
  const start = plist.indexOf('<key>UIApplicationSceneManifest</key>');
  if (start < 0) return null;
  const open = plist.indexOf('<dict>', start);
  let depth = 0;
  const tag = /<dict>|<\/dict>/g;
  tag.lastIndex = open;
  for (let m = tag.exec(plist); m; m = tag.exec(plist)) {
    depth += m[0] === '<dict>' ? 1 : -1;
    if (depth === 0) return plist.slice(open, m.index + m[0].length);
  }
  return null;
})();
const manifestString = (key) => {
  const m = sceneManifest && sceneManifest.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`));
  return m ? m[1] : null;
};

describe('Info.plist declares one scene and names its delegate', () => {
  test('the scene manifest is there', () => {
    expect(sceneManifest).not.toBeNull();
  });

  test('the app has one window: multiple scenes are off', () => {
    expect(sceneManifest).toMatch(/<key>UIApplicationSupportsMultipleScenes<\/key>\s*<false\/>/);
  });

  test('there is exactly one configuration, for the application window role', () => {
    const roles = [...sceneManifest.matchAll(/<key>(UIWindowSceneSessionRole\w+)<\/key>/g)].map((m) => m[1]);
    expect(roles).toEqual(['UIWindowSceneSessionRoleApplication']);
    expect((sceneManifest.match(/<key>UISceneConfigurationName<\/key>/g) || [])).toHaveLength(1);
  });

  test('the delegate class is this target\'s SceneDelegate', () => {
    expect(manifestString('UISceneDelegateClassName')).toBe('$(PRODUCT_MODULE_NAME).SceneDelegate');
  });

  test('no scene storyboard, because the delegate builds the window in code', () => {
    // With UISceneStoryboardFile set as well, iOS builds a second Capacitor
    // view controller from Main.storyboard on every launch.
    expect(sceneManifest).not.toMatch(/UISceneStoryboardFile/);
    expect(sceneDelegate).toMatch(/UIWindow\(windowScene:/);
  });
});

describe('SceneDelegate.swift builds the window and passes on what iOS brings it', () => {
  test('it is the class the manifest names, and a window scene delegate', () => {
    expect(sceneDelegate).toMatch(/class SceneDelegate\s*:\s*UIResponder\s*,\s*UIWindowSceneDelegate\b/);
    expect(sceneDelegate).toMatch(/^import Capacitor$/m);
  });

  test('connecting a scene makes a visible window holding the Capacitor view controller', () => {
    const connect = sceneDelegate.match(/func scene\(_ scene: UIScene, willConnectTo[\s\S]*?\n {4}\}/);
    expect(connect).not.toBeNull();
    const body = connect[0];
    const at = (re) => body.search(re);
    expect(at(/window = UIWindow\(windowScene: windowScene\)/)).toBeGreaterThan(-1);
    expect(at(/window\?\.rootViewController = CAPBridgeViewController\(\)/)).toBeGreaterThan(at(/window = UIWindow\(/));
    expect(at(/window\?\.makeKeyAndVisible\(\)/)).toBeGreaterThan(at(/rootViewController = /));
    // The proxy is what keeps a cold-start URL until a plugin can hear it.
    expect(body).toMatch(/SceneDelegateProxy\.shared\.scene\(scene, willConnectTo: session, options: connectionOptions\)/);
  });

  test('a URL that opens the app reaches the App plugin', () => {
    expect(sceneDelegate).toMatch(
      /func scene\(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>\) \{\s*SceneDelegateProxy\.shared\.scene\(scene, openURLContexts: URLContexts\)/
    );
  });

  test('a universal link that opens the app reaches the App plugin', () => {
    expect(sceneDelegate).toMatch(
      /func scene\(_ scene: UIScene, continue userActivity: NSUserActivity\) \{\s*SceneDelegateProxy\.shared\.scene\(scene, continue: userActivity\)/
    );
  });
});

describe('AppDelegate.swift gives each scene that delegate', () => {
  test('configurationForConnecting returns the configuration the manifest names', () => {
    const hook = appDelegate.match(/configurationForConnecting connectingSceneSession: UISceneSession[\s\S]*?\n {4}\}/);
    expect(hook).not.toBeNull();
    const name = hook[0].match(/UISceneConfiguration\(name: "([^"]+)"/);
    expect(name).not.toBeNull();
    expect(name[1]).toBe(manifestString('UISceneConfigurationName'));
    expect(hook[0]).toMatch(/config\.delegateClass = SceneDelegate\.self/);
    expect(hook[0]).toMatch(/sessionRole: connectingSceneSession\.role/);
  });

  test('link handling is not left where iOS no longer delivers it', () => {
    // Under the scene lifecycle these two never run. Code left in them reads as
    // if it handled a link, and the next change to link handling goes there.
    expect(appDelegate).not.toMatch(/open url: URL/);
    expect(appDelegate).not.toMatch(/continue userActivity: NSUserActivity/);
  });
});

describe('the Xcode project compiles SceneDelegate.swift into the app', () => {
  const refs = [...pbxproj.matchAll(/(\w{24}) \/\* SceneDelegate\.swift \*\/ = \{isa = PBXFileReference;[^}]*\bpath = SceneDelegate\.swift;[^}]*\};/g)];

  test('one file reference, typed as Swift source', () => {
    expect(refs).toHaveLength(1);
    expect(refs[0][0]).toMatch(/lastKnownFileType = sourcecode\.swift;/);
  });

  test('it sits in the App group beside AppDelegate.swift', () => {
    const group = pbxproj.match(/\/\* App \*\/ = \{\s*isa = PBXGroup;\s*children = \(([\s\S]*?)\);\s*path = App;/);
    expect(group).not.toBeNull();
    expect(group[1]).toContain(`${refs[0][1]} /* SceneDelegate.swift */`);
    expect(group[1]).toMatch(/\/\* AppDelegate\.swift \*\//);
  });

  test('one build file points at it, and the target\'s Sources phase lists that build file', () => {
    const refId = refs[0][1];
    const builds = [...pbxproj.matchAll(new RegExp(`(\\w{24}) /\\* SceneDelegate\\.swift in Sources \\*/ = \\{isa = PBXBuildFile; fileRef = ${refId} `, 'g'))];
    expect(builds).toHaveLength(1);
    const target = pbxproj.match(/\/\* App \*\/ = \{\s*isa = PBXNativeTarget;[\s\S]*?buildPhases = \(([\s\S]*?)\);/);
    expect(target).not.toBeNull();
    const sourcesId = target[1].match(/(\w{24}) \/\* Sources \*\//);
    expect(sourcesId).not.toBeNull();
    const phase = pbxproj.match(new RegExp(`${sourcesId[1]} /\\* Sources \\*/ = \\{\\s*isa = PBXSourcesBuildPhase;[\\s\\S]*?files = \\(([\\s\\S]*?)\\);`));
    expect(phase).not.toBeNull();
    expect(phase[1]).toContain(`${builds[0][1]} /* SceneDelegate.swift in Sources */`);
    expect(phase[1]).toMatch(/\/\* AppDelegate\.swift in Sources \*\//);
  });

  test('the two ids are not reused by anything else in the project', () => {
    const refId = refs[0][1];
    const others = pbxproj.split('\n').filter((l) => l.includes(refId) && !l.includes('SceneDelegate.swift'));
    expect(others).toEqual([]);
  });
});

describe('Capacitor is a release that has the scene proxy', () => {
  // SceneDelegateProxy arrived in 8.5.0. Below that SceneDelegate.swift does
  // not compile.
  const atLeast = (version, major, minor) => {
    const [a, b] = version.split('.').map(Number);
    return a > major || (a === major && b >= minor);
  };
  const floor = (range) => range.replace(/^[\^~>=\s]+/, '');

  test('package.json asks for 8.5 or later of core, ios and the CLI', () => {
    for (const name of ['@capacitor/core', '@capacitor/ios', '@capacitor/cli']) {
      const range = (pkg.dependencies || {})[name] || (pkg.devDependencies || {})[name];
      expect(typeof range).toBe('string');
      expect(atLeast(floor(range), 8, 5)).toBe(true);
    }
  });

  test('the lockfile installs one version of core and ios, 8.5 or later', () => {
    const v = (name) => lock.packages[`node_modules/${name}`].version;
    expect(v('@capacitor/ios')).toBe(v('@capacitor/core'));
    expect(atLeast(v('@capacitor/ios'), 8, 5)).toBe(true);
  });

  test('the committed Swift package names the version the lockfile installs', () => {
    // `npx cap sync ios` rewrites this on the build machine; the committed
    // copy is kept by hand on Windows, so it can fall behind unnoticed.
    const m = packageSwift.match(/capacitor-swift-pm\.git", exact: "([^"]+)"/);
    expect(m).not.toBeNull();
    expect(m[1]).toBe(lock.packages['node_modules/@capacitor/ios'].version);
  });
});
