// The shell steps in codemagic.yaml, EXECUTED.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..', '..', '..');
const FIXTURES = path.join(__dirname, 'fixtures', 'codemagic');
const STUB_SOURCE = path.join(FIXTURES, 'stubs');
// The blob in git is LF, and `core.autocrlf=true` on a Windows clone rewrites the working
// copy to CRLF; the Codemagic Mac checks the same blob out unchanged.
const yaml = fs.readFileSync(path.join(REPO, 'codemagic.yaml'), 'utf8').replace(/\r\n/g, '\n');

const BUNDLE_ID = 'com.flockcorp.flock';

// pulling a step body out of the YAML Deliberately strict.
function stepScript(titleRe) {
  const lines = yaml.split('\n');
  let i = lines.findIndex((l) => {
    const m = /^ {6}- name: (.*)$/.exec(l);
    return m && titleRe.test(m[1]);
  });
  if (i < 0) throw new Error(`codemagic.yaml has no step named like ${titleRe}`);
  const title = lines[i].replace(/^ {6}- name: /, '');
  i += 1;
  if (!/^ {8}script: \|\s*$/.test(lines[i] || '')) {
    throw new Error(`the step "${title}" is no longer a "script: |" block, so this file cannot run it`);
  }
  i += 1;
  const body = [];
  for (; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === '') { body.push(''); continue; }
    if (!/^ {9}/.test(line)) break;
    body.push(line);
  }
  const indent = Math.min(...body.filter((l) => l !== '').map((l) => /^ */.exec(l)[0].length));
  return { title, body: `${body.map((l) => l.slice(indent)).join('\n')}\n` };
}

const PLIST_STEP = stepScript(/GoogleService-Info\.plist/);
const PROFILE_STEP = stepScript(/App\.entitlements/);
const REVENUECAT_STEP = stepScript(/RevenueCat key/);
const GOOGLE_STEP = stepScript(/Google iOS client id/);

// can this machine run a POSIX shell at all?
const SHELL_RAN_THE_FILE = 'shell-ran-the-file';
const runsAScriptFile = (cmd, scriptPath) => {
  const r = spawnSync(cmd, [scriptPath.replace(/\\/g, '/')], { encoding: 'utf8' });
  return !r.error && r.status === 0 && r.stdout === SHELL_RAN_THE_FILE;
};
const SHELLS = [
  'sh',
  'bash',
  'C:\\Program Files\\Git\\bin\\bash.exe',
  'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
];
const SH = (() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flock-codemagic-probe-'));
  try {
    const scriptPath = path.join(dir, 'probe.sh');
    fs.writeFileSync(scriptPath, `printf ${SHELL_RAN_THE_FILE}\n`, 'utf8');
    return SHELLS.find((c) => runsAScriptFile(c, scriptPath));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
})();
// The interpreter is resolved to its own sys.executable rather than passed on by name.
const PY = (() => {
  for (const name of ['python3', 'python']) {
    const r = spawnSync(name, ['-c', 'import plistlib, sys; print(sys.executable)'], { encoding: 'utf8' });
    const exe = !r.error && r.status === 0 ? (r.stdout || '').trim() : '';
    if (exe && fs.existsSync(exe)) return exe.replace(/\\/g, '/');
  }
  return null;
})();
const RUNNABLE = !!SH && !!PY;
const NEEDS_SHELL = 'SKIPPED, no POSIX shell and Python are reachable from this'
  + ' process: sh/bash and python3/python are what runs the step bodies, and'
  + ' both ship with Git for Windows and with macOS. Install Git Bash, or run'
  + ' this suite from one, to make these checks run';
const shellTest = RUNNABLE ? test : test.skip;
const s = (name) => (RUNNABLE ? name : `${name} [${NEEDS_SHELL}]`);

if (!RUNNABLE) {
  // eslint-disable-next-line no-console
  console.warn(
    `[codemagicShellSteps] ${NEEDS_SHELL}. NOTHING in codemagic.yaml's four shell`
    + ' steps was executed on this run.'
  );
}

// --- running one case ------------------------------------------------------
const fwd = (p) => p.replace(/\\/g, '/');
const b64 = (text) => Buffer.from(text, 'utf8').toString('base64');
const fixture = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

