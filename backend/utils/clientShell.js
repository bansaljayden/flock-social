// server.js lets exactly that origin through CORS.
const IOS_APP_ORIGINS = Object.freeze(['capacitor://localhost', 'ionic://localhost']);

function isIOSAppRequest(req) {
  if (!req) return false;
  const origin = typeof req.get === 'function'
    ? req.get('origin')
    : (req.headers ? req.headers.origin : undefined);
  return typeof origin === 'string' && IOS_APP_ORIGINS.includes(origin);
}

module.exports = { IOS_APP_ORIGINS, isIOSAppRequest };
