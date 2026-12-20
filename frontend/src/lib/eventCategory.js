/** The kinds of event Plans can save, and the palette colour each is drawn in. */
const INK = { social: 'navy', dining: 'foodText', nightlife: 'nightlife', music: 'music' };

// A saved event holds the shade its category had in the theme it was added in, so one added
// in dark mode was a cream dot on the light calendar. Past palettes' shades are listed too.
const SHADES = {
  social: ['#1e293b', '#f1ede0', '#0d2847', '#e2e8f0'],
  dining: ['#9a3412', '#fb923c', '#f97316'],
  nightlife: ['#1a3a5c', '#94a3b8'],
  music: ['#2d5a87', '#64748b'],
};

export const categoryOf = (color) => {
  const shade = String(color || '').toLowerCase();
  return Object.keys(SHADES).find((id) => SHADES[id].includes(shade)) || null;
};

/** A saved colour as the theme on screen draws it. */
export const inkOf = (color, colors) => colors[INK[categoryOf(color)]] || color || colors.navy;
