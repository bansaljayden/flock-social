// A pin refuses one spelling of one edit.

const fs = require('fs');
const path = require('path');
const React = require('react');
const { act, render, screen, fireEvent, waitFor } = require('@testing-library/react');
// Not direct dependencies of frontend/.
const parser = require('@babel/parser');
const traverse = require('@babel/traverse').default;

// The screen imports these four modules at module scope. None of them is under
// test here and all four reach the network or the Capacitor bridge.
jest.mock('../services/api', () => ({
  __esModule: true,
  // The chat header's offline read (api.js isOffline). Online here.
  isOffline: jest.fn(() => false),
  BASE_URL: 'http://test.invalid',
  leaveFlock: jest.fn(),
  createBillSplit: jest.fn(),
  createFlockInviteLink: jest.fn(),
  getPaymentLinks: jest.fn(),
  ghostCommit: jest.fn(),
  lockBudget: jest.fn(),
  sendBudgetReminder: jest.fn(),
  settleShare: jest.fn(),
  submitBudget: jest.fn(),
}));
// getSocket is what the header's connection dot reads.
jest.mock('../services/socket', () => ({
  leaveFlock: jest.fn(),
  getSocket: jest.fn(() => ({ connected: true })),
}));
jest.mock('../services/firebase', () => ({
  getNotificationStatus: jest.fn(() => 'granted'),
  requestNotificationPermission: jest.fn(),
}));

const ChatDetail = require('../screens/ChatDetail').default;

const FLOCK = {
  id: 1,
  name: 'Friday',
  creatorId: 9,
  status: 'planning',
  members: [],
  messages: [],
  memberCount: 2,
};

