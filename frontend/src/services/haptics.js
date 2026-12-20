// Haptic feedback, guarded so the web build never pays for it and a failure can never
// break the action it decorates.

import { isNativeShell } from '../lib/nativeShell';

let bridge = null;
let loading = null;

async function load() {
  if (bridge) return bridge;
  // The plugin's web half answers impact() with navigator.vibrate, so Chrome on an
  // Android phone buzzed on a website that has no haptics to give.
  if (!isNativeShell()) {
    bridge = { Haptics: null };
    return bridge;
  }
  if (!loading) {
    loading = import('@capacitor/haptics')
      .then((mod) => { bridge = mod; return mod; })
      .catch(() => { bridge = { Haptics: null }; return bridge; });
  }
  return loading;
}

function impact(style) {
  load().then((mod) => {
    if (!mod || !mod.Haptics || !mod.ImpactStyle) return;
    mod.Haptics.impact({ style: mod.ImpactStyle[style] }).catch(() => {});
  }).catch(() => {});
}

function notify(type) {
  load().then((mod) => {
    if (!mod || !mod.Haptics || !mod.NotificationType) return;
    mod.Haptics.notification({ type: mod.NotificationType[type] }).catch(() => {});
  }).catch(() => {});
}

function selection() {
  load().then((mod) => {
    const h = mod && mod.Haptics;
    if (!h || typeof h.selectionChanged !== 'function') return;
    Promise.resolve()
      .then(() => h.selectionStart())
      .then(() => h.selectionChanged())
      .then(() => h.selectionEnd())
      .catch(() => {});
  }).catch(() => {});
}

export function hapticTap() { impact('Light'); }
export function hapticSelection() { selection(); }
export function hapticLocked() { notify('Success'); }
export function hapticSuccess() { impact('Medium'); }
export function hapticWarning() { notify('Error'); }
export function hapticAlarm() { impact('Heavy'); }

// The refusal buzz for a catch that may or may not have put the screen back.
export function hapticRefused(err, rolledBack) {
  if (!rolledBack || (err && err.sessionExpired)) return;
  hapticWarning();
}