const SANDBOXES = [];
afterAll(() => {
  for (const root of SANDBOXES.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flock-codemagic-'));
  SANDBOXES.push(root);
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  for (const stub of fs.readdirSync(STUB_SOURCE)) {
    const text = fs.readFileSync(path.join(STUB_SOURCE, stub), 'utf8').replace(/\r\n/g, '\n');
    const target = path.join(bin, stub);
    fs.writeFileSync(target, text, 'utf8');
    fs.chmodSync(target, 0o755);
  }
  const work = path.join(root, 'work', 'ios', 'App', 'App');
  fs.mkdirSync(work, { recursive: true });
  // BOTH profile directories, because Xcode 16 moved the one that matters.
  const home = path.join(root, 'home', 'Library', 'MobileDevice', 'Provisioning Profiles');
  fs.mkdirSync(home, { recursive: true });
  const homeNew = path.join(root, 'home', 'Library', 'Developer', 'Xcode', 'UserData', 'Provisioning Profiles');
  fs.mkdirSync(homeNew, { recursive: true });
  return {
    root, bin, work, profiles: home, profilesNew: homeNew, cwd: path.join(root, 'work'),
  };
}

/** Builds a fresh sandbox and the environment one of the step bodies runs in. */
function prepare(step, opts = {}) {
  const box = sandbox();
  const scriptPath = path.join(box.root, 'step.sh');
  fs.writeFileSync(scriptPath, step.body, 'utf8');

  for (const [name, contents] of Object.entries(opts.files || {})) {
    fs.writeFileSync(path.join(box.work, name), contents, 'utf8');
  }
  for (const [name, contents] of Object.entries(opts.profiles || {})) {
    fs.writeFileSync(path.join(box.profiles, name), contents, 'utf8');
  }
  // Xcode 16+ location. Separate option so a test can put a profile in exactly
  // one directory and prove the step looks there.
  for (const [name, contents] of Object.entries(opts.profilesNew || {})) {
    fs.writeFileSync(path.join(box.profilesNew, name), contents, 'utf8');
  }
  // What `npm run build` leaves in build/static/js, for the RevenueCat key
  // step. No option, no directory: a build that wrote nothing.
  if (opts.build) {
    const js = path.join(box.cwd, 'build', 'static', 'js');
    fs.mkdirSync(js, { recursive: true });
    for (const [name, contents] of Object.entries(opts.build)) {
      fs.writeFileSync(path.join(js, name), contents, 'utf8');
    }
  }

  const env = {
    PATH: `${box.bin}${path.delimiter}${process.env.PATH}`,
    SystemRoot: process.env.SystemRoot || '',
    COMSPEC: process.env.COMSPEC || '',
    TEMP: process.env.TEMP || os.tmpdir(),
    TMP: process.env.TMP || os.tmpdir(),
    HOME: fwd(path.join(box.root, 'home')),
    PLIST_BUDDY: fwd(path.join(box.bin, 'PlistBuddy')),
    FIXTURE_PYTHON: PY,
    FIXTURE_PLISTBUDDY_ERR: opts.buddyErr || 'stdout',
    BUNDLE_ID,
    ...(opts.env || {}),
  };
  return { box, scriptPath, env };
}

function run(step, opts = {}) {
  const { box, scriptPath, env } = prepare(step, opts);
  const r = spawnSync(SH, [fwd(scriptPath)], { cwd: box.cwd, env, encoding: 'utf8' });
  if (r.error) throw r.error;
  return {
    code: r.status,
    out: `${r.stdout || ''}${r.stderr || ''}`,
    plist: () => fs.readFileSync(path.join(box.work, 'GoogleService-Info.plist'), 'utf8'),
  };
}

// The same run, started without waiting for it, so several can be in flight
// at once the way two checkouts running this suite on one machine are.
function runAsync(step, opts = {}) {
  const { box, scriptPath, env } = prepare(step, opts);
  return new Promise((resolve, reject) => {
    const child = spawn(SH, [fwd(scriptPath)], { cwd: box.cwd, env });
    let out = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out }));
  });
}

