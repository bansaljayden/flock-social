// The core loop as host and member, traced 2026-09-04. Source contracts for
// the parts the older suites do not pin.
const fs = require('fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const app = read('App.js');
const chat = read('screens/ChatDetail.js');
const detail = read('screens/FlockDetail.js');
const create = read('screens/CreateScreen.js');
// The venue detail sheet left App.js on 2026-09-13 for
// components/overlays/VenueDetailSheet.js, and the Discover footer that decides
// between suggesting a venue and setting it went with it. Nothing asserted
// below changed; the three lines that traced that footer read the file it is in
// now.
const venueSheet = read('components/overlays/VenueDetailSheet.js');
const flocks = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'backend', 'routes', 'flocks.js'), 'utf8');
const aasa = fs.readFileSync(path.join(__dirname, '..', '..', 'api', 'apple-app-site-association.js'), 'utf8');

test('a tie at the top is a tie, not "Leading" with a flame', () => {
  expect(chat).toMatch(/const isTiedTop = !isAssigned && count > 0 && count === topCount && sortedVotes\.filter\(x => voteTotal\(x\) === topCount\)\.length > 1;/);
  expect(chat).toMatch(/const isLeading = !isAssigned && idx === 0 && count > 0 && !isTiedTop;/);
  expect(chat).toMatch(/\{isLeading \? 'Leading' : 'Tied'\}<\/span>/);
});

