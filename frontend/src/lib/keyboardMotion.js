/* The curve's two control points, the one source for both forms below. */
const EASE_POINTS = [0.38, 0.7, 0.125, 1];

export const KEYBOARD_EASE = `cubic-bezier(${EASE_POINTS.join(', ')})`;
export const KEYBOARD_SHOW_MS = 250;
export const KEYBOARD_HIDE_MS = 200;

/* One coordinate of a cubic bezier from (0,0) to (1,1) with control values a
   and b, at parameter s. */
const bezier = (a, b, s) => {
  const r = 1 - s;
  return 3 * a * s * r * r + 3 * b * s * s * r + s * s * s;
};

/** How far along the keyboard's curve a motion is at time fraction `t`, from 0 to 1. */
export const keyboardEaseAt = (t) => {
  if (!(t > 0)) return 0;
  if (t >= 1) return 1;
  const [x1, y1, x2, y2] = EASE_POINTS;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 30; i += 1) {
    const mid = (lo + hi) / 2;
    if (bezier(x1, x2, mid) < t) lo = mid;
    else hi = mid;
  }
  return bezier(y1, y2, (lo + hi) / 2);
};
