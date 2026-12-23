// A page holds the website's page-view question back while it would sit over what the person came
// to do. Nothing is answered for them, so nothing is counted.
let held = false;
const watchers = new Set();

export function consentBarHeld() {
  return held;
}

export function holdConsentBar(on) {
  if (held === !!on) return;
  held = !!on;
  watchers.forEach((listener) => listener(held));
}

export function onConsentBarHold(listener) {
  watchers.add(listener);
  return () => { watchers.delete(listener); };
}