// Cheap, and it is the one thing that cannot be caught by the cases below going green.
describe('the step bodies come out of codemagic.yaml intact', () => {
  test('all four steps parse as runnable shell, not as an empty string', () => {
    expect(GOOGLE_STEP.body).toMatch(/^set -eu$/m);
    expect(GOOGLE_STEP.body).toMatch(/GOOGLE CHECK FAILED/);
    expect(GOOGLE_STEP.body).toMatch(/^schemes = \[s for t in d\.get\("CFBundleURLTypes"\) or \[\] for s in /m);
    expect(GOOGLE_STEP.body).toMatch(/^ {4}d = plistlib\.load\(f\)$/m);
    expect(PLIST_STEP.body).toMatch(/^set -eu$/m);
    expect(PLIST_STEP.body).toMatch(/PUSH CHECK FAILED/);
    expect(PLIST_STEP.body.split('\n').length).toBeGreaterThan(40);
    expect(PROFILE_STEP.body).toMatch(/^set -eu$/m);
    expect(PROFILE_STEP.body).toMatch(/SIGNING CHECK FAILED/);
    expect(PROFILE_STEP.body.split('\n').length).toBeGreaterThan(40);
    expect(REVENUECAT_STEP.body).toMatch(/^set -eu$/m);
    expect(REVENUECAT_STEP.body).toMatch(/PURCHASE CHECK FAILED/);
    expect(REVENUECAT_STEP.body.split('\n').length).toBeGreaterThan(40);
  });

  test('the Python inside the RevenueCat step survived the dedent', () => {
    expect(REVENUECAT_STEP.body).toMatch(/^for path in maps:$/m);
    expect(REVENUECAT_STEP.body).toMatch(/^ {4}with open\(path, encoding="utf-8"\) as f:$/m);
    expect(REVENUECAT_STEP.body).toMatch(/^ {8}sheet = 1$/m);
    expect(REVENUECAT_STEP.body).toMatch(/^print\(len\(maps\), sdk, sheet\)$/m);
  });

  test('the heredoc that writes the placeholder plist survived the dedent', () => {
    // The shell would report that as a syntax error at the end of the file, which is a
    // confusing way to find a broken parser.
    expect(PLIST_STEP.body).toMatch(/^PLIST_EOF$/m);
    expect(PLIST_STEP.body).toMatch(/^ *cat > "\$PLIST" <<'PLIST_EOF'$/m);
  });
});

describe(s('the push plist step, run'), () => {
  jest.setTimeout(30000);

  const withPlist = (name, env = {}) => run(PLIST_STEP, {
    env: { GOOGLE_SERVICE_INFO_PLIST: b64(fixture(name)), ...env },
  });

  shellTest('an absent GOOGLE_SERVICE_INFO_PLIST stops the build and names the variable', () => {
    const r = run(PLIST_STEP);
    expect(r.code).toBe(1);
    expect(r.out).toContain('PUSH CHECK FAILED: GOOGLE_SERVICE_INFO_PLIST is not set in the flock_web variable group.');
    expect(r.out).toContain('OVERRIDE: set ALLOW_PUSHLESS_BUILD=true');
    expect(r.out).not.toMatch(/PUSH IS ON/);
  });

  shellTest('the override is the exact string true, and nothing else is truthy', () => {
    for (const loose of ['TRUE', 'True', '1', 'yes', 'on']) {
      const r = run(PLIST_STEP, { env: { ALLOW_PUSHLESS_BUILD: loose } });
      expect({ loose, code: r.code }).toEqual({ loose, code: 1 });
    }
  });

  shellTest('the override writes a placeholder and says push is OFF, not ON', () => {
    const r = run(PLIST_STEP, { env: { ALLOW_PUSHLESS_BUILD: 'true' } });
    expect(r.code).toBe(0);
    expect(r.out).toContain('WARNING: ALLOW_PUSHLESS_BUILD=true, placeholder plist written, PUSH IS OFF IN THIS BUILD');
    expect(r.out).not.toMatch(/PUSH IS ON/);
    // The placeholder has to be a real plist or the archive fails on a missing
    // resource, which is the reason it is written at all.
    expect(r.plist()).toContain('<key>API_KEY</key><string>invalid-placeholder</string>');
  });

  shellTest('a value that is not base64 stops at the lint, not twenty minutes later', () => {
    const r = run(PLIST_STEP, { env: { GOOGLE_SERVICE_INFO_PLIST: 'this is not base64 at all !!!' } });
    expect(r.code).toBe(1);
    expect(r.out).toContain('PUSH CHECK FAILED: GOOGLE_SERVICE_INFO_PLIST did not decode to a valid plist.');
  });

  shellTest('a truncated base64 value stops at the lint too', () => {
    const whole = b64(fixture('google-service-good.plist'));
    const r = run(PLIST_STEP, { env: { GOOGLE_SERVICE_INFO_PLIST: whole.slice(0, Math.floor(whole.length / 2)) } });
    expect(r.code).toBe(1);
    expect(r.out).toContain('did not decode to a valid plist');
  });

  shellTest('a plist for another app is named by the bundle id it actually carries', () => {
    const r = withPlist('google-service-other-bundle.plist', { REACT_APP_FIREBASE_PROJECT_ID: 'flock-prod' });
    expect(r.code).toBe(1);
    expect(r.out).toContain("PUSH CHECK FAILED: this plist is registered to bundle id 'com.somebody.else', not com.flockcorp.flock.");
  });

  shellTest('the placeholder cannot be laundered back in through the variable', () => {
    // Someone who hits the stop, copies the placeholder out of the yaml and
    // base64s it into the group has done the thing the stop exists to prevent.
    const placeholder = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0"><dict>',
      '  <key>API_KEY</key><string>invalid-placeholder</string>',
      `  <key>BUNDLE_ID</key><string>${BUNDLE_ID}</string>`,
      '  <key>PROJECT_ID</key><string>placeholder</string>',
      '</dict></plist>',
    ].join('\n');
    const r = run(PLIST_STEP, { env: { GOOGLE_SERVICE_INFO_PLIST: b64(placeholder) } });
    expect(r.code).toBe(1);
    expect(r.out).toContain('PUSH CHECK FAILED: the decoded plist carries no usable API_KEY.');
  });

  shellTest('a plist with NO API_KEY is refused, whatever PlistBuddy prints when it says so', () => {
    for (const buddyErr of ['stdout', 'stderr']) {
      const r = run(PLIST_STEP, {
        buddyErr,
        env: {
          GOOGLE_SERVICE_INFO_PLIST: b64(fixture('google-service-no-api-key.plist')),
          REACT_APP_FIREBASE_PROJECT_ID: 'flock-prod',
        },
      });
      expect({ buddyErr, code: r.code }).toEqual({ buddyErr, code: 1 });
      expect(r.out).toContain('PUSH CHECK FAILED: the decoded plist carries no usable API_KEY.');
      expect(r.out).not.toMatch(/PUSH IS ON/);
    }
  });

  shellTest('a plist that names no Firebase project is refused rather than reported as unchecked', () => {
    for (const buddyErr of ['stdout', 'stderr']) {
      const r = run(PLIST_STEP, {
        buddyErr,
        env: { GOOGLE_SERVICE_INFO_PLIST: b64(fixture('google-service-no-project.plist')) },
      });
      expect({ buddyErr, code: r.code }).toEqual({ buddyErr, code: 1 });
      expect(r.out).toContain('PUSH CHECK FAILED: the decoded plist names no Firebase PROJECT_ID.');
      expect(r.out).not.toMatch(/PUSH IS ON/);
    }
  });

  shellTest('a plist from the wrong Firebase project is stopped and both projects are named', () => {
    const r = withPlist('google-service-staging.plist', { REACT_APP_FIREBASE_PROJECT_ID: 'flock-prod' });
    expect(r.code).toBe(1);
    expect(r.out).toContain("PUSH CHECK FAILED: this plist belongs to Firebase project 'flock-staging', but");
    expect(r.out).toContain("REACT_APP_FIREBASE_PROJECT_ID in the same variable group says 'flock-prod'.");
    expect(r.out).not.toMatch(/PUSH IS ON/);
  });

  shellTest('two halves that agree pass, and the line says they agreed', () => {
    const r = withPlist('google-service-good.plist', { REACT_APP_FIREBASE_PROJECT_ID: 'flock-prod' });
    expect(r.code).toBe(0);
    expect(r.out.trim().split('\n').pop()).toBe(
      "GoogleService-Info.plist written and verified for com.flockcorp.flock, Firebase project 'flock-prod',"
      + ' which is the project REACT_APP_FIREBASE_PROJECT_ID names too. PUSH IS ON IN THIS BUILD.'
    );
  });

  shellTest('a build where nothing compared the projects says so on the same line', () => {
    // This is defect 2 of the last round, executed.
    const r = withPlist('google-service-staging.plist');
    expect(r.code).toBe(0);
    expect(r.out).toContain(
      "Firebase project 'flock-staging', WHICH NOTHING HERE CHECKED:"
      + ' REACT_APP_FIREBASE_PROJECT_ID is not set in this group, so there was'
      + ' nothing to compare it against'
    );
    // And the passed sentence is not also present. A log carrying both lines
    // would be no better than a log carrying the wrong one.
    expect(r.out).not.toMatch(/which is the project REACT_APP_FIREBASE_PROJECT_ID names too/);
  });

  shellTest('a blank web variable is absent, not a project named nothing', () => {
    const r = withPlist('google-service-good.plist', { REACT_APP_FIREBASE_PROJECT_ID: '' });
    expect(r.code).toBe(0);
    expect(r.out).toContain('WHICH NOTHING HERE CHECKED');
  });
});

