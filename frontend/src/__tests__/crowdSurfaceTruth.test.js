// Crowd forecasting and everything that renders it, traced 2026-09-04.
// Source contracts.
//
// The standing rule this file defends: never present a number as something it
// is not. The 0-100 is venue-relative (100 is this venue's own weekly peak,
// the Google and BestTime semantic), never percent-full, and a category prior
// is not a reading.
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..', '..');
const app = fs.readFileSync(path.join(REPO, 'frontend', 'src', 'App.js'), 'utf8');
const detail = fs.readFileSync(path.join(REPO, 'frontend', 'src', 'screens', 'FlockDetail.js'), 'utf8');
const alerts = fs.readFileSync(path.join(REPO, 'backend', 'services', 'crowdAlerts.js'), 'utf8');
// The full-screen results list moved to components/SearchResultsOverlay.js on
// 2026-09-13. It is the browse surface this file's percentage rule was written
// about, so the rule is read there now as well as here.
const searchResults = fs.readFileSync(path.join(REPO, 'frontend', 'src', 'components', 'SearchResultsOverlay.js'), 'utf8');
// The card a map pin opens left App.js on the same day for
// components/venue/ConsumerVenueCard.js: the dial, the line under it, the
// nearby list and the crowd reality check are all drawn there. Each assertion below
// reads whichever file holds the line it is about, and every negative reads
// both, so nothing this file forbids became sayable by moving one file across.
const card = fs.readFileSync(path.join(REPO, 'frontend', 'src', 'components', 'venue', 'ConsumerVenueCard.js'), 'utf8');
const appAndCard = app + card;

test('the pre-peak push hedges, because the engine behind it is a category curve', () => {
  // crowdAlerts imports crowdEngine and never mlPredictor, so every crowd push
  // is the hand-written category curve, which crowdEngine itself marks
  // supported: false and which every screen hedges through publishedLabel.
  // The push said "will be packed" flatly, on a lock screen, about a venue
  // whose card one tap away would read "Steady 55" from the model.
  // The hedge is carried by the SENTENCE, not by the word. hedgeLabel builds a
  // noun phrase ("Usually packed"), which is right on a card label and wrong in
  // these slots: it produced "It's usually steady right now", which argues with
  // itself, and "expected to be usually busy", which is not English.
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
  // openVenueDetail set this flag and the map-marker effect did not, so a 429
  // on the Places budget left the dial and all twelve bars pulsing as skeletons
  // forever under a chip reading ESTIMATED, with no sentence and no retry.
  expect(app).toMatch(/if \(!cancelled\) setCrowdFetchFailed\(true\);/);
  // And cleared per venue, so a failure cannot caption the next one.
  expect((app.match(/setCrowdFetchFailed\(false\);/g) || []).length).toBe(2);
});

