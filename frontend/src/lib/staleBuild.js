// Handles a tab whose build is gone from the server and asks for a script that no longer exists.

import { isNativeShell } from './nativeShell';

export const RELOADED_FROM_KEY = 'flock_reloaded_from_build';

// What a crash card says once the reload is the person's to make.
export const NEWER_BUILD_NOTE = 'Flock was updated after this tab was opened. Reload to get the new version.';

// main.<content hash>.js, by the hash rule services/crashReport.js reads a build id with.
const MAIN_FILE = /\/static\/js\/(main\.[0-9a-f]{6,}\.js)(?![\w.])/;

const mainName = (url) => {
  const found = MAIN_FILE.exec(typeof url === 'string' ? url : '');
  return found ? found[1] : null;
};

/** The main bundle this page is running, as "main.<hash>.js", or null. */
export function runningMain(doc = typeof document === 'undefined' ? null : document) {
  try {
    for (const script of Array.from((doc && doc.scripts) || [])) {
      // The prerendered pages start from cloudflare/paint-first.js, whose tag
      // names the main bundle in data-main and adds the script itself later.
      const name = mainName(script.src) || mainName(script.getAttribute && script.getAttribute('data-main'));
      if (name) return name;
    }
  } catch { /* no name is a fine answer */ }
  return null;
}

// One question to the site, with a deadline that covers reading the answer.
// Null when there was no answer to read.
async function ask(url, init, read, { fetchImpl = typeof fetch === 'function' ? fetch : null, timeoutMs = 5000 } = {}) {
  if (!fetchImpl) return null;
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const response = await fetchImpl(url, { ...init, cache: 'no-store', signal: controller ? controller.signal : undefined });
    return response ? await read(response) : null;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The main bundle the site serves right now, as "main.<hash>.js", or null. */
export function liveMain(options) {
  // Anything that is not the manifest (the 404 page, a hotel network's sign-in
  // page) fails one of these three lines and is no answer.
  return ask('/asset-manifest.json', {}, async (response) => {
    if (!response.ok) return null;
    const manifest = await response.json();
    return mainName(manifest && manifest.files && manifest.files['main.js']);
  }, options);
}

// The address webpack asked for, when it is one of this site's own built
// files. Nothing else is ever asked about.
function failedFile(error, base = typeof window === 'undefined' ? '' : window.location.href) {
  try {
    const request = error && error.request;
    if (typeof request !== 'string' || !request) return null;
    const url = new URL(request, base);
    if (url.origin !== new URL(base).origin || !url.pathname.startsWith('/static/')) return null;
    return url.href;
  } catch {
    return null;
  }
}

export async function failedFileState(error, { base, ...options } = {}) {
  const url = failedFile(error, base);
  if (!url) return 'unknown';
  const state = await ask(url, { method: 'HEAD' }, (response) => {
    if (response.status === 404 || response.status === 410) return 'gone';
    if (!response.ok) return 'unknown';
    // A host that answers every unknown address with its front page says 200.
    const type = (response.headers && response.headers.get && response.headers.get('content-type')) || '';
    return /^text\/html/i.test(type) ? 'gone' : 'there';
  }, options);
  return state || 'unknown';
}

async function diagnose(error, { doc, base, fetchImpl, timeoutMs, native = isNativeShell() } = {}) {
  if (native) return { state: 'unknown' };
  // Read before anything goes out: a page with no build to compare (a dev
  // server, a test) asks the network nothing.
  const running = runningMain(doc);
  if (!running) return { state: 'unknown' };
  const file = await failedFileState(error, { base, fetchImpl, timeoutMs });
  if (file !== 'gone') return { state: file };
  const live = await liveMain({ fetchImpl, timeoutMs });
  if (!live) return { state: 'unknown' };
  return { state: live === running ? 'current' : 'newer', running };
}

const sessionStore = () => {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null; // a browser with site data blocked throws on the property itself
  }
};

const reloadedFrom = (storage) => {
  try {
    return storage ? storage.getItem(RELOADED_FROM_KEY) : null;
  } catch {
    return null;
  }
};

// Read back, so a store that takes the write and keeps nothing counts as no
// note.
const noteReload = (storage, name) => {
  try {
    if (!storage) return false;
    storage.setItem(RELOADED_FROM_KEY, name);
    return storage.getItem(RELOADED_FROM_KEY) === name;
  } catch {
    return false;
  }
};

/** At most a HEAD and a manifest read, each with its own deadline. */
export async function checkStaleBuild(error, options) {
  try {
    const { state } = await diagnose(error, options);
    return state;
  } catch {
    return 'unknown';
  }
}

/** For a chunk that would not load. */
export async function healStaleBuild(error, {
  storage = sessionStore(),
  reload = () => window.location.reload(),
  stillWanted = () => true,
  ...options
} = {}) {
  try {
    const { state, running } = await diagnose(error, options);
    if (state !== 'newer') return state;
    if (!stillWanted()) return 'newer';
    if (reloadedFrom(storage) === running) return 'newer';
    if (!noteReload(storage, running)) return 'newer';
    reload();
    return 'reloading';
  } catch {
    return 'unknown';
  }
}