describe(s('the provisioning profile step, run'), () => {
  jest.setTimeout(30000);

  const GOOD = fixture('profile-complete.mobileprovision');
  const STALE = fixture('profile-stale.mobileprovision');
  const OTHER = fixture('profile-other-app.mobileprovision');
  const JUNK = fixture('profile-unreadable.mobileprovision');
  const DOMAINS = 'com.apple.developer.associated-domains';

  const withProfiles = (profiles, entitlements = 'entitlements-complete.plist', opts = {}) => run(PROFILE_STEP, {
    ...opts,
    files: { 'App.entitlements': fixture(entitlements) },
    profiles,
  });

  shellTest('one good profile passes, and the line counts what it read', () => {
    const r = withProfiles({ 'aaaa.mobileprovision': GOOD });
    expect(r.code).toBe(0);
    expect(r.out).toContain(`All 1 installed profiles for ${BUNDLE_ID} carry every entitlement this app declares.`);
    expect(r.out).toContain('App.entitlements declares: aps-environment com.apple.developer.applesignin com.apple.developer.associated-domains');
  });

  shellTest('a profile that predates the capability is stopped and named', () => {
    const r = withProfiles({ 'aaaa.mobileprovision': STALE });
    expect(r.code).toBe(1);
    expect(r.out).toContain('Profile: Flock App Store 2026-07-02');
    expect(r.out).toContain(`  STALE, missing: ${DOMAINS}`);
    expect(r.out).toContain(`SIGNING CHECK FAILED: 1 of 1 installed profiles for ${BUNDLE_ID} cannot sign this app.`);
    expect(r.out).toContain('DO NOT delete the entitlement to make this pass.');
  });

  shellTest('two profiles installed at once are both judged, in EITHER sort order', () => {
    // `xcode-project use-profiles` picks by its own rule, so a check that reads whichever
    // UUID filename sorts first is right half the time by coincidence.
    const orders = [
      { label: 'good sorts first', profiles: { 'aaaa.mobileprovision': GOOD, 'zzzz.mobileprovision': STALE } },
      { label: 'stale sorts first', profiles: { 'aaaa.mobileprovision': STALE, 'zzzz.mobileprovision': GOOD } },
    ];
    for (const { label, profiles } of orders) {
      const r = withProfiles(profiles);
      expect({ label, code: r.code }).toEqual({ label, code: 1 });
      expect(r.out).toContain(`SIGNING CHECK FAILED: 1 of 2 installed profiles for ${BUNDLE_ID} cannot sign this app.`);
      expect(r.out).toContain('Flock App Store 2026-07-02');
      // The good one is reported as good in the same run, so "delete every
      // profile marked STALE above" cannot be read as "delete both".
      expect(r.out).toContain('  carries every entitlement this app declares.');
    }
  });

  shellTest('two good profiles pass and both are counted', () => {
    const r = withProfiles({ 'aaaa.mobileprovision': GOOD, 'zzzz.mobileprovision': GOOD });
    expect(r.code).toBe(0);
    expect(r.out).toContain(`All 2 installed profiles for ${BUNDLE_ID} carry every entitlement this app declares.`);
  });

  shellTest('no profile installed names both directories it searched', () => {
    const r = withProfiles({});
    expect(r.code).toBe(1);
    expect(r.out).toContain(`SIGNING CHECK FAILED: no provisioning profile for ${BUNDLE_ID} was installed.`);
    expect(r.out).toContain('Searched both profile directories:');
    expect(r.out).toContain('Library/MobileDevice/Provisioning Profiles');
    expect(r.out).toContain('Library/Developer/Xcode/UserData/Provisioning Profiles');
  });

  // Xcode 16 moved the profile directory.
  shellTest('a profile in the Xcode 16 directory alone is found', () => {
    const r = run(PROFILE_STEP, {
      files: { 'App.entitlements': fixture('entitlements-complete.plist') },
      profilesNew: { 'aaaa.mobileprovision': GOOD },
    });
    expect(r.code).toBe(0);
    expect(r.out).toContain(`All 1 installed profiles for ${BUNDLE_ID} carry every entitlement this app declares.`);
  });

  shellTest('a stale profile hiding in the Xcode 16 directory still fails the build', () => {
    // The archive reaches both directories, so a stale profile in the new one
    // is exactly as fatal as a stale profile in the old one.
    const r = run(PROFILE_STEP, {
      files: { 'App.entitlements': fixture('entitlements-complete.plist') },
      profiles: { 'aaaa.mobileprovision': GOOD },
      profilesNew: { 'zzzz.mobileprovision': STALE },
    });
    expect(r.code).toBe(1);
    expect(r.out).toContain(`SIGNING CHECK FAILED: 1 of 2 installed profiles for ${BUNDLE_ID} cannot sign this app.`);
  });

  shellTest('a profile for a different app id is not this app having a profile', () => {
    const r = withProfiles({ 'aaaa.mobileprovision': OTHER });
    expect(r.code).toBe(1);
    expect(r.out).toContain(`SIGNING CHECK FAILED: no provisioning profile for ${BUNDLE_ID} was installed.`);
  });

  shellTest('a file security cannot decode is skipped without taking the step down', () => {
    const r = withProfiles({ 'aaaa.mobileprovision': JUNK, 'zzzz.mobileprovision': GOOD });
    expect(r.code).toBe(0);
    expect(r.out).toContain(`All 1 installed profiles for ${BUNDLE_ID} carry every entitlement this app declares.`);
  });

  shellTest('an EMPTY App.entitlements stops the build instead of passing every profile', () => {
    // Defect 1 of the last round, executed.
    const r = withProfiles(
      { 'aaaa.mobileprovision': GOOD, 'zzzz.mobileprovision': STALE },
      'entitlements-empty.plist'
    );
    expect(r.code).toBe(1);
    expect(r.out).toContain('SIGNING CHECK FAILED: ios/App/App/App.entitlements declares nothing this check can ask about.');
    expect(r.out).not.toMatch(/carry every entitlement this app declares/);
    expect(r.out).toContain('     com.apple.developer.applesignin for Guideline 4.8');
  });

  shellTest('an App.entitlements whose keys are blank is empty too', () => {
    const r = withProfiles(
      { 'aaaa.mobileprovision': GOOD, 'zzzz.mobileprovision': STALE },
      'entitlements-blank-key.plist'
    );
    expect(r.code).toBe(1);
    expect(r.out).toContain('SIGNING CHECK FAILED: ios/App/App/App.entitlements declares nothing this check can ask about.');
    expect(r.out).not.toMatch(/carry every entitlement this app declares/);
  });

  shellTest('the entitlement list is read from the file, so a new capability is covered with no edit', () => {
    // The point of reading App.entitlements instead of typing the list into the yaml.
    const declared = fixture('entitlements-complete.plist')
      .replace('</dict>', '\t<key>com.apple.developer.healthkit</key>\n\t<true/>\n</dict>');
    const r = run(PROFILE_STEP, {
      files: { 'App.entitlements': declared },
      profiles: { 'aaaa.mobileprovision': GOOD },
    });
    expect(r.code).toBe(1);
    expect(r.out).toContain('  STALE, missing: com.apple.developer.healthkit');
  });

  shellTest('a missing entitlement is missing on either PlistBuddy stream', () => {
    for (const buddyErr of ['stdout', 'stderr']) {
      const r = withProfiles({ 'aaaa.mobileprovision': STALE }, 'entitlements-complete.plist', { buddyErr });
      expect({ buddyErr, code: r.code }).toEqual({ buddyErr, code: 1 });
      expect(r.out).toContain(`  STALE, missing: ${DOMAINS}`);
    }
  });

  // The step decoded every profile to one fixed path,
  // /tmp/flock-provisioning-profile.plist, and read it back with PlistBuddy a moment
  // later.
  shellTest('runs on one machine at the same time never read each other\'s profile', async () => {
    const runs = Array.from({ length: 8 }, (_, i) => (i % 2 === 0
      ? { profile: GOOD, want: 0 }
      : { profile: STALE, want: 1 }));
    const results = await Promise.all(runs.map(({ profile }) => runAsync(PROFILE_STEP, {
      files: { 'App.entitlements': fixture('entitlements-complete.plist') },
      profiles: { 'aaaa.mobileprovision': profile },
    })));
    results.forEach((r, i) => {
      expect({ run: i, code: r.code }).toEqual({ run: i, code: runs[i].want });
    });
  }, 120000);

  test('the decoded profile goes to a file of its own, not a shared path', () => {
    expect(PROFILE_STEP.body).toMatch(/^DECODED_DIR=\$\(mktemp -d [^)]*XXXXXX\)$/m);
    expect(PROFILE_STEP.body).toMatch(/^trap 'rm -rf "\$DECODED_DIR"' EXIT$/m);
    expect(PROFILE_STEP.body).toMatch(/^DECODED="\$DECODED_DIR\/profile\.plist"$/m);
    expect(PROFILE_STEP.body).not.toMatch(/^DECODED=\/tmp\//m);
  });
});

