/**
 * The flock chat keeps a sentence somebody backed out of, so it is in the box on their
 * next visit to the same plan.
 */

const React = require('react');
const { render, screen, fireEvent, cleanup } = require('@testing-library/react');

// The chat screen's socket and push imports reach the network or the
// Capacitor bridge. api.js is the real one: its sign-out is under test.
jest.mock('../services/socket', () => ({
  leaveFlock: jest.fn(),
  getSocket: jest.fn(() => ({ connected: true })),
}));
jest.mock('../services/firebase', () => ({
  getNotificationStatus: jest.fn(() => 'granted'),
  requestNotificationPermission: jest.fn(),
}));

const ChatDetail = require('../screens/ChatDetail').default;
const { clearLocalSession } = require('../services/api');
const { clearFlockDrafts, readFlockDraft } = require('../lib/flockDrafts');
const { chatDefaults } = require('./helpers/screenProps.cjs');

const FLOCK = {
  id: 1,
  name: 'Saturday',
  creatorId: 9,
  status: 'planning',
  members: [],
  messages: [],
  memberCount: 2,
};

const ACCOUNT_A = { id: 9, name: 'Ada' };
const ACCOUNT_B = { id: 12, name: 'Ben' };
const SENTENCE = "honestly Ben is being annoying, let's not invite him";

/* The props chatComposerAndInviteSheet.test.js hands the screen, which that
   file proves complete against the screen's parameter list. */
function chatProps(over = {}) {
  return {
    ...chatDefaults(),
    authUser: ACCOUNT_A,
    billSplit: [],
    getSelectedFlock: () => FLOCK,
    ...over,
  };
}

const box = () => screen.getByLabelText('Message Saturday');

/** Open the plan as `account`, write the sentence, and back out. */
function writeAndLeave(account) {
  const p = chatProps({ authUser: account });
  render(React.createElement(ChatDetail, p));
  fireEvent.change(box(), { target: { value: SENTENCE } });
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  cleanup();
  return p;
}

/** Open the plan as `account` and report what the box holds. */
function openAs(account) {
  const p = chatProps({ authUser: account });
  render(React.createElement(ChatDetail, p));
  const value = box().value;
  const loadedIntoComposer = p.setChatInput.mock.calls.some(([v]) => v === SENTENCE);
  cleanup();
  return { value, loadedIntoComposer };
}

beforeEach(() => clearFlockDrafts());
afterAll(() => localStorage.clear());

describe('a flock draft belongs to the account that wrote it', () => {
  test('backing out keeps it for the same account, which is what the store is for', () => {
    writeAndLeave(ACCOUNT_A);
    const back = openAs(ACCOUNT_A);
    expect(back.value).toBe(SENTENCE);
    expect(back.loadedIntoComposer).toBe(true);
  });

  test('another account opening the same plan gets an empty box', () => {
    writeAndLeave(ACCOUNT_A);
    const other = openAs(ACCOUNT_B);
    expect(other.value).toBe('');
    // Nor is it loaded into App.js's shared composer, which is what Send reads.
    expect(other.loadedIntoComposer).toBe(false);
    // And the writer still has it.
    expect(openAs(ACCOUNT_A).value).toBe(SENTENCE);
  });

  test('a draft put back in the box sends, without a keystroke first', () => {
    writeAndLeave(ACCOUNT_A);
    const p = chatProps({ authUser: ACCOUNT_A });
    const { rerender } = render(React.createElement(ChatDetail, p));
    // App.js's setChatInput arms chatInputHasText for the restored sentence.
    expect(p.setChatInput).toHaveBeenCalledWith(SENTENCE);
    rerender(React.createElement(ChatDetail, { ...p, chatInputHasText: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(p.sendChatMessage).toHaveBeenCalledTimes(1);
    cleanup();
  });

  test('signing out takes it off the device', () => {
    writeAndLeave(ACCOUNT_A);
    expect(readFlockDraft(ACCOUNT_A.id, FLOCK.id)).toBe(SENTENCE);

    clearLocalSession();

    expect(readFlockDraft(ACCOUNT_A.id, FLOCK.id)).toBe('');
    const next = openAs(ACCOUNT_B);
    expect(next.value).toBe('');
    expect(next.loadedIntoComposer).toBe(false);
    // Signing back in as the writer does not bring it back either: sign-out
    // is the end of everything that session left on the phone.
    expect(openAs(ACCOUNT_A).value).toBe('');
  });
});
