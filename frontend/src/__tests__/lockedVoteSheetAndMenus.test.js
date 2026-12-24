/**
 * A locked plan's vote sheet stops offering new places, and the chat menus close on Escape.
 */
const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, screen, fireEvent, within, act, cleanup } = require('@testing-library/react');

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
const ConsumerVenueCard = require('../components/venue/ConsumerVenueCard').default;
const { onlySuggests, withMyVoteOn } = require('../lib/venuePick');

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

// The pick state, the effect that ends a pick on leaving Discover, the pick itself and the word
// the cards go by, lifted from App.js and run as they are under the real vote sheet and map card.
const lifted = (src, from, to) => {
  const a = src.indexOf(from);
  const b = a === -1 ? -1 : src.indexOf(to, a);
  if (b === -1) throw new Error(`not in the source: ${from}`);
  return src.slice(a, b + to.length);
};
const APP = read('App.js');
const PICK_STATE = lifted(APP, 'const [pickingVenueForFlockId, setPickingFlockId] = useState(null);', '}, []);');
const PICK_ENDS = lifted(APP, "useEffect(() => {\n    if (currentTab === 'explore' && currentScreen !== 'create') return;", '}, [currentTab, currentScreen, setPickingVenueForFlockId]);');
const PICK = lifted(APP, 'const pickVenueForFlock = useCallback(', '(pickingVenueSuggests || onlySuggests(pickingFlock, authUser));');
// eslint-disable-next-line no-new-func
const usePick = new Function('React', 'env', `
  const { useState, useCallback, useEffect } = React;
  const { flocks, flocksRef, meRef, authUser, onlySuggests, withMyVoteOn, updateFlockVenue, shareVenueToChat, updateFlockVotes,
    showToast, currentTab, currentScreen, setPickingVenueForCreate, setPickingVenueForDm } = env;
  ${PICK_STATE}
  ${PICK_ENDS}
  ${PICK}
  return { pickingVenueForFlockId, pickingVenueSuggests, pickCancelsTo, setPickingVenueForFlockId, pickVenueForFlock, pickSuggests };
`);
// FlockDetail's "Change the venue" for a host, and Discover's Cancel while picking.
const CHANGE_THE_VENUE = "setPickingVenueForFlockId(flock.id, { from: 'detail' }); setPickingVenueForCreate(true); setCurrentTab('explore'); setCurrentScreen('main');";
const CANCEL_THE_PICK = lifted(read('screens', 'ExploreScreen.js'), '() => { setPickingVenueForCreate(false); if (pickingVenueForDm) {', "setCurrentScreen('create'); } }");
const cardParams = (() => {
  const src = read('components', 'venue', 'ConsumerVenueCard.js');
  const list = lifted(src, 'export default function ConsumerVenueCard({', '\n}) ');
  return [...list.matchAll(/^\s+([A-Za-z_]+)(?: = [^,]+)?,/gm)].map((m) => m[1]);
})();

