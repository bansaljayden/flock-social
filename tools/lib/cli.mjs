// What the asc, cm and cfdns command-line tools have in common.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXIT = Object.freeze({ OK: 0, API: 1, USAGE: 2, REFUSED: 3, UNCONFIRMED: 4 });

/** Wrong options or missing configuration. */
export class UsageError extends Error {}
/** A check failed before anything was written. */
export class RefusedError extends Error {}
export class ApiError extends Error {
  constructor(message, status = null, errors = null) {
    super(message);
    this.status = status;
    this.errors = errors;
  }
}

export const stripBom = (s) => String(s).replace(/^\uFEFF/, '');

/**
 * Splits argv into words and options. `field(flag)` may claim an option that is in neither
 * set, by returning what to do with its value.
 */
export function readOptions(argv, { flags, values, field = () => null }) {
  const words = [];
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      words.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    const flag = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    let value = eq === -1 ? undefined : arg.slice(eq + 1);
    if (!flag) throw new UsageError(`"${arg}" is not an option`);
    if (flags.has(flag)) {
      if (value !== undefined) throw new UsageError(`--${flag} takes no value`);
      if (opts[flag]) throw new UsageError(`--${flag} is given twice`);
      opts[flag] = true;
      continue;
    }
    const take = field(flag);
    if (!take && !values.has(flag)) throw new UsageError(`unknown option --${flag}`);
    if (value === undefined) {
      value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new UsageError(`--${flag} needs a value`);
      i += 1;
    }
    if (take) {
      take(value);
      continue;
    }
    if (opts[flag] !== undefined) throw new UsageError(`--${flag} is given twice`);
    opts[flag] = value;
  }
  return { words, opts };
}

export function checkOptions(name, opts, { allowed, required = [] }) {
  for (const k of Object.keys(opts)) {
    if (!allowed.includes(k)) throw new UsageError(`--${k} does not apply to "${name}"`);
  }
  for (const k of required) {
    if (opts[k] === undefined) throw new UsageError(`"${name}" needs --${k}`);
  }
}

function checkTokenShape(raw, where, vendor) {
  let t = stripBom(raw).trim();
  const quoted = /^(["'])(.*)\1$/.exec(t);
  if (quoted) t = quoted[2].trim();
  t = t.replace(/^bearer\s+/i, '');
  if (!t) throw new UsageError(`${where} is empty: it should hold the ${vendor} API token`);
  if (/\s/.test(t)) throw new UsageError(`${where} should hold the token alone, on one line (it holds more than one word or line)`);
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) throw new UsageError(`${where} holds NAME=value; it should hold the token alone`);
  return t;
}

export const tokenPath = (name, home = os.homedir()) => path.join(home, '.secrets', 'flock', name);

/**
 * A vendor's token, from --token-file, else its environment variable, else its file in
 * ~/.secrets/flock (or the same name with .txt, which is what Notepad saves).
 */
export function readToken({ vendor, envName, fileName }, { env = process.env, tokenFile, home, readFile = fs.readFileSync, exists = fs.existsSync } = {}) {
  if (!tokenFile && env[envName] && env[envName].trim()) {
    return { token: checkTokenShape(env[envName], envName, vendor), source: envName };
  }
  const file = tokenFile || tokenPath(fileName, home);
  const found = (tokenFile ? [file] : [file, `${file}.txt`]).find((f) => exists(f));
  if (!found) {
    throw new UsageError(tokenFile
      ? `no token file at ${file}`
      : `no ${vendor} token. Save it as ${file} (the token alone, on one line) or set ${envName}.`);
  }
  return { token: checkTokenShape(readFile(found, 'utf8'), found, vendor), source: found };
}

/** Swaps each [secret, stand-in] pair in a text about to be printed. */
export function redactor(pairs) {
  return (text) => pairs.reduce((s, [secret, shown]) => s.split(secret).join(shown), String(text));
}

/** A JSON API client. GETs retry twice on network errors, 429 and 5xx; writes are never retried. */
export function jsonClient({
  fetchImpl, base, headers, sleep, describe,
  ok = (res) => res.ok, retryDelay = (res, attempt) => 2000 * (attempt + 1),
}) {
  return async function request(method, p, body) {
    const retries = method === 'GET' ? 2 : 0;
    for (let attempt = 0; ; attempt += 1) {
      // Outside the try: a key that cannot sign is not a network error.
      const sent = { ...headers(), Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) };
      let res;
      try {
        res = await fetchImpl(base + p, {
          method,
          headers: sent,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(60000),
        });
      } catch (e) {
        if (attempt < retries) {
          await sleep(retryDelay(null, attempt));
          continue;
        }
        throw new ApiError(`${method} ${p}: could not reach ${new URL(base).host} (${e.message})`);
      }
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* not JSON: the text itself is shown */ }
      if (ok(res, json)) return json || {};
      if (attempt < retries && (res.status === 429 || res.status >= 500)) {
        await sleep(retryDelay(res, attempt));
        continue;
      }
      const detail = describe(json, res) || String(text || '').trim().slice(0, 300);
      throw new ApiError(`${method} ${p} -> HTTP ${res.status}${detail ? `: ${detail}` : ''}`, res.status, json && json.errors);
    }
  };
}

