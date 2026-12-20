const fs = require('fs');
const path = require('path');
const Icons = require('../components/ui/Icons').default;
const { sw } = require('../components/ui/Icons');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'VenueDashboard.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'ProfileSettings.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'RevenueScreen.js'), 'utf8');
const ICONS_SRC = fs.readFileSync(
  path.join(__dirname, '..', 'components', 'ui', 'Icons.js'),
  'utf8'
);

/** Pull a `const <name> = [ ... ];` array literal out of App.js by name. */
function tabArray(name) {
  const start = APP.indexOf(`const ${name} = [`);
  expect(start).toBeGreaterThan(-1);
  const open = APP.indexOf('[', start);
  const close = APP.indexOf('];', open);
  return APP.slice(open + 1, close);
}

/** The `icon: Icons.foo` entries of a tab array, in order. */
function tabIconNames(name) {
  return [...tabArray(name).matchAll(/icon:\s*Icons\.([A-Za-z]+)/g)].map((m) => m[1]);
}

describe('stroke weight actually is size-independent', () => {
  /**
   * Icons.js's header claims stroke width is derived from render size "so optical weight
   * is comparable at 10px and at 40px".
   */
  /**
   * Icons.js's own per-glyph defaults are folded in for the calls that pass no size at
   * all.
   */
  const SIZES_IN_USE = [
    ...new Set([
      ...[...APP.matchAll(/Icons\.[A-Za-z]+\([^()]*?,\s*(\d+)\s*(?:,[^()]*)?\)/g)].map((m) =>
        Number(m[1])
      ),
      ...[...ICONS_SRC.matchAll(/size:\s*(\d+)/g)].map((m) => Number(m[1])),
    ]),
  ].sort((a, b) => a - b);

  it('reads a plausible set of sizes out of the source', () => {
    expect(SIZES_IN_USE.length).toBeGreaterThan(5);
    expect(Math.min(...SIZES_IN_USE)).toBeGreaterThanOrEqual(10);
    expect(SIZES_IN_USE).toContain(14);
    expect(SIZES_IN_USE).toContain(18);
  });

  it('holds one size:stroke ratio across every size the app calls', () => {
    // Nothing else is excluded — the 4.5 ceiling deliberately does not engage until 47px,
    // which is clear of 40, the largest size any call site in App.js asks for.
    const ratios = SIZES_IN_USE.filter((s) => s > 10).map((s) => ({
      size: s,
      stroke: sw(s),
      ratio: Number((s / sw(s)).toFixed(3)),
    }));
    const values = ratios.map((r) => r.ratio);
    const spread = Number((Math.max(...values) / Math.min(...values)).toFixed(4));

    // The five hard bands this replaced scored 1.38 here.
    expect({ spread, ratios }).toEqual({ spread: expect.any(Number), ratios });
    expect(spread).toBeLessThan(1.015);
  });

  it('is monotonic — a bigger icon never gets a thinner stroke', () => {
    // The old bands were not: 14px landed in the 1.5 band and 12px in the 1.25
    // band, so 14px rendered RELATIVELY heavier than 12px.
    const steps = SIZES_IN_USE.map((s) => ({ size: s, stroke: sw(s) }));
    const sorted = [...steps].sort((a, b) => a.stroke - b.stroke);
    expect(steps).toEqual(sorted);
  });

  it('clamps to a 1px floor and a 4.5px ceiling', () => {
    expect(sw(4)).toBe(1);
    expect(sw(10)).toBe(1);
    expect(sw(200)).toBe(4.5);
    // The ceiling must stay clear of every size the app draws, or the ratio
    // invariant above is only true in the middle of the range.
    expect(Math.max(...SIZES_IN_USE) / 10.5).toBeLessThan(4.5);
  });
});

describe('no tab bar offers two tabs you cannot tell apart', () => {
  /** A tab bar whose icons repeat is a tab bar with no icons. */
  it('admin tabs are four distinct glyphs', () => {
    const names = tabIconNames('adminTabs');
    expect(names).toHaveLength(4);
    expect(new Set(names).size).toBe(4);
  });

  it('venue tabs are seven distinct glyphs', () => {
    // Tables brings Icons.users, a party at a table, and is in the bar only for a venue
    // whose sensor reports tables.
    const names = tabIconNames('venueTabs');
    expect(names).toHaveLength(7);
    expect(new Set(names).size).toBe(7);
    expect(names).toContain('users');
  });

  it('every tab glyph named actually exists in the set', () => {
    [...tabIconNames('adminTabs'), ...tabIconNames('venueTabs')].forEach((n) => {
      expect(typeof Icons[n]).toBe('function');
    });
  });

  it('the admin tab labels are not two words for the same thing', () => {
    const labels = [...tabArray('adminTabs').matchAll(/label:\s*'([^']+)'/g)].map(
      (m) => m[1].toLowerCase()
    );
    // "Revenue" and "Money" both shipped, on adjacent tabs, one of which is the
    // simulator and one the projections.
    expect(labels).not.toContain('money');
    expect(new Set(labels).size).toBe(labels.length);
  });
});

