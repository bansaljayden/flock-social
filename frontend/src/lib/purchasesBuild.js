// What this build may sell, from REACT_APP_PURCHASES:
// - unset: the website. Flock Pro through Stripe, or through the App Store inside a native shell,
//   and Roost's plans and checkout.
// - 'off': sells nothing, and names no plan or price.
// - 'iap': the App Store build. Pro through Apple, and no web checkout.
// Screens compare it in place rather than calling this, so the build drops the code a store build
// must not carry. The same spelling everywhere, since that is what the build recognises.
//   sells Pro:
//       process.env.REACT_APP_PURCHASES !== 'off'
//   has a web checkout, and has none:
//       (process.env.REACT_APP_PURCHASES !== 'off' && process.env.REACT_APP_PURCHASES !== 'iap')
//       (process.env.REACT_APP_PURCHASES === 'off' || process.env.REACT_APP_PURCHASES === 'iap')
//   sells through the App Store:
//       const native = process.env.REACT_APP_PURCHASES === 'iap' || isNativeShell();
export function purchasesInBuild() {
  return process.env.REACT_APP_PURCHASES !== 'off';
}
