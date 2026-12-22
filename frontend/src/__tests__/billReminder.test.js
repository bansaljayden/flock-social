// "Remind the N who haven't paid", for the payer alone, while somebody still owes, on a
// posted bill that is not quarantined.

const React = require('react');
const { render, screen, fireEvent, waitFor, act, cleanup } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  __esModule: true,
  // The real one: it decides which error text a person sees.
  userMessage: (...args) => jest.requireActual('../services/api').userMessage(...args),
  // The chat header's offline read (api.js isOffline). Online here.
  isOffline: () => false,
  BASE_URL: 'http://test.invalid',
  leaveFlock: jest.fn(),
  createBillSplit: jest.fn(),
  createFlockInviteLink: jest.fn(),
  getBillSplit: jest.fn(),
  getFlockMessageImage: jest.fn(),
  getPaymentLinks: jest.fn(),
  ghostCommit: jest.fn(),
  lockBudget: jest.fn(),
  sendBillReminder: jest.fn(),
  sendBudgetReminder: jest.fn(),
  settleShare: jest.fn(),
  submitBudget: jest.fn(),
  trackNotificationPermission: jest.fn(),
  unsettleShare: jest.fn(),
}));
jest.mock('../services/socket', () => ({
  leaveFlock: jest.fn(),
  getSocket: jest.fn(() => ({ connected: true })),
}));
jest.mock('../services/firebase', () => ({
  getNotificationStatus: jest.fn(() => 'granted'),
  requestNotificationPermission: jest.fn(),
}));

const api = require('../services/api');
const ChatDetail = require('../screens/ChatDetail').default;
const BillCard = require('../components/chat/cards/BillCard').default;

// Ava (1) paid. Jay (9) and Cy (3) have not paid her back; Ben (2) has.
const AVA = { id: 1, name: 'Ava' };
const JAY = { id: 9, name: 'Jay' };
const FLOCK = {
  id: 1,
  name: 'Friday',
  creatorId: 1,
  status: 'confirmed',
  members: [],
  messages: [],
  memberCount: 4,
};

function chatProps(over = {}) {
  const fn = () => jest.fn();
  return {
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
    MissingFlockPanel: () => null,
    addReactionToMessage: fn(),
    allVenues: [],
    authUser: AVA,
    billPaidBy: null,
    billSplit: null,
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
    notifAskDismissed: true,
    notifStatus: 'granted',
    olderLoading: false,
    openCameraViewfinder: fn(),
    openVenueDetail: fn(),
    loadFlockVotes: fn(),
    openBirdie: fn(),
    votesError: '',
    pendingImage: null,
    popularVenues: [],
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
    showChatPool: true,
    showChatSearch: false,
    showCreateBill: false,
    showFlockInviteModal: false,
    showFlockMenu: false,
    showImagePreview: false,
    showLeaveConfirm: false,
    showReactionPicker: null,
    showToast: fn(),
    showVenueShareModal: false,
    showVotePanel: false,
    startSharingLocation: fn(),
    stopLocationSharing: fn(),
    styles: {},
    typingUser: '',
    updateFlockVenue: fn(),
    updateFlockVotes: fn(),
    userLocation: null,
    handleUnsendFlockMessage: fn(),
    eventCrowd: null,
    eventCrowdLabel: null,
    ...over,
  };
}

const share = (userId, name, settled) => ({
  userId, name, amount: 30, paidAmount: 0, outstanding: settled ? 0 : 30, committed: false, settled, settledAt: null,
});

// Ava's own row is settled, as POST /create writes the payer's.
const bill = (over = {}) => {
  const shares = over.shares || [share(1, 'Ava', true), share(2, 'Ben', true), share(9, 'Jay', false), share(3, 'Cy', false)];
  return {
    id: 7,
    flockId: 1,
    totalAmount: 120,
    tipPercent: 0,
    totalWithTip: 120,
    splitType: 'equal',
    hasPayer: true,
    paidBy: { id: 1, name: 'Ava' },
    fullySettled: shares.every((s) => s.settled),
    settledCount: shares.filter((s) => s.settled).length,
    shareCount: shares.length,
    shares,
    createdAt: 'now',
    ...over,
  };
};

const REMIND = /^Remind the (one|\d+) who/;
const mount = (billSplit, over = {}) => render(React.createElement(ChatDetail, chatProps({ billSplit, ...over })));

beforeEach(() => { api.sendBillReminder.mockReset(); });
afterEach(cleanup);