/** A full props object for the screen. */
function chatProps(over = {}) {
  const fn = () => jest.fn();
  return {
    // App.js module scope, shared with other screens.
    ChatSkeleton: () => null,
    DM_PAGE_SIZE: 50,
    DialogBehavior: () => null,
    ListSkeleton: () => null,
    MOMENTUM_STAGES: [],
    SearchInputLocal: () => null,
    VenueCard: () => null,
    colorsLight: {},
    crowdColorFor: () => '#000000',
    messagePreview: () => '',
    momentumStageKey: () => 'planning',
    oldestServerId: () => null,
    onVenuePhotoError: fn(),
    paymentRoutes: () => [],
    resolveVenuePhoto: () => null,
    voteTotal: () => 0,
    // FlockAppInner state, setters and handlers.
    MissingFlockPanel: () => null,
    addReactionToMessage: fn(),
    allVenues: [],
    authUser: { id: 9, name: 'Jay' },
    billPaidBy: null,
    billSplit: [],
    billTip: '',
    billTotal: '',
    budgetAmount: '',
    budgetCustom: '',
    budgetFilteredVenues: [],
    budgetStatus: null,
    budgetSubmitting: false,
    chatEndRef: { current: null },
    chatGalleryInputRef: { current: null },
    chatInputHasText: false,
    chatNearBottomRef: { current: true },
    chatSearch: '',
    chatSearchRef: { current: null },
    // Migration 066 gave the flock composer a real reply. Both are held in
    // App.js so a takedown arriving over the socket can close the quote bar.
    flockReplyingTo: null,
    setFlockReplyingTo: () => {},
    // The numeric haversine, for the who-is-here card.
    distanceKm: () => 9999,
    // Pin and unpin (migration 068). No-ops here: these harnesses assert
    // what the screen draws, and the pin list they hand it is empty.
    pinMessage: () => {},
    unpinMessage: () => {},
    colors: {},
    confirmClick: fn(),
    cancelFlockPlan: fn(),
    copiedInviteUrl: '',
    crowdPredictions: {},
    dismissNotifAsk: fn(),
    flockAtTop: true,
    flockInviteAllFriends: [],
    flockInviteCandidates: [],
    flockInviteFriendsError: '',
    flockInviteFriendsLoading: false,
    flockInvitePulses: {},
    flockInviteRest: [],
    flockInviteOnPlan: [],
    flockInviteResults: [],
    flockInviteSearch: '',
    flockInviteSelected: [],
    flockInviteSending: false,
    flockMemberLocations: {},
    getCategoryColor: () => '#000000',
    getMaxPriceLevel: () => 2,
    getRelativeTime: () => 'now',
    getSelectedFlock: () => FLOCK,
    handleChatImageSelect: fn(),
    handleChatInputChange: fn(),
    handleFlockInviteSearch: fn(),
    handleSendFlockInvites: fn(),
    isDark: false,
    isLoading: false,
    isTyping: false,
    loadFlockInviteFriends: fn(),
    loadOlderFlockMessages: fn(),
    loadPopularVenues: fn(),
    locationBannerDismissed: true,
    messagesLoading: false,
    messagesError: '',
    moneyError: '',
    reloadMoneyState: jest.fn(),
    reloadFlockMessages: jest.fn(),
    // null is a plain share or none; an object here means the viewer said an
    // intent and the chat draws the mode chips.
    myTravel: null,
    notifAskDismissed: true,
    notifStatus: 'granted',
    olderLoading: false,
    openCameraViewfinder: fn(),
    openVenueDetail: fn(),
    loadFlockVotes: fn(),
    openBirdie: fn(),
    votesError: '',
    votesLoading: false,
    votesLoaded: true,
    pendingImage: null,
    popularVenues: [],
    // Null means "a real location produced this list", which is the state a chat harness
    // should be in; the fallback wording is exercised where the fallback itself is.
    venuesFromLabel: null,
    profilePic: null,
    renderFlockInviteRow: () => null,
    retryFailedMessage: fn(),
    discardFailedMessage: fn(),
    selectedFlockId: 1,
    sendChatMessage: fn(),
    setBillPaidBy: fn(),
    setBillSplit: fn(),
    setBillTip: fn(),
    setBillTotal: fn(),
    setBudgetAmount: fn(),
    setBudgetCustom: fn(),
    setBudgetStatus: fn(),
    setBudgetSubmitting: fn(),
    setChatInput: fn(),
    setChatSearch: fn(),
    setCopiedInviteUrl: fn(),
    setCurrentScreen: fn(),
    setCurrentTab: fn(),
    setFlockInviteSearch: fn(),
    setFlockInviteSelected: fn(),
    setFlocks: fn(),
    setIsLoading: fn(),
    setLocationBannerDismissed: fn(),
    setModerationTarget: fn(),
    setNotifStatus: fn(),
    setPaymentOptions: fn(),
    chatStillOn: () => true,
    setPendingImage: fn(),
    setPickingVenueForCreate: fn(),
    setPickingVenueForFlockId: fn(),
    setShowChatPool: fn(),
    setShowChatSearch: fn(),
    setShowCreateBill: fn(),
    setShowFlockInviteModal: fn(),
    setShowFlockMenu: fn(),
    setShowImagePreview: fn(),
    setShowLeaveConfirm: fn(),
    setShowPaymentPicker: fn(),
    setShowReactionPicker: fn(),
    setShowVenueShareModal: fn(),
    setShowVotePanel: fn(),
    setVenueDetailReturnTo: fn(),
    shareImageToChat: fn(),
    shareVenueToChat: fn(),
    sharingLocationForFlock: null,
    sharingLocationRef: { current: null },
    showChatPool: false,
    showChatSearch: false,
    showCreateBill: false,
    showFlockInviteModal: false,
    showFlockMenu: false,
    showImagePreview: false,
    showLeaveConfirm: false,
    showReactionPicker: null,
    tapSeq: 0,
    showToast: fn(),
    showVenueShareModal: false,
    showVotePanel: false,
    startSharingLocation: fn(),
    stopLocationSharing: fn(),
    styles: {},
    typingUser: '',
    updateFlockVenue: fn(),
    updateFlockVotes: fn(),
    // Changes the mode or seats on a running share; a fresh share arrives
    // through startSharingLocation with its intent.
    updateTravel: fn(),
    // "I'm still in" on the night-of strip.
    reconfirmFlock: fn(),
    userLocation: null,
    handleUnsendFlockMessage: fn(),
    eventCrowd: null,
    eventCrowdLabel: null,
    ...over,
  };
}

const SCREEN_SOURCE = fs.readFileSync(
  path.join(__dirname, '..', 'screens', 'ChatDetail.js'), 'utf8',
);
const APP_SOURCE = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8');

describe('the harness is handed the same screen App.js hands it', () => {
  test('every prop the screen destructures has a value here', () => {
    // The screen has no hooks and no defaults, so a missing prop is `undefined` and
    // `undefined` takes the falsy branch of every conditional in the file.
    const params = SCREEN_SOURCE
      .slice(
        SCREEN_SOURCE.indexOf('export default function ChatDetail({'),
        SCREEN_SOURCE.indexOf('\n}) {'),
      )
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => /^[A-Za-z_$][\w$]*,$/.test(l))
      .map((l) => l.slice(0, -1));

    // Vacuity: 146 names on 2026-08-26. A parse that finds a handful means the
    // slice above stopped matching, not that the screen got simpler.
    expect(params.length).toBeGreaterThan(100);

    const supplied = chatProps();
    const missing = params.filter((name) => !(name in supplied));
    expect(missing).toEqual([]);
  });
});

