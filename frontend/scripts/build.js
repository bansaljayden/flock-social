// `npm run build`: react-scripts build, with a client environment that holds exactly the
// variables the app reads.
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src');

// Read by a dependency rather than by src/: firebase looks for its defaults in
// process.env.__FIREBASE_DEFAULTS__.
const DEPENDENCY_READS = ['__FIREBASE_DEFAULTS__'];

// Every `process.env.NAME` the app's own source names (tests excluded).
function envReadsIn(dir, found = new Set()) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== '__tests__') envReadsIn(full, found);
    } else if (/\.(jsx?|tsx?|mjs|cjs)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
      const text = fs.readFileSync(full, 'utf8');
      for (const m of text.matchAll(/process\.env\.([A-Za-z_$][\w$]*)/g)) found.add(m[1]);
    }
  }
  return found;
}

// CRA's { raw, stringified } with the bundler's definitions narrowed to `reads`.
function narrowClientEnvironment({ raw, stringified }, reads) {
  const defined = {};
  for (const [key, value] of Object.entries(stringified['process.env'])) {
    if (!key.startsWith('REACT_APP_') || reads.has(key)) defined[key] = value;
  }
  for (const key of reads) {
    if (!(key in defined)) defined[key] = undefined;
  }
  return { raw, stringified: { 'process.env': defined } };
}

// Nothing on the web reads them: Sentry has no DSN there and PostHog's capture_exceptions
// is off.
function vercelDefaults(env) {
  return (env.VERCEL || env.CF_PAGES) && env.GENERATE_SOURCEMAP === undefined ? { GENERATE_SOURCEMAP: 'false' } : {};
}

// Which build this is, for the line at the foot of the You screen
// (src/lib/appVersion.js).
const COMMIT_VARS = ['CF_PAGES_COMMIT_SHA', 'VERCEL_GIT_COMMIT_SHA', 'CM_COMMIT', 'GITHUB_SHA'];
function buildIdDefaults(env, gitSha, now = new Date()) {
  if (env.REACT_APP_BUILD_ID) return {};
  const fromHost = COMMIT_VARS.map((k) => env[k]).find((v) => typeof v === 'string' && /^[0-9a-f]{7,40}$/i.test(v));
  const sha = fromHost || (typeof gitSha === 'string' && /^[0-9a-f]{7,40}$/i.test(gitSha) ? gitSha : null);
  return { REACT_APP_BUILD_ID: sha ? sha.slice(0, 7).toLowerCase() : now.toISOString().slice(0, 10) };
}
function readGitSha() {
  try {
    return require('child_process').execSync('git rev-parse --short=7 HEAD', { cwd: __dirname, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return null;
  }
}

module.exports = { envReadsIn, narrowClientEnvironment, vercelDefaults, buildIdDefaults, DEPENDENCY_READS, COMMIT_VARS };

if (require.main === module) {
  // What react-scripts/scripts/build.js sets first. config/env.js throws
  // without NODE_ENV, and it is loaded here, before that script runs.
  process.env.BABEL_ENV = 'production';
  process.env.NODE_ENV = 'production';
  Object.assign(process.env, vercelDefaults(process.env));
  Object.assign(process.env, buildIdDefaults(process.env, readGitSha()));
  const envModule = require.resolve('react-scripts/config/env');
  const getClientEnvironment = require(envModule);
  const reads = new Set([...envReadsIn(SRC), ...DEPENDENCY_READS]);
  require.cache[envModule].exports = (publicUrl) => narrowClientEnvironment(getClientEnvironment(publicUrl), reads);
  require('react-scripts/scripts/build');
}
