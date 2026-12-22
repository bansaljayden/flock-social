/**
 * A locked plan's vote sheet stops offering new places, and the chat menus close on Escape.
 */
const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, screen, fireEvent, within, act } = require('@testing-library/react');

// The screens import these at module scope. None is under test and each
// reaches the network or the socket.
jest.mock('../services/api', () => ({
  __esModule: true,
  isOffline: jest.fn(() => false),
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
  submitVenueFeedback: jest.fn(),
  trackNotificationPermission: jest.fn(),
  unsettleShare: jest.fn(),
  sendFriendRequest: jest.fn(),
  trackDmVenueVote: jest.fn(),
  getDmMessageImage: jest.fn(),
}));
jest.mock('../services/socket', () => ({
  __esModule: true,
  leaveFlock: jest.fn(),
  dmReact: jest.fn(),
  dmRemoveReact: jest.fn(),
  dmStopSharingLocation: jest.fn(),
  dmVoteVenue: jest.fn(() => true),
  getSocket: jest.fn(() => ({ connected: true })),
}));
jest.mock('../services/firebase', () => ({
  getNotificationStatus: jest.fn(() => 'granted'),
  requestNotificationPermission: jest.fn(),
}));
// BirdieBird runs a rAF loop behind an IntersectionObserver, which jsdom does
// not have. What he looks like is not what this file is about.
jest.mock('../components/ui/BirdieBird', () => {
  const Stub = () => null;
  return { __esModule: true, default: Stub, BirdieStill: Stub, BirdNote: Stub, WARM_BIRD: {} };
});

const ChatDetail = require('../screens/ChatDetail').default;
const DmDetail = require('../screens/DmDetail').default;

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const paramsOf = (src, head) => src
  .slice(src.indexOf(head), src.indexOf('\n}) {', src.indexOf(head)))
  .split('\n')
  .map((l) => l.trim().replace(/\s*\/\/.*$/, ''))
  .filter((l) => /^[A-Za-z_$][\w$]*,$/.test(l))
  .map((l) => l.slice(0, -1));

const PHOTO_KOME = 'https://api.test/api/venues/photo?ref=KOME&maxwidth=400';
const PHOTO_CORVID = 'https://api.test/api/venues/photo?ref=CORVID&maxwidth=400';
// A Google place, and a venue with a photo URL but no place id behind it.
const KOME = { id: 'ChIJkome000001', place_id: 'ChIJkome000001', name: 'Kome', type: 'Restaurant', category: 'Food', photo_url: PHOTO_KOME };
const CORVID = { id: 'corvid-coffee', name: 'Corvid Coffee', type: 'Cafe', category: 'Food', photo_url: PHOTO_CORVID };


function chatProps(over = {}) {
  const fn = () => jest.fn();
  const flock = { id: 1, name: 'Friday', creatorId: 9, status: 'voting', members: [], messages: [], readers: [], memberCount: 3, votes: [] };
  const props = {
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
    resolveVenuePhoto: (u) => u || null,
    voteTotal: (v) => (v && v.votes) || 0,
    MissingFlockPanel: () => null,
    addReactionToMessage: fn(),
    allVenues: [],
    authUser: { id: 9, name: 'Jay' },
    billPaidBy: null,
    billSplit: null,
    billTip: '',
    billTotal: '',
    budgetAmount: '',
    budgetCustom: '',
    budgetFilteredVenues: [],
    budgetStatus: null,
    budgetSubmitting: false,
    chatGalleryInputRef: { current: null },
    chatInputHasText: false,
    chatSearch: '',
    chatSearchRef: { current: null },
    flockReplyingTo: null,
    setFlockReplyingTo: () => {},
    distanceKm: () => 9999,
    pinMessage: () => {},
    unpinMessage: () => {},
    colors: { steel: '#2d5a87' },
    confirmClick: fn(),
    cancelFlockPlan: jest.fn(() => Promise.resolve(true)),
    copiedInviteUrl: '',
    crowdPredictions: {},
    dismissNotifAsk: fn(),
    eventCrowd: null,
    eventCrowdLabel: null,
    flockAtTop: true,
    flockInviteAllFriends: [],
    flockInviteCandidates: [],
    flockInviteFriendsError: '',
    flockInviteFriendsLoading: false,
    flockInvitePulses: [],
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
    getSelectedFlock: () => flock,
    handleChatImageSelect: fn(),
    handleChatInputChange: fn(),
    handleUnsendFlockMessage: fn(),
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
    reloadMoneyState: fn(),
    reloadFlockMessages: fn(),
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
    updateTravel: fn(),
    reconfirmFlock: fn(),
    typingUser: '',
    updateFlockVenue: fn(),
    updateFlockVotes: fn(),
    userLocation: null,
    ...over,
  };
  return props;
}


