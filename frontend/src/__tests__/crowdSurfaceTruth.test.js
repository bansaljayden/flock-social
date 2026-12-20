// The standing rule this file defends: never present a number as something it is not.
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..', '..');
const app = fs.readFileSync(path.join(REPO, 'frontend', 'src', 'App.js'), 'utf8');
const detail = fs.readFileSync(path.join(REPO, 'frontend', 'src', 'screens', 'FlockDetail.js'), 'utf8');
const alerts = fs.readFileSync(path.join(REPO, 'backend', 'services', 'crowdAlerts.js'), 'utf8');
const searchResults = fs.readFileSync(path.join(REPO, 'frontend', 'src', 'components', 'SearchResultsOverlay.js'), 'utf8');
const card = fs.readFileSync(path.join(REPO, 'frontend', 'src', 'components', 'venue', 'ConsumerVenueCard.js'), 'utf8');
const appAndCard = app + card;

test('the pre-peak push hedges, because the engine behind it is a category curve', () => {
  // The push said "will be packed" flatly, on a lock screen, about a venue whose card one
  // tap away would read "Steady 55" from the model.
  expect(alerts).toMatch(/title: `\$\{name\} is usually packed then`/);
  expect(alerts).toMatch(/title: `\$\{name\} usually fills up before then`/);
  expect(alerts).toMatch(/title: `\$\{name\} usually peaks soon`/);
  expect(alerts).toMatch(/Places like it are usually \$\{soon\} around your flock time\./);
  expect(alerts).toMatch(/The busiest stretch usually starts around/);
  // Scoped: the comment above the fix names hedgeLabel to explain why it is the
  // wrong tool here.
  expect(alerts).not.toMatch(/hedgeLabel\(/);
  expect(alerts).not.toMatch(/hedgeLabel \} = require/);
  // Scoped to the template, because the comment above the fix quotes the old
  // words to explain what changed.
  expect(alerts).not.toMatch(/title: `\$\{name\} will be packed`/);
});

test('a crowd read that failed says so on the map path too', () => {
  expect(app).toMatch(/if \(!cancelled\) setCrowdFetchFailed\(true\);/);
  // And cleared per venue, so a failure cannot caption the next one.
  expect((app.match(/setCrowdFetchFailed\(false\);/g) || []).length).toBe(2);
});