/** What a write does after printing its calls: refuse, stop, or null to go on. */
export function finishPlan(ctx, args, problems, { done = 'changed', calls = 'make this call (--dry-run only prints it)' } = {}) {
  let line;
  let code;
  if (problems.length) {
    line = [`Refused, nothing ${done} (${problems.length} problem${problems.length === 1 ? '' : 's'}):`, ...problems.map((p) => `  - ${p}`)];
    code = EXIT.REFUSED;
  } else if (args.opts['dry-run']) {
    line = [`Dry run: nothing ${done}.`];
    code = EXIT.OK;
  } else if (!args.opts.yes) {
    line = [`Nothing ${done}: add --yes to ${calls}.`];
    code = EXIT.UNCONFIRMED;
  } else {
    return null;
  }
  ctx.say('');
  for (const l of line) ctx.say(l);
  return code;
}

/**
 * A tool's main(argv, deps). `run(ctx, args, deps)` does the work and calls ctx.hide(fn) once
 * it knows what may not be printed. deps are for tests: { stdout, stderr, sleep, now, fetch,
 * fs, env, ... }.
 */
export function makeMain({ tool, help, parseArgs, run }) {
  return async function main(argv, deps = {}) {
    const out = deps.stdout || ((s) => process.stdout.write(`${s}\n`));
    const errOut = deps.stderr || ((s) => process.stderr.write(`${s}\n`));
    let redact = String;
    const ctx = {
      say: (s = '') => out(redact(s)),
      warn: (s) => errOut(redact(s)),
      hide: (fn) => { redact = fn; },
      sleep: deps.sleep || ((ms) => new Promise((r) => { setTimeout(r, ms); })),
      now: deps.now || (() => new Date()),
      fetchImpl: deps.fetch || globalThis.fetch,
      fs: deps.fs || fs,
      env: deps.env || process.env,
    };
    let args;
    try {
      args = parseArgs(argv);
    } catch (e) {
      if (!(e instanceof UsageError)) throw e;
      ctx.warn(`${tool}: ${e.message}`);
      ctx.warn('Run with --help for the commands.');
      return EXIT.USAGE;
    }
    if (args.command === 'help') {
      ctx.say(help);
      return EXIT.OK;
    }
    try {
      return await run(ctx, args, deps);
    } catch (e) {
      const known = e instanceof UsageError || e instanceof RefusedError || e instanceof ApiError;
      ctx.warn(`${tool}: ${known ? e.message : (e.stack || e.message)}`);
      if (e instanceof UsageError) return EXIT.USAGE;
      return e instanceof RefusedError ? EXIT.REFUSED : EXIT.API;
    }
  };
}

/** Runs main when the file at `url` is the program, not when a test imports it. */
export function runIfMain(url, main) {
  if (!process.argv[1]) return;
  const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  if (fold(path.resolve(process.argv[1])) !== fold(fileURLToPath(url))) return;
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
