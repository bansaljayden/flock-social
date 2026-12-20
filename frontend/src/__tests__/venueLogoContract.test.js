// The replacement is a picker over the linked Google listing's own photos, which are the
// only URLs the server vouches for.
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(REPO, ...p), 'utf8');

const app = read('frontend', 'src', 'App.js') + read('frontend', 'src', 'screens', 'VenueDashboard.js');

describe('the venue logo is picked from the listing photos the server vouches for', () => {
  test('the file-upload path is gone, including the { url } destructuring bug', () => {
    expect(app).not.toContain('handleVenueLogoUpload');
    expect(app).not.toContain('venueLogoInputRef');
    // uploadProfileImage returns { profile_image_url }; this destructuring
    // yielded undefined and is what sent photoUrl: undefined for months.
    expect(app).not.toMatch(/\{\s*url\s*\}\s*=\s*await uploadProfileImage/);
  });

  test('the picker fetches the linked listing photos and saves the picked one', () => {
    const at = app.indexOf('const openVenueLogoPicker');
    expect(at).toBeGreaterThan(-1);
    const picker = app.slice(at, at + 600);
    // The choices come from getVenueDetails, i.e. the /api/venues/photo?...
    // proxy URLs the backend mints — the only values its photoRule accepts.
    expect(picker).toContain('getVenueDetails(venueLogoPlaceId)');
    const pickAt = app.indexOf('const handleVenueLogoPick');
    expect(pickAt).toBeGreaterThan(-1);
    const pick = app.slice(pickAt, app.indexOf('};', pickAt));
    expect(pick).toContain('updateVenueProfile({ photoUrl: url })');
    expect(pick).not.toContain('uploadProfileImage');
    expect((app.match(/photoUrl:/g) || []).length).toBe(1);
  });

  test.each([['answer', true], ['failure', false]])('a picker closed while its photos load stays closed on the %s', async (_, works) => {
    const at = app.indexOf('  const openVenueLogoPicker = async');
    const body = app.slice(at, app.indexOf('\n  };', at) + 5).replace(/\r/g, '');
    let shown = null;
    const set = (v) => { shown = typeof v === 'function' ? v(shown) : v; };
    let settle;
    const read = () => new Promise((resolve, reject) => { settle = () => (works ? resolve({ venue: { photos: ['a'], photo_attributions: [] } }) : reject(new Error('down'))); });
    const open = new Function('venueLogoPlaceId', 'setVenueLogoPicker', 'getVenueDetails', `${body}\nreturn openVenueLogoPicker;`)('p1', set, read);
    let done = open();
    settle();
    await done;
    expect(shown).toEqual(works ? { photos: ['a'], credits: [] } : 'error');
    done = open();
    expect(shown).toBe('loading');
    set(null);
    settle();
    await done;
    expect(shown).toBeNull();
  });

  test('a failed save rolls the optimistic preview back', () => {
    const at = app.indexOf('const handleVenueLogoPick');
    expect(at).toBeGreaterThan(-1);
    const handler = app.slice(at, at + 1600);
    expect(handler).toContain('const previousLogo = venueLogoUrl');
    expect(handler).toContain('setVenueLogoUrl(previousLogo)');
  });

  test('the stored relative proxy path is resolved on read, both hydration and save', () => {
    // The server stores photo_url normalized to /api/venues/photo?..., which
    // this SPA's origin does not serve. Raw reads 404 against Vercel.
    expect(app).toContain('setVenueLogoUrl(resolveVenuePhoto(p.photo_url))');
    expect(app).toContain('setVenueLogoUrl(resolveVenuePhoto(saved.photo_url))');
    expect(app).not.toContain('setVenueLogoUrl(p.photo_url)');
  });

  test('without a linked listing the logo box is not a control', () => {
    // A picker over listing photos cannot succeed with no listing, and a
    // control that cannot succeed is a defect.
    expect(app).toMatch(/\{venueLogoPlaceId \? \(\s*\n\s*<button/);
    expect(app).toMatch(/openVenueLogoPicker = async \(\) => \{\s*\n\s*if \(!venueLogoPlaceId\) return;/);
  });

  test('an empty listing gets an honest empty state, not a blank grid', () => {
    expect(app).toContain('Your Google listing has no photos yet.');
  });
});

describe('the docs state the prices sold today', () => {
  // The two are read as one document.
  const readme = [read('README.md'), read('HOW-IT-WORKS.md')].join('\n');
  // These two are not in every checkout.
  const readIfHere = (...p) => (fs.existsSync(path.join(REPO, ...p)) ? read(...p) : null);
  const money = readIfHere('notes', 'MONEY-MODEL.md');
  const checklist = readIfHere('SUBMIT-CHECKLIST.md');

  test('no doc states a venue price that is no longer sold', () => {
    for (const doc of [readme, money, checklist].filter(Boolean)) {
      expect(doc).not.toMatch(/\$49\b/);
      expect(doc).not.toMatch(/\$149\b/);
    }
  });

  test('README names the current venue price next to VENUE-BILLING.md', () => {
    expect(readme).toMatch(/Roost at \$99\/month or \$990\/year per location with a 14-day trial/);
    expect(readme).not.toMatch(/\$35 Premium/);
    expect(readme).not.toMatch(/\$75 Pro, FINAL/);
    expect(readme).not.toMatch(/design spec with no code/);
  });

  (money ? test : test.skip)('MONEY-MODEL shows the venue-count math at the one venue price', () => {
    // ceil(1000/99) = 11. The doc must show its work and the work must be
    // right. With one paid venue plan there is no mix to average any more.
    expect(money).toContain('$99 x 11 = $1,089');
    expect(99 * 11).toBe(1089);
    expect(99 * 10).toBeLessThan(1000);
    // Retired prices must not survive anywhere in the arithmetic.
    for (const dead of ['$35 x 29', '$67 x 15', '$75 x 14', '$55 x 19']) {
      expect(money).not.toContain(dead);
    }
    expect(money).not.toMatch(/\$35\b|\$24\.99|\$25\/year/);
  });

  test('the revenue simulator seed says what it is', () => {
    // Roost's $99 is the only venue price.
    expect(app).toContain("useState(99); // Roost's list price, the one venue plan");
    expect(app).not.toMatch(/useState\((55|67)\); \/\/ midpoint/);
  });
});
