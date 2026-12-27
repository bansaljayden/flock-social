// The core loop as host and member, traced 2026-09-04. Source contracts for
// the parts the older suites do not pin.
const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, screen, fireEvent } = require('@testing-library/react');

jest.mock('../services/api');
jest.mock('../services/socket');
jest.mock('../services/firebase');

const { chatDefaults } = require('./helpers/screenProps.cjs');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const app = read('App.js');
const chat = read('screens/ChatDetail.js');
const detail = read('screens/FlockDetail.js');
const create = read('screens/CreateScreen.js');
// Nothing asserted below changed; the three lines that traced that footer read the file
// it is in now.
const flocks = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'backend', 'routes', 'flocks.js'), 'utf8');
const aasa = fs.readFileSync(path.join(__dirname, '..', '..', 'api', 'apple-app-site-association.js'), 'utf8');

test('the vote row is not a button with a button inside it', () => {
  expect(chat).not.toMatch(/<div role="button" tabIndex=\{0\} aria-pressed=\{isMyVote\} key=\{v\.venue\}/);
  expect(chat).not.toMatch(/<button key=\{v\.venue\}/);
  expect(chat).toMatch(/<div key=\{v\.venue\} className="glass-btn glass-secondary"/);
  expect(chat).toMatch(/<button type="button" aria-pressed=\{isMyVote\} aria-label=\{`\$\{v\.venue\}, \$\{count\} vote/);
  // Lock it in says which venue it locks in, since a screen reader hears
  // the label and not the row it sits in.
  expect(chat).toMatch(/aria-label=\{`Lock in \$\{v\.venue\}`\}/);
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
  expect(fn).toMatch(/if \(confirming\) showToast\(saidToOthers\('Locked in\.', flockId\)\);/);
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

test('the create screen caps invitees at the server\'s ceiling and counts what the server kept', () => {
  expect(create).toMatch(/disabled=\{flockFriends\.length >= 25\}/);
  expect(create).toMatch(/25 invited, the most at once\. Add more from the chat\./);
  expect(flocks).toMatch(/res\.status\(201\)\.json\(\{ flock, invited_user_ids: invitedUids \}\);/);
  expect(create).toMatch(/const f = data\.flock;/);
  expect(create).toMatch(/const acceptedInvites = Array\.isArray\(data\.invited_user_ids\) \? data\.invited_user_ids\.length : invitedIds\.length;/);
  expect(create).not.toMatch(/\bf\.invited_user_ids\b/);
  expect(create).toMatch(/const invitesShort = invitedIds\.length > 0 && acceptedInvites < invitedIds\.length;\s*if \(invitesShort\) \{\s*showToast\(`Invited \$\{acceptedInvites\} of \$\{invitedIds\.length\}\. The rest can join from the invite link\.`\);/);
});

test('the invite helper\'s live card says when, where and how many', () => {
  const i = flocks.indexOf('async function inviteUsersToFlock(');
  // The whole function, to the next top-level declaration: a fixed length cut
  // the card's lines off once the function grew past it.
  const next = flocks.slice(i + 1).search(/\n(?:async function |function |const |router\.|module\.exports)/);
  const helper = flocks.slice(i, next === -1 ? undefined : i + 1 + next);
  expect(helper).toMatch(/SELECT f\.event_time, f\.venue_name, f\.status,/);
  expect(helper).toMatch(/finished: false,\s*eventTime,\s*venueName,\s*goingCount,\s*\}\);/);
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
  expect(app).toMatch(/\} else if \(intent\.screen === 'invite' && intent\.token\) \{[\s\S]{0,700}rememberInvite\(intent\.token, \{[\s\S]{0,200}\}\);\s*loadFlocks\(\);/);
});

test('a chat venue card shows your vote and can take it back', () => {
  const ChatDetail = require('../screens/ChatDetail').default;
  const card = { id: 103, sender: 'Ava', senderId: 2, text: '', sentAt: '2026-09-05T19:59:00', message_type: 'venue_card', venue_data: { name: 'Kome', place_id: 'p1' }, reactions: [] };
  const flock = {
    id: 1, name: 'Friday', creatorId: 2, status: 'voting', members: [], readers: [], memberCount: 3, messages: [card],
    votes: [{ venue: 'Kome', voters: ['Ava', 'You'] }, { venue: 'Bolete', voters: ['Bo'] }],
  };
  const updateFlockVotes = jest.fn();
  render(<ChatDetail {...chatDefaults()} billSplit={[]} getSelectedFlock={() => flock} updateFlockVotes={updateFlockVotes} />);
  // Tapping it while it is already yours takes the vote back rather than casting it twice.
  fireEvent.click(screen.getByRole('button', { name: 'Voted' }));
  expect(updateFlockVotes).toHaveBeenCalledTimes(1);
  expect(updateFlockVotes).toHaveBeenCalledWith(1, [{ venue: 'Kome', voters: ['Ava'] }, { venue: 'Bolete', voters: ['Bo'] }]);
});

test('a second invite to a declined plan leaves the declined list', () => {
  const src = app.replace(/\r\n/g, '\n');
  const at = src.indexOf('onFlockInviteReceived((data) => {') + 'onFlockInviteReceived('.length;
  const handler = src.slice(at, src.indexOf('\n    });', at) + '\n    }'.length);
  const lists = { pending: [], declined: [{ id: 7 }, { id: 8 }] };
  const setter = (key) => (fn) => { lists[key] = fn(lists[key]); };
  // eslint-disable-next-line no-new-func
  const receive = new Function('setPendingFlockInvites', 'setDeclinedFlockInvites', 'formatEventTime', 'showToast', `return ${handler};`)(
    setter('pending'), setter('declined'), String, () => {}
  );
  const invite = { flockId: 7, flockName: 'Friday', invitedBy: { userId: 2, name: 'Sam' } };
  receive({ ...invite, finished: true });
  expect(lists.declined.map((f) => f.id)).toEqual([7, 8]);
  receive(invite);
  expect(lists.pending.map((f) => f.id)).toEqual([7]);
  expect(lists.declined.map((f) => f.id)).toEqual([8]);
});