// The App Store build is made with REACT_APP_PURCHASES=iap, which carries the SDK and the
// Pro sheet, so it must have the key.
describe(s('the RevenueCat key step, run'), () => {
  jest.setTimeout(30000);

  // Source maps as far as this step reads them. Paths are what CRA writes:
  // relative to src, node_modules one level up.
  const map = (sources, sourcesContent = sources.map(() => '')) => JSON.stringify({
    version: 3, file: 'x.js', sources, sourcesContent, mappings: '',
  });
  const OFF_BUILD = {
    'main.0123abcd.js.map': map(['index.js', 'App.js', '../node_modules/react-dom/index.js']),
    '1234.89abcdef.chunk.js.map': map(['screens/VenueDashboard.js', 'components/venue/VenueBillingControl.js']),
  };
  const ON_BUILD = {
    ...OFF_BUILD,
    '5678.fedcba98.chunk.js.map': map(['services/purchases.js', '../node_modules/@revenuecat/purchases-capacitor/dist/esm/index.js']),
  };
  // What `REACT_APP_PURCHASES=iap npm run build` writes: the SDK's chunk, and
  // the Pro sheet's, which App.js loads behind the same flag.
  const SHEET = { '9abc.01234567.chunk.js.map': map(['components/PaywallSheet.js', 'lib/proPricing.js']) };
  const IAP_BUILD = { ...ON_BUILD, ...SHEET };
  // The sheet with no SDK: a gate that dropped the import but kept the sheet.
  const SHEET_NO_STORE = { ...OFF_BUILD, ...SHEET };
  const NO_STORE = 'PURCHASE CHECK FAILED: this build carries the Flock Pro sheet but not the RevenueCat SDK,';
  const build = (files, key) => run(REVENUECAT_STEP, {
    build: files,
    env: key === undefined ? {} : { REACT_APP_REVENUECAT_IOS_KEY: key },
  });
  const SELLS_NOTHING = 'This build sells nothing: the RevenueCat SDK is not in it';

  shellTest('a build made with purchases off passes with no key, and says why', () => {
    const r = build(OFF_BUILD);
    expect(r.code).toBe(0);
    expect(r.out).toContain(SELLS_NOTHING);
    expect(r.out).not.toMatch(/PURCHASE CHECK FAILED/);
  });

  shellTest('a build made with purchases off ignores the key entirely, a wrong one included', () => {
    for (const key of ['', 'goog_abc123', 'appl_abc123']) {
      const r = build(OFF_BUILD, key);
      expect({ key, code: r.code }).toEqual({ key, code: 0 });
      expect(r.out).toContain(SELLS_NOTHING);
    }
  });

  shellTest('a build that sells Pro with no key stops and names the variable', () => {
    for (const key of [undefined, '']) {
      const r = build(ON_BUILD, key);
      expect({ key, code: r.code }).toEqual({ key, code: 1 });
      expect(r.out).toContain('PURCHASE CHECK FAILED: this build sells Flock Pro, and REACT_APP_REVENUECAT_IOS_KEY is not set.');
      expect(r.out).toContain('FIX: set REACT_APP_REVENUECAT_IOS_KEY in the flock_web group');
    }
  });

  shellTest('a key that is not the Apple one stops it too', () => {
    // RevenueCat's Google key, a secret key, a bare prefix, and two values a
    // paste into the variable group can leave behind.
    for (const key of ['goog_abc123', 'sk_abc123', 'appl_', 'appl_abc123\n', ' appl_abc123', 'APPL_abc123']) {
      const r = build(ON_BUILD, key);
      expect({ key, code: r.code }).toEqual({ key, code: 1 });
      expect(r.out).toContain("REACT_APP_REVENUECAT_IOS_KEY is not\nRevenueCat's Apple key. It has to start with appl_");
    }
  });

  shellTest('the Apple key passes, and the log does not print it', () => {
    const r = build(ON_BUILD, 'appl_AbCdEf123456');
    expect(r.code).toBe(0);
    expect(r.out.trim()).toBe("This build sells Flock Pro, and REACT_APP_REVENUECAT_IOS_KEY is RevenueCat's Apple key (17 characters).");
    expect(r.out).not.toContain('AbCdEf123456');
  });

  shellTest('the App Store build (iap) stops with no key, and with a key that is not the Apple one', () => {
    for (const key of [undefined, '']) {
      const r = build(IAP_BUILD, key);
      expect({ key, code: r.code }).toEqual({ key, code: 1 });
      expect(r.out).toContain('PURCHASE CHECK FAILED: this build sells Flock Pro, and REACT_APP_REVENUECAT_IOS_KEY is not set.');
      expect(r.out).toContain('FIX: set REACT_APP_REVENUECAT_IOS_KEY in the flock_web group');
    }
    for (const key of ['goog_abc123', 'appl_', 'appl_abc123\n']) {
      const r = build(IAP_BUILD, key);
      expect({ key, code: r.code }).toEqual({ key, code: 1 });
      expect(r.out).toContain("RevenueCat's Apple key. It has to start with appl_");
    }
  });

  shellTest('the App Store build (iap) passes with the Apple key', () => {
    const r = build(IAP_BUILD, 'appl_AbCdEf123456');
    expect(r.code).toBe(0);
    expect(r.out.trim()).toBe("This build sells Flock Pro, and REACT_APP_REVENUECAT_IOS_KEY is RevenueCat's Apple key (17 characters).");
  });

  shellTest('a build with the Pro sheet and no RevenueCat SDK stops, whatever the key', () => {
    for (const key of [undefined, 'appl_AbCdEf123456']) {
      const r = build(SHEET_NO_STORE, key);
      expect({ key, code: r.code }).toEqual({ key, code: 1 });
      expect(r.out).toContain(NO_STORE);
      expect(r.out).not.toContain(SELLS_NOTHING);
    }
  });

  shellTest('the SDK named only in a file\'s text is not the SDK in the bundle', () => {
    // A map carries every source file's text too. A comment that mentions the
    // package must not turn a build that sells nothing into one that does.
    const files = {
      'main.0123abcd.js.map': map(['lib/purchasesBuild.js'], ["// RevenueCat (@revenuecat/purchases-capacitor/dist) is not in this build"]),
    };
    const r = build(files);
    expect(r.code).toBe(0);
    expect(r.out).toContain(SELLS_NOTHING);
  });

  shellTest('no source maps at all stops the build rather than guessing', () => {
    for (const files of [undefined, {}, { 'main.0123abcd.js': 'console.log(1)' }]) {
      const r = build(files);
      expect(r.code).toBe(1);
      expect(r.out).toContain('PURCHASE CHECK FAILED: build/static/js has no source maps');
    }
  });

  shellTest('a map that cannot be read stops it too', () => {
    const r = build({ ...ON_BUILD, 'broken.chunk.js.map': '{ not json' }, 'appl_AbCdEf123456');
    expect(r.code).toBe(1);
    expect(r.out).toContain('PURCHASE CHECK FAILED: the source maps under build/static/js could not be read,');
  });
});

