/**
 * suggestedVenues comes off popularVenues, and App.js's loadPopularVenues opens with `if
 * (!userLocation) return;`.
 */

const React = require('react');
const { render, screen, fireEvent } = require('@testing-library/react');

// The screen imports these at module scope. None is under test and both reach
// the network or the socket.
jest.mock('../services/api', () => ({
  __esModule: true,
  // The chat header's offline read (api.js isOffline). Online here.
  isOffline: jest.fn(() => false),
  sendFriendRequest: jest.fn(),
  trackDmVenueVote: jest.fn(),
  getDmMessageImage: jest.fn(),
}));
jest.mock('../services/socket', () => ({
  __esModule: true,
  dmReact: jest.fn(),
  dmRemoveReact: jest.fn(),
  dmStopSharingLocation: jest.fn(),
  dmVoteVenue: jest.fn(),
  getSocket: jest.fn(() => ({ connected: true })),
}));

const DmDetail = require('../screens/DmDetail').default;

const COLORS = {
  navy: '#0d2847', navyBg: '#0d2847', navyMid: '#1b4a7a', navyMidBg: '#1b4a7a',
  steel: '#3d6b96', cream: '#f0ead8', creamDark: '#d9d0b8', red: '#b91c1c',
  redText: '#b91c1c', amber: '#f59e0b', amberText: '#92400e',
  textSecondary: '#5b6b7c', textTertiary: '#8a97a5',
};

const DM = { id: 7, userId: 7, name: 'Sam Diaz', profile_image_url: null, messages: [] };

/**
 * Every name the screen destructures, so a branch is never taken because a prop arrived
 * undefined by accident.
 */
