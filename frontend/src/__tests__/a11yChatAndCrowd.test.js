/**
 * Every row carries a named button into the same menu now, the photo is named whether or
 * not it opens, and the reaction pills are labeled, pressed-state buttons.
 */

const fs = require('fs');
const path = require('path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = read('App.js');
/* The Discover map is components/map/MapLibreMapView.js since 2026-09-13. The
   reduced-motion camera guard below travelled with it. */
const MAP = read('components', 'map', 'MapLibreMapView.js');
const CHAT = read('screens', 'ChatDetail.js');
const DM = read('screens', 'DmDetail.js');
const ROW = read('components', 'chat', 'MessageRow.js');
const ATTENDANCE = read('components', 'overlays', 'AttendanceModal.js');
const CALENDAR = read('screens', 'CalendarScreen.js');
/* And the messages tab, on the same day, for screens/ChatListScreen.js. */
const CHAT_LIST = read('screens', 'ChatListScreen.js');
const LIST = read('components', 'chat', 'MessageList.js');
const SEARCH = read('components', 'SearchResultsOverlay.js');
// The card a map pin opens has its own file since 2026-09-13, so the map mini
// card label below reads the file that draws it.
const CARD = read('components', 'venue', 'ConsumerVenueCard.js');

describe('chat message actions are reachable without a pointer', () => {
  test('both screens still open the actions menu the row reports', () => {
    expect(CHAT).toMatch(/onLongPress=\{stableLongPress\}/);
    expect(CHAT).toMatch(/const stableLongPress = useStableFn\(\(m, detail\) => openMessageActions\(m, detail\)\)/);
    expect(DM).toMatch(/onLongPress=\{stableDmLongPress\}/);
    expect(DM).toMatch(/const stableDmLongPress = useStableFn\(\(m, detail\) => openDmActions\(m, detail\)\)/);
  });

  test('every row carries a real button for its actions, not a press on a div', () => {
    // The press itself is a pointer gesture and always will be.
    expect(ROW).toMatch(/<button\s*\n\s*type="button"\s*\n\s*className="chat-actions-key"/);
    expect(ROW).toMatch(/onClick=\{\(\) => fireLongPress\('keyboard'\)\}/);
    // Named per message, so twenty of them in a thread are not twenty
    // identical announcements.
    expect(ROW).toContain("{isMine ? 'Actions for your message' : `Actions for ${who}'s message`}");
  });

  test('the photo in a row is named whether or not it opens', () => {
    // With a viewer the button carries the name and the image stays silent; with no
    // viewer there is no button, so the alt text is all a screen reader has.
    expect(ROW).toContain("aria-label={isMine ? 'Open the photo you sent' : `Open the photo from ${who}`}");
    expect(ROW).toContain("alt={isMine ? 'Photo you sent' : `Photo from ${who}`}");
  });

  test('reaction pills are labeled buttons with pressed state, on both surfaces', () => {
    expect(ROW).toMatch(/aria-pressed=\{canTellMine \? mine : undefined\}/);
    expect(ROW).toMatch(/aria-label=\{`\$\{r\.emoji\} \$\{counted\}\$\{owned\}\$\{action\}`\}/);
    // Both screens still hand the row a tap handler, which is what earns the
    // pill the words "Tap to react" in the first place.
    expect(CHAT).toMatch(/onReactionTap=\{/);
    expect(DM).toMatch(/onReactionTap=\{stableDmReactionTap\}/);
    expect(DM).toMatch(/const stableDmReactionTap = useStableFn\(\(emoji, m\) => toggleDmReaction\(emoji, m\)\)/);
    // The old span pill is gone from both screens and did not come back.
    expect(CHAT).not.toMatch(/<span key=\{g\.emoji\} onClick/);
    expect(DM).not.toMatch(/<span key=\{g\.emoji\} onClick/);
  });

  test('scrolling the thread never drops focus at all', () => {
    // The one scroller both threads mount now blurs nothing, so there is no focus for a
    // scroll to take.
    for (const src of [CHAT, DM]) {
      expect(src).not.toMatch(/onScroll=/);
    }
    expect(LIST).toMatch(/const onScroll = \(e\) => \{/);
    expect(LIST).not.toMatch(/\.blur\(\)/);
    expect(LIST).not.toMatch(/document\.activeElement/);
  });
});

describe('keyboard focus is visible on fields in both themes', () => {
  test('the input focus rules use the focus-ring token and keep outlines alive', () => {
    const rules = APP.match(/input:focus[^{]*\{[^}]*\}/g) || [];
    expect(rules.length).toBeGreaterThanOrEqual(2);
    for (const rule of rules) {
      expect(rule).toContain('var(--focus-ring)');
      expect(rule).not.toContain('#1e293b');
      expect(rule).not.toContain('outline: none');
    }
  });
});

describe('the safety receive modal is a managed dialog', () => {
  test('DialogBehavior sits inside the safetyAlert overlay', () => {
    const at = APP.indexOf('{safetyAlert && (');
    expect(at).toBeGreaterThan(-1);
    const overlay = APP.slice(at, at + 1200);
    expect(overlay).toContain('<DialogBehavior onClose={() => setSafetyAlert(null)}');
  });
});

describe('crowd readings are readable text, not saturated swatch hues', () => {
  test('crowdInkFor exists beside crowdColorFor and maps to the text tokens', () => {
    expect(APP).toMatch(/const crowdInkFor = \(score, c\) => \{/);
    expect(APP).toContain("'var(--accent-green-text)'");
  });

  test('the text sites take the ink and keep the hue for the swatch', () => {
    // Search rows, the no-photo variant on the card background. Their own
    // file since 2026-09-13, so this reads the file that draws them.
    expect(SEARCH).toMatch(/color: crowdInk, backgroundColor: `\$\{crowdColor\}12`/);
    // The map mini card label.
    expect(CARD).toContain('color: crowdInkFor(score, colors) || crowdColor');
  });

  test('the Top Rated chip uses the amber token pair instead of white on translucent amber', () => {
    expect(APP).not.toContain("backgroundColor: 'rgba(245,158,11,0.9)'");
    expect(SEARCH).not.toContain("backgroundColor: 'rgba(245,158,11,0.9)'");
    const at = SEARCH.indexOf('Top rated');
    // Named, so a chip that moves again fails here instead of passing against
    // the slice a -1 index produces.
    expect(at).toBeGreaterThan(-1);
    const chip = SEARCH.slice(Math.max(0, at - 600), at + 100);
    expect(chip).toContain('var(--accent-amber-plate)');
    expect(chip).toContain('var(--accent-amber-text)');
  });

  test('the Top Rated plate is opaque in both themes, so the photo under it cannot show through', () => {
    // The chip sits on a venue photo. Dark --accent-amber-bg is a 15% wash, and
    // through it a white patch of photo left the amber text at 1.49:1.
    const css = read('index.css');
    const plates = [...css.matchAll(/--accent-amber-plate:\s*([^;]+);/g)].map((m) => m[1].trim());
    expect(plates).toHaveLength(2);
    for (const value of plates) expect(value).toMatch(/^#[0-9a-f]{6}$/i);
  });
});

describe('reduced motion reaches the map camera', () => {
  test('mapEase exists and every flyTo call site rides through it', () => {
    expect(MAP).toMatch(/const mapEase = \(map, opts\) => \{/);
    expect(MAP).toContain("window.matchMedia('(prefers-reduced-motion: reduce)')");
    // Every call SITE rides through mapEase, so the tween, the one animation the global
    // CSS reduced-motion collapse cannot reach, honors the setting.
    expect((MAP.match(/map\.flyTo\(/g) || []).length).toBe(1);
    expect((APP.match(/map\.flyTo\(/g) || []).length).toBe(0);
  });
});

describe('small state announcements', () => {
  test('attendance rows and calendar days carry pressed state', () => {
    expect(ATTENDANCE).toMatch(/aria-pressed=\{!!attendanceChecks\[m\.id\]\}/);
    expect(CALENDAR).toMatch(/aria-pressed=\{isSelected\}/);
  });

  test('the flock-row unread badge has words, and the bill paid check does too', () => {
    expect(CHAT_LIST).toContain('<span className="sr-only"> unread messages</span>');
    expect(CHAT).toContain('<span className="sr-only">Paid</span>');
  });

  test('budget, payer, and tip chips announce selection', () => {
    expect(CHAT).toMatch(/aria-pressed=\{budgetAmount === p\}/);
    expect(CHAT).toMatch(/aria-pressed=\{\(billPaidBy \|\| authUser\?\.id\) === m\.id\}/);
    expect(CHAT).toMatch(/aria-pressed=\{billTip === t\}/);
  });
});
