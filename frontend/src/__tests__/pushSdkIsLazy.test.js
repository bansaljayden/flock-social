const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(SRC, ...p), 'utf8');

const FIREBASE = read('services', 'firebase.js');

const CODE_EXT = ['.js', '.jsx', '.ts', '.tsx'];

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (CODE_EXT.includes(path.extname(entry.name))) out.push(full);
  }
  return out;
}

/* Comments do not import anything, and this file is about a module whose comments discuss
   the very import it must not contain. */
function codeOnly(source) {
  return source
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line))
    .join('\n');
}

/* `from 'firebase/x'` and `require('firebase/x')`, but NOT `import('firebase/x')`. */
const STATIC_FIREBASE = /(?:^|[^(\w])(?:from|require\s*\(|import)\s*['"]firebase\/[a-z-]+['"]/m;

const CODE = codeOnly(FIREBASE);

describe('firebase JS SDK is loaded lazily, never at import time', () => {
  it('no other file in src/ pulls firebase onto a static import either', () => {
    const offenders = walk(SRC)
      .filter((f) => STATIC_FIREBASE.test(codeOnly(fs.readFileSync(f, 'utf8'))))
      .map((f) => path.relative(SRC, f));
    expect(offenders).toEqual([]);
  });
});

describe('the lazy import never gets between the tap and the OS prompt', () => {
  const ask = FIREBASE.slice(
    FIREBASE.indexOf('export async function requestNotificationPermission'),
    FIREBASE.indexOf('export async function syncPushRegistration')
  );

  it('has no await at all above the prompt on the web branch', () => {
    const web = ask.slice(
      ask.indexOf('if (isNativeApp()) return await requestNativePermission();')
        + 'if (isNativeApp()) return await requestNativePermission();'.length,
      ask.indexOf('await Notification.requestPermission()')
    );
    const code = web
      .split('\n')
      .filter((line) => !line.trim().startsWith('//'))
      .join('\n');
    expect(code).not.toMatch(/\bawait\b/);
  });

  it('still refuses to ask when there is no Firebase project to register with', () => {
    // Losing it would spend the one prompt on a build that cannot register a token
    // anyway.
    expect(ask.indexOf('if (!hasFirebaseConfig()) return null;'))
      .toBeLessThan(ask.indexOf('await Notification.requestPermission()'));
  });

  it('is still the only function in the file that may draw a prompt', () => {
    const asks = CODE.match(/Notification\.requestPermission\(|requestPermissions\(/g) || [];
    expect(asks.length).toBe(2); // web prompt, native plugin prompt
    for (const fn of ['syncPushRegistration', 'syncNativeRegistration', 'onForegroundMessage']) {
      const start = FIREBASE.indexOf(`function ${fn}`);
      const body = FIREBASE.slice(start, FIREBASE.indexOf('\n}', start));
      expect(body).not.toMatch(/requestPermission/);
    }
  });
});