// The most-used control in the product.
describe('the send button', () => {
  /* A control that is not rendered cannot be clicked at all. */
  const noSendOffered = () => {
    expect(screen.queryByLabelText('Send message')).toBeNull();
    expect(screen.getByLabelText('More to send')).toBeTruthy();
  };

  test('an empty composer offers no send control at all', () => {
    const p = chatProps({ chatInputHasText: false });
    render(React.createElement(ChatDetail, p));

    noSendOffered();
    expect(p.sendChatMessage).not.toHaveBeenCalled();
  });

  test('a composer with text fires it exactly once', () => {
    // The other half, and the one that keeps a permanently disabled button from passing
    // the test above.
    const p = chatProps({ chatInputHasText: true });
    render(React.createElement(ChatDetail, p));

    fireEvent.change(screen.getByLabelText('Message Friday'), { target: { value: 'on my way' } });

    const send = screen.getByLabelText('Send message');
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    expect(p.sendChatMessage).toHaveBeenCalledTimes(1);
  });

  test('a boxful of spaces is not a message, and the button says so', () => {
    // The defect, proved from the screen by tools/e2e/chat.spec.js ("the Send button is
    // never offered for a message with nothing in it").
    const p = chatProps({ chatInputHasText: true });
    render(React.createElement(ChatDetail, p));

    fireEvent.change(screen.getByLabelText('Message Friday'), { target: { value: '     ' } });
    noSendOffered();
    expect(p.sendChatMessage).not.toHaveBeenCalled();

    // Tabs and newlines are whitespace too, and a paste is the way they arrive.
    fireEvent.change(screen.getByLabelText('Message Friday'), { target: { value: '\t\n  \t' } });
    noSendOffered();
  });

  test('it disarms again when the text is rubbed out down to spaces', () => {
    // The state has to track the box, not just its first keystroke.
    const p = chatProps({ chatInputHasText: true });
    render(React.createElement(ChatDetail, p));
    const input = screen.getByLabelText('Message Friday');

    fireEvent.change(input, { target: { value: 'see you there' } });
    expect(screen.getByLabelText('Send message')).toBeTruthy();
    fireEvent.change(input, { target: { value: ' ' } });
    noSendOffered();
  });

  test('a clear from App.js disarms it, whatever this screen last saw typed', () => {
    // The other half of the AND, and the only test that fails if the screen stops reading
    // chatInputHasText at all.
    const p = chatProps({ chatInputHasText: true });
    const { rerender } = render(React.createElement(ChatDetail, p));
    fireEvent.change(screen.getByLabelText('Message Friday'), { target: { value: 'sent already' } });
    expect(screen.getByLabelText('Send message')).toBeTruthy();

    rerender(React.createElement(ChatDetail, { ...p, chatInputHasText: false }));
    noSendOffered();
  });

  test('the Enter key agrees with the button about what is sendable', () => {
    // Enter is the send path on a laptop and the second one on a phone keyboard.
    const p = chatProps({ chatInputHasText: true });
    render(React.createElement(ChatDetail, p));
    const input = screen.getByLabelText('Message Friday');

    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(p.sendChatMessage).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: 'here now' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(p.sendChatMessage).toHaveBeenCalledTimes(1);
  });

  test('every keystroke still reaches App.js', () => {
    // The screen wraps handleChatInputChange to measure the trimmed length.
    const p = chatProps({ chatInputHasText: true });
    render(React.createElement(ChatDetail, p));

    fireEvent.change(screen.getByLabelText('Message Friday'), { target: { value: 'ty' } });
    expect(p.handleChatInputChange).toHaveBeenCalledTimes(1);
    expect(p.handleChatInputChange.mock.calls[0][0].target.value).toBe('ty');
  });
});