test('a venue with no reading is not the quietest place nearby', () => {
  // venuesToMapPins sets crowd to null on purpose. `v.crowd < score` coerces
  // null to 0, so every unscored venue passed "quieter than this" and sorted to
  // the front, each captioned "No reading yet".
  expect((card.match(/typeof v\.crowd === 'number' && typeof score === 'number' && v\.crowd < score/g) || []).length).toBe(1);
  expect(card).toMatch(/typeof score === 'number' && allVenues\.filter\(v => v\.id !== activeVenue\.id && v\.category === activeVenue\.category && typeof v\.crowd === 'number' && v\.crowd < score/);
  expect(appAndCard).not.toMatch(/v\.category === activeVenue\.category && v\.crowd < score/);
});

test('no chip claims LIVE or ESTIMATED; the label beside the dial says whose number it is', () => {
  // The chip in the panel's corner was wrong three ways, each fixed in turn:
  // LIVE over a cached reply, LIVE over a category curve (lastUpdated is
  // stamped when the route BUILDS the payload, so it was green for every
  // venue), and LIVE beside a number that was the venue's reading from an
  // hour ago. It went on 2026-11-06 (noLiveDotLabel.test.js keeps every such
  // label out). The source line under the dial that said it in words went
  // with the app's fine print (2026-11-28), so the qualifier moved into the
  // label: every number that is not the owner's reads "Flock estimate" beside
  // it, which claims no freshness and no engine.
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
  // (services/ownerReports.js). A pulsing LIVE once sat beside "From the bar
  // itself, not a Flock estimate", and ESTIMATED would have been the opposite
  // untruth. With no chip, the owner line says whose number it is and when it
  // was set, and the label beside the dial does not call it a Flock estimate
  // (ownersNumber, pinned above).
  expect(card).toMatch(/The \{cd\.ownerReport\.noun \|\| 'venue'\} says it's at \{cd\.score\}% right now/);
  expect(card).toMatch(/mins <= 1 \? 'set just now' : `set \$\{mins\} min ago`/);
  expect(card).toMatch(/!ownersNumber && <span[^>]*> · Flock estimate</);
});

test('the Now bar and the trend arrow copy every reading the dial draws, 0 included', () => {
  // An owner can say the room is empty. `score > 0` left the Now bar and the
  // arrow on the model's figure under a dial reading 0. Without a read, `score`
  // is a placeholder 0 and stays uncopied.
  expect(card).toMatch(/const dialScore = cd \? cd\.score : \(Number\.isFinite\(score\) && score > 0 \? score : null\);/);
  expect(card).toMatch(/const hasLiveNow = isNow && dialScore != null;/);
  expect(card).toMatch(/const liveScoreForNow = isNow \? dialScore : null;/);
  expect(card).toMatch(/const cur = dialScore != null \? dialScore : \(Number\.isFinite\(hourlyData\[0\]\?\.score\) \? hourlyData\[0\]\.score : null\);/);
  // The three places that used to test the score itself for > 0.
  expect(card).not.toMatch(/isNow && Number\.isFinite\(score\) && score > 0/);
  expect(card).not.toMatch(/const cur = \(Number\.isFinite\(score\) && score > 0\)/);
});

test('a closed room reads closed on the Now bar and draws no trend', () => {
  // The server never says closed with a zero: it scores a closed hour like any
  // other and says closed with isOpen and hourly[i].open. So a closed room
  // arrives with a positive score, and the live-reading override drew it as a
  // crowd under "Currently Closed" and a "---" dial, with Rising or Falling
  // beside it. The card's own closed state wins for now, ahead of the override.
  expect(card).toMatch(/const hourClosed = \(isNow && isClosed\) \? true : hasLiveNow \? false : \(closedAllDay \? true : \(/);
  // No arrow out of a closed now or into a closed next hour; `next <= 0` could
  // not see one, because closed hours carry real scores.
  expect(card).toMatch(/if \(isClosed \|\| hourlyData\[1\]\?\.open === false\) return null;/);
});

test('the venue-relative index is never printed as a percentage', () => {
  // The sheet renders "Steady · 62". The list rendered "Steady 62%" for the
  // same venue, which reads as 62% full and is not what the number means.
  // The list card is components/SearchResultsOverlay.js since 2026-09-13, so
  // the line that prints the pair is read there. The "no percent sign" half
  // stays on both files, because either of them is somewhere it could come back.
  expect(searchResults).toMatch(/`\$\{crowdLabel\} \$\{crowdScore\}`/);
  expect(appAndCard).not.toMatch(/\$\{crowdScore\}%/);
  expect(searchResults).not.toMatch(/\$\{crowdScore\}%/);
});

test('the reality check offers the words the ladder actually uses', () => {
  // The ladder was re-cut on 2026-08-28 and gained Packed. Somebody looking at
  // a card reading "Packed 91" tapped Rate the crowd and was offered
  // Quiet / Moderate / Very Busy: no option matched the word on their screen.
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
  // The nearby list applies the owner override to every row and RANKS by it,
  // and the cell printed a name, a dot and a label. So a venue whose owner had
  // set their own slider to 10 appeared as "Quiet", indistinguishable from a
  // Flock reading, recommended over the venue the person was looking at. It is
  // the surface where the conflict of interest is sharpest and the one place
  // the attribution was missing; services/ownerReports.js says the source is
  // labelled on every surface. Said in the row's own label since 2026-11-28
  // ("Quiet, the [noun] says"), where a micro line under it used to say it.
  expect(card).toMatch(/\{v\.confidenceBasis === 'owner_report' \? `, the \$\{v\.ownerReport\?\.noun \|\| 'venue'\} says` : ''\}/);
});

test('the owner slider names the scale it is asking about', () => {
  const dash = fs.readFileSync(path.join(REPO, 'frontend', 'src', 'screens', 'VenueDashboard.js'), 'utf8');
  // "How full are you right now?" left the scale to the owner to guess, and the
  // two plausible guesses are far apart: percent of what the room holds, or
  // percent of this venue's own busiest hour, which is what the 0-100 means
  // everywhere else. A restaurant that never fills past half at its Friday peak
  // answers 50 on one reading and 100 on the other, for the same room.
  expect((dash.match(/>How full are you compared to your capacity\?<\/h3>/g) || []).length).toBe(3);
  expect(dash).toMatch(/aria-label="How full is your venue compared to its capacity, 0 to 100 percent"/);
  expect(dash).not.toMatch(/>How full are you right now\?<\/h3>/);
});

test('the badge embed code never tells a screen reader the pill is live', () => {
  const dash = fs.readFileSync(path.join(REPO, 'frontend', 'src', 'screens', 'VenueDashboard.js'), 'utf8');
  // For an SVG embedded through <img>, assistive tech reads the img alt and
  // never the SVG's own label, and this alt is copied once and pasted onto the
  // venue's site. The pill can read "Usually busy at this hour", what is
  // typical for that kind of place, when the venue has no crowd curve of its
  // own, so the alt names no state and calls nothing live.
  const snippet = /const snippet = `<img src="\$\{BASE_URL\}\/api\/badge\/\$\{venueProfile\.google_place_id\}\.svg" alt="([^"]*)" height="36">`;/.exec(dash);
  expect(snippet).not.toBeNull();
  expect(snippet[1]).toBe('How busy is ${venueData.name}? From Flock');
  expect(snippet[1]).not.toMatch(/\blive\b/i);
  // The words the owner reads over the button do not promise it either. The
  // line under the heading went with the fine print (2026-11-28), so the
  // heading is all the owner reads there, and it calls nothing live.
  expect(dash).toMatch(/>Crowd badge for your website<\/h3>/);
  expect(dash).not.toMatch(/>Live Badge for Your Website</);
  expect(dash).not.toMatch(/A live "how busy is it" badge/);
});