describe('Search for a place, under the vote sheet\'s list', () => {
  const PLAN = { id: 1, name: 'Friday', creatorId: 9, status: 'voting', venue: 'Kome', venueId: KOME.place_id, members: [], messages: [], readers: [], memberCount: 3, votes: [] };
  const open = (flock, over = {}) => {
    const plan = { ...PLAN, ...flock };
    const p = chatProps({ showVotePanel: true, voteTotal: (v) => (v.voters || []).length + (v.guestCount || 0), getSelectedFlock: () => plan, ...over });
    return { p, ...render(React.createElement(ChatDetail, p)) };
  };
  const searches = () => screen.queryAllByRole('button', { name: 'Search for a place' });

  test.each([['the host', 9], ['a member', 4]])('%s starts a pick that goes on the vote', (_, id) => {
    const { p } = open({}, { authUser: { id, name: 'Jay' }, popularVenues: [CORVID] });
    expect(searches()).toHaveLength(1);
    fireEvent.click(searches()[0]);
    expect(p.setShowVotePanel).toHaveBeenCalledWith(false);
    expect(p.setPickingVenueForCreate).toHaveBeenCalledWith(true);
    expect(p.setPickingVenueForFlockId).toHaveBeenCalledTimes(1);
    expect(p.setPickingVenueForFlockId).toHaveBeenCalledWith(1, { suggests: true });
    expect(p.setCurrentTab).toHaveBeenCalledWith('explore');
    expect(p.setCurrentScreen).toHaveBeenCalledWith('main');
  });

  test('it sits under the places offered, above Share a venue to chat', () => {
    open({}, { popularVenues: [CORVID] });
    const sheet = sheetTitled('Vote for a venue');
    const order = within(sheet).getAllByRole('button').map((b) => b.textContent.trim());
    const at = order.indexOf('Search for a place');
    expect(at).toBeGreaterThan(order.findIndex((text) => /Corvid Coffee/.test(text)));
    expect(order[at + 1]).toMatch(/Share a venue to chat/);
  });

  test('with no places to offer it is still there, once', () => {
    open({ venue: null, venueId: null });
    expect(screen.getByText('No votes yet, and no places to suggest just now. Search for one instead.')).toBeTruthy();
    expect(searches()).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Browse venues on Discover' })).toBeNull();
    cleanup();
    // Votes on the list and nothing popular to add to it.
    open({ votes: [{ venue: 'Corvid Coffee', type: 'Venue', place_id: null, voters: ['Bo'] }] });
    expect(searches()).toHaveLength(1);
  });

  test.each(['locked', 'confirmed', 'completed', 'cancelled'])('a plan that is %s takes no more places, so it offers no search', (status) => {
    open({ status }, { popularVenues: [CORVID] });
    expect(searches()).toHaveLength(0);
    cleanup();
    open({ status, venue: null, venueId: null });
    expect(searches()).toHaveLength(0);
    expect(screen.queryByText(/Search for one instead/)).toBeNull();
    expect(screen.getByText('No votes were cast.')).toBeTruthy();
  });

  test('Discover\'s banner says when the tap is a suggestion', () => {
    expect(read('screens', 'ExploreScreen.js')).toContain("{pickSuggests ? 'Tap a venue to suggest' : 'Tap venue to select'}");
    const app = read('App.js');
    const props = app.slice(app.indexOf('const exploreScreenProps = {'));
    expect(props.slice(0, props.indexOf('};'))).toMatch(/\n\s+pickSuggests,\n/);
  });

  test('changing the venue still sets the plan\'s place, and both sheets\' searches suggest', () => {
    const chat = read('screens', 'ChatDetail.js');
    // The vote sheet's search and the Share a venue sheet's own.
    expect(chat.match(/setPickingVenueForFlockId\(flock\.id, \{ suggests: true \}\)/g)).toHaveLength(2);
    // Change, on the strip above the chat.
    expect(chat.match(/setPickingVenueForFlockId\(flock\.id\);/g)).toHaveLength(1);
    expect(read('screens', 'FlockDetail.js')).toContain(CHANGE_THE_VENUE);
    for (const file of [['screens', 'FlockDetail.js'], ['screens', 'ExploreScreen.js'], ['components', 'venue', 'ConsumerVenueCard.js'], ['components', 'overlays', 'VenueDetailSheet.js']]) {
      expect(read(...file)).not.toMatch(/suggests: true/);
    }
  });
});