// The invite sheet, first half: what the screen renders.
describe('the invite sheet offers no send until somebody is picked', () => {
  const openSheet = (over) => chatProps({ showFlockInviteModal: true, ...over });

  test('nothing selected, no send button on screen', () => {
    render(React.createElement(ChatDetail, openSheet({ flockInviteSelected: [] })));
    expect(screen.queryByRole('button', { name: /^Invite \d+ Friend/ })).toBeNull();
  });

  test('one selected, the button appears and says how many', () => {
    const p = openSheet({ flockInviteSelected: [{ id: 3, name: 'Sam' }] });
    render(React.createElement(ChatDetail, p));

    const btn = screen.getByRole('button', { name: 'Invite 1 Friend' });
    fireEvent.click(btn);
    expect(p.handleSendFlockInvites).toHaveBeenCalledTimes(1);
  });

  test('the count on the button is the count that was picked, pluralised', () => {
    render(React.createElement(ChatDetail, openSheet({
      flockInviteSelected: [
        { id: 3, name: 'Sam Diaz' }, { id: 4, name: 'Ali Khan' }, { id: 5, name: 'Jo Reed' },
      ],
    })));
    expect(screen.getByRole('button', { name: 'Invite 3 Friends' })).toBeTruthy();
  });

  test('a send already in flight cannot be sent again', () => {
    const p = openSheet({
      flockInviteSelected: [{ id: 3, name: 'Sam' }],
      flockInviteSending: true,
    });
    render(React.createElement(ChatDetail, p));

    const btn = screen.getByRole('button', { name: 'Sending...' });
    expect(btn.disabled).toBe(true);
    fireEvent.click(btn);
    expect(p.handleSendFlockInvites).not.toHaveBeenCalled();
  });
});

