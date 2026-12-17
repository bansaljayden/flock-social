// Messages and direct messages, traced 2026-09-04. Source contracts.
const fs = require('fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const app = read('App.js');
// The Messages tab moved to screens/ChatListScreen.js on 2026-09-13 and is a
// fetched chunk now. The DM row in that list, and the unread badge on it, went
// with it; the DM thread state and the missing-conversation panel did not.
const chatList = read('screens/ChatListScreen.js');
const modal = read('components/NewDmModal.js');
const messages = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'backend', 'routes', 'messages.js'), 'utf8');
const handlers = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'backend', 'sockets', 'handlers.js'), 'utf8');

test('a DM screen with no conversation is not a blank dead end', () => {
  expect(app).toMatch(/const MissingDmPanel = \(\) => \(/);
  // Called, not mounted: it is declared inside the app's render (2026-10-03).
  expect(app).toMatch(/if \(!selectedDm\) return MissingDmPanel\(\);/);
  expect(app).toMatch(/This conversation is not here/);
  expect(app).toMatch(/Back to Messages/);
});

test('a reconnect keeps the thread this session already read', () => {
  // The whole loader, not a fixed window: the merge sits behind the comment
  // on threads started here (dmNewThreadSurvivesRefresh.test.js runs it).
  const i = app.indexOf('const loadDmConversations = useCallback');
  const fn = app.slice(i, app.indexOf('}, []); // eslint-disable-line', i));
  expect(fn).toMatch(/setDirectMessages\(prev => withWaiting\(startedHere\(prev\)\.concat\(fresh\.map\(c => \{/);
  expect(fn).toMatch(/messages: old && old\.messages && old\.messages\.length \? old\.messages : \[\],/);
});

test('a photo the server re-encoded is one bubble, not two', () => {
  // PRESENCE, and presence now includes the THUMBNAIL. Migration 053 made the
  // history read blank image_url whenever a thumb exists, which is right for
  // the payload and reopened this exact bug on the history path: nearly every
  // photo stopped matching its own server row, so a send that timed out but
  // actually landed came back as a second bubble reading "Didn't send", the
  // failed copy was rewritten to localStorage on every open, and retry posted a
  // third. The live echo follows the same rule now (toLiveImageShape, below),
  // so the thumbnail is what tells it has a photo on every path.
  expect(app).toMatch(/const serverHasImage = !!\(server\.image_url \|\| server\.thumb_url \|\| server\.thumb \|\| null\);/);
  expect(app).toMatch(/&& !!localImage === serverHasImage;/);
  expect(app).not.toMatch(/&& localImage === \(server\.image_url \|\| null\);/);
  // And both history call sites hand the thumb through. They share ONE
  // comparison now (sendLandedAs, which also asks whose row it is and whether
  // it came after the send), so the thumb is handed through once and both
  // sites reach it through landedSends: mergeHistory, and the rewrite of the
  // reload store in loadFlockMessages.
  expect(app).toMatch(/thumb: row\.thumb \|\| row\.thumb_url \|\| null,/);
  expect(app).toMatch(/const landed = landedSends\(waiting, hist, /);
  expect(app).toMatch(/const landed = landedSends\(stored, msgs, onScreen\);/);
  // THE HISTORY PATH NO LONGER SETTLES A PHOTO AT ALL. Presence cannot tell
  // two captionless photos apart, and settling the wrong one took a photo
  // that never arrived off the screen and out of the reload store. A stored
  // row settles a photo's bubble only when it carries that send's client id,
  // which stored rows do not; the photo's own echo takes the bubble down,
  // including once its row is already on screen (chatEchoOrderAndRetraction
  // runs both). Presence still keeps a line of text from matching a photo.
  expect(app).toMatch(/if \(bubble\.image_url \|\| bubble\.image \|\| bubble\.message_type === 'image'\) \{\s*return bubble\.clientId != null && row\.clientId === bubble\.clientId;\s*\}/);
});

test('a photo arrives live as its thumbnail, and the sender keeps the photo it drew', () => {
  // The server nulls image_url on every live copy of a row that has a
  // thumbnail, the history read's rule, instead of shipping the full photo to
  // every socket (toLiveImageShape in backend/sockets/handlers.js; the four
  // send paths are pinned in chatTransportParity and chatRestLiveDelivery).
  expect(handlers).toMatch(/function toLiveImageShape\(row\) \{\s*if \(row && row\.thumb_url\) row\.image_url = null;/);
  expect(handlers).toMatch(/const msg = toLiveImageShape\(result\.rows\[0\]\);/);
  expect(messages).toMatch(/const message = toLiveImageShape\(result\.rows\[0\]\);/);
  // The DM echo swaps the server row in for the bubble, so without this the
  // sender's own photo would flick to the smaller copy and a tap would fetch a
  // photo the phone already holds. The flock echo settles in place and never
  // replaced the image.
  const i = app.indexOf('const unsub = onNewDm((msg) => {');
  const handler = app.slice(i, i + 12000);
  expect(handler).toMatch(/updated\[tempIdx\] = mapped\.image_url \|\| !updated\[tempIdx\]\.image_url\s*\? mapped\s*: \{ \.\.\.mapped, image_url: updated\[tempIdx\]\.image_url \};/);
  // A thumbnail alone still reads as a photo in the list preview.
  expect(app).toMatch(/if \(m\.message_type === 'image' \|\| m\.image_url \|\| m\.image \|\| m\.thumb_url \|\| m\.thumb \|\| m\.hadContent\) return 'Photo';/);
});

test('the typing indicator is reset when the open thread changes', () => {
  const i = app.indexOf('// DM typing indicators');
  const eff = app.slice(i, i + 900);
  // The name lives in dmTypingRef and is drawn from it; the reset clears
  // both halves at once on every thread change.
  expect(eff).toMatch(/setDmTyping\(false, ''\);/);
  expect(app).toMatch(/const dmIsTyping = dmTypingRef\.current\.on;\s*const dmTypingUser = dmTypingRef\.current\.name;/);
});

test('one venue is one row in every DM tally', () => {
  // One statement since 2026-11-17 (sockets/handlers.js DM_VOTE_TALLY_SQL),
  // sent by all three doors: GET and POST /api/dm/:userId/venue-votes, and
  // dm_vote_venue. So the rule is pinned once, on that statement, and each
  // door is pinned to send it rather than a tally of its own.
  expect((handlers.match(/GROUP BY venue_name ORDER BY vote_count DESC/g) || []).length).toBe(1);
  expect((handlers.match(/MIN\(venue_id\) FILTER \(WHERE venue_id IS NOT NULL\) AS venue_id/g) || []).length).toBe(1);
  expect(handlers).toMatch(/const DM_VOTE_TALLY_SQL = `[^`]*GROUP BY venue_name ORDER BY vote_count DESC`;/);
  expect(handlers).not.toMatch(/GROUP BY venue_name, venue_id/);
  expect(messages).not.toMatch(/GROUP BY venue_name/);
  expect(messages).not.toMatch(/FROM dm_venue_votes vv/);
  expect((messages.match(/await pool\.query\(DM_VOTE_TALLY_SQL, \[user1, user2\]\)/g) || []).length).toBe(2);
  expect((handlers.match(/await pool\.query\(DM_VOTE_TALLY_SQL, \[u1, u2\]\)/g) || []).length).toBe(1);
});

test('the person row shows something the server actually returns', () => {
  expect(modal).not.toMatch(/\{user\.email\}/);
  expect(modal).toMatch(/user\.shared_flocks > 0 \?/);
});

test('the DM unread badge is capped and announced', () => {
  expect(chatList).toMatch(/\{dm\.unread > 99 \? '99\+' : dm\.unread\}<span className="sr-only"> unread messages<\/span>/);
  // #B91C1C, the Messages tab badge's red: white on it is 6.47:1, where the
  // #EF4444 to #DC2626 gradient was 3.76:1 at 12px.
  expect(chatList).toMatch(/minWidth: '20px', height: '20px', padding: '0 6px', borderRadius: 'var\(--r-pill\)', backgroundColor: '#B91C1C'/);
});