describe('a host puts a second place to the vote', () => {
  const HOST = { id: 9, name: 'Jay' };
  const PLAN = { id: 1, name: 'Friday', creatorId: 9, status: 'voting', venue: 'Kome', venueId: KOME.place_id, members: [], messages: [], readers: [], memberCount: 3, votes: [{ venue: 'Kome', type: 'Venue', place_id: KOME.place_id, voters: ['You', 'Bo'] }] };
  const place = (name, id) => ({ id, place_id: id, name, type: 'Bar', addr: '9 Pier St', stars: 4.4, price_level: 2, location: { latitude: 40.6, longitude: -75.4 }, photo_url: null });
  const PIER = place('Pier 9', 'ChIJpier');
  const LANTERN = place('Lantern Room', 'ChIJlantern');

  function Rig({ probe }) {
    const [flocks, setFlocks] = React.useState([PLAN]);
    const [currentTab, setCurrentTab] = React.useState('chat');
    const [currentScreen, setCurrentScreen] = React.useState('chatDetail');
    const [pickingVenueForCreate, setPickingVenueForCreate] = React.useState(false);
    const [showVotePanel, setShowVotePanel] = React.useState(true);
    const flocksRef = React.useRef(flocks);
    flocksRef.current = flocks;
    const meRef = React.useRef(HOST);
    const patch = (id, change) => setFlocks((prev) => prev.map((f) => (f.id === id ? { ...f, ...change } : f)));
    const pick = usePick(React, {
      flocks, flocksRef, meRef, authUser: HOST, onlySuggests, withMyVoteOn, currentTab, currentScreen,
      setPickingVenueForCreate,
      setPickingVenueForDm: () => {},
      updateFlockVenue: (id, venue) => patch(id, { venue: venue.name, venueId: venue.place_id }),
      shareVenueToChat: (id, venue) => probe.log.push(['card', venue.name]),
      updateFlockVotes: (id, votes) => patch(id, { votes }),
      showToast: (text) => probe.log.push(['toast', text]),
    });
    const { pickingVenueForFlockId, pickingVenueSuggests, pickCancelsTo, setPickingVenueForFlockId, pickVenueForFlock, pickSuggests } = pick;
    const flock = flocks[0];
    const setters = { setPickingVenueForFlockId, setPickingVenueForCreate, setCurrentTab, setCurrentScreen };
    Object.assign(probe, {
      plan: flock,
      state: { currentTab, currentScreen, pickingVenueForCreate, pickingVenueForFlockId, pickingVenueSuggests, pickSuggests },
      // eslint-disable-next-line no-new-func
      changeTheVenue: () => new Function('flock', ...Object.keys(setters), CHANGE_THE_VENUE)(flock, ...Object.values(setters)),
      // eslint-disable-next-line no-new-func
      cancel: new Function('pickCancelsTo', 'pickingVenueForDm', 'pickingVenueForFlockId', 'setPickingVenueForDm', 'setSelectedFlockId', ...Object.keys(setters), `return (${CANCEL_THE_PICK});`)(pickCancelsTo, false, pickingVenueForFlockId, () => {}, () => {}, ...Object.values(setters)),
      goTo: (tab, screenName) => { setCurrentTab(tab); setCurrentScreen(screenName); },
    });
    if (currentTab === 'explore') {
      return React.createElement(ConsumerVenueCard, {
        ...Object.fromEntries(cardParams.map((name) => [name, jest.fn()])),
        colors: {}, allVenues: [], crowdAlternatives: [], crowdData: null, crowdFetchFailed: true, crowdLoading: false, checkinSaving: false,
        lastCheckinAt: () => null, partySize: null, tableParty: 2, sensorData: null, sensorHistory: [], selectedDmId: null,
        venueDetailHistory: [], venueDetailReturnTo: null, venueOwnerView: false, pickingVenueForDm: false,
        activeVenue: probe.found, pickingVenueForCreate, pickingVenueForFlockId, pickSuggests, pickVenueForFlock, ...setters,
      });
    }
    return React.createElement(ChatDetail, chatProps({
      authUser: HOST, voteTotal: (v) => (v.voters || []).length + (v.guestCount || 0), getSelectedFlock: () => flock,
      showVotePanel, setShowVotePanel, ...setters,
    }));
  }

  const PICKING = { currentTab: 'explore', currentScreen: 'main', pickingVenueForCreate: true, pickingVenueForFlockId: 1 };
  const AT_REST = { currentTab: 'chat', currentScreen: 'chatDetail', pickingVenueForCreate: false, pickingVenueForFlockId: null, pickingVenueSuggests: false, pickSuggests: false };
  const start = () => {
    const probe = { log: [], found: PIER };
    render(React.createElement(Rig, { probe }));
    expect(probe.state).toEqual(AT_REST);
    return probe;
  };
  const search = () => fireEvent.click(screen.getByRole('button', { name: 'Search for a place' }));
  const changeTheVenue = (probe) => {
    act(() => { probe.changeTheVenue(); });
    expect(probe.state).toEqual({ ...PICKING, pickingVenueSuggests: false, pickSuggests: false });
    expect(screen.queryByRole('button', { name: /Suggest to flock/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Select Venue/ }));
    expect(probe.state).toEqual(AT_REST);
  };

  test('the place they search for goes on the vote with their vote, and the plan stays where it was', () => {
    const probe = start();
    search();
    expect(probe.state).toEqual({ ...PICKING, pickingVenueSuggests: true, pickSuggests: true });
    expect(screen.queryByRole('button', { name: /Select Venue/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Suggest to flock/ }));

    expect(probe.plan.venue).toBe('Kome');
    expect(probe.plan.venueId).toBe(KOME.place_id);
    // One vote each: the host's leaves the plan's own place for the one they brought.
    expect(probe.plan.votes).toEqual([
      { venue: 'Kome', type: 'Venue', place_id: KOME.place_id, voters: ['Bo'] },
      { venue: 'Pier 9', type: 'Bar', place_id: 'ChIJpier', voters: ['You'] },
    ]);
    expect(probe.log).toEqual([['card', 'Pier 9'], ['toast', 'Pier 9 is on the table, with your vote.']]);
    expect(probe.state).toEqual(AT_REST);

    // Change the venue, afterwards, is still the host setting where the plan goes.
    probe.found = LANTERN;
    changeTheVenue(probe);
    expect(probe.plan.venue).toBe('Lantern Room');
    expect(probe.plan.venueId).toBe('ChIJlantern');
    expect(probe.plan.votes.map((v) => v.venue)).toEqual(['Kome', 'Pier 9']);
    expect(probe.log).toHaveLength(2);
  });

  test('Cancel on Discover ends the suggestion, so Change the venue after it sets the place', () => {
    const probe = start();
    search();
    expect(probe.state.pickingVenueSuggests).toBe(true);
    act(() => { probe.cancel(); });
    expect(probe.state).toEqual(AT_REST);
    changeTheVenue(probe);
    expect(probe.plan.venue).toBe('Pier 9');
    expect(probe.plan.votes).toEqual(PLAN.votes);
    expect(probe.log).toEqual([]);
  });

  test('Cancel goes back to where the pick was started: the plan page, or the chat', () => {
    const probe = start();
    act(() => { probe.changeTheVenue(); });
    act(() => { probe.cancel(); });
    expect(probe.state).toEqual({ ...AT_REST, currentScreen: 'detail' });
    act(() => { probe.goTo('chat', 'chatDetail'); });
    search();
    act(() => { probe.cancel(); });
    expect(probe.state).toEqual(AT_REST);
    expect(read('App.js').match(/\n\s+pickCancelsTo,\n/g)).toHaveLength(1);
  });

  test('leaving Discover by another tab ends it too', () => {
    const probe = start();
    search();
    act(() => { probe.goTo('home', 'main'); });
    expect(probe.state).toEqual({ ...AT_REST, currentTab: 'home', currentScreen: 'main' });
    act(() => { probe.goTo('chat', 'chatDetail'); });
    changeTheVenue(probe);
    expect(probe.plan.venue).toBe('Pier 9');
    expect(probe.log).toEqual([]);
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