test('a venue with no reading is not the quietest place nearby', () => {
  // venuesToMapPins sets crowd to null on purpose.
  expect((card.match(/typeof v\.crowd === 'number' && typeof score === 'number' && v\.crowd < score/g) || []).length).toBe(1);
  expect(card).toMatch(/typeof score === 'number' && allVenues\.filter\(v => v\.id !== activeVenue\.id && v\.category === activeVenue\.category && typeof v\.crowd === 'number' && v\.crowd < score/);
  expect(appAndCard).not.toMatch(/v\.category === activeVenue\.category && v\.crowd < score/);
});

test('no chip claims LIVE or ESTIMATED; the label beside the dial says whose number it is', () => {
  expect(card).toMatch(/const ownersNumber = cd\?\.confidenceBasis === 'owner_report' \|\| !!cd\?\.ownerReport\?\.applied;/);
  expect(card).toMatch(/\{label\}\{!ownersNumber && <span style=\{\{ fontWeight: '500' \}\}> · Flock estimate<\/span>\}/);
  expect(card).not.toMatch(/cardSourceLine/);
  expect(card).not.toMatch(/isLiveNow/);
  expect(card).not.toMatch(/'LIVE'|'ESTIMATED'/);
  // Nothing in the panel reads the reply's own stamp to call a number current.
  expect(card).not.toMatch(/Date\.parse\(cd\.lastUpdated\)/);
});

test('a venue\'s own reading is said as theirs, never as Flock\'s estimate or a live reading', () => {
  // The server marks the owner's number predictionMethod 'owner_report'
  // (services/ownerReports.js).
  expect(card).toMatch(/The \{cd\.ownerReport\.noun \|\| 'venue'\} says it's at \{cd\.score\}% right now/);
  expect(card).toMatch(/mins <= 1 \? 'set just now' : `set \$\{mins\} min ago`/);
  expect(card).toMatch(/!ownersNumber && <span[^>]*> · Flock estimate</);
});

test('the Now bar and the trend arrow copy every reading the dial draws, 0 included', () => {
  // An owner can say the room is empty.
  expect(card).toMatch(/const dialScore = cd \? cd\.score : \(Number\.isFinite\(score\) && score > 0 \? score : null\);/);
  expect(card).toMatch(/const hasLiveNow = isNow && dialScore != null;/);
  expect(card).toMatch(/const liveScoreForNow = isNow \? dialScore : null;/);
  expect(card).toMatch(/const cur = dialScore != null \? dialScore : \(Number\.isFinite\(hourlyData\[0\]\?\.score\) \? hourlyData\[0\]\.score : null\);/);
  // The three places that used to test the score itself for > 0.
  expect(card).not.toMatch(/isNow && Number\.isFinite\(score\) && score > 0/);
  expect(card).not.toMatch(/const cur = \(Number\.isFinite\(score\) && score > 0\)/);
});

test('a closed room reads closed on the Now bar and draws no trend', () => {
  // The server never says closed with a zero: it scores a closed hour like any other and
  // says closed with isOpen and hourly[i].open.
  expect(card).toMatch(/const hourClosed = \(isNow && isClosed\) \? true : hasLiveNow \? false : \(closedAllDay \? true : \(/);
  // No arrow out of a closed now or into a closed next hour; `next <= 0` could
  // not see one, because closed hours carry real scores.
  expect(card).toMatch(/if \(isClosed \|\| hourlyData\[1\]\?\.open === false\) return null;/);
});

test('the venue-relative index is never printed as a percentage', () => {
  // The sheet renders "Steady · 62".
  expect(searchResults).toMatch(/`\$\{crowdLabel\} \$\{crowdScore\}`/);
  expect(appAndCard).not.toMatch(/\$\{crowdScore\}%/);
  expect(searchResults).not.toMatch(/\$\{crowdScore\}%/);
});

test('the reality check offers the words the ladder actually uses', () => {
  expect(card).toMatch(/\{ level: 2, label: 'Steady' \}/);
  expect(card).toMatch(/\{ level: 3, label: 'Packed' \}/);
  expect(detail).toMatch(/\{ level: 2, label: 'Steady',/);
  expect(detail).toMatch(/\{ level: 3, label: 'Packed',/);
  // Only the words moved. `level` is what travels and what the training export
  // reads, so the stored data is untouched.
  expect(card).toMatch(/\{ level: 1, label: 'Quiet' \}/);
  expect(detail).toMatch(/\{ level: 1, label: 'Quiet',/);
});

test('a venue that set its own number says so in the nearby list', () => {
  // The nearby list applies the owner override to every row and RANKS by it, and the cell
  // printed a name, a dot and a label.
  expect(card).toMatch(/\{v\.confidenceBasis === 'owner_report' \? `, the \$\{v\.ownerReport\?\.noun \|\| 'venue'\} says` : ''\}/);
});

test('the owner slider names the scale it is asking about', () => {
  const dash = fs.readFileSync(path.join(REPO, 'frontend', 'src', 'screens', 'VenueDashboard.js'), 'utf8');
  // A restaurant that never fills past half at its Friday peak answers 50 on one reading
  // and 100 on the other, for the same room.
  expect((dash.match(/>How full are you compared to your capacity\?<\/h3>/g) || []).length).toBe(3);
  expect(dash).toMatch(/aria-label="How full is your venue compared to its capacity, 0 to 100 percent"/);
  expect(dash).not.toMatch(/>How full are you right now\?<\/h3>/);
});

test('the badge embed code never tells a screen reader the pill is live', () => {
  const dash = fs.readFileSync(path.join(REPO, 'frontend', 'src', 'screens', 'VenueDashboard.js'), 'utf8');
  // For an SVG embedded through <img>, assistive tech reads the img alt and never the
  // SVG's own label, and this alt is copied once and pasted onto the venue's site.
  const snippet = /const snippet = `<img src="\$\{BASE_URL\}\/api\/badge\/\$\{venueProfile\.google_place_id\}\.svg" alt="([^"]*)" height="36">`;/.exec(dash);
  expect(snippet).not.toBeNull();
  expect(snippet[1]).toBe('How busy is ${venueData.name}? From Flock');
  expect(snippet[1]).not.toMatch(/\blive\b/i);
  // The words the owner reads over the button do not promise it either.
  expect(dash).toMatch(/>Crowd badge for your website<\/h3>/);
  expect(dash).not.toMatch(/>Live Badge for Your Website</);
  expect(dash).not.toMatch(/A live "how busy is it" badge/);
});
