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
    expect(within(sheet).getByText('Pinned')).toBeTruthy();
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

describe('the plan\'s own place among the vote options', () => {
  const OPEN = { id: 1, name: 'Friday', creatorId: 9, status: 'voting', venue: 'Kome', venueId: KOME.place_id, members: [], messages: [], readers: [], memberCount: 3, votes: [] };
  const BO = { venue: 'Corvid Coffee', type: 'Venue', place_id: null, voters: ['Bo'] };
  const open = (flock, over = {}) => {
    const plan = { ...OPEN, ...flock };
    const p = chatProps({
      voteTotal: (v) => (v.voters || []).length + (v.guestCount || 0),
      getSelectedFlock: () => plan,
      ...over,
    });
    return { p, ...render(React.createElement(ChatDetail, p)) };
  };
  const sheetRows = () => [...sheetTitled('Vote for a venue').querySelectorAll('button[aria-pressed]')];
  const sheetNames = () => sheetRows().map((b) => b.querySelector('h4').textContent);
  const sheetRow = (name) => sheetRows().find((b) => b.querySelector('h4').textContent === name);
  const pollRows = (container) => [...container.querySelectorAll('[data-card="poll"] [role="button"][aria-pressed]')];

  test('a vote for it from the sheet carries the plan\'s place id', () => {
    const { p } = open({ votes: [BO] }, { showVotePanel: true });
    fireEvent.click(sheetRow('Kome'));
    expect(p.updateFlockVotes).toHaveBeenCalledWith(1, [
      BO,
      { venue: 'Kome', type: 'Venue', place_id: KOME.place_id, voters: ['You'] },
    ]);
  });

  test('a vote for it from the poll card carries the plan\'s place id', () => {
    const { p, container } = open({ votes: [BO] });
    fireEvent.click(pollRows(container).find((r) => /Kome/.test(r.textContent)));
    expect(p.updateFlockVotes).toHaveBeenCalledWith(1, [
      BO,
      { venue: 'Kome', type: 'Venue', place_id: KOME.place_id, voters: ['You'] },
    ]);
  });

  test('a row only the plan\'s link has voted on takes the plan\'s place id with my vote', () => {
    const fromTheLink = { venue: 'Kome', type: 'Venue', place_id: null, voters: [], guestCount: 2 };
    const voted = [BO, { ...fromTheLink, place_id: KOME.place_id, voters: ['You'] }];
    const sheet = open({ votes: [BO, fromTheLink] }, { showVotePanel: true });
    fireEvent.click(sheetRow('Kome'));
    expect(sheet.p.updateFlockVotes).toHaveBeenCalledWith(1, voted);
    sheet.unmount();

    const card = open({ votes: [BO, fromTheLink] });
    fireEvent.click(pollRows(card.container).find((r) => /Kome/.test(r.textContent)));
    expect(card.p.updateFlockVotes).toHaveBeenCalledWith(1, voted);
  });

  test('the sheet lists it with no votes at all, first, under the word the strip above the chat uses', () => {
    const { container, unmount } = open({ votes: [] }, { showVotePanel: true, popularVenues: [KOME, CORVID] });
    const sheet = sheetTitled('Vote for a venue');
    expect(sheetNames()).toEqual(['Kome']);
    expect(within(sheet).getByText('Pinned')).toBeTruthy();
    expect(within(sheet).queryByText('Assigned')).toBeNull();
    expect(container.querySelector('[data-chat-strip="venue"] .cs-strip-caption').textContent).toMatch(/^Pinned/);
    // Listed once: the places offered under the list leave it out.
    expect(within(sheet).getAllByText('Kome')).toHaveLength(1);
    expect(within(sheet).getByText('Corvid Coffee')).toBeTruthy();
    unmount();

    // First whatever the counts, and the rest by votes.
    open({ votes: [{ venue: 'Pier 9', type: 'Venue', place_id: null, voters: ['Al'] }, { ...BO, voters: ['Bo', 'Cy'] }] }, { showVotePanel: true });
    expect(sheetNames()).toEqual(['Kome', 'Corvid Coffee', 'Pier 9']);
  });

  test('a vote row under another spelling of it is its row, on the sheet and on the card', () => {
    for (const row of [
      // The plan's place id under the name another source gave it.
      { venue: 'Kome Sushi Bar', type: 'Venue', place_id: KOME.place_id, voters: ['Al'] },
      // No place id, so the names decide, whatever their case and spacing.
      { venue: ' kome', type: 'Venue', place_id: null, voters: ['Al'] },
    ]) {
      const { container, unmount } = open({ votes: [{ ...BO, voters: ['Bo', 'Cy'] }, row] }, { showVotePanel: true });
      const sheet = sheetTitled('Vote for a venue');
      expect(sheetNames()).toEqual([row.venue, 'Corvid Coffee']);
      expect(within(sheetRow(row.venue)).getByText('Pinned')).toBeTruthy();
      expect(within(sheet).getAllByText('Pinned')).toHaveLength(1);
      expect(pollRows(container).map((r) => r.textContent)).toEqual([
        expect.stringContaining('Corvid Coffee'),
        expect.stringContaining(row.venue),
      ]);
      unmount();
    }
  });

  describe('locked in by the host', () => {
    const KNOWN = { venueAddress: '1 Kome St', venueLat: 40.7, venueLng: -74, venuePhoto: PHOTO_KOME, venueRating: 4.5, venuePriceLevel: 2 };
    const KEPT = { addr: '1 Kome St', lat: 40.7, lng: -74, photo_url: PHOTO_KOME, rating: 4.5, price_level: 2, status: 'confirmed' };
    const NOTHING = { addr: '', lat: null, lng: null, photo_url: null, rating: null, price_level: null, status: 'confirmed' };
    const lockIn = (name) => fireEvent.click(within(sheetTitled('Vote for a venue')).getByRole('button', { name: `Lock in ${name}` }));

    test('from the sheet, it keeps what the plan knows of it', () => {
      const { p } = open({ ...KNOWN, votes: [BO] }, { showVotePanel: true });
      lockIn('Kome');
      expect(p.updateFlockVenue).toHaveBeenCalledWith(1, { name: 'Kome', place_id: KOME.place_id, ...KEPT });
    });

    test('from the poll card, the same', () => {
      const leading = { venue: 'Kome', type: 'Venue', place_id: null, voters: ['Al', 'Cy'] };
      const { p, container } = open({ ...KNOWN, votes: [BO, leading] });
      fireEvent.click(within(container.querySelector('[data-card="poll"]')).getByRole('button', { name: 'Lock it in' }));
      expect(p.updateFlockVenue).toHaveBeenCalledWith(1, { name: 'Kome', place_id: KOME.place_id, ...KEPT });
    });

    test('a plan whose place has no place id is matched by its name', () => {
      const { p } = open({ ...KNOWN, venueId: null, votes: [BO] }, { showVotePanel: true });
      lockIn('Kome');
      expect(p.updateFlockVenue).toHaveBeenCalledWith(1, { name: 'Kome', place_id: null, ...KEPT });
    });

    test('a card or pin for the place still comes first', () => {
      const pin = { ...KOME, addr: '9 New St', location: { latitude: 41, longitude: -75 }, stars: 4.9 };
      const { p } = open({ ...KNOWN, votes: [BO] }, { showVotePanel: true, allVenues: [pin] });
      lockIn('Kome');
      expect(p.updateFlockVenue).toHaveBeenCalledWith(1, {
        name: 'Kome', place_id: KOME.place_id, addr: '9 New St', lat: 41, lng: -75, photo_url: PHOTO_KOME, rating: 4.9, price_level: 2, status: 'confirmed',
      });
    });

    test('another place takes nothing from the plan', () => {
      const { p } = open({ ...KNOWN, votes: [BO] }, { showVotePanel: true });
      lockIn('Corvid Coffee');
      expect(p.updateFlockVenue).toHaveBeenCalledWith(1, { name: 'Corvid Coffee', place_id: null, ...NOTHING });
    });

    test('another branch under the plan\'s name takes nothing from the plan', () => {
      const branch = { venue: 'Kome', type: 'Venue', place_id: 'ChIJkome000002', voters: ['Al'] };
      const { p } = open({ ...KNOWN, votes: [branch] }, { showVotePanel: true });
      lockIn('Kome');
      expect(p.updateFlockVenue).toHaveBeenCalledWith(1, { name: 'Kome', place_id: 'ChIJkome000002', ...NOTHING });
    });
  });

  test('with no votes at all the chat still has no poll card', () => {
    const { container } = open({ votes: [] });
    expect(container.querySelector('[data-card="poll"]')).toBeNull();
    expect(container.querySelector('[data-chat-strip="venue"]')).not.toBeNull();
  });

  test('two places whose names differ only by case stay two when their place ids differ', () => {
    open({ votes: [{ venue: 'KOME', type: 'Venue', place_id: 'ChIJother000002', voters: ['Al'] }] }, { showVotePanel: true });
    expect(sheetNames()).toEqual(['Kome', 'KOME']);
  });

  test('a popular place already on the list under another spelling is not offered again', () => {
    const offered = (votes, popularVenues) => {
      const { unmount } = open({ venue: null, venueId: null, votes }, { showVotePanel: true, popularVenues });
      const sheet = sheetTitled('Vote for a venue');
      const names = popularVenues.map((v) => v.name).filter((name) => within(sheet).queryByText(name));
      unmount();
      return names;
    };
    // Voted for with no place id, under another case.
    expect(offered([{ venue: 'kome', type: 'Venue', place_id: null, voters: ['Al'] }], [KOME, CORVID])).toEqual(['Corvid Coffee']);
    // Voted for under another name, with the same place id.
    expect(offered([{ venue: 'Kome Sushi Bar', type: 'Venue', place_id: KOME.place_id, voters: ['Al'] }], [KOME, CORVID])).toEqual(['Corvid Coffee']);
    // Another place altogether: both ids are known and they differ.
    expect(offered([{ venue: 'KOME', type: 'Venue', place_id: 'ChIJother000002', voters: ['Al'] }], [KOME, CORVID])).toEqual(['Kome', 'Corvid Coffee']);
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