describe('glyphs that collided with each other', () => {
  it('calendar carries a header rule', () => {
    const block = ICONS_SRC.slice(
      ICONS_SRC.indexOf('calendar: make('),
      ICONS_SRC.indexOf('/* --- birdie, and the rest --- */')
    );
    expect(block).toContain('M4 11 20 11');
  });

  it('calendar carries at most two dots, so it cannot read as an ellipsis', () => {
    const block = ICONS_SRC.slice(
      ICONS_SRC.indexOf('calendar: make('),
      ICONS_SRC.indexOf('/* --- birdie, and the rest --- */')
    );
    expect((block.match(/\{dot\(/g) || []).length).toBeLessThanOrEqual(2);
  });

  it('barChart stands on a baseline rather than floating as three tallies', () => {
    const block = ICONS_SRC.slice(
      ICONS_SRC.indexOf('barChart: make('),
      ICONS_SRC.indexOf('beer: make(BEER)')
    );
    expect(block).toContain('M3 20 21 20');
  });

  it('dollar is a real S — two bowls and a full-height riser', () => {
    // Same guarded judgement as the pin this replaces: "reads as $ at 14px".
    const block = ICONS_SRC.slice(
      ICONS_SRC.indexOf('dollar: make('),
      ICONS_SRC.indexOf('doorOpen: make(')
    );
    expect((block.match(/A3\.5 3\.5/g) || []).length).toBe(2);
    expect(block).toContain('M12 3 12 21');
  });
});

describe('the block mark is the system one', () => {
  /**
   * App.js carried a hand-rolled `blockGlyph`: round caps, a hardcoded 2px stroke at
   * every size, r=10 ring.
   */
  it('no local blockGlyph survives in App.js', () => {
    expect(APP).not.toMatch(/const blockGlyph\s*=/);
    expect(APP).not.toMatch(/\bblockGlyph\(/);
  });

  it('Icons.ban exists and is used where blockGlyph was', () => {
    expect(typeof Icons.ban).toBe('function');
    expect(APP).toMatch(/Icons\.ban\(/);
    expect(APP).toMatch(/icon:\s*Icons\.ban\b/);
  });
});

describe('rating stars are visible and are announced', () => {
  /**
   * Every star row in the app drew its EMPTY stars in colors.disabled (#e5e7eb), which
   * measures 1.2:1 on the white card they sit on.
   */
  it('no star row paints empty stars in colors.disabled', () => {
    expect(APP).not.toMatch(/Icons\.star\(colors\.disabled/);
  });

  it('every Icons.star / Icons.starFilled row sits in a labelled container', () => {
    const rows = [...APP.matchAll(/\[1, 2, 3, 4, 5\]\.map\(s =>[\s\S]{0,300}?<\/div>/g)];
    expect(rows.length).toBeGreaterThan(0);
    rows.forEach((m) => {
      const before = APP.slice(Math.max(0, m.index - 400), m.index);
      expect(before).toMatch(/aria-label=\{`\$\{[^}]+\} out of 5 stars`\}/);
    });
  });

  it('draws stars at 12px or larger', () => {
    const calls = [...APP.matchAll(/Icons\.(star|starFilled)\([^)]*?,\s*(\d+)\)/g)];
    expect(calls.length).toBeGreaterThan(0);
    const tooSmall = calls
      .map((m) => ({ glyph: m[1], size: Number(m[2]) }))
      .filter((c) => c.size < 12);
    expect(tooSmall).toEqual([]);
  });
});

describe('an icon that is the only content of a control has a name', () => {
  it('the venue logo control is a real button with an accessible name', () => {
    // (It opens the listing-photo picker now, not a file input, but the
    // accessibility requirement is the same.)
    const i = APP.indexOf('onClick={() => openVenueLogoPicker()}');
    expect(i).toBeGreaterThan(-1);
    const around = APP.slice(i - 400, i + 400);
    expect(around).toMatch(/<button/);
    expect(around).toMatch(/aria-label=\{venueLogoUrl \?/);
  });

  it('is the picture itself, with no camera badge on it', () => {
    // The round picture is the whole control and its aria-label (asserted above) carries
    // the meaning, so a badge must not come back.
    const start = APP.indexOf('onClick={() => openVenueLogoPicker()}');
    expect(start).toBeGreaterThan(-1);
    const end = APP.indexOf('</button>', start);
    expect(end).toBeGreaterThan(start);
    expect(APP.slice(start, end)).not.toMatch(/Icons\.camera\(/);
  });
});