// The Google iOS client id step.
describe(s('the Google iOS client id step, run'), () => {
  jest.setTimeout(30000);

  const REAL_PLIST = fs.readFileSync(path.join(REPO, 'frontend', 'ios', 'App', 'App', 'Info.plist'), 'utf8')
    .replace(/\r\n/g, '\n');
  const SCHEME = /<string>(com\.googleusercontent\.apps\.[^<]+)<\/string>/.exec(REAL_PLIST)[1];
  const IOS_ID = `${SCHEME.replace(/^com\.googleusercontent\.apps\./, '')}.apps.googleusercontent.com`;
  const WEB_ID = '1012360079798-0123456789abcdefghijklmnopqrstuv.apps.googleusercontent.com';
  const check = (env, plist = REAL_PLIST) => run(GOOGLE_STEP, {
    files: { 'Info.plist': plist },
    env,
  });

  shellTest('the id whose reversed form is the plist scheme passes, and says what it compared', () => {
    const r = check({ REACT_APP_GOOGLE_IOS_CLIENT_ID: IOS_ID, REACT_APP_GOOGLE_CLIENT_ID: WEB_ID });
    expect(r.code).toBe(0);
    expect(r.out.trim()).toBe(`Google sign-in: REACT_APP_GOOGLE_IOS_CLIENT_ID matches the URL scheme in Info.plist (${SCHEME}).`);
  });

  const BOTH = { REACT_APP_GOOGLE_IOS_CLIENT_ID: IOS_ID, REACT_APP_GOOGLE_CLIENT_ID: WEB_ID };
  const withOne = (name, value) => {
    const env = { ...BOTH };
    if (value === undefined) delete env[name]; else env[name] = value;
    return env;
  };
  const NAMES = ['REACT_APP_GOOGLE_IOS_CLIENT_ID', 'REACT_APP_GOOGLE_CLIENT_ID'];

  shellTest('either id unset stops the build, because the button would hide itself', () => {
    for (const name of NAMES) {
      for (const value of [undefined, '']) {
        const r = check(withOne(name, value));
        expect({ name, value, code: r.code }).toEqual({ name, value, code: 1 });
        expect(r.out).toContain(`GOOGLE CHECK FAILED: ${name} is not set in the flock_web group.`);
        expect(r.out).not.toMatch(/^Google sign-in:/m);
      }
    }
  });

  shellTest('the FIX line names the right client for each', () => {
    expect(check(withOne(NAMES[0], undefined)).out).toContain('FIX: set it to the iOS OAuth client id');
    expect(check(withOne(NAMES[1], undefined)).out).toContain("FIX: set it to the web OAuth client id, the one the backend's GOOGLE_CLIENT_ID holds.");
  });

  shellTest('a pasted id with a space or a line break around it stops it', () => {
    for (const name of NAMES) {
      for (const value of [`${BOTH[name]}\n`, ` ${BOTH[name]}`, `${BOTH[name]} `]) {
        const r = check(withOne(name, value));
        expect({ name, value, code: r.code }).toEqual({ name, value, code: 1 });
        expect(r.out).toContain(`GOOGLE CHECK FAILED: ${name} holds a space or a line break.`);
      }
    }
  });

  shellTest('something that is not a Google client id stops it', () => {
    for (const name of NAMES) {
      // A stray character in front still ends in the suffix, and the app
      // hands the value to GoogleSignIn exactly as it is.
      for (const value of [
        '1012360079798-abc', '.apps.googleusercontent.com', 'appl_abc123',
        `"${BOTH[name]}`, `'${BOTH[name]}`, `x${BOTH[name]}`, 'web-client-123.apps.googleusercontent.com',
        '-abc.apps.googleusercontent.com', '1012360079798-.apps.googleusercontent.com',
        `${BOTH[name]}"`, `${BOTH[name].replace('.apps.', '.apps..')}`,
      ]) {
        const r = check(withOne(name, value));
        expect({ name, value, code: r.code }).toEqual({ name, value, code: 1 });
        expect(r.out).toContain(`GOOGLE CHECK FAILED: ${name} is not a Google OAuth client id,`);
      }
    }
  });

  shellTest('the web client id in the iOS slot is named as that', () => {
    const r = check({ REACT_APP_GOOGLE_IOS_CLIENT_ID: WEB_ID, REACT_APP_GOOGLE_CLIENT_ID: WEB_ID });
    expect(r.code).toBe(1);
    expect(r.out).toContain('is the same id as REACT_APP_GOOGLE_CLIENT_ID.');
  });

  shellTest('an iOS id the plist does not declare stops it and shows what the plist does declare', () => {
    const other = '999999999999-otherclient.apps.googleusercontent.com';
    const r = check({ REACT_APP_GOOGLE_IOS_CLIENT_ID: other, REACT_APP_GOOGLE_CLIENT_ID: WEB_ID });
    expect(r.code).toBe(1);
    expect(r.out).toContain('GOOGLE CHECK FAILED: Info.plist does not declare com.googleusercontent.apps.999999999999-otherclient as a URL scheme.');
    expect(r.out).toContain(`Declared: '${SCHEME}'`);
    expect(r.out).not.toMatch(/^Google sign-in:/m);
  });

  shellTest('a plist with no URL scheme at all stops it, and says none were declared', () => {
    const bare = '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>'
      + '<key>CFBundleIdentifier</key><string>com.flockcorp.flock</string></dict></plist>\n';
    const r = check(BOTH, bare);
    expect(r.code).toBe(1);
    expect(r.out).toContain('Declared: none');
  });

  shellTest('a plist scheme with a stray space is not the scheme, and the log shows the space', () => {
    // The shell used to get the list back and split it on whitespace, so the
    // word inside matched here while the phone looked for the exact entry.
    for (const stray of [`${SCHEME} `, ` ${SCHEME}`, `${SCHEME} extra`]) {
      const plist = REAL_PLIST.replace(`<string>${SCHEME}</string>`, `<string>${stray}</string>`);
      expect(plist).not.toBe(REAL_PLIST);
      const r = check(BOTH, plist);
      expect({ stray, code: r.code }).toEqual({ stray, code: 1 });
      expect(r.out).toContain(`Declared: '${stray}'`);
    }
  });

  shellTest('a second scheme beside the right one does not hide it', () => {
    const plist = REAL_PLIST.replace(
      `<string>${SCHEME}</string>`,
      `<string>com.example.other</string>\n\t\t\t\t<string>${SCHEME}</string>`,
    );
    expect(plist).not.toBe(REAL_PLIST);
    const r = check(BOTH, plist);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`(${SCHEME})`);
  });

  shellTest('a plist that cannot be read stops it rather than passing', () => {
    const r = check(BOTH, 'not a plist');
    expect(r.code).toBe(1);
    expect(r.out).toContain('GOOGLE CHECK FAILED: ios/App/App/Info.plist could not be read as a plist.');
  });
});
