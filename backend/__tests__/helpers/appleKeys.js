'use strict';
// Require this before routes/auth.js, which builds its Apple key client as it loads.
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const stubModule = require('./stubModule');

const { publicKey: APPLE_PUB, privateKey: APPLE_PRIV } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
stubModule(require.resolve('jwks-rsa'), () => ({
  getSigningKey: (_kid, cb) => cb(null, { getPublicKey: () => APPLE_PUB }),
}));

const appleIdentityToken = (claims) => jwt.sign(
  { iss: 'https://appleid.apple.com', aud: 'com.flockcorp.flock', ...claims },
  APPLE_PRIV,
  { algorithm: 'RS256', expiresIn: '10m', keyid: 'test-kid' }
);

module.exports = { APPLE_PUB, APPLE_PRIV, appleIdentityToken };
