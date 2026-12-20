/** Icon and alert sweep — the follow-up pass after appIconFloorAndAlerts.test.js. */

const fs = require('fs');
const path = require('path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'ChatDetail.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'DmDetail.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'VenueDashboard.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'AddFriends.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'ProfileSettings.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'FlockDetail.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'CreateScreen.js'), 'utf8')
  // Appended, because the slices in this file walk forward from markers in App.js.
  + fs.readFileSync(path.join(__dirname, '..', 'components', 'venue', 'ConsumerVenueCard.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'components', 'map', 'MapLibreMapView.js'), 'utf8');
const ICONS = fs.readFileSync(
  path.join(__dirname, '..', 'components', 'ui', 'Icons.js'),
  'utf8'
);

/** Comment lines dropped, so prose naming a retired pattern cannot fail the
 *  test the fix was written to pass. */
function codeOnly(src) {
  return src
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line))
    .join('\n');
}

/** Every Icons.<name>(...) call with its arguments, paren-balanced, because a
 *  plain regex cannot read a size past a colour like 'var(--star-empty)'. */
function iconCalls(src) {
  const out = [];
  const re = /Icons\.([A-Za-z]+)\(/g;
  let m;
  while ((m = re.exec(src))) {
    let depth = 1;
    let i = re.lastIndex;
    while (depth > 0 && i < src.length) {
      const c = src[i];
      if (c === '(') depth += 1;
      else if (c === ')') depth -= 1;
      i += 1;
    }
    const args = src.slice(re.lastIndex, i - 1);
    const parts = [];
    let d = 0;
    let cur = '';
    for (const c of args) {
      if ('([{'.includes(c)) d += 1;
      else if (')]}'.includes(c)) d -= 1;
      if (c === ',' && d === 0) {
        parts.push(cur.trim());
        cur = '';
      } else {
        cur += c;
      }
    }
    parts.push(cur.trim());
    out.push({
      name: m[1],
      size: parts[1],
      line: src.slice(0, m.index).split('\n').length,
    });
  }
  return out;
}

describe('no raw star glyph renders a rating anywhere in App.js', () => {
  it('the star characters are gone from the source entirely', () => {
    // Comments included on purpose; there is no reason for the character to exist in this
    // file at all.
    for (const glyph of ['★', '☆', '⭐', '✮', '✭', '✩']) {
      expect(APP).not.toContain(glyph);
    }
  });

  it('the MapLibre marker label draws the system star string', () => {
    const i = APP.indexOf("label.className = 'mlb-marker-label'");
    expect(i).toBeGreaterThan(-1);
    const block = codeOnly(APP.slice(i, i + 700));
    expect(block).toContain('starSvgString(12)');
    // And the import actually reaches it.
    expect(APP).toContain("import Icons, { starSvgString } from '../ui/Icons';");
  });

  it('starSvgString is the same drawing as Icons.star, not a second star', () => {
    // One STAR_D, three consumers: star, starFilled, and the string form. If
    // the helper ever stops referencing STAR_D it has forked the geometry.
    const i = ICONS.indexOf('const starSvgString');
    expect(i).toBeGreaterThan(-1);
    const helper = ICONS.slice(i, i + 700);
    expect(helper).toContain('${STAR_D}');
    // Modernized geometry standard: round caps and joins, size-derived stroke.
    expect(helper).toContain('stroke-linecap="round"');
    expect(helper).toContain('stroke-linejoin="round"');
    expect(helper).toContain('${sw(size)}');
    // Decorative in the label, like every icon beside a printed number.
    expect(helper).toContain('aria-hidden="true"');
    expect(ICONS).toMatch(/export \{[^}]*starSvgString[^}]*\}/);
  });

  it('the Popular Chains rows draw starFilled beside the number', () => {
    // Two identical rows (flock chat + DM chat). Each used to append "4.2★"
    // as text; each must now call the system icon.
    const rows = APP.match(/\{venue\.type \|\| venue\.category\}\{venue\.stars \? [^\n]*/g) || [];
    expect(rows.length).toBe(2);
    for (const row of rows) {
      expect(row).toContain("Icons.starFilled('currentColor', 12)");
    }
  });
});

describe('the 12px floor holds for every icon in App.js, JSX or hand-written', () => {
  it('no Icons.* call asks for a size below 12', () => {
    const sized = iconCalls(APP).filter((c) => /^\d+$/.test(c.size || ''));
    // If the scanner collapses, a no-op pass must not look like a green one.
    expect(sized.length).toBeGreaterThan(150);
    expect(sized.filter((c) => Number(c.size) < 12)).toEqual([]);
  });

  it('no inline <svg> icon is drawn below 12px either', () => {
    // The DM header's "sharing location" pin hid from the Icons.* sweep by
    // being a hand-rolled 11px svg. Inline svgs are icons too.
    const offenders = [];
    const re = /<svg[^>]*?(?:width|height)=\{?["']?(\d+)["']?\}?/g;
    let m;
    while ((m = re.exec(APP))) {
      if (Number(m[1]) < 12) {
        offenders.push({ size: m[1], line: APP.slice(0, m.index).split('\n').length });
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the sharing-location status uses the system pin, not a teardrop', () => {
    /* The header's copy of this is gone, and the sweep follows the survivor. */
    const bar = fs.readFileSync(
      path.join(__dirname, '..', 'components', 'chat', 'ChatInputBar.js'), 'utf8'
    );
    const i = bar.indexOf("{locationLabel || 'Sharing your location'}");
    expect(i).toBeGreaterThan(-1);
    const chip = bar.slice(Math.max(0, i - 400), i + 200);
    expect(chip).toMatch(/Icons\.mapPin\([^)]*1[2-9]\)/);
    expect(chip).not.toContain('<svg');
  });
});

describe('the deleteNeedsReauth refusal is announced', () => {
  it('the panel carries role="alert" with focus wiring', () => {
    // A destructive-flow 403 answer: without the role a screen-reader user heard the
    // Delete button go dead and nothing else.
    expect(APP).toMatch(
      /\{deleteNeedsReauth && \([\s\S]{0,200}?<div role="alert" tabIndex=\{-1\} ref=\{deleteAlertRef\}/
    );
  });

  it('its deleteError sibling keeps the same contract', () => {
    expect(APP).toMatch(
      /\{deleteError && !deleteNeedsReauth && \([\s\S]{0,100}?<p role="alert" tabIndex=\{-1\} ref=\{deleteAlertRef\}/
    );
  });
});

test('checking in is per venue, and it says so when it works', () => {
  /* A haptic that no-ops on the web, and a label that flipped for two seconds on the
     button under your own thumb. */
  // The state, the helper and the storage read behind it all stayed in App.js, so both
  // halves of this contract are still in front of the assertions below.
  const app = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8')
    + fs.readFileSync(path.join(__dirname, '..', 'components', 'venue', 'ConsumerVenueCard.js'), 'utf8');
  // Keyed by place, both directions.
  expect(app).toMatch(/setCheckinDoneAt\(\(prev\) => \(\{ \.\.\.prev, \[placeId\]: ts \}\)\)/);
  expect(app).toMatch(/const lastCheckin = lastCheckinAt\(activeVenue\.place_id\)/);
  // The stored value is actually read back, which is what makes the gate real.
  expect(app).toMatch(/localStorage\.getItem\('flock_checkin_' \+ placeId\)/);
  // And storage that throws reads as "not checked in", so the button is
  // offered rather than withheld.
  expect(app).toMatch(/catch \(err\) \{\s*return 0;/);
  // Success is announced.
  expect(app).toContain("showToast('Checked in', 'success')");
});