function dmProps(over = {}) {
  const fn = () => jest.fn();
  return {
    // App.js module scope, shared with other screens.
    ChatSkeleton: () => null,
    DM_PAGE_SIZE: 50,
    DialogBehavior: () => null,
    SearchInputLocal: () => null,
    VenueCard: () => null,
    colorsLight: COLORS,
    messagePreview: () => '',
    oldestServerId: () => null,
    onVenuePhotoError: fn(),
    resolveVenuePhoto: () => null,
    // FlockAppInner state, setters and handlers.
    allVenues: [],
    authUser: { id: 1, name: 'Alex' },
    chatInputHasText: false,
    colors: COLORS,
    confirmClick: fn(),
    currentScreen: 'dmDetail',
    deletedDmUserIds: [],
    dmAtTop: false,
    dmBlocked: false,
    dmFirstMessageAsks: false,
    dmChatSearch: '',
    dmChatSearchRef: { current: null },
    dmGalleryInputRef: { current: null },
    dmIsTyping: false,
    dmMemberLocation: null,
    dmMessagesLoading: false,
    dmMessagesError: '',
    reloadDmMessages: jest.fn(),
    dmNotConnected: false,
    dmPendingImage: null,
    dmPinnedVenue: null,
    // Take the pin down. PinStrip draws its Unpin item only when handed a
    // callback, so this is what makes the control exist at all.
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
    // Null is "a real location produced this list"; the fallback wording is
    // exercised where the fallback lives.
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

const HAS_LOCATION = { latitude: 40.6, longitude: -75.4 };

// The props list cannot silently fall behind the screen.

describe('the harness above covers the screen it renders', () => {
  test('every prop the screen destructures is supplied here', () => {
    const fs = require('fs');
    const path = require('path');
    const parser = require('@babel/parser');
    const traverse = require('@babel/traverse').default;

    const src = fs.readFileSync(path.join(__dirname, '..', 'screens', 'DmDetail.js'), 'utf8');
    const ast = parser.parse(src, {
      sourceType: 'module',
      plugins: ['jsx', 'classProperties', 'optionalChaining', 'nullishCoalescingOperator', 'objectRestSpread', 'dynamicImport'],
    });

    let declared = null;
    traverse(ast, {
      ExportDefaultDeclaration(p) {
        const params = p.node.declaration?.params || [];
        if (params[0]?.type !== 'ObjectPattern') return;
        declared = params[0].properties.map((prop) => prop.key.name);
      },
    });
    expect(Array.isArray(declared)).toBe(true);

    const supplied = new Set(Object.keys(dmProps()));
    expect(declared.filter((name) => !supplied.has(name))).toEqual([]);
  });
});


describe('the DM vote panel with nothing to vote on', () => {
  const openPanel = (over) => dmProps({ showDmVotePanel: true, ...over });

  test('with a location on record, the old copy is still the right copy', () => {
    // A coordinate exists and the nearby list came back empty, so nobody having
    // voted really is the whole story and suggesting one is a real next step.
    render(React.createElement(DmDetail, openPanel({ userLocation: HAS_LOCATION })));
    expect(screen.getByText(/be the first to suggest a venue/i)).toBeTruthy();
    expect(screen.queryByText(/needs your location/i)).toBeNull();
  });

  test('with no location, it names the reason instead of an action with nothing behind it', () => {
    render(React.createElement(DmDetail, openPanel()));
    expect(screen.getByText(/Flock needs your location/i)).toBeTruthy();
    expect(screen.queryByText(/be the first to suggest a venue/i)).toBeNull();
  });

  test('and offers the door that actually fills the list', () => {
    const p = openPanel();
    render(React.createElement(DmDetail, p));
    const btn = screen.getByRole('button', { name: /browse venues on discover/i });
    btn.click();
    // The same handoff the header's Add a Venue button uses, so a venue picked
    // over there pins back to THIS conversation rather than to a flock.
    expect(p.setPickingVenueForDm).toHaveBeenCalledWith(true);
    expect(p.setPickingVenueForCreate).toHaveBeenCalledWith(true);
    expect(p.setCurrentTab).toHaveBeenCalledWith('explore');
  });

  test('a failed votes read still speaks for itself, not for the location', () => {
    // dmVenueVotesError already suppresses this whole block.
    render(React.createElement(DmDetail, openPanel({ dmVenueVotesError: 'Votes did not load.' })));
    expect(screen.queryByText(/be the first to suggest a venue/i)).toBeNull();
    expect(screen.queryByText(/Flock needs your location/i)).toBeNull();
  });
});

// The Share a Venue sheet, the only other door the panel offers.

describe('the DM Share a venue sheet with an empty list', () => {
  const openSheet = (over) => dmProps({ showDmVenueSearch: true, ...over });

  test('with a location, an empty list does mean venue search is down', () => {
    render(React.createElement(DmDetail, openSheet({ userLocation: HAS_LOCATION })));
    expect(screen.getByText(/venue search is unavailable/i)).toBeTruthy();
  });

  test('with no location, it stops calling a working feature broken', () => {
    render(React.createElement(DmDetail, openSheet()));
    expect(screen.getByText(/doesn't have your location/i)).toBeTruthy();
    expect(screen.queryByText(/unavailable/i)).toBeNull();
  });

  test('with no location, Search for a place opens Discover to pick one for this DM', () => {
    const props = openSheet();
    render(React.createElement(DmDetail, props));
    fireEvent.click(screen.getByRole('button', { name: 'Search for a place' }));
    expect(props.setShowDmVenueSearch).toHaveBeenCalledWith(false);
    expect(props.setPickingVenueForDm).toHaveBeenCalledWith(true);
    expect(props.setPickingVenueForCreate).toHaveBeenCalledWith(true);
    expect(props.setCurrentTab).toHaveBeenCalledWith('explore');
  });

  test('with a location and nothing listed, search is down too, so the sheet only closes', () => {
    render(React.createElement(DmDetail, openSheet({ userLocation: HAS_LOCATION })));
    expect(screen.queryByRole('button', { name: 'Search for a place' })).toBeNull();
  });

  test('a plan chat offers the same search, picking a place for that plan', () => {
    const CHAT = require('fs').readFileSync(require('path').join(__dirname, '..', 'screens', 'ChatDetail.js'), 'utf8');
    expect(CHAT).toContain("onClick={() => { leaveChatScreen(); setShowVenueShareModal(false); setPickingVenueForCreate(true); setPickingVenueForFlockId(flock.id, { suggests: true }); setCurrentTab('explore'); setCurrentScreen('main'); }}");
    expect(CHAT).toContain("No places to list yet, because Flock doesn't have your location. Search for one instead.");
  });
});

// Six claims, and the last three are defects and not preferences.

const THREAD = (messages) => ({ ...DM, messages });

describe('the DM stream through the chat module', () => {
  test('an empty thread still invites the first message', () => {
    render(React.createElement(DmDetail, dmProps()));
    expect(screen.getByText('Say hi to start the conversation.')).toBeTruthy();
  });

  test('with somebody who is not a friend, it says what the first message does', () => {
    render(React.createElement(DmDetail, dmProps({ dmFirstMessageAsks: true })));
    expect(screen.getByText('Your first message goes with a friend request.')).toBeTruthy();
    expect(screen.queryByText('Say hi to start the conversation.')).toBeNull();
  });

  test('a message waiting on a friend request says so, and the box waits with it', () => {
    const waiting = { id: 'temp-1', sender: 'You', senderId: 1, text: 'hi Sam', sentAt: '2026-12-16T18:00:00Z', waiting: true };
    const { unmount } = render(React.createElement(DmDetail, dmProps({ selectedDm: THREAD([waiting]), dmNotConnected: { 7: true } })));
    expect(screen.getByText('Sent with your friend request')).toBeTruthy();
    expect(screen.getByText(`You can write more once ${DM.name} accepts your friend request.`)).toBeTruthy();
    expect(screen.getByRole('textbox', { name: /^Message / }).disabled).toBe(true);
    // The standing notice is about a message that went nowhere. This one did not.
    expect(screen.queryByText(/You are not connected to/)).toBeNull();
    unmount();
    render(React.createElement(DmDetail, dmProps({ selectedDm: THREAD([{ ...waiting, id: 41, waiting: false, status: 'sent' }]) })));
    expect(screen.getByText('Sent')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: /^Message / }).disabled).toBe(false);
  });

  test('a blocked pair is told its history is gone, not that it is new', () => {
    render(React.createElement(DmDetail, dmProps({ dmBlocked: { 7: true } })));
    expect(screen.getByText('These messages are not available.')).toBeTruthy();
    expect(screen.queryByText('Say hi to start the conversation.')).toBeNull();
  });

  test('a search counts its matches and marks them inside the message', () => {
    const { container } = render(React.createElement(DmDetail, dmProps({
      selectedDm: THREAD([
        { id: 1, sender: 'Sam Diaz', senderId: 7, text: 'pizza at eight?', sentAt: '2026-09-05T18:00:00Z' },
        { id: 2, sender: 'You', senderId: 1, text: 'on my way', sentAt: '2026-09-05T18:01:00Z' },
      ]),
      showDmChatSearch: true,
      dmChatSearch: 'pizza',
    })));
    expect(screen.getByText(/1 matching messages/)).toBeTruthy();
    // The unmatched row is filtered out, and the match itself is highlighted
    // in place rather than the whole message being recoloured.
    expect(screen.queryByText('on my way')).toBeNull();
    const marks = [...container.querySelectorAll('mark')].map((el) => el.textContent);
    expect(marks).toEqual(['pizza']);
  });

  test('a search that matches nothing says so', () => {
    render(React.createElement(DmDetail, dmProps({
      selectedDm: THREAD([{ id: 1, sender: 'Sam Diaz', senderId: 7, text: 'pizza at eight?', sentAt: '2026-09-05T18:00:00Z' }]),
      showDmChatSearch: true,
      dmChatSearch: 'tacos',
    })));
    expect(screen.getByText('No messages match "tacos"')).toBeTruthy();
    expect(screen.queryByText(/matching messages/)).toBeNull();
  });

  test('every message in flight says so, not just the newest one', () => {
    // Two sends on a slow network, neither acknowledged. The second one is not
    // more in flight than the first.
    render(React.createElement(DmDetail, dmProps({
      selectedDm: THREAD([
        { id: 1, sender: 'Sam Diaz', senderId: 7, text: 'here yet?', sentAt: '2026-09-05T18:00:00Z' },
        { id: 'temp-1', sender: 'You', senderId: 1, text: 'omw', pending: true, sentAt: '2026-09-05T18:01:00Z' },
        { id: 'temp-2', sender: 'You', senderId: 1, text: 'two mins', pending: true, sentAt: '2026-09-05T18:01:30Z' },
      ]),
    })));
    expect(screen.getAllByText('Sending')).toHaveLength(2);
  });

  test('a search cannot move Sending onto a row that already landed', () => {
    // The row still on the wire is not the last own row here, and a filtered list makes
    // that ordinary rather than rare.
    const { container } = render(React.createElement(DmDetail, dmProps({
      selectedDm: THREAD([
        { id: 'temp-1', sender: 'You', senderId: 1, text: 'pizza soon', pending: true, sentAt: '2026-09-05T18:00:00Z' },
        { id: 9, sender: 'You', senderId: 1, text: 'pizza later', sentAt: '2026-09-05T18:01:00Z' },
      ]),
      showDmChatSearch: true,
      dmChatSearch: 'pizza',
    })));
    const sending = screen.getAllByText('Sending');
    expect(sending).toHaveLength(1);
    const inFlight = container.querySelectorAll('.chat-swipe');
    const owner = [...inFlight].find((row) => row.contains(sending[0]));
    expect(owner).toBeTruthy();
    expect(owner.textContent).toContain('pizza soon');
    expect(owner.textContent).not.toContain('pizza later');
  });

  test('a shared venue card draws no caption line, search running or not', () => {
    const card = {
      id: 3,
      sender: 'You',
      senderId: 1,
      text: 'Check out Kome!',
      message_type: 'venue_card',
      venue_data: { name: 'Kome', addr: '10 Main St', place_id: 'p1' },
      sentAt: '2026-09-05T18:00:00Z',
    };
    const plain = render(React.createElement(DmDetail, dmProps({ selectedDm: THREAD([card]) })));
    expect(screen.getByText('Kome')).toBeTruthy();
    expect(screen.queryByText(/check out/i)).toBeNull();
    plain.unmount();

    // The search path took the caption from the shell's own copy, so the line
    // the blanking had just removed came back under the card, highlighted.
    const searched = render(React.createElement(DmDetail, dmProps({
      selectedDm: THREAD([card]),
      showDmChatSearch: true,
      dmChatSearch: 'check out',
    })));
    expect(screen.getByText('Kome')).toBeTruthy();
    expect(screen.queryByText(/check out/i)).toBeNull();
    expect(searched.container.querySelectorAll('mark')).toHaveLength(0);
  });

  test('scrolling the thread leaves the composer focused', () => {
    const { container } = render(React.createElement(DmDetail, dmProps({
      selectedDm: THREAD([{ id: 1, sender: 'Sam Diaz', senderId: 7, text: 'here yet?', sentAt: '2026-09-05T18:00:00Z' }]),
    })));
    const field = container.querySelector('.chat-composer-field');
    expect(field).toBeTruthy();
    field.focus();
    expect(document.activeElement).toBe(field);
    const scroller = container.querySelector('.chat-scroller');
    expect(scroller).toBeTruthy();
    fireEvent.scroll(scroller);
    expect(document.activeElement).toBe(field);
  });
});

// The header's "offline" IS api.js isOffline(), the answer request() acts on.
describe('the DM header takes offline from api.js', () => {
  const apiModule = require('../services/api');
  const socketModule = require('../services/socket');
  afterEach(() => {
    apiModule.isOffline.mockImplementation(() => false);
    socketModule.getSocket.mockImplementation(() => ({ connected: true }));
  });

  test('when api.js says the device is offline, so does the header', () => {
    socketModule.getSocket.mockImplementation(() => ({ connected: false }));
    apiModule.isOffline.mockImplementation(() => true);
    render(React.createElement(DmDetail, dmProps()));
    expect(screen.getByText('You are offline')).toBeTruthy();
  });

  test('connected, it says nothing: "online" under their name read as them', () => {
    socketModule.getSocket.mockImplementation(() => ({ connected: true }));
    render(React.createElement(DmDetail, dmProps()));
    expect(screen.queryByText(/online|offline|reconnecting/i)).toBeNull();
  });

  test('a navigator.onLine stuck at false that the gate has disproved reads reconnecting', () => {
    socketModule.getSocket.mockImplementation(() => ({ connected: false }));
    const spy = jest.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      render(React.createElement(DmDetail, dmProps()));
      expect(screen.getByText('reconnecting...')).toBeTruthy();
      expect(screen.queryByText(/offline/i)).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });
});
