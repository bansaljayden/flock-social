// Messages and direct messages, traced 2026-09-04. Source contracts.
const fs = require('fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const app = read('App.js');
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
  // PRESENCE, and presence now includes the THUMBNAIL.
  expect(app).toMatch(/const serverHasImage = !!\(server\.image_url \|\| server\.thumb_url \|\| server\.thumb \|\| null\);/);
  expect(app).toMatch(/&& !!localImage === serverHasImage;/);
  expect(app).not.toMatch(/&& localImage === \(server\.image_url \|\| null\);/);
  // And both history call sites hand the thumb through.
  expect(app).toMatch(/thumb: row\.thumb \|\| row\.thumb_url \|\| null,/);
  expect(app).toMatch(/const landed = landedSends\(waiting, hist, /);
  expect(app).toMatch(/const landed = landedSends\(stored, msgs, onScreen\);/);
  // Presence still keeps a line of text from matching a photo.
  expect(app).toMatch(/if \(bubble\.image_url \|\| bubble\.image \|\| bubble\.message_type === 'image'\) \{\s*return bubble\.clientId != null && row\.clientId === bubble\.clientId;\s*\}/);
});

test('a photo arrives live as its thumbnail, and the sender keeps the photo it drew', () => {
  expect(handlers).toMatch(/function toLiveImageShape\(row\) \{\s*if \(row && row\.thumb_url\) row\.image_url = null;/);
  expect(handlers).toMatch(/const msg = toLiveImageShape\(result\.rows\[0\]\);/);
  expect(messages).toMatch(/const message = toLiveImageShape\(result\.rows\[0\]\);/);
  // The flock echo settles in place and never replaced the image.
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
