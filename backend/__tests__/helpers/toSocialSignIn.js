'use strict';
const crypto = require('node:crypto');
const http = require('node:http');
const test = require('node:test');
const jwt = require('jsonwebtoken');
const { stubModule } = require('./toStubModule');

const generateKey = () => crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

// Apple's signing key and its server-to-server exchange, unconfigured unless `exchange` says
// otherwise. routes/auth.js still runs its own token verification, against this key.
function stubApple(exchange = {}) {
  const key = generateKey();
  stubModule(require.resolve('jwks-rsa'), () => ({
    getSigningKey: (_kid, cb) => cb(null, { getPublicKey: () => key.publicKey }),
  }));
  stubModule(require.resolve('../../services/appleAuth'), {
    isConfigured: () => false,
    exchangeAppleCode: async () => ({}),
    revokeAppleToken: async () => true,
    ...exchange,
  });
  return key;
}

// Both providers on one key, and tokens they would have signed. Call it before routes/auth loads.
function fakeProviders(name, exchange) {
  Object.assign(process.env, {
    JWT_SECRET: `${name}-secret`,
    GOOGLE_CLIENT_ID: `flock-${name}.apps.googleusercontent.com`,
    APPLE_BUNDLE_ID: 'com.flockcorp.flock',
    PUBLIC_WEB_URL: 'http://localhost:3000',
    PUBLIC_API_URL: 'http://localhost:5000',
  });
  for (const k of ['RESEND_API_KEY', 'APPLE_REQUIRE_NONCE', 'GOOGLE_REQUIRE_NONCE', 'NODE_ENV']) delete process.env[k];

  const { publicKey, privateKey } = stubApple(exchange);
  const google = { verifyCalls: 0 };
  stubModule(require.resolve('google-auth-library'), {
    OAuth2Client: class {
      async verifyIdToken({ idToken, audience }) {
        google.verifyCalls += 1;
        // Real verification does certificate work, which leaves a window before the claim.
        await new Promise((r) => setImmediate(r));
        const payload = jwt.verify(idToken, publicKey, {
          algorithms: ['RS256'], audience, issuer: 'https://accounts.google.com',
        });
        return { getPayload: () => payload };
      }
    },
  });

  let subs = 0;
  const googleToken = (claims = {}) => {
    subs += 1;
    return jwt.sign({
      iss: 'https://accounts.google.com',
      aud: process.env.GOOGLE_CLIENT_ID,
      azp: process.env.GOOGLE_CLIENT_ID,
      sub: `g-${subs}`,
      email: `g${subs}@gmail.com`,
      email_verified: true,
      name: 'Ava',
      ...claims,
    }, privateKey, { algorithm: 'RS256', expiresIn: '1h', keyid: 'g-kid' });
  };
  const appleToken = (claims = {}) => {
    subs += 1;
    return jwt.sign({
      iss: 'https://appleid.apple.com',
      aud: process.env.APPLE_BUNDLE_ID,
      sub: `a-${subs}`,
      email: `a${subs}@icloud.com`,
      email_verified: true,
      ...claims,
    }, privateKey, { algorithm: 'RS256', expiresIn: '10m', keyid: 'a-kid' });
  };
  return { publicKey, google, googleToken, appleToken };
}

// Serves `app` and returns a POST that opens a new connection for each request, so a burst
// arrives at once.
function serveBursts(app) {
  const server = app.listen(0);
  test.after(() => server.close());
  return (pathname, body) => new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request(`http://127.0.0.1:${server.address().port}${pathname}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
      agent: new http.Agent({ keepAlive: false, maxSockets: 64 }),
    }, (res) => {
      let data = '';
      res.on('data', (d) => { data += d; });
      res.on('end', () => resolve({ status: res.statusCode, json: () => (data ? JSON.parse(data) : {}) }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}

module.exports = { stubApple, fakeProviders, serveBursts };