describe('the bill sheet', () => {
  test('offers the payer a reminder for the people who still owe, counted off the tally', async () => {
    api.sendBillReminder.mockResolvedValue({ reminded: 2 });
    const p = chatProps({ billSplit: bill() });
    render(React.createElement(ChatDetail, p));
    const btn = screen.getByRole('button', { name: "Remind the 2 who haven't paid" });
    fireEvent.click(btn);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Reminder sent. You can send one an hour.'));
    expect(api.sendBillReminder).toHaveBeenCalledTimes(1);
    expect(api.sendBillReminder).toHaveBeenCalledWith(1);
    expect(p.showToast).toHaveBeenCalledWith('Reminded the 2 people who have not paid');
    // Sent, so not offered again: the server would answer 429 for an hour.
    expect(screen.queryByRole('button', { name: REMIND })).toBeNull();
  });

  test('one owing is named, and a tap while it sends is not a second request', async () => {
    let answer;
    api.sendBillReminder.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    const p = chatProps({ billSplit: bill({ shares: [share(1, 'Ava', true), share(9, 'Jay Patel', false)] }) });
    render(React.createElement(ChatDetail, p));
    const btn = screen.getByRole('button', { name: 'Remind Jay' });
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(await screen.findByRole('button', { name: 'Sending the reminder…' })).toBeDisabled();
    await act(async () => { answer({ reminded: 1, remindedId: 9 }); });
    expect(api.sendBillReminder).toHaveBeenCalledTimes(1);
    expect(p.showToast).toHaveBeenCalledWith('Reminded Jay');
  });

  test('the confirmation names the person the server reminded, when that is not who the sheet showed', async () => {
    // Jay was the one owing when the sheet was drawn; by the time the reminder landed he had paid and Cy had not.
    api.sendBillReminder.mockResolvedValue({ reminded: 1, remindedId: 3 });
    const p = chatProps({ billSplit: bill({ shares: [share(1, 'Ava', true), share(9, 'Jay Patel', false), share(3, 'Cy Reed', true)] }) });
    render(React.createElement(ChatDetail, p));
    fireEvent.click(screen.getByRole('button', { name: 'Remind Jay' }));
    await waitFor(() => expect(p.showToast).toHaveBeenCalledWith('Reminded Cy'));
    expect(p.showToast).not.toHaveBeenCalledWith('Reminded Jay');
  });

  test('with nobody named in the answer, or somebody not on the sheet, it says one person and no name', async () => {
    for (const body of [{ reminded: 1 }, { reminded: 1, remindedId: 77 }]) {
      api.sendBillReminder.mockResolvedValue(body);
      const p = chatProps({ billSplit: bill({ shares: [share(1, 'Ava', true), share(9, 'Jay Patel', false)] }) });
      render(React.createElement(ChatDetail, p));
      fireEvent.click(screen.getByRole('button', { name: 'Remind Jay' }));
      await waitFor(() => expect(p.showToast).toHaveBeenCalledWith('Reminded the one person who has not paid'));
      cleanup();
    }
  });

  test('the total shows the bill before the tip, and only the percent when the total is withheld', () => {
    mount(bill({ totalAmount: 84.5, tipPercent: 18, totalWithTip: 99.71 }));
    expect(screen.getByText('Total: $99.71')).toBeTruthy();
    expect(screen.getByText('$84.50 + 18% tip')).toBeTruthy();
    cleanup();
    mount(bill({ totalAmount: null, tipPercent: 18, totalWithTip: null }));
    expect(screen.getByText('includes 18% tip')).toBeTruthy();
  });

  test('a reminder that already went out this hour reads as sent, with what the server said', async () => {
    api.sendBillReminder.mockRejectedValue(Object.assign(new Error('You already sent a reminder in the last hour. Try again later.'), { status: 429, userFacing: true }));
    const p = chatProps({ billSplit: bill() });
    render(React.createElement(ChatDetail, p));
    fireEvent.click(screen.getByRole('button', { name: REMIND }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Reminder sent.'));
    expect(p.showToast).toHaveBeenCalledWith('You already sent a reminder in the last hour. Try again later.');
  });

  test('a reminder that failed says so and can be tried again', async () => {
    api.sendBillReminder.mockRejectedValue(Object.assign(new Error("Couldn't reach Flock. Give it a second and try again."), { isNetworkError: true }));
    const p = chatProps({ billSplit: bill() });
    render(React.createElement(ChatDetail, p));
    fireEvent.click(screen.getByRole('button', { name: REMIND }));
    await waitFor(() => expect(p.showToast).toHaveBeenCalledWith("Couldn't reach Flock. Give it a second and try again.", 'error'));
    expect(screen.getByRole('button', { name: REMIND })).not.toBeDisabled();
  });

  test('nobody but the payer is offered it', () => {
    mount(bill(), { authUser: JAY });
    expect(screen.queryByRole('button', { name: REMIND })).toBeNull();
  });

  test('not once everyone has paid, and not on a payerless or quarantined bill', () => {
    const everyonePaid = [share(1, 'Ava', true), share(9, 'Jay', true)];
    for (const b of [
      bill({ shares: everyonePaid }),
      bill({ hasPayer: false, paidBy: null, estimate: false }),
      bill({ quarantined: true }),
    ]) {
      mount(b);
      expect(screen.queryByRole('button', { name: REMIND })).toBeNull();
      cleanup();
    }
  });
});

describe('the bill card in the stream', () => {
  const card = (props) => render(React.createElement(BillCard, { bill: bill(), viewerId: 1, ...props }));

  test('the payer gets Remind beside the count, and it calls back', () => {
    const onRemind = jest.fn();
    card({ onRemind });
    expect(screen.getByText('Waiting on 2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remind' }));
    expect(onRemind).toHaveBeenCalledTimes(1);
  });

  test('while it sends the link says so and takes no second tap', () => {
    card({ onRemind: jest.fn(), pendingAction: 'remind' });
    expect(screen.getByRole('button', { name: 'Reminding' })).toBeDisabled();
  });

  test('without onRemind, or for anybody but the payer, there is no Remind', () => {
    card({});
    expect(screen.queryByRole('button', { name: 'Remind' })).toBeNull();
    cleanup();
    card({ viewerId: 9, onRemind: jest.fn(), onSettle: jest.fn() });
    expect(screen.queryByRole('button', { name: 'Remind' })).toBeNull();
  });

  test('nothing to remind once everyone has paid, and nothing on a quarantined bill', () => {
    card({ bill: bill({ shares: [share(1, 'Ava', true), share(9, 'Jay', true)] }), onRemind: jest.fn() });
    expect(screen.queryByRole('button', { name: 'Remind' })).toBeNull();
    cleanup();
    card({ bill: bill({ quarantined: true }), onRemind: jest.fn() });
    expect(screen.queryByRole('button', { name: 'Remind' })).toBeNull();
  });
});