test('the vote row is not a button with a button inside it', () => {
  // The first version of this rule swapped the outer <button> for a
  // <div role="button">, which fixes the invalid HTML and leaves the real
  // problem in place: WebKit collapses a control nested in a control into ONE
  // accessible element, so the row read as "The Dandelion Leading You 1
  // Confirm" and a screen reader could not land on Confirm at all. Build 43 of
  // the demonstration recording found it by the same route, because Maestro
  // reads the same tree. So: the container is not a control of any kind, the
  // vote is its own button, and Confirm is its sibling.
  expect(chat).not.toMatch(/<div role="button" tabIndex=\{0\} aria-pressed=\{isMyVote\} key=\{v\.venue\}/);
  expect(chat).not.toMatch(/<button key=\{v\.venue\}/);
  expect(chat).toMatch(/<div key=\{v\.venue\} className="glass-btn glass-secondary"/);
  expect(chat).toMatch(/<button type="button" aria-pressed=\{isMyVote\} aria-label=\{`\$\{v\.venue\}, \$\{count\} vote/);
  // Lock it in says which venue it locks in, since a screen reader hears
  // the label and not the row it sits in.
  expect(chat).toMatch(/aria-label=\{`Lock in \$\{v\.venue\}`\}/);
});

test('the chat says when the plan is and where the plan screen is', () => {
  expect(chat).toMatch(/aria-label="Open the plan"/);
  expect(chat).toMatch(/onClick=\{\(\) => \{ leaveChatScreen\(\); setCurrentScreen\('detail'\); \}\}/);
  expect(chat).toMatch(/\{flock\.time && flock\.time !== 'TBD' \? flock\.time : 'Time still open'\} · \{flock\.status === 'confirmed' \? 'Locked in'/);
});

test('a lock or a move is said to the members who did not make it', () => {
  const i = app.indexOf('const unsub = onFlockUpdated((data) => {');
  const handler = app.slice(i, i + 1800);
  expect(handler).toMatch(/const before = flocksRef\.current\.find\(f => f\.id === data\.flockId\);/);
  expect(handler).toMatch(/if \(data\.status === 'confirmed' && before\.status !== 'confirmed'\)/);
  expect(handler).toMatch(/moved to \$\{formatEventTime\(data\.event_time\)\}/);
});

test('one write confirms, and the local status follows the server\'s answer', () => {
  const i = app.indexOf('const updateFlockVenue = useCallback');
  const fn = app.slice(i, app.indexOf('const openAttendanceSheet', i));
  expect(fn).toMatch(/const confirming = venue\.status === 'confirmed';/);
  expect(fn).toMatch(/status: confirming \? 'confirmed' : undefined/);
  expect(fn).toMatch(/if \(confirming\) showToast\('Locked in\. Everyone in the flock has been told\.'\);/);
  expect(fn).toMatch(/status: saved\.status === 'planning' \? 'voting' : \(saved\.status \|\| f\.status\),/);
});

test('a roster that could not be read says so, and the done step still opens the sheet', () => {
  expect(app).toMatch(/const \[rosterError, setRosterError\] = useState\(false\);/);
  // The tally read is chained to its rowless note now (flockReadsBeforeList).
  expect(app).toMatch(/\.catch\(\(\) => setRosterError\(true\)\);\s*loadFlockVotes\(selectedFlockId\)(\.then\(|;)/);
  expect(detail).toMatch(/Couldn't load who's going\./);
  expect(detail).toMatch(/onClick=\{retryRoster\}/);
  expect(app).toMatch(/showToast\('Marked done\. Open the flock again to mark who showed up\.'\);/);
});

test('a member picking on Discover suggests; only the creator sets the venue', () => {
  expect(venueSheet).toMatch(/const pickerIsCreator = !picked \|\| String\(picked\.creatorId\) === String\(meRef\.current\?\.id\);/);
  expect(venueSheet).toMatch(/shareVenueToChat\(pickingVenueForFlockId, pickedVenue\);/);
  expect(venueSheet).toMatch(/'Suggest to flock' : 'Add to Flock'/);
});

test('the create screen caps invitees at the server\'s ceiling and counts what the server kept', () => {
  expect(create).toMatch(/disabled=\{flockFriends\.length >= 25\}/);
  expect(create).toMatch(/25 invited, the most at once\. Add more from the chat\./);
  // What the server kept is beside the flock in POST /api/flocks's answer,
  // { flock, invited_user_ids }, and `f` is the flock alone. This pin used to
  // assert the line that read f.invited_user_ids, a key the flock row never
  // has, so the count always fell back to everyone asked for and the toast
  // below never showed. Both ends are pinned now, so neither can move alone.
  expect(flocks).toMatch(/res\.status\(201\)\.json\(\{ flock, invited_user_ids: invitedUids \}\);/);
  expect(create).toMatch(/const f = data\.flock;/);
  expect(create).toMatch(/const acceptedInvites = Array\.isArray\(data\.invited_user_ids\) \? data\.invited_user_ids\.length : invitedIds\.length;/);
  expect(create).not.toMatch(/\bf\.invited_user_ids\b/);
  expect(create).toMatch(/if \(invitedIds\.length > 0 && acceptedInvites < invitedIds\.length\) \{\s*showToast\(`Invited \$\{acceptedInvites\} of \$\{invitedIds\.length\}\. The rest can join from the invite link\.`\);/);
});

test('the invite helper\'s live card says when, where and how many', () => {
  const i = flocks.indexOf('async function inviteUsersToFlock(');
  // The whole function, to the next top-level declaration: a fixed length cut
  // the card's lines off once the function grew past it.
  const next = flocks.slice(i + 1).search(/\n(?:async function |function |const |router\.|module\.exports)/);
  const helper = flocks.slice(i, next === -1 ? undefined : i + 1 + next);
  expect(helper).toMatch(/SELECT f\.event_time, f\.venue_name, f\.status,/);
  expect(helper).toMatch(/finished: false,\s*eventTime,\s*venueName,\s*goingCount,\s*\}\);/);
  // A plan that had ended by the time the invite is announced is announced
  // to nobody on the server, and the phone refuses the card on its own too,
  // so neither end can show a finished plan as open.
  expect(helper).toMatch(/if \(planStatus === 'completed' \|\| planStatus === 'cancelled'\) \{\s*return \{ invited, throttled, full, closed: true \};/);
  expect(app).toMatch(/onFlockInviteReceived\(\(data\) => \{[\s\S]{0,500}if \(data\.finished\) return;/);
});

test('the friend link is claimed, and routed by the build that claimed it', () => {
  expect(aasa).toMatch(/\{ '\/': '\/add\/\*', comment: 'friend link; routed by intentFromUrl as addFriend' \}/);
  expect(aasa).not.toMatch(/'\/add\/\*', exclude: true/);
  const nav = read('services/pushNavigation.js');
  expect(nav).toMatch(/return code \? \{ screen: 'addFriend', code, type: 'link' \} : null;/);
});

test('the invite link is claimed and routed', () => {
  expect(aasa).toMatch(/\{ '\/': '\/i\/\*', comment: 'invite link; routed by intentFromUrl and redeemed by inviteHandoff' \}/);
  expect(aasa).not.toMatch(/'\/i\/\*', exclude: true/);
  // Remembered with the guest identity this person answered that link under,
  // when the device holds one, so the redeem retires the by-name answer the
  // membership replaces (guestIdentityCarry.test.js pins the carry itself).
  expect(app).toMatch(/\} else if \(intent\.screen === 'invite' && intent\.token\) \{[\s\S]{0,700}rememberInvite\(intent\.token, \{[\s\S]{0,200}\}\);\s*loadFlocks\(\);/);
});

test('a chat venue card shows your vote and can take it back', () => {
  // The flock chat draws shared venues with the chat module's VenueCardRow
  // (App.js's old VenueCard, which nothing rendered, is gone), so the two facts
  // are carried by these names: the screen works out
  // whether the vote on this venue is yours, and hands that to the card as the
  // state of its one action.
  expect(chat).toMatch(/const existingVote = \(flock\.votes \|\| \[\]\)\.find\(v => v\.venue === vc\.name\);/);
  expect(chat).toMatch(/const voted = !!existingVote && \(existingVote\.voters \|\| \[\]\)\.includes\('You'\);/);
  expect(chat).toMatch(/actionActive=\{voted\}/);
  // And tapping it while it is already yours takes the vote back rather than
  // casting it twice.
  expect(chat).toMatch(/if \(mine && \(mine\.voters \|\| \[\]\)\.includes\('You'\)\) \{/);
  expect(chat).toMatch(/\.map\(v => \(\{ \.\.\.v, voters: v\.voters\.filter\(x => x !== 'You'\) \}\)\)/);
});
