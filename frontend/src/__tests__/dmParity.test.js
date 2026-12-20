// The DM side of what the flock side already did. Source contracts.
const fs = require('fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('guarded DM emits answer whether they happened', () => {
  const s = read('services/socket.js');
  expect(s).toMatch(/export function dmReact\(dmId, emoji, receiverId\) \{\s*if \(!socket\?\.connected\) return false;/);
  expect(s).toMatch(/export function dmRemoveReact\(dmId, emoji, receiverId\) \{\s*if \(!socket\?\.connected\) return false;/);
  expect(s).toMatch(/export function dmPinVenue\(receiverId, venueData\) \{\s*if \(!socket\?\.connected\) return false;/);
});

test('a DM reaction goes over REST, which answers, and never vanishes on a dead or refusing socket', () => {
  /* This pinned "socket first, REST only when the emit could not happen". */
  const d = read('screens/DmDetail.js');
  expect(d).toMatch(/addDmReaction, removeDmReaction, userMessage \} from '\.\.\/services\/api'/);
  expect(d).toMatch(/\(mine \? removeDmReaction\(messageId, g\.emoji\) : addDmReaction\(messageId, g\.emoji\)\)/);
  // Both doors, the pill and the long-press menu, reach the one toggle.
  expect(d).toMatch(/const stableDmReactionTap = useStableFn\(\(emoji, m\) => toggleDmReaction\(emoji, m\)\);/);
  expect(d).toMatch(/const m = dmActionMessage; setShowDmReactionPicker\(null\); toggleDmReaction\(emoji, m\);/);
  // The socket emitters stay for any other caller, and this screen no longer
  // reaches for them.
  expect(d).not.toMatch(/\bdmReact\(/);
  expect(d).not.toMatch(/\bdmRemoveReact\(/);
});

test('a DM venue pin persists over REST AND puts the old pin back when it fails', () => {
  /* Counting the occurrences of a broken line twice does not make it correct. */
  const a = read('App.js');
  const sheet = read('components/overlays/VenueDetailSheet.js');
  const card = read('components/venue/ConsumerVenueCard.js');
  const callSites = a + sheet + card;

  // One helper, used by both call sites, rather than the expression twice.
  expect(a).toMatch(/const pinDmVenueNow = useCallback\(async \(userId, venue\) => \{/);
  expect((callSites.match(/pinDmVenueNow\(selectedDmId, v\);/g) || []).length).toBe(2);
  expect(callSites).not.toMatch(/if \(!dmPinVenue\(selectedDmId, v\)\) pinDmVenue/);
  // The sheet and the card reach the helper rather than keeping a copy of it.
  expect(sheet).not.toMatch(/const pinDmVenueNow\s*=/);
  expect(sheet).toMatch(/pinDmVenueNow,/);
  expect(card).not.toMatch(/const pinDmVenueNow\s*=/);
  expect(card).toMatch(/pinDmVenueNow,/);

  // Socket first, REST only when the emit could not happen.
  const body = a.slice(a.indexOf('const pinDmVenueNow'));
  const fn = body.slice(0, body.indexOf('const retryFailedMessage'));
  expect(fn).toMatch(/if \(dmPinVenue\(userId, venue\)\) return;/);
  expect(fn).toMatch(/await pinDmVenue\(userId, venue\);/);

  // And the rollback, which is the half the old assertion could not express.
  expect(fn).toMatch(/const previous = dmPinnedVenue;/);
  expect(fn).toMatch(/setDmPinnedVenue\(previous\);/);

  const api = read('services/api.js');
  expect(api).toMatch(/export async function pinDmVenue\(userId, v\) \{[\s\S]*?method: 'PUT'/);
});

test('a refused socket write is no longer thrown away', () => {
  const a = read('App.js');
  expect(a).not.toMatch(/if \(pendingEchoRef\.current\.size === 0 && dmEchoRef\.current\.size === 0\) return;/);
  // The DM "not connected" case still takes the standing-explanation path rather than a
  // toast, and still only when a DM send is in flight to attribute it to.
  expect(a).toMatch(/NOT_CONNECTED_HINT\.test\(message\) && data\.client_id/);
});

test('DM search says when nothing matches, and an empty query keeps scrollback', () => {
  const d = read('screens/DmDetail.js');
  expect(d).toMatch(/No messages match "\{dmChatSearch\}"/);
  expect(d).toMatch(/!\(showDmChatSearch && dmChatSearch\.trim\(\)\) && !dmAtTop\[selectedDmId\]/);
});

test('the person you are talking to is drawn in a colour, not the secondary grey', () => {
  /* Two things are pinned here, and the second is the one that bit me. */
  const d = read('screens/DmDetail.js');
  // Through a stable wrapper now, so the memoised row can reject a re-render;
  // the colour rule itself is unchanged and is asserted where it is written.
  expect(d).toMatch(/colourFor=\{stableDmColour\}/);
  expect(d).toMatch(/const stableDmColour = useStableFn\(\(run\) => \(run\.isMine \? DM_OWN_COLOUR : DM_FRIEND_COLOUR\)\)/);
  expect(d).toMatch(/const DM_OWN_COLOUR = /);
  expect(d).toMatch(/DM_FRIEND_COLOUR \} from '\.\.\/components\/chat'/);

  /* The palette is written down in code, and in the one place where it can be theme
     aware. */
  const css = read('components/chat/chat.css');
  const palette = read('components/chat/runColours.js');
  ['1', '2', '3', '4', '5', '6', 'friend'].forEach((slot) => {
    // Defined twice: once on :root and once under the dark theme.
    expect((css.match(new RegExp(`--chat-run-${slot}:`, 'g')) || []).length).toBe(2);
    // And reached only through the token, never as a literal in the module.
    expect(palette).toContain(`var(--chat-run-${slot})`);
  });
  // No hex survives in the CODE.
  const paletteCode = palette.replace(/^\s*(\/\*[\s\S]*?\*\/|\/\/.*|\*.*)$/gm, '');
  expect(paletteCode).not.toMatch(/#[0-9A-Fa-f]{6}/);

  /* Pinned at a multi-digit id on purpose. */
  const { runColourFor, RUN_COLOURS } = require('../components/chat/runColours');
  expect(runColourFor(7)).toBe(runColourFor('7'));
  expect(runColourFor(12)).toBe(RUN_COLOURS[(49 + 50) % 6]);
  expect(runColourFor(12)).not.toBe(runColourFor(7));
  // The day an id stops being a small integer, which the docblock promises.
  expect(RUN_COLOURS).toContain(runColourFor('u_9f3a'));
  expect(runColourFor(null)).toBeNull();
});
