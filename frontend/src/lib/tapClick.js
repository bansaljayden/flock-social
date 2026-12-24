// A sheet opened as the finger lifts is drawn before that tap's own click is sent, and the click
// lands on whatever the sheet put there. Long enough for that click, and for a hurried second tap.
const TAP_CLICK_MS = 400;

/** Drops the clicks of the tap in hand, before anything on the page hears them. */
export function dropTapsClick(win = window) {
  const drop = (e) => { e.preventDefault(); e.stopPropagation(); };
  win.addEventListener('click', drop, true);
  setTimeout(() => win.removeEventListener('click', drop, true), TAP_CLICK_MS);
}
