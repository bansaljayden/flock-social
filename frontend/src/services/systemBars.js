// The iOS status bar's glyph colour, matched to whatever is painted under it.

import { isNativeShell } from '../lib/nativeShell';

export const STATUS_BAR_OVER_DARK = 'DARK';
export const STATUS_BAR_OVER_LIGHT = 'LIGHT';

// A screen whose header changes colour belongs in this set or out of it on the same
// commit; statusBarAndNotch.test.js reads each of their files to check.
export const NAVY_TOP_SCREENS = new Set(['chatDetail', 'dmDetail', 'detail', 'addFriends', 'venueDashboard', 'adminRevenue']);

/** Is the top of the screen the shell is showing a navy header? */
export const screenTopIsNavy = ({ currentScreen, currentTab, profileScreen, takenOver = false }) => (
  !takenOver && (
    NAVY_TOP_SCREENS.has(currentScreen)
    || (currentScreen === 'main' && currentTab === 'profile' && profileScreen === 'main')
  )
);

let loading = null;
let applied = null;
let baseOverDark = true; // capacitor.config.ts launches with 'DARK' over the navy splash
const holds = new Set();

const load = () => {
  if (!loading) {
    loading = import('@capacitor/core')
      .then((mod) => (mod && mod.SystemBars ? mod : null))
      .catch(() => null);
  }
  return loading;
};

export const statusBarStyleFor = (overDark) => (overDark ? STATUS_BAR_OVER_DARK : STATUS_BAR_OVER_LIGHT);

function apply() {
  const style = statusBarStyleFor(baseOverDark || holds.size > 0);
  if (style === applied) return;
  applied = style;
  if (!isNativeShell()) return;
  load().then((mod) => {
    if (!mod) return;
    try {
      const result = mod.SystemBars.setStyle({ style });
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch (err) {
      /* An older shell without the plugin. The bar keeps its last style. */
    }
  }).catch(() => {});
}

/** The shell's answer for the screen that is showing: is the top of it dark? */
export function setStatusBarOverDark(overDark) {
  baseOverDark = !!overDark;
  apply();
}

/** Keep the glyphs light while a dark full screen surface is up. Returns the
 *  release, which is safe to call more than once; use it as an effect cleanup. */
export function holdStatusBarOverDark() {
  const token = {};
  holds.add(token);
  apply();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds.delete(token);
    apply();
  };
}
