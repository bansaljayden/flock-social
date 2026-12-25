/**
 * Every row carries a named button into the same menu now, the photo is named whether or
 * not it opens, and the reaction pills are labeled, pressed-state buttons.
 */

const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, screen, fireEvent, act } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  __esModule: true,
  isOffline: () => false,
  addDmReaction: jest.fn(() => Promise.resolve()),
  removeDmReaction: jest.fn(() => Promise.resolve()),
}));
jest.mock('../services/socket', () => ({ __esModule: true, getSocket: () => ({ connected: true }) }));

const { dmDefaults } = require('./helpers/screenProps.cjs');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = read('App.js');
/* The Discover map is components/map/MapLibreMapView.js since 2026-09-13. The
   reduced-motion camera guard below travelled with it. */
const MAP = read('components', 'map', 'MapLibreMapView.js');
const CHAT = read('screens', 'ChatDetail.js');
const DM = read('screens', 'DmDetail.js');
const ATTENDANCE = read('components', 'overlays', 'AttendanceModal.js');
const CALENDAR = read('screens', 'CalendarScreen.js');
/* And the messages tab, on the same day, for screens/ChatListScreen.js. */
const CHAT_LIST = read('screens', 'ChatListScreen.js');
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

  test('reaction pills are labeled buttons with pressed state, on both surfaces', async () => {
    const api = require('../services/api');
    const DmDetail = require('../screens/DmDetail').default;
    const theirs = { id: 31, sender: 'Alex', senderId: 7, text: 'see you at 9', sentAt: '2026-09-05T20:00:00', message_type: 'text', reactions: [{ emoji: '🔥', user_id: 7 }] };
    render(<DmDetail {...dmDefaults()} colors={{}} selectedDm={{ id: 7, userId: 7, name: 'Alex', messages: [theirs] }} />);
    const pill = screen.getByRole('button', { name: '🔥 1 reaction. Tap to react' });
    expect(pill).toHaveAttribute('aria-pressed', 'false');
    // Both screens hand the row a tap handler, which is what earns the pill
    // the words "Tap to react" in the first place.
    await act(async () => { fireEvent.click(pill); });
    expect(api.addDmReaction).toHaveBeenCalledWith(31, '🔥');
    expect(CHAT).toMatch(/onReactionTap=\{/);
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

describe('crowd readings are readable text, not saturated swatch hues', () => {
  test('the text sites take the ink and keep the hue for the swatch', () => {
    // Search rows, the no-photo variant on the card background. Their own
    // file since 2026-09-13, so this reads the file that draws them.
    expect(SEARCH).toMatch(/color: crowdInk, backgroundColor: `\$\{crowdColor\}12`/);
    // The map mini card label.
    expect(CARD).toContain('color: crowdInkFor(score, colors) || crowdColor');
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

describe('the safety receive modal is a managed dialog', () => {
  test('DialogBehavior sits inside the safetyAlert overlay', () => {
    const at = APP.indexOf('{safetyAlert && (');
    expect(at).toBeGreaterThan(-1);
    expect(APP.slice(at, at + 1200)).toContain('<DialogBehavior onClose={() => setSafetyAlert(null)}');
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
