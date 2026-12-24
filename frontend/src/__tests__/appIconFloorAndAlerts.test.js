const fs = require('fs');
const path = require('path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const APP = [
  ['App.js'],
  ['components', 'EventDetailOverlay.js'],
  ['components', 'SearchResultsOverlay.js'],
  ['screens', 'ChatDetail.js'],
  ['screens', 'DmDetail.js'],
  ['screens', 'VenueDashboard.js'],
  ['screens', 'AddFriends.js'],
  ['screens', 'ProfileSettings.js'],
  ['screens', 'FlockDetail.js'],
  ['screens', 'CreateScreen.js'],
  ['components', 'venue', 'ConsumerVenueCard.js'],
  ['components', 'map', 'MapLibreMapView.js'],
].map((p) => read(...p)).join('');

/** call with its arguments, paren-balanced. */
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
    // Split on top-level commas only.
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

describe('the 12px icon legibility floor holds across every call in App.js', () => {
  const sized = iconCalls(APP).filter((c) => /^\d+$/.test(c.size || ''));

  it('reads a plausible number of sized calls out of the source', () => {
    // ~300 icon calls ship today; if this collapses the scanner broke, and a
    // broken scanner asserting nothing must not look like a pass.
    expect(sized.length).toBeGreaterThan(150);
  });

  it('no icon is drawn below 12px', () => {
    // 21 calls sat below the floor on 2026-08-14, the smallest at 9px inside
    // the flock-list status chip. Failure prints every offender with its line.
    const tooSmall = sized.filter((c) => Number(c.size) < 12);
    expect(tooSmall).toEqual([]);
  });

  it('no inline <svg> icon is drawn below 12px either', () => {
    const sizes = [...APP.matchAll(/<svg[^>]*?(?:width|height)=\{?["']?(\d+)["']?\}?/g)].map((m) => Number(m[1]));
    expect(sizes.filter((size) => size < 12)).toEqual([]);
  });
});

describe('no hand-rolled star rating survives outside the icon system', () => {
  it('no star character is printed as text', () => {
    expect(APP).not.toMatch(/[★☆⭐✮✭✩]/u);
  });

  it('the create-screen StarRating is the labelled system row', () => {
    const i = APP.indexOf('const StarRating = ({ rating })');
    expect(i).toBeGreaterThan(-1);
    const fn = APP.slice(i, i + 700);
    expect(fn).toMatch(/role="img" aria-label=\{`\$\{rating\} out of 5 stars`\}/);
    expect(fn).toMatch(/Icons\.starFilled\(colors\.amber, 12\)/);
    // Empty stars on the readable token, not colors.disabled (1.2:1, the
    // invisible-empty-star defect the review lists already fixed).
    expect(fn).toMatch(/Icons\.star\('var\(--star-empty\)', 12\)/);
  });

  it('the post-hangout feedback stars are named, pressed, system-drawn inputs', () => {
    const i = APP.indexOf('Rate it (optional)');
    expect(i).toBeGreaterThan(-1);
    const block = APP.slice(i, i + 1400);
    // Each button names its number: five buttons all reading "Rate" give a
    // screen reader nothing to pick between.
    expect(block).toMatch(/aria-label=\{`Rate \$\{star\} star\$\{star === 1 \? '' : 's'\}`\}/);
    expect(block).toMatch(/aria-pressed=\{feedback\.rating === star\}/);
    expect(block).toMatch(/Icons\.starFilled\(colors\.amber, 22\)/);
    // An INPUT's empty star must read as an outline to aim at, so it uses
    // --text-tertiary like the venue review form, not --star-empty.
    expect(block).toMatch(/Icons\.star\('var\(--text-tertiary\)', 22\)/);
    expect(block).not.toContain('<svg');
  });
});

describe('the delete-account refusals are announced and take focus', () => {
  // The dialog body: from the heading to the action row.
  const dialog = APP.slice(
    APP.indexOf('Delete your account?'),
    APP.indexOf('{deletingAccount ? ', APP.indexOf('Delete your account?'))
  );

  it('the reauth panel is an alert, focusable, and wired to the shared ref', () => {
    // This panel answers a server 403 in a DESTRUCTIVE flow. Without the role
    // a screen-reader user heard the Delete button go dead and nothing else.
    expect(dialog).toMatch(
      /\{deleteNeedsReauth && \([\s\S]{0,200}?<div role="alert" tabIndex=\{-1\} ref=\{deleteAlertRef\}/
    );
  });

  it('the error line carries the same contract', () => {
    expect(dialog).toMatch(
      /\{deleteError && !deleteNeedsReauth && \([\s\S]{0,100}?<p role="alert" tabIndex=\{-1\} ref=\{deleteAlertRef\}/
    );
  });

  it('focus moves to whichever refusal renders, the AuthError pattern', () => {
    // Same doctrine as components/auth/AuthShell.js AuthError: role="alert" announces,
    // focus() lands the keyboard user on the message (and scrolls it into view).
    const i = APP.indexOf('const deleteAlertRef = useRef(null)');
    expect(i).toBeGreaterThan(-1);
    const effect = APP.slice(i, i + 500);
    expect(effect).toMatch(
      /if \(\(deleteError \|\| deleteNeedsReauth\) && deleteAlertRef\.current\) deleteAlertRef\.current\.focus\(\)/
    );
    expect(effect).toMatch(/\[deleteError, deleteNeedsReauth\]/);
  });
});

test('checking in is per venue, and it says so when it works', () => {
  const app = read('App.js') + read('components', 'venue', 'ConsumerVenueCard.js');
  expect(app).toMatch(/setCheckinDoneAt\(\(prev\) => \(\{ \.\.\.prev, \[placeId\]: ts \}\)\)/);
  expect(app).toMatch(/const lastCheckin = lastCheckinAt\(activeVenue\.place_id\)/);
  expect(app).toMatch(/localStorage\.getItem\('flock_checkin_' \+ placeId\)/);
  // And storage that throws reads as "not checked in", so the button is
  // offered rather than withheld.
  expect(app).toMatch(/catch \(err\) \{\s*return 0;/);
  expect(app).toContain("showToast('Checked in', 'success')");
});
