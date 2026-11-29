/**
 * BIRDIE SAYS WHAT IT IS, LEGIBLY, WHEREVER IT OPENS (2026-11-06).
 *
 * Three things on Birdie's sheet told a person more than was so, or told the
 * one true thing too faintly to read:
 *
 *   1. The line under every turn, "Birdie AI · answers are generated and can
 *      be wrong", was drawn at 0.6 opacity in tertiary ink: 2.48:1 on white,
 *      2.64:1 in dark. The one sentence about trusting the answers was the
 *      faintest text on the sheet. It is now "Answers are generated and can
 *      be wrong." in secondary ink at 13px, 6.2:1 and 8.3:1.
 *   2. A green "online" dot sat on Birdie's avatar, and three bouncing dots
 *      showed while it worked. Both are a person's cues. Birdie is software.
 *   3. The subtitle said Birdie "knows what's good tonight", over answers
 *      about other days.
 *
 * The Gemini sentence on the empty state is NOT reworded: its comment says it
 * matches the Terms word for word and closed an App Review gap.
 *
 * HOW TO RUN
 *   cd frontend && CI=true npx react-scripts test birdieDisclosurePinned --watchAll=false
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import BirdiePanel from '../components/birdie/BirdiePanel';

jest.mock('../components/ui/BirdieBird', () => {
  const Stub = () => null;
  return { __esModule: true, default: Stub, BirdieStill: Stub, WARM_BIRD: {} };
});

// Every prop BirdiePanel takes, past the consent question, as FlockAppInner
// builds them (the same list birdieConsent.test.js keeps).
function birdiePanelProps(overrides = {}) {
  return {
    AI_CHAT_MAX_MESSAGES: 24,
    AI_CHAT_MAX_MESSAGE_CHARS: 4000,
    DialogBehavior: () => null,
    aiChatEndRef: React.createRef(),
    aiInputHasText: false,
    aiInputHasTextRef: { current: false },
    aiInputRef: React.createRef(),
    aiInputValueRef: { current: '' },
    aiMemoryCut: 0,
    aiMessages: [],
    aiMsgCountRef: { current: 0 },
    aiRemaining: null,
    aiResetsAt: null,
    aiShareVenue: null,
    aiSuggestedQuestions: [{ text: 'Pick a spot for tonight', icon: () => null }],
    aiTyping: false,
    answerBirdieConsent: jest.fn(),
    birdieActionBusy: false,
    birdieConsentBusy: false,
    birdieConsentError: '',
    birdieConsented: true,
    birdieCorner: 'bottom-right',
    canSendAi: false,
    closeAiChat: jest.fn(),
    colors: { navy: '#0d2847', navyBg: '#0d2847', navyMidBg: '#1e3a5c', steel: '#2d5a87' },
    confirmBirdieDraft: jest.fn(),
    confirmBirdieVoteStage: jest.fn(),
    entitlements: {},
    fabDockBottom: '90px',
    fillAiInput: jest.fn(),
    flocks: [],
    formatEventTime: (t) => String(t),
    isAiFullscreen: false,
    isAiPanel: true,
    isDark: false,
    isPro: false,
    loadTrustedContacts: jest.fn(),
    memberCountLabel: () => '',
    openExternal: jest.fn(),
    openVenueDetail: jest.fn(),
    outOfChirps: false,
    sendAiMessage: jest.fn(),
    setAiInputHasText: jest.fn(),
    setAiShareVenue: jest.fn(),
    setCurrentScreen: jest.fn(),
    setCurrentTab: jest.fn(),
    setPaywallTrigger: jest.fn(),
    setProfileScreen: jest.fn(),
    setSelectedFlockId: jest.fn(),
    setSelectedVenueForCreate: jest.fn(),
    startNewAiChat: jest.fn(),
    toggleAiFullscreen: jest.fn(),
    transmitFlockMessage: jest.fn(),
    ...overrides,
  };
}

const fs = require('fs');
const path = require('path');
const PANEL = fs.readFileSync(path.join(__dirname, '..', 'components', 'birdie', 'BirdiePanel.js'), 'utf8').replace(/\r\n/g, '\n');

const GEMINI = "Birdie is an assistant built on Google's Gemini. Its answers are generated and can be wrong.";
const UNDER = 'Answers are generated and can be wrong.';
// The empty state's one line under the greeting. The Gemini sentence was a
// tertiary micro line of its own under it until the fine-print pass
// (2026-11-28); it is in this line now, word for word, in secondary ink.
const ASK = 'Ask where to go and how busy it gets.';
const EMPTY_LINE = `${ASK} ${GEMINI}`;

// Every ancestor's inline opacity, multiplied: what the reader actually sees.
const seenOpacity = (el) => {
  let o = 1;
  for (let n = el; n && n.style; n = n.parentElement) {
    if (n.style.opacity !== '') o *= Number(n.style.opacity);
  }
  return o;
};

describe.each([
  ['the docked panel', { isAiPanel: true, isAiFullscreen: false }],
  ['full screen', { isAiPanel: false, isAiFullscreen: true }],
])('%s', (_, mode) => {
  test('the empty state names Gemini in the Terms\' own words, at full strength', () => {
    render(<BirdiePanel {...birdiePanelProps({ ...mode })} />);
    const line = screen.getByText(EMPTY_LINE);
    expect(line.textContent).toContain(GEMINI);
    expect(seenOpacity(line)).toBe(1);
    // In the greeting line's secondary ink, never the faint tertiary.
    const p = PANEL.match(/<p style=\{\{([^}]*)\}\}>Ask where to go and how busy it gets\. Birdie is an assistant/);
    expect(p).not.toBeNull();
    expect(p[1]).toContain("color: 'var(--text-secondary)'");
    expect(p[1]).not.toMatch(/opacity|text-tertiary/);
  });

  test('the line under the box says answers can be wrong, at full strength in secondary ink', () => {
    render(<BirdiePanel {...birdiePanelProps({ ...mode, aiMessages: [{ role: 'user', text: 'where to' }, { role: 'assistant', text: 'Larkspur Tap.' }] })} />);
    const line = screen.getByText(UNDER);
    expect(seenOpacity(line)).toBe(1);
    // jsdom keeps no var() colour, so the ink and size are read off the source.
    const span = PANEL.match(/<span data-birdie-disclosure="" style=\{\{([^}]*)\}\}>Answers are generated and can be wrong\.<\/span>/);
    expect(span).not.toBeNull();
    expect(span[1]).toContain("color: 'var(--text-secondary)'");
    expect(span[1]).toContain("fontSize: 'var(--t-label)'");
    expect(span[1]).not.toMatch(/opacity/);
  });

  test('the subtitle says what Birdie is for, not what it knows', () => {
    render(<BirdiePanel {...birdiePanelProps({ ...mode })} />);
    expect(screen.getByText('AI help with places and plans')).toBeInTheDocument();
    expect(screen.queryByText(/knows what's good tonight/)).toBeNull();
  });
});

test('no presence cues: no green online dot, no typing dots', () => {
  // The header, from its comment to the consent block under it. (The venue
  // cards' crowd bar further down is green for a quiet room, a different job.)
  const header = PANEL.slice(PANEL.indexOf('{/* Header.'), PANEL.indexOf('ASKED ONCE, BEFORE THE FIRST MESSAGE'));
  expect(header.length).toBeGreaterThan(500);
  expect(header).not.toMatch(/#22C55E/i);
  expect(PANEL).not.toMatch(/<animate /);
  expect(PANEL).toContain('Working on your answer');
});

test('the box says what to ask about, and the keyboard offers Send', () => {
  render(<BirdiePanel {...birdiePanelProps()} />);
  const box = screen.getByLabelText('Ask Birdie');
  expect(box).toHaveAttribute('placeholder', 'Ask about a place or a night out');
  expect(box).toHaveAttribute('enterkeyhint', 'send');
});

test('the empty state line is two things, not a list of three, in the app\'s sentence case', () => {
  // It was "hey, it's Birdie." over "where's good tonight and how packed it
  // gets. ask away.": lower case on a page that is not, ending on a chatbot's
  // sign-off.
  expect(PANEL).toContain(">Hi, I'm Birdie.</p>");
  expect(PANEL).toContain(`>${EMPTY_LINE}</p>`);
  expect(PANEL).not.toContain('what your flock is up to');
  // The words on the screen, not the comment that remembers the old ones.
  const code = PANEL.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  expect(code).not.toMatch(/ask away|hey, it's Birdie/);
});

test('one statement per view: before an answer the empty state says it, and the line under the box waits for one', () => {
  // Both said "can be wrong" on the full chat's empty screen.
  for (const mode of [{ isAiPanel: true, isAiFullscreen: false }, { isAiPanel: false, isAiFullscreen: true }]) {
    const { container, unmount } = render(<BirdiePanel {...birdiePanelProps({ ...mode })} />);
    expect(screen.getAllByText(/can be wrong/)).toHaveLength(1);
    expect(container.querySelector('[data-birdie-disclosure]')).toBeNull();
    unmount();
  }
});

describe('on the Nest\'s page (inline, 2026-11-06)', () => {
  test('the section says the Terms\' Gemini sentence before anyone types, the same words as the panel', () => {
    const { BIRDIE_STANDFIRST } = require('../components/nest/NestBirdieSection');
    expect(BIRDIE_STANDFIRST).toBe(GEMINI);
    // The panel's empty state ends on the same sentence, word for word.
    expect(PANEL).toContain(` ${GEMINI}</p>`);
  });

  test('once the consent question or a thread shows, the section keeps the Gemini sentence and leaves "can be wrong" to them', () => {
    // The consent card ends on "Answers are generated and can be wrong." and
    // the line under every answer says it too: with the full standfirst over
    // them the page said it two and three times in one view.
    const { BIRDIE_STANDFIRST: FULL, BIRDIE_GEMINI_LINE } = require('../components/nest/NestBirdieSection');
    expect(BIRDIE_GEMINI_LINE).toBe("Birdie is an assistant built on Google's Gemini.");
    expect(FULL.startsWith(BIRDIE_GEMINI_LINE)).toBe(true);
    const SECTION = fs.readFileSync(path.join(__dirname, '..', 'components', 'nest', 'NestBirdieSection.js'), 'utf8');
    expect(SECTION).toContain('{inline ? BIRDIE_GEMINI_LINE : BIRDIE_STANDFIRST}');
  });

  test('under the answer, the same line at full strength', () => {
    const { container } = render(<BirdiePanel {...birdiePanelProps({ presentation: 'inline', isAiPanel: false, getPageScroller: () => null, aiMessages: [{ role: 'user', text: 'where to' }, { role: 'assistant', text: 'Larkspur Tap.' }] })} />);
    const line = container.querySelector('[data-birdie-disclosure-inline]');
    expect(line.textContent).toBe(UNDER);
    expect(seenOpacity(line)).toBe(1);
    expect(PANEL).toMatch(/<p data-birdie-disclosure-inline="" style=\{\{ margin: '6px 0 0', fontSize: 'var\(--t-label\)', fontWeight: '500', color: 'var\(--text-secondary\)' \}\}>Answers are generated and can be wrong\.<\/p>/);
  });

  // The question lands at the top of the page's scroll, so the Gemini line
  // above it is scrolled away while the answer is read, and the answer is set
  // in the page's own body text. The caveat sat after every venue card, about
  // 700px under the answer at 390 with two cards. It sits under the answer's
  // words now, above the cards: next to the claim it qualifies.
  const venues = [
    { place_id: 'p1', name: 'Larkspur Tap', address: '1 Main St, Town' },
    { place_id: 'p2', name: 'Juniper Bowl', address: '2 Main St, Town' },
  ];
  const inlineAnswer = () => render(<BirdiePanel {...birdiePanelProps({ presentation: 'inline', isAiPanel: false, getPageScroller: () => null, aiMessages: [{ role: 'user', text: 'where to' }, { role: 'assistant', text: 'Larkspur Tap, then Juniper Bowl.', venues }] })} />);

  test('the line comes right after the answer\'s words and before the first venue card', () => {
    const { container } = inlineAnswer();
    const lines = container.querySelectorAll('[data-birdie-disclosure-inline]');
    expect(lines).toHaveLength(1);
    const line = lines[0];
    const words = screen.getByText('Larkspur Tap, then Juniper Bowl.');
    const firstCard = screen.getByRole('heading', { name: 'Larkspur Tap' });
    expect(words.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(line.compareDocumentPosition(firstCard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(words.nextElementSibling).toBe(line);
  });

  test('in the page the venue cards take the column\'s width; in the panel they keep 280px', () => {
    // 278px in a 350px column, left-aligned with a ragged right edge, read
    // as unfinished once the answer was part of the page.
    const { container, unmount } = inlineAnswer();
    const card = screen.getByRole('heading', { name: 'Larkspur Tap' }).closest('div[style*="max-width"]');
    expect(card.style.maxWidth).toBe('none');
    // And flat there, the Nest's own card: no border, no shadow, radius 12.
    // The sheets keep their raised card.
    expect(card.style.borderRadius).toBe('var(--r-md)');
    expect(card.style.boxShadow).toBe('none');
    expect(card.style.border === 'none' || card.style.borderStyle === 'none' || card.style.borderWidth === '').toBe(true);
    unmount();
    render(<BirdiePanel {...birdiePanelProps({ isAiPanel: true, isAiFullscreen: false, aiMessages: [{ role: 'user', text: 'where to' }, { role: 'assistant', text: 'Larkspur Tap, then Juniper Bowl.', venues }] })} />);
    const docked = screen.getByRole('heading', { name: 'Larkspur Tap' }).closest('div[style*="border-radius: var(--r-md)"]');
    expect(docked.style.maxWidth).toBe('280px');
    expect(container).toBeTruthy();
  });
});
