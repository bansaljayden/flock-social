// Both actions flip the viewer's own row on the tap and put it back if the server refuses
// (setMyShare in ChatDetail.js).

const React = require('react');
const { render, screen, fireEvent, act } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  __esModule: true,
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
  sendBudgetReminder: jest.fn(),
  settleShare: jest.fn(),
  submitBudget: jest.fn(),
  trackNotificationPermission: jest.fn(),
  unsettleShare: jest.fn(),
  userMessage: jest.requireActual('../services/api').userMessage,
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

// The viewer is user 9, "Jay". Ava (1) paid the bill.
const ME = { id: 9, name: 'Jay' };
const FLOCK = {
  id: 1,
  name: 'Friday',
  creatorId: 1,
  status: 'confirmed',
  members: [],
  messages: [],
  memberCount: 3,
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
    authUser: ME,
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

// A share as GET /api/billing/:flockId serves it.
const share = (userId, name, amount, over = {}) => ({
  userId,
  name,
  amount,
  paidAmount: 0,
  outstanding: amount,
  committed: false,
  settled: false,
  settledAt: null,
  ...over,
});

const bill = (shares, over = {}) => ({
  id: 7,
  flockId: 1,
  totalAmount: 300,
  tipPercent: 0,
  totalWithTip: 300,
  splitType: 'equal',
  hasPayer: true,
  paidBy: { id: 1, name: 'Ava' },
  fullySettled: shares.every((s) => s.settled),
  settledCount: shares.filter((s) => s.settled).length,
  shareCount: shares.length,
  shares,
  createdAt: 'now',
  ...over,
});

// The bill in real state, as App.js holds it, so setMyShare's updaters and a re-read's
// plain replacement both land on the same object.
function mountHeld(initial) {
  const held = { current: null };
  function Holder() {
    const [billSplit, setBillSplit] = React.useState(initial);
    held.current = { billSplit, setBillSplit };
    return React.createElement(ChatDetail, chatProps({ billSplit, setBillSplit }));
  }
  render(React.createElement(Holder));
  return held;
}

const myRow = (held) => held.current.billSplit.shares.find((s) => s.userId === ME.id);

const deferred = () => {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
};

const MARK_PAID = 'Mark as Paid (cash or other)';
const UNDO = 'That was a mistake, I have not paid';
const pill = () => screen.getByLabelText('Open bill split details');

afterEach(() => jest.clearAllMocks());

describe('the answer keeps the row it flipped, whatever was read meanwhile', () => {
  test('Mark as Paid: a re-read mid-request does not leave the row unpaid under a tally that counts it paid', async () => {
    const answer = deferred();
    api.settleShare.mockReturnValueOnce(answer.promise);
    const beforeTap = () => bill([
      share(1, 'Ava', 100, { settled: true, outstanding: 0, settledAt: 'then' }),
      share(9, 'Jay', 100),
      share(3, 'Cy', 100),
    ]);
    const held = mountHeld(beforeTap());

    fireEvent.click(screen.getByRole('button', { name: MARK_PAID }));
    expect(myRow(held)).toMatchObject({ settled: true, outstanding: 0 });

    // A member's commit reloads the bill while the settle is out, and the
    // server's copy was read before the write: Jay unpaid, one of three.
    act(() => { held.current.setBillSplit(beforeTap()); });
    expect(myRow(held).settled).toBe(false);

    await act(async () => { answer.resolve({ settled: true, shareCount: 3, settledCount: 2, fullySettled: false }); });

    // Fails without the fix: the tally said two of three while Jay's own row
    // read unpaid and Mark as Paid was offered again.
    expect(myRow(held)).toMatchObject({ settled: true, outstanding: 0 });
    expect(held.current.billSplit.settledCount).toBe(2);
    expect(screen.queryByRole('button', { name: MARK_PAID })).toBeNull();
    expect(screen.getByRole('button', { name: UNDO })).toBeTruthy();
    expect(pill().textContent).toContain('2/3');
    // The other rows are the re-read's, untouched.
    expect(held.current.billSplit.shares.find((s) => s.userId === 3).settled).toBe(false);
  });

  test('the undo: a re-read mid-request does not leave the row paid under a tally that counts it unpaid', async () => {
    const answer = deferred();
    api.unsettleShare.mockReturnValueOnce(answer.promise);
    const beforeTap = () => bill([
      share(1, 'Ava', 100, { settled: true, outstanding: 0, settledAt: 'then' }),
      share(9, 'Jay', 100, { settled: true, outstanding: 0, settledAt: 'now' }),
      share(3, 'Cy', 100),
    ]);
    const held = mountHeld(beforeTap());

    fireEvent.click(screen.getByRole('button', { name: UNDO }));
    expect(myRow(held)).toMatchObject({ settled: false, settledAt: null, outstanding: 100 });

    // The re-read from before the undo: Jay still paid, two of three.
    act(() => { held.current.setBillSplit(beforeTap()); });
    expect(myRow(held).settled).toBe(true);

    await act(async () => { answer.resolve({ settled: false, shareCount: 3, settledCount: 1, fullySettled: false }); });

    // Owed again in full (owedOn: the share less any credit), with the
    // timestamp cleared, the way the server writes it.
    expect(myRow(held)).toMatchObject({ settled: false, settledAt: null, outstanding: 100 });
    expect(held.current.billSplit.settledCount).toBe(1);
    expect(screen.getByRole('button', { name: MARK_PAID })).toBeTruthy();
    expect(screen.queryByRole('button', { name: UNDO })).toBeNull();
    expect(pill().textContent).toContain('1/3');
  });

  test('with no re-read in between, the answer changes nothing the tap had not already drawn', async () => {
    api.settleShare.mockResolvedValueOnce({ settled: true, shareCount: 3, settledCount: 2, fullySettled: false });
    const held = mountHeld(bill([
      share(1, 'Ava', 100, { settled: true, outstanding: 0, settledAt: 'then' }),
      share(9, 'Jay', 100),
      share(3, 'Cy', 100),
    ]));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: MARK_PAID })); });
    expect(myRow(held)).toMatchObject({ settled: true, outstanding: 0 });
    expect(held.current.billSplit.settledCount).toBe(2);
    expect(api.settleShare).toHaveBeenCalledTimes(1);
    expect(api.settleShare).toHaveBeenCalledWith(1);
  });
});