// The Share a Venue sheet is never a blank dead end (ledger B3).
describe('the Share a venue sheet when nothing loaded', () => {
  const openShare = (over) => chatProps({ showVenueShareModal: true, ...over });

  test('an empty venue list says why, instead of a blank panel', () => {
    // With a location on record, an empty list really does mean venue search
    // is down, so that is the sentence.
    render(React.createElement(ChatDetail, openShare({ budgetFilteredVenues: [], userLocation: { latitude: 40, longitude: -75 } })));
    // The sentence a person can read and act on, not silence.
    expect(screen.getByText(/no venues to show here/i)).toBeTruthy();
    expect(screen.getByText(/unavailable/i)).toBeTruthy();
  });

  test('with no location, the panel names the real reason instead of blaming search', () => {
    render(React.createElement(ChatDetail, openShare({ budgetFilteredVenues: [] })));
    expect(screen.getByText(/doesn't have your location/i)).toBeTruthy();
    expect(screen.queryByText(/unavailable/i)).toBeNull();
  });

  test('with no location, Search for a place opens Discover to pick one for this plan', () => {
    const p = openShare({ budgetFilteredVenues: [] });
    render(React.createElement(ChatDetail, p));
    fireEvent.click(screen.getByRole('button', { name: 'Search for a place' }));
    expect(p.setShowVenueShareModal).toHaveBeenCalledWith(false);
    expect(p.setPickingVenueForCreate).toHaveBeenCalledWith(true);
    expect(p.setPickingVenueForFlockId).toHaveBeenCalledWith(1, { suggests: true });
    expect(p.setCurrentTab).toHaveBeenCalledWith('explore');
  });

  test('the empty state offers a way out beyond the corner close', () => {
    // venue.spec.js accepts the sheet only if it offers more than one control OR explains
    // itself.
    render(React.createElement(ChatDetail, openShare({ budgetFilteredVenues: [] })));
    const sheet = screen.getByText(/share a venue/i).closest('.modal-content');
    const buttons = sheet.querySelectorAll('button');
    // The corner X plus the empty-state Close: more than one control.
    expect(buttons.length).toBeGreaterThan(1);
  });

  test('a non-empty list renders the venues and drops the empty sentence', () => {
    // The counter-example: a permanently-shown empty state would pass the test
    // above and hide every real venue. This is what keeps the branch honest.
    render(React.createElement(ChatDetail, openShare({
      budgetFilteredVenues: [{ id: 1, name: 'The Basement', type: 'Bar' }],
    })));
    expect(screen.getByText('The Basement')).toBeTruthy();
    expect(screen.queryByText(/no venues to show here/i)).toBeNull();
  });
});

// The invite sheet, second half: what App.js does when the button is pressed.
const inviteHandlerBody = (() => {
  const OPEN = 'const handleSendFlockInvites = useCallback(async () => {';
  const CLOSE = '}, [flockInviteSelected, selectedFlockId, showToast, needsEmailVerification]);';
  const start = APP_SOURCE.indexOf(OPEN);
  if (start === -1) throw new Error('handleSendFlockInvites: opening line moved');
  const end = APP_SOURCE.indexOf(CLOSE, start);
  if (end === -1) throw new Error('handleSendFlockInvites: dependency array changed');
  return APP_SOURCE.slice(start + OPEN.length, end);
})();

function runInviteHandler(scope) {
  const names = [
    'flockInviteSelected', 'selectedFlockId', 'setFlockInviteSending',
    'inviteToFlock', 'showToast', 'setShowFlockInviteModal',
    // The confirm-your-email branch: answers false here, so
    // every existing expectation about the generic toast still holds.
    'needsEmailVerification',
    'setFlockInviteSelected', 'setFlockInviteSearch', 'openThreadRef', 'setFlocks',
    // api.js's userMessage: only an error it wrote for people
    // reaches the toast.
    'userMessage',
  ];
  const factory = new Function(...names, `return (async () => {${inviteHandlerBody}})();`);
  return factory(...names.map((n) => scope[n]));
}

const inviteScope = (over = {}) => ({
  flockInviteSelected: [{ id: 3 }, { id: 4 }],
  selectedFlockId: 1,
  setFlockInviteSending: jest.fn(),
  inviteToFlock: jest.fn().mockResolvedValue({ invited: [3, 4] }),
  showToast: jest.fn(),
  needsEmailVerification: jest.fn(() => false),
  setShowFlockInviteModal: jest.fn(),
  setFlockInviteSelected: jest.fn(),
  setFlockInviteSearch: jest.fn(),
  openThreadRef: { current: 'flock:1' },
  setFlocks: jest.fn(),
  userMessage: jest.requireActual('../services/api').userMessage,
  ...over,
});

describe('handleSendFlockInvites, lifted out of App.js and executed', () => {
  test('the lift found a real function body', () => {
    // Vacuity. An empty or near-empty slice runs clean and asserts nothing.
    expect(inviteHandlerBody).toContain('inviteToFlock(');
    expect(inviteHandlerBody.length).toBeGreaterThan(400);
  });

  test('a full success closes the sheet, clears the picks, and says the number', async () => {
    const s = inviteScope();
    await runInviteHandler(s);

    expect(s.inviteToFlock).toHaveBeenCalledWith(1, [3, 4]);
    expect(s.showToast).toHaveBeenCalledWith('Invited 2 friends.', 'success');
    expect(s.setShowFlockInviteModal).toHaveBeenCalledWith(false);
    expect(s.setFlockInviteSelected).toHaveBeenCalledWith([]);
    expect(s.setFlockInviteSending).toHaveBeenLastCalledWith(false);
  });

  test('an invitation that went out marks its plan, and only its plan', async () => {
    const s = inviteScope();
    await runInviteHandler(s);

    expect(s.setFlocks).toHaveBeenCalledTimes(1);
    const mark = s.setFlocks.mock.calls[0][0];
    expect(mark([{ id: 1, name: 'Friday' }, { id: 2, name: 'Sunday' }])).toEqual([
      { id: 1, name: 'Friday', invitesOut: true },
      { id: 2, name: 'Sunday' },
    ]);
  });

  test('an answer that invited nobody marks nothing', async () => {
    const s = inviteScope({ inviteToFlock: jest.fn().mockResolvedValue({ invited: [] }) });
    await runInviteHandler(s);
    expect(s.setFlocks).not.toHaveBeenCalled();
  });

  test("an answer that lands in another plan's chat leaves that plan's sheet and picks alone", async () => {
    const s = inviteScope({ openThreadRef: { current: 'flock:2' } });
    await runInviteHandler(s);

    expect(s.showToast).toHaveBeenCalledWith('Invited 2 friends.', 'success');
    expect(s.setShowFlockInviteModal).not.toHaveBeenCalled();
    expect(s.setFlockInviteSelected).not.toHaveBeenCalled();
    expect(s.setFlockInviteSending).toHaveBeenLastCalledWith(false);
  });

  test('nothing selected means nothing is sent', async () => {
    const s = inviteScope({ flockInviteSelected: [] });
    await runInviteHandler(s);

    expect(s.inviteToFlock).not.toHaveBeenCalled();
    // And it does not flip the sheet into a sending state it will never leave.
    expect(s.setFlockInviteSending).not.toHaveBeenCalled();
  });

  test('no flock id means nothing is sent either', async () => {
    const s = inviteScope({ selectedFlockId: null });
    await runInviteHandler(s);
    expect(s.inviteToFlock).not.toHaveBeenCalled();
  });

  test('a failure is shown, not swallowed, and the button comes back', async () => {
    // A swallowed rejection leaves the sheet open with the picks still highlighted and no
    // message: the user taps again, and again, and every tap is another POST.
    const s = inviteScope({
      inviteToFlock: jest.fn().mockRejectedValue(Object.assign(new Error("Couldn't reach Flock. Give it a second and try again."), { isNetworkError: true })),
    });
    await runInviteHandler(s);

    expect(s.showToast).toHaveBeenCalledWith("Couldn't reach Flock. Give it a second and try again.", 'error');
    // The sheet stays open on failure, so the picks are not lost.
    expect(s.setShowFlockInviteModal).not.toHaveBeenCalled();
    expect(s.setFlockInviteSelected).not.toHaveBeenCalled();
    // And the spinner is cleared, or the button is dead until a remount.
    expect(s.setFlockInviteSending).toHaveBeenLastCalledWith(false);
  });

  test('a failure with no message still says something', async () => {
    const s = inviteScope({ inviteToFlock: jest.fn().mockRejectedValue({}) });
    await runInviteHandler(s);
    expect(s.showToast).toHaveBeenCalledWith("Those invites didn't send. Try again.", 'error');
  });

  test("a failure whose text nobody wrote for people gets the handler's words, not that text", async () => {
    const s = inviteScope({ inviteToFlock: jest.fn().mockRejectedValue(new TypeError('flock.members is undefined')) });
    await runInviteHandler(s);
    expect(s.showToast).toHaveBeenCalledWith("Those invites didn't send. Try again.", 'error');
  });

  test('a partial success reports what actually went out, not what was picked', async () => {
    // The server answers 200 with a shorter `invited` list when the flock is full or the
    // inviter is throttled.
    const s = inviteScope({
      flockInviteSelected: [{ id: 3 }, { id: 4 }, { id: 5 }],
      inviteToFlock: jest.fn().mockResolvedValue({ invited: [3], full: true }),
    });
    await runInviteHandler(s);

    const [note, tone] = s.showToast.mock.calls[0];
    expect(note).toContain('Invited 1 of 3.');
    expect(tone).toBe('warning');
  });
});

// The worst thing tools/e2e/chat.spec.js found ("a half-written flock message cannot
// follow you into a private thread").
const FLOCK_WITH_VENUE = { ...FLOCK, venue: 'Kome', venueId: 'p1', venueAddress: '1 Main St' };

/* The real VenueCard is App.js's and arrives as a prop. All this test needs of
   it is the one control on it that leaves the screen. */
const VenueCardStub = ({ onViewDetails }) =>
  React.createElement('button', { onClick: onViewDetails }, 'View details');

describe('leaving the flock chat leaves the half-written message behind', () => {
  const clicked = (label, over) => {
    const p = chatProps(over);
    render(React.createElement(ChatDetail, p));
    fireEvent.click(screen.getByRole('button', { name: label }));
    return p;
  };

  test('a photo picked and then abandoned does not ride into the next flock', () => {
    const p = clicked('Back');
    expect(p.setPendingImage).toHaveBeenCalledWith(null);
    expect(p.setShowImagePreview).toHaveBeenCalledWith(false);
  });

  test('the back arrow, which is the one exit that always did', () => {
    const p = clicked('Back');
    expect(p.setChatInput).toHaveBeenCalledWith('');
    expect(p.setCurrentScreen).toHaveBeenCalledWith('main');
  });

  /* "Change" is behind the strip's options menu. */

  /* A place opens over the chat, so its X is the way back and the sentence stays in the box. */
  const stayed = (p) => {
    expect(p.setCurrentTab).not.toHaveBeenCalled();
    expect(p.setCurrentScreen).not.toHaveBeenCalled();
    expect(p.setVenueDetailReturnTo).not.toHaveBeenCalled();
    expect(p.setChatInput).not.toHaveBeenCalledWith('');
  };

  test('the pinned venue strip opens the place over the chat', () => {
    // Anchored at the start, because the strip's own options button is named
    // "Options for Kome" and a bare /Kome/ matches both of them.
    const p = clicked(/^Kome/, { getSelectedFlock: () => FLOCK_WITH_VENUE });
    expect(p.openVenueDetail).toHaveBeenCalledWith('p1', expect.objectContaining({ name: 'Kome', place_id: 'p1' }));
    stayed(p);
  });

  test('a pinned place Google has no page for is shown on the map, and the box is emptied on the way', () => {
    const p = clicked(/^Kome/, { getSelectedFlock: () => ({ ...FLOCK_WITH_VENUE, venueId: null, venueLat: 40.6, venueLng: -75.4 }) });
    expect(p.openVenueDetail).not.toHaveBeenCalled();
    expect(p.setChatInput).toHaveBeenCalledWith('');
    expect(p.setCurrentTab).toHaveBeenCalledWith('explore');
    expect(p.setVenueDetailReturnTo).toHaveBeenCalledWith({ tab: 'chat', screen: 'chatDetail', flockId: 1 });
  });

  test('a pinned place with neither goes nowhere', () => {
    const p = clicked(/^Kome/, { getSelectedFlock: () => ({ ...FLOCK_WITH_VENUE, venueId: null }) });
    expect(p.openVenueDetail).not.toHaveBeenCalled();
    stayed(p);
  });

  test('"Change place", the same picker, now behind the strip\'s own menu', () => {
    const { getSelectedFlock } = { getSelectedFlock: () => FLOCK_WITH_VENUE };
    const p = chatProps({ getSelectedFlock });
    render(React.createElement(ChatDetail, p));
    fireEvent.change(screen.getByLabelText('Message Friday'), { target: { value: 'half typed' } });
    // The menu has to be opened before the item exists to click.
    fireEvent.click(screen.getByRole('button', { name: /^Options for/ }));
    fireEvent.click(screen.getByText('Change place'));
    expect(p.setChatInput).toHaveBeenCalledWith('');
    expect(p.setPickingVenueForCreate).toHaveBeenCalledWith(true);
  });

  test('the header, which is the new way to the plan', () => {
    const p = clicked('Open the plan');
    expect(p.setChatInput).toHaveBeenCalledWith('');
    expect(p.setCurrentScreen).toHaveBeenCalledWith('detail');
  });

  test('a venue card somebody shared into the thread opens over it', () => {
    // The shared venue card draws one action (Vote), and the CARD ITSELF is what opens
    // the place, so the way in is the card's own accessible name.
    const p = clicked('Kome. Open the place.', {
      VenueCard: VenueCardStub,
      getSelectedFlock: () => ({
        ...FLOCK,
        messages: [{
          id: 'm1', sender: 'Bo', time: '9:04 PM',
          message_type: 'venue_card',
          venue_data: { place_id: 'p1', name: 'Kome' },
        }],
      }),
    });
    expect(p.openVenueDetail).toHaveBeenCalledWith('p1', expect.objectContaining({ name: 'Kome', place_id: 'p1' }));
    stayed(p);
  });

  test('"Leave", which drops the flock the draft was written for', async () => {
    const p = clicked('Leave', { showLeaveConfirm: true });
    await waitFor(() => expect(p.setChatInput).toHaveBeenCalledWith(''));
    expect(p.setCurrentTab).toHaveBeenCalledWith('home');
  });

  // The DM side's real reply keeps its own coverage.
});

// The other half: nothing navigates away without going through that one function.
const SCREEN_AST = parser.parse(SCREEN_SOURCE, {
  sourceType: 'module',
  plugins: ['jsx', 'classProperties', 'optionalChaining', 'nullishCoalescingOperator', 'objectRestSpread', 'dynamicImport'],
});

/* The two calls that take a person off this screen. Anything that changes the
   screen or the tab is an exit, whatever the control looks like. */
const NAVIGATION_CALLS = new Set(['setCurrentScreen', 'setCurrentTab']);
const CLEAR_CALL = 'leaveChatScreen';

const { navigatingFunctions, clearingFunctions } = (() => {
  const navigating = new Map(); // function node -> { line, calls: [] }
  const clearing = new Set();   // function nodes that call leaveChatScreen
  traverse(SCREEN_AST, {
    CallExpression(p) {
      const callee = p.node.callee;
      if (callee.type !== 'Identifier') return;
      const fn = p.getFunctionParent();
      if (!fn) return;
      if (NAVIGATION_CALLS.has(callee.name)) {
        const rec = navigating.get(fn.node) || { line: p.node.loc.start.line, calls: [] };
        rec.calls.push(callee.name);
        navigating.set(fn.node, rec);
      } else if (callee.name === CLEAR_CALL) {
        clearing.add(fn.node);
      }
    },
  });
  return { navigatingFunctions: navigating, clearingFunctions: clearing };
})();

/* The body of the one function every exit is required to call. */
const clearCallsMade = (() => {
  let found = null;
  traverse(SCREEN_AST, {
    VariableDeclarator(p) {
      if (p.node.id.type !== 'Identifier' || p.node.id.name !== CLEAR_CALL) return;
      const calls = [];
      p.traverse({
        CallExpression(c) {
          if (c.node.callee.type === 'Identifier') {
            calls.push({ name: c.node.callee.name, args: c.node.arguments });
          }
        },
      });
      found = calls;
    },
  });
  if (!found) throw new Error(CLEAR_CALL + ' is gone from ChatDetail.js, and it is what every exit calls');
  return found;
})();

describe('no exit from the flock chat can skip the clear', () => {
  test('the walk found the exits it is meant to be checking', () => {
    // Vacuity, and the reason this is an AST walk rather than a regex: a scan that
    // matches nothing passes every assertion under it in silence.
    expect(navigatingFunctions.size).toBeGreaterThanOrEqual(6);
    const totalCalls = [...navigatingFunctions.values()].reduce((n, r) => n + r.calls.length, 0);
    expect(totalCalls).toBeGreaterThanOrEqual(10);
    expect(clearingFunctions.size).toBeGreaterThanOrEqual(6);
  });

  test('every handler that navigates also clears', () => {
    const leaking = [...navigatingFunctions.entries()]
      .filter(([fnNode]) => !clearingFunctions.has(fnNode))
      .map(([, rec]) => 'ChatDetail.js:' + rec.line + ' calls ' + rec.calls.join(' and ') + ' without ' + CLEAR_CALL + '()');
    expect(leaking).toEqual([]);
  });

  test('and the thing they all call really does clear the shared state', () => {
    const setInput = clearCallsMade.find((c) => c.name === 'setChatInput');
    expect(setInput).toBeTruthy();
    expect(setInput.args).toHaveLength(1);
    expect(setInput.args[0].type).toBe('StringLiteral');
    // Anything but the empty string leaves chatInputHasText armed, which is
    // the half of the defect that reaches the DM composer.
    expect(setInput.args[0].value).toBe('');
    expect(clearCallsMade.map((c) => c.name)).toEqual(
      expect.arrayContaining(['setChatInput', 'setChatSearch']),
    );
  });
});

describe('the header says whether the connection is actually up', () => {
  const socketModule = require('../services/socket');
  const apiModule = require('../services/api');
  const setConnection = (connected) => socketModule.getSocket.mockImplementation(() => ({ connected }));

  beforeEach(() => setConnection(true));
  afterEach(() => {
    jest.useRealTimers();
    setConnection(true);
    apiModule.isOffline.mockImplementation(() => false);
  });

  test('a live socket reads online', () => {
    render(React.createElement(ChatDetail, chatProps()));
    expect(screen.getByText('online')).toBeTruthy();
    expect(screen.queryByText('reconnecting...')).toBeNull();
  });

  test('a dead socket with the network up reads reconnecting, because that is what socket.io is doing', () => {
    setConnection(false);
    render(React.createElement(ChatDetail, chatProps()));
    expect(screen.queryByText('online')).toBeNull();
    expect(screen.getByText('reconnecting...')).toBeTruthy();
    expect(screen.queryByText('offline')).toBeNull();
  });

  test('with the device itself offline the header says offline, not reconnecting', () => {
    // The rule: "reconnecting" only while something really is trying.
    setConnection(false);
    apiModule.isOffline.mockImplementation(() => true);
    render(React.createElement(ChatDetail, chatProps()));
    expect(screen.getByText('offline')).toBeTruthy();
    expect(screen.queryByText('reconnecting...')).toBeNull();
    expect(screen.queryByText('online')).toBeNull();
  });

  test('a navigator.onLine stuck at false that the offline gate has disproved does not read offline', () => {
    // A WebView can hold onLine at false on a network that works.
    setConnection(false);
    apiModule.isOffline.mockImplementation(() => false);
    const spy = jest.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      render(React.createElement(ChatDetail, chatProps()));
      expect(screen.getByText('reconnecting...')).toBeTruthy();
      expect(screen.queryByText('offline')).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  test('no socket at all is not online either', () => {
    // getSocket() answers null before the first connect and after a sign-out
    // teardown. Reading `.connected` off that must not throw the screen away.
    socketModule.getSocket.mockImplementation(() => null);
    render(React.createElement(ChatDetail, chatProps()));
    expect(screen.queryByText('online')).toBeNull();
  });

  test('it keeps reading, so a drop while the chat is open shows up', () => {
    // The mutation this kills is the one that leaves the read in place and takes the
    // sampling out.
    jest.useFakeTimers();
    render(React.createElement(ChatDetail, chatProps()));
    expect(screen.getByText('online')).toBeTruthy();

    setConnection(false);
    act(() => { jest.advanceTimersByTime(2100); });
    expect(screen.queryByText('online')).toBeNull();

    // And back again when it recovers, or the header is a one-way trapdoor.
    setConnection(true);
    act(() => { jest.advanceTimersByTime(2100); });
    expect(screen.getByText('online')).toBeTruthy();
  });

  test('somebody typing still wins the line', () => {
    // The typing indicator shares this slot. It was there before the dot was
    // wired and it has to stay in front of it.
    render(React.createElement(ChatDetail, chatProps({ isTyping: true, typingUser: 'Bo' })));
    expect(screen.getByText('Bo is typing...')).toBeTruthy();
    expect(screen.queryByText('online')).toBeNull();
  });
});