const COLORS = {
  navy: '#0d2847', navyBg: '#0d2847', navyMid: '#1b4a7a', navyMidBg: '#1b4a7a',
  steel: '#3d6b96', cream: '#f0ead8', creamDark: '#d9d0b8', red: '#b91c1c',
  redText: '#b91c1c', amber: '#f59e0b', amberText: '#92400e',
  textSecondary: '#5b6b7c', textTertiary: '#8a97a5',
};
const DM = { id: 7, userId: 7, name: 'Sam Diaz', profile_image_url: null, messages: [] };

function dmProps(over = {}) {
  const fn = () => jest.fn();
  return {
    ChatSkeleton: () => null,
    DM_PAGE_SIZE: 50,
    DialogBehavior: () => null,
    SearchInputLocal: () => null,
    VenueCard: () => null,
    colorsLight: COLORS,
    messagePreview: () => '',
    oldestServerId: () => null,
    onVenuePhotoError: fn(),
    resolveVenuePhoto: (u) => u || null,
    allVenues: [],
    authUser: { id: 1, name: 'Alex' },
    chatInputHasText: false,
    colors: COLORS,
    confirmClick: fn(),
    currentScreen: 'dmDetail',
    deletedDmUserIds: [],
    dmAtTop: false,
    dmBlocked: false,
    dmChatSearch: '',
    dmChatSearchRef: { current: null },
    dmGalleryInputRef: { current: null },
    dmIsTyping: false,
    dmMemberLocation: null,
    dmMessagesLoading: false,
    dmMessagesError: '',
    reloadDmMessages: fn(),
    dmNotConnected: false,
    dmFirstMessageAsks: false,
    dmPendingImage: null,
    dmPinnedVenue: null,
    unpinDmVenueNow: () => {},
    dmReactions: {},
    dmReplyingTo: null,
    dmRequestSending: false,
    dmSharingLocation: null,
    dmTypingUser: null,
    dmVenueVotes: [],
    dmVenueVotesError: null,
    getCategoryColor: () => '#3d6b96',
    getRelativeTime: () => 'now',
    handleDmImageSelect: fn(),
    handleDmInputChange: fn(),
    isDark: false,
    loadDmVenueVotes: fn(),
    loadOlderDms: fn(),
    loadPopularVenues: fn(),
    olderLoading: false,
    openCameraViewfinder: fn(),
    openUserProfile: fn(),
    openVenueDetail: fn(),
    popularVenues: [],
    venuesFromLabel: null,
    profilePic: null,
    retryFailedDm: fn(),
    discardFailedDm: fn(),
    selectedDm: DM,
    selectedDmId: 7,
    sendDmMessage: fn(),
    setChatInput: fn(),
    setCurrentScreen: fn(),
    setCurrentTab: fn(),
    setDeletedDmUserIds: fn(),
    setDirectMessages: fn(),
    setDmChatSearch: fn(),
    setDmMemberLocation: fn(),
    setDmPendingImage: fn(),
    setDmReplyingTo: fn(),
    setDmRequestSending: fn(),
    setDmSharingLocation: fn(),
    startDmLocationSharing: fn(),
    setDmVenueVotes: fn(),
    setModerationTarget: fn(),
    setPickingVenueForCreate: fn(),
    setPickingVenueForDm: fn(),
    setShowDeleteDmConfirm: fn(),
    setShowDmChatSearch: fn(),
    setShowDmImagePreview: fn(),
    setShowDmMenu: fn(),
    setShowDmReactionPicker: fn(),
    setShowDmVenueSearch: fn(),
    setShowDmVotePanel: fn(),
    setVenueDetailReturnTo: fn(),
    showDeleteDmConfirm: false,
    showDmChatSearch: false,
    showDmImagePreview: false,
    showDmMenu: false,
    showDmReactionPicker: null,
    showDmVenueSearch: false,
    showDmVotePanel: false,
    tapSeq: 0,
    showToast: fn(),
    userLocation: null,
    handleUnsendDm: fn(),
    // The notifications row under the header. A device that has answered,
    // so the row is not drawn here; dmNotificationAsk.test.js draws it.
    dismissNotifAsk: fn(),
    notifAskDismissed: false,
    notifStatus: 'granted',
    setNotifStatus: fn(),
    ...over,
  };
}