// Two plans and one screen. A notification tap moves the open chat from plan 1 to plan 2
// without closing it, and App.js then holds plan 2's bill and budget.
describe('an answer that lands after a move to another plan', () => {
  const owing = (flockId) => bill([
    share(1, 'Ava', 100, { settled: true, outstanding: 0, settledAt: 'then' }),
    share(9, 'Jay', 100),
    share(3, 'Cy', 100),
  ], { id: 70 + flockId, flockId });
  const paidUp = (flockId) => bill([
    share(1, 'Ava', 100, { settled: true, outstanding: 0, settledAt: 'then' }),
    share(9, 'Jay', 100, { settled: true, outstanding: 0, settledAt: 'now' }),
    share(3, 'Cy', 100),
  ], { id: 70 + flockId, flockId });

  function mountPlans({ bills = {}, budgets = {}, plan = {}, ...over }) {
    const held = { current: null };
    const open = { id: 1 };
    function Holder() {
      const [planId, setPlanId] = React.useState(1);
      const [billSplit, setBillSplit] = React.useState(bills[1] || null);
      const [budgetStatus, setBudgetStatus] = React.useState(budgets[1] || null);
      open.id = planId;
      held.current = { billSplit, budgetStatus, setPlanId, setBillSplit, setBudgetStatus };
      return React.createElement(ChatDetail, chatProps({
        selectedFlockId: planId,
        getSelectedFlock: () => ({ ...FLOCK, ...plan, id: planId }),
        chatStillOn: (id) => id === open.id,
        billSplit,
        setBillSplit,
        budgetStatus,
        setBudgetStatus,
        ...over,
      }));
    }
    render(React.createElement(Holder));
    held.goTo = (id) => act(() => {
      held.current.setPlanId(id);
      held.current.setBillSplit(bills[id] || null);
      held.current.setBudgetStatus(budgets[id] || null);
    });
    return held;
  }
  const button = (name) => screen.getByRole('button', { name });
  const refused = () => Object.assign(new Error('Server is down'), { status: 503, userFacing: true });
  const failing = () => {
    let reject;
    const promise = new Promise((_, rej) => { reject = rej; });
    return { promise, reject };
  };

  test('Mark as Paid on one bill does not mark the other paid', async () => {
    const answer = deferred();
    api.settleShare.mockReturnValueOnce(answer.promise);
    const second = owing(2);
    const held = mountPlans({ bills: { 1: owing(1), 2: second } });
    fireEvent.click(button(MARK_PAID));
    held.goTo(2);
    await act(async () => { answer.resolve({ settled: true, shareCount: 3, settledCount: 2, fullySettled: false }); });
    expect(held.current.billSplit).toBe(second);
    expect(button(MARK_PAID)).toBeTruthy();
  });

  test('a refused Mark as Paid does not write its old row over the other bill', async () => {
    const answer = failing();
    api.settleShare.mockReturnValueOnce(answer.promise);
    const second = paidUp(2);
    const held = mountPlans({ bills: { 1: owing(1), 2: second } });
    fireEvent.click(button(MARK_PAID));
    held.goTo(2);
    await act(async () => { answer.reject(refused()); });
    expect(held.current.billSplit).toBe(second);
  });

  test('taking a payment back on one bill leaves the other paid', async () => {
    const answer = deferred();
    api.unsettleShare.mockReturnValueOnce(answer.promise);
    const second = paidUp(2);
    const held = mountPlans({ bills: { 1: paidUp(1), 2: second } });
    fireEvent.click(button(UNDO));
    held.goTo(2);
    await act(async () => { answer.resolve({ settled: false, shareCount: 3, settledCount: 1, fullySettled: false }); });
    expect(held.current.billSplit).toBe(second);
  });

  test('one plan waiting on its answer does not block the other plan\'s buttons', async () => {
    const first = deferred();
    api.settleShare.mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce({ settled: true, shareCount: 3, settledCount: 2, fullySettled: false });
    const held = mountPlans({ bills: { 1: owing(1), 2: owing(2) } });
    fireEvent.click(button(MARK_PAID));
    // A second tap on the same plan is still one request.
    fireEvent.click(button(UNDO));
    expect(api.unsettleShare).not.toHaveBeenCalled();
    held.goTo(2);
    await act(async () => { fireEvent.click(button(MARK_PAID)); });
    expect(api.settleShare.mock.calls).toEqual([[1], [2]]);
    expect(myRow(held)).toMatchObject({ settled: true, outstanding: 0 });
    await act(async () => { first.resolve({ settled: true, shareCount: 3, settledCount: 2, fullySettled: false }); });
    expect(held.current.billSplit.flockId).toBe(2);
  });

  test('the ways to pay one person are not offered under the other plan', async () => {
    const answer = deferred();
    api.getPaymentLinks.mockReturnValueOnce(answer.promise);
    const setPaymentOptions = jest.fn();
    const held = mountPlans({ bills: { 1: owing(1), 2: owing(2) }, setPaymentOptions, paymentRoutes: () => ({ actionable: true }) });
    fireEvent.click(screen.getAllByRole('button', { name: /^Settle up/i })[0]);
    expect(setPaymentOptions).toHaveBeenCalledTimes(1);
    held.goTo(2);
    await act(async () => { answer.resolve({ payTo: 'Ava', amount: 100, methods: [{ method: 'venmo', label: 'Venmo' }] }); });
    expect(setPaymentOptions).toHaveBeenCalledTimes(1);
  });

  test.each([[1, 1], [2, 0]])('a new bill is drawn on its own plan only (open: %i)', async (open, drawn) => {
    const answer = deferred();
    api.createBillSplit.mockReturnValueOnce(answer.promise);
    const setShowCreateBill = jest.fn();
    const setBillTotal = jest.fn();
    const held = mountPlans({ showCreateBill: true, billTotal: '120', billTip: 0, setShowCreateBill, setBillTotal });
    fireEvent.click(button('Create split'));
    if (open === 2) held.goTo(2);
    await act(async () => { answer.resolve({ bill: owing(1) }); });
    expect(api.createBillSplit.mock.calls[0][0]).toBe(1);
    expect(held.current.billSplit === null).toBe(open === 2);
    expect(setShowCreateBill.mock.calls.filter(([v]) => v === false)).toHaveLength(drawn);
    expect(setBillTotal.mock.calls.filter(([v]) => v === '')).toHaveLength(drawn);
  });

  describe('the budget', () => {
    const asked = { budgetEnabled: true, submissionCount: 1, totalMembers: 4, userSubmitted: false, userAmount: null };
    const budgets = { 1: { ...asked, flockId: 1 }, 2: { ...asked, flockId: 2 } };

    test.each([
      ['Submit', 1], ['Submit', 2], ['Skip, any budget works', 1], ['Skip, any budget works', 2],
    ])('"%s" answers for its own plan only (open: %i)', async (name, open) => {
      const answer = deferred();
      api.submitBudget.mockReturnValueOnce(answer.promise);
      const setShowChatPool = jest.fn();
      const held = mountPlans({ budgets, plan: { budgetEnabled: true }, budgetAmount: 40, setShowChatPool });
      fireEvent.click(button(name));
      if (open === 2) held.goTo(2);
      await act(async () => { answer.resolve({ submissionCount: 2, totalMembers: 4, ceiling: null }); });
      expect(api.submitBudget.mock.calls[0][0]).toBe(1);
      expect(held.current.budgetStatus.userSubmitted).toBe(open === 1);
      expect(setShowChatPool.mock.calls).toEqual(open === 1 ? [[false]] : []);
      if (open === 2) expect(held.current.budgetStatus).toBe(budgets[2]);
    });
  });

  test.each([[1, true], [2, false]])('leaving a plan goes to the Nest only from that plan\'s chat (open: %i)', async (open, moves) => {
    const answer = deferred();
    api.leaveFlock.mockReturnValueOnce(answer.promise);
    const setCurrentTab = jest.fn();
    const held = mountPlans({ showChatPool: false, showLeaveConfirm: true, setCurrentTab });
    fireEvent.click(button('Leave'));
    if (open === 2) held.goTo(2);
    await act(async () => { answer.resolve({}); });
    expect(setCurrentTab.mock.calls).toEqual(moves ? [['home']] : []);
  });
});
