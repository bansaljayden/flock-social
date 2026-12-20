//   unset  The website, and everything exactly as it always was: Flock Pro
//          through Stripe on the web and through the App Store inside a native
//          shell, /pro, the landing page's prices, Roost's plans and checkout.
//
//       process.env.REACT_APP_PURCHASES !== 'off'
//
//       (process.env.REACT_APP_PURCHASES !== 'off' && process.env.REACT_APP_PURCHASES !== 'iap')
//   and where code needs the opposite, a build with no web checkout:
//       (process.env.REACT_APP_PURCHASES === 'off' || process.env.REACT_APP_PURCHASES === 'iap')
//
//       const native = process.env.REACT_APP_PURCHASES === 'iap' || isNativeShell();
export function purchasesInBuild() {
  return process.env.REACT_APP_PURCHASES !== 'off';
}
