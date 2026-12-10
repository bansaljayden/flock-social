// The Nest shows what is so. From the Nest trace of 2026-09-04. Source
// contracts.
const fs = require('fs');
const path = require('path');

const app = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8');
const profile = fs.readFileSync(path.join(__dirname, '..', 'screens', 'ProfileSettings.js'), 'utf8');
// The Messages tab moved to screens/ChatListScreen.js on 2026-09-13 and is a
// fetched chunk now. The badge and the spoken label are still App.js's, in the
// bottom nav; the invite CARD that has to carry the when, the where and the who
// went with the list, so that one line is asserted against this file.
const chatList = fs.readFileSync(path.join(__dirname, '..', 'screens', 'ChatListScreen.js'), 'utf8');

test('a reload keeps the members, votes and messages this session already read', () => {
  expect(app).toMatch(/const fresh = mapped\.filter\(f => f\.memberStatus === 'accepted'\);\s*setFlocks\(prev => fresh\.map\(\(f\) => \{/);
  expect(app).toMatch(/votes: old\.votes && old\.votes\.length \? old\.votes : f\.votes,/);
});

test('card times are dated past this week, on load and on update', () => {
  expect(app).toMatch(/time: formatEventTime\(f\.event_time\),/);
  expect(app).toMatch(/time: data\.event_time \? formatEventTime\(data\.event_time\) : f\.time,/);
  expect(app).not.toMatch(/time: f\.event_time \? new Date\(f\.event_time\)\.toLocaleString/);
});

test('the Nest counts, gates and lists one live, sorted array', () => {
  const home = app.slice(app.indexOf('const HomeScreen = () => {'), app.indexOf('const HomeScreen = () => {') + 30000);
  expect(home).toMatch(/const liveFlocks = flocks\s*\.filter\(f => f\.status !== 'completed' && f\.status !== 'cancelled'\)/);
  // The count that read this array is gone (nestHeaderFirstRun, "the Nest
  // prints no count"); the gates and the list still read it.
  // The header's Start a flock keeps the gate the old slab had, plus a failed
  // read (the empty state waits for an answer); the page's footer (Past
  // flocks, Add friends) is drawn once there are plans.
  expect(home).toMatch(/\{\(flocksLoading \|\| Boolean\(flocksError\) \|\| liveFlocks\.length > 0\) && \(\s*<button type="button" className="hit44" onClick=\{\(\) => setCurrentScreen\('create'\)\}/);
  expect(home).toMatch(/\{liveFlocks\.length > 0 && \(\s*<footer data-nest-band="footer"/);
  // Past flocks in the footer only when there is history to see.
  expect(home).toMatch(/\{flocks\.length > liveFlocks\.length && \(\s*<button type="button" onClick=\{\(\) => setCurrentScreen\('pastFlocks'\)\}/);
  expect(home).toMatch(/!flocksLoading && !flocksError && liveFlocks\.length === 0 && \(/);
  // The list reads what the hero and its night did not take: one sorted
  // array split three ways and never sorted again (lib/nestTime.js pickHero).
  expect(home).toMatch(/const \{ hero: heroFlock, sameNight: heroNight \} = pickHero\(liveFlocks, nestNow, \{ hasAsk: \(f\) => !!heroAction\(f, nestAskList\) \}\);/);
  expect(home).toMatch(/const heroIds = new Set\(\[heroFlock, \.\.\.heroNight\]\.filter\(Boolean\)\.map\(\(f\) => f\.id\)\);/);
  expect(home).toMatch(/const restFlocks = liveFlocks\.filter\(\(f\) => !heroIds\.has\(f\.id\)\);/);
  // The cards read what the rows did not take (one place per open loop).
  expect(home).toMatch(/const cardFlocks = restFlocks\.filter\(\(f\) => !rowPlanIds\.has\(f\.id\)\);/);
  expect(home).toMatch(/const comingList = comingGroups\(cardFlocks, nestNow\);/);
  expect(home).toMatch(/const nestComing = comingList\.map\(/);
  expect(home).toMatch(/<NestComingUp groups=\{nestComing\} labelled=\{nestComingLabelled\} \/>/);
  // Nothing after the split sorts again: the hero, its night and the rest
  // all keep the one order liveFlocks was given.
  const afterSplit = home.slice(home.indexOf('const restFlocks'), home.indexOf('// The past flocks screen was declared here'));
  expect(afterSplit).not.toMatch(/\.sort\(/);
  expect(home).toMatch(/\{flocks\.length > 0 \? 'Nothing coming up' : 'No flocks yet'\}/);
  // The chip says the reader's state (lib/nestHero.js planChip): Time passed
  // first, then the reader's vote, Voted, Voting, How was it?, Locked in.
  expect(home).toMatch(/chip: planChip\(f, \{ needsVote: f\.status === 'voting' && !f\.timePassed && needsMyVote\(f\), voted: iHaveVoted\(f\) \}\),/);
  expect((home.match(/chip: planChip\(f, \{ needsVote: f\.status === 'voting' && !f\.timePassed && needsMyVote\(f\), voted: iHaveVoted\(f\) \}\),/g) || []).length).toBe(2);
  // The per-reader half is a named helper now, because the flock list read
  // answers it too: a tally that has not been read this session falls back to
  // the list's own iVoted rather than staying silent, which is what kept this
  // card from ever appearing on the screen it lives on. Both halves are still
  // pinned, which is what this line is for.
  expect(home).toMatch(/const needsMyVote = \(f\) => \(votesLoadedRef\.current\.has\(f\.id\)/);
  expect(home).toMatch(/const needsAction = liveFlocks\.filter\(f => f\.status === 'voting' && !f\.timePassed && needsMyVote\(f\)\);/);
});

test('a waiting invite is said on the badge and on the Nest, with when, where and who', () => {
  // The badge adds invites into one number, because the tab is one place to
  // go. The spoken label does not: it names them separately, so nobody is told
  // there is an unread message when what is waiting is an invitation.
  expect(app).toMatch(/const messagesTabInvites = pendingFlockInvites\.length;/);
  expect(app).toMatch(/const messagesTabUnread = messagesTabUnreadMessages \+ messagesTabInvites;/);
  expect(app).toMatch(/messagesTabInvites === 1 \? 'invite' : 'invites'/);
  expect(app).toMatch(/`Messages, \$\{messagesTabParts\.join\(' and '\)\}`/);
  // On the Nest an invite is a Needs you row that names who asked and the
  // plan, and opens Messages, where the invite cards are (lib/nestAsks.js).
  const asks = fs.readFileSync(path.join(__dirname, '..', 'lib', 'nestAsks.js'), 'utf8');
  expect(asks).toMatch(/invite: \(f\) => \(f\.host && f\.host !== 'Unknown' \? `\$\{firstName\(f\.host\)\} invited you to \$\{f\.name\}` : `You're invited to \$\{f\.name\}`\),/);
  expect(app).toMatch(/nestRows\(\{ asks: nestAskList, invites: pendingFlockInvites,/);
  expect(chatList).toMatch(/\{f\.time && f\.time !== 'TBD' \? f\.time : 'Time still open'\} · \{f\.venue && f\.venue !== 'TBD' \? f\.venue : 'Venue still open'\} · \{f\.memberCount \|\| 1\} going/);
  expect(app).toMatch(/time: data\.eventTime \? formatEventTime\(data\.eventTime\) : 'TBD',/);
  expect(app).toMatch(/status: invite\.status \|\| 'voting' \}\]\);/);
});

test('a friend count that was never read is not zero', () => {
  // The Nest no longer prints the number; You does, and a read still in
  // flight there is a dash, never a 0.
  expect(app).toMatch(/const \[friendCount, setFriendCount\] = useState\(null\);/);
  expect(profile).toMatch(/\{ l: 'Friends', v: friendCount \?\? '\\u2013' \}/);
});