describe('the harnesses cover the screens they render', () => {
  test('every prop each screen destructures is supplied', () => {
    const chat = paramsOf(read('screens', 'ChatDetail.js'), 'export default function ChatDetail({');
    expect(chat.length).toBeGreaterThan(100);
    expect(chat.filter((name) => !(name in chatProps()))).toEqual([]);
    const dm = paramsOf(read('screens', 'DmDetail.js'), 'export default function DmDetail({');
    expect(dm.length).toBeGreaterThan(50);
    expect(dm.filter((name) => !(name in dmProps()))).toEqual([]);
  });
});

const sheetTitled = (title) => screen.getByText(title).closest('.modal-content');
const LOCKED = { id: 1, name: 'Friday', creatorId: 9, status: 'confirmed', venue: 'Kome', members: [], messages: [], readers: [], memberCount: 3, votes: [] };

describe('the vote sheet on a locked plan', () => {
  test('says where the plan is locked in and offers no new places', () => {
    render(React.createElement(ChatDetail, chatProps({ showVotePanel: true, popularVenues: [KOME, CORVID], getSelectedFlock: () => LOCKED })));
    const sheet = sheetTitled('The vote');
    expect(within(sheet).getByText('Locked in at Kome')).toBeTruthy();
    expect(within(sheet).queryByText('Corvid Coffee')).toBeNull();
    expect(within(sheet).queryByText(/^Popular /)).toBeNull();
    // The locked place stays on the tally, marked as the one chosen.
    expect(within(sheet).getByText('Assigned')).toBeTruthy();
  });

  test('with no place on it and no votes, it says so rather than asking for one', () => {
    render(React.createElement(ChatDetail, chatProps({ showVotePanel: true, popularVenues: [CORVID], getSelectedFlock: () => ({ ...LOCKED, venue: null }) })));
    const sheet = sheetTitled('The vote');
    expect(within(sheet).getByText('No votes were cast.')).toBeTruthy();
    expect(within(sheet).queryByText(/^No votes yet/)).toBeNull();
    expect(within(sheet).queryByText('Corvid Coffee')).toBeNull();
  });

  test('an open plan still offers them', () => {
    render(React.createElement(ChatDetail, chatProps({ showVotePanel: true, popularVenues: [CORVID] })));
    const sheet = sheetTitled('Vote for a venue');
    expect(within(sheet).getByText('Corvid Coffee')).toBeTruthy();
    expect(within(sheet).queryByText(/^Locked in at/)).toBeNull();
  });
});

describe('the More options menu', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  test('in a plan chat: focus moves into it, and Escape closes it and returns focus to the button', () => {
    const setShowFlockMenu = jest.fn();
    render(React.createElement(ChatDetail, chatProps({ showFlockMenu: true, setShowFlockMenu })));
    act(() => { jest.runOnlyPendingTimers(); });
    const button = screen.getByRole('button', { name: 'More options' });
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement.textContent).toMatch(/Cancel plan/);
    fireEvent.keyDown(document.activeElement, { key: 'Escape' });
    expect(setShowFlockMenu).toHaveBeenCalledWith(false);
    expect(document.activeElement).toBe(button);
  });

  test('in a DM: the same', () => {
    const setShowDmMenu = jest.fn();
    render(React.createElement(DmDetail, dmProps({ showDmMenu: true, setShowDmMenu })));
    act(() => { jest.runOnlyPendingTimers(); });
    const button = screen.getByRole('button', { name: 'More options' });
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement.textContent).toMatch(/Report or block/);
    fireEvent.keyDown(document.activeElement, { key: 'Escape' });
    expect(setShowDmMenu).toHaveBeenCalledWith(false);
    expect(document.activeElement).toBe(button);
  });

  test('a closed menu leaves Escape alone', () => {
    const setShowFlockMenu = jest.fn();
    render(React.createElement(ChatDetail, chatProps({ showFlockMenu: false, setShowFlockMenu })));
    act(() => { jest.runOnlyPendingTimers(); });
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(setShowFlockMenu).not.toHaveBeenCalled();
  });
});
