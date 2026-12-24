#!/usr/bin/env node
// Checks that the App Review demo login saved in App Store Connect signs in to production.
// Everything else about the listing is tools/asc/asc.mjs.

import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { makeClient } from '../asc/asc.mjs';
import { checkReviewLogin, mintAscJwt, REVIEW_LOGIN_URL } from './lib.mjs';

const { values: args } = parseArgs({
  options: {
    key: { type: 'string' },
    'key-id': { type: 'string' },
    issuer: { type: 'string' },
    'bundle-id': { type: 'string', default: 'com.flockcorp.flock' },
    'check-review-login': { type: 'boolean', default: false },
    'login-url': { type: 'string', default: REVIEW_LOGIN_URL },
    help: { type: 'boolean', default: false },
  },
});

function fail(message) {
  console.error(`\nERROR: ${message}`);
  process.exit(1);
}

async function postJson(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON body: status alone decides */ }
  return { status: res.status, json };
}

async function main() {
  if (args.help || !args['check-review-login']) {
    console.log(`Usage: node tools/asc-upload/upload.mjs --check-review-login --key <path> --key-id <id> --issuer <uuid>

  --key <path>            AuthKey_XXXXXXXXXX.p8 from App Store Connect
  --key-id <id>           the key's 10-char ID
  --issuer <uuid>         issuer ID from the API Keys page
  --bundle-id <id>        default: com.flockcorp.flock
  --login-url <url>       default: ${REVIEW_LOGIN_URL}`);
    if (!args.help) process.exitCode = 2;
    return;
  }
  console.log('App Review demo login check (read-only on App Store Connect)');
  if (!args.key || !args['key-id'] || !args.issuer) {
    fail('--check-review-login reads the demo login from App Store Connect, so it needs --key, --key-id and --issuer.');
  }
  const privateKeyPem = await readFile(args.key, 'utf8');
  const client = makeClient({
    fetchImpl: fetch,
    token: () => mintAscJwt({ privateKeyPem, keyId: args['key-id'], issuerId: args.issuer }),
    sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
  });
  const result = await checkReviewLogin({
    ascGet: client.get,
    postJson,
    bundleId: args['bundle-id'],
    loginUrl: args['login-url'],
  });
  if (result.version) console.log(`  version ${result.version.versionString ?? result.version.id}, state ${result.version.state}`);
  if (result.account) console.log(`  demo account ${result.account} (password not printed)`);
  if (!result.ok) {
    console.error(`\n${result.message}`);
    process.exit(1);
  }
  console.log(`\n${result.message}`);
}

main().catch((e) => fail(e.message));
