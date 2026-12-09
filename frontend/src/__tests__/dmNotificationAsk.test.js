/**
 * KNOW WHEN THEY ANSWER, IN A DIRECT MESSAGE THREAD.
 *
 * The app asked for notifications inside a plan's chat and in Settings, and
 * then on Add Friends while a sent request is waiting. Somebody who ACCEPTED
 * a request never sent one, so none of those reaches them until they are in a
 * plan with someone else. The first thing they wait on is a reply to a
 * message, so the same row is drawn under the header of the thread once they
 * have sent one.
 *
 * Rendered, on the same harness as dmVenueEmptyStates.test.js.
 *
 * HOW TO RUN
 *   cd frontend && CI=true npx react-scripts test dmNotificationAsk --watchAll=false
 */

const mockAskForNotifications = jest.fn();
const mockPermissionNow = jest.fn(() => 'default');
const mockCountPermission = jest.fn();

const React = require('react');
const { render, screen, fireEvent, act, within } = require('@testing-library/react');

// The screen imports these at module scope. None is under test and both reach
// the network or the socket.
jest.mock('../services/api', () => ({
  __esModule: true,
  // The chat header's offline read (api.js isOffline). Online here.
  isOffline: jest.fn(() => false),
  sendFriendRequest: jest.fn(),
  trackDmVenueVote: jest.fn(),
  getDmMessageImage: jest.fn(),
  trackNotificationPermission: (...a) => mockCountPermission(...a),
}));
// The row reaches the system prompt through services/firebase.js. Stood in
// for, so each test says what the phone answered.
jest.mock('../services/firebase', () => ({
  __esModule: true,
  requestNotificationPermission: (...a) => mockAskForNotifications(...a),
  getNotificationStatus: (...a) => mockPermissionNow(...a),
  pushSetupStatus: (status) => status,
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
 * Every name the screen destructures, so a branch is never taken because a
 * prop arrived undefined by accident. The test below this proves the list is
 * still complete against the screen's own parameter list.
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
    dmChatSearch: '',
    dmChatSearchRef: { current: null },
    dmGalleryInputRef: { current: null },
    dmIsTyping: false,
    dmMemberLocation: null,
    dmMessagesLoading: false,
    dmMessagesError: '',
    reloadDmMessages: jest.fn(),
    dmNavOpen: false,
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
    setDmNavOpen: fn(),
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

const fs = require('fs');
const path = require('path');
const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'screens', 'DmDetail.js'), 'utf8').replace(/\r\n/g, '\n');

const MINE = { id: 11, sender: 'You', text: 'Free tonight?', time: '9:14 PM' };
const THEIRS = { id: 12, sender: 'Sam', text: 'hey', time: '9:15 PM' };
const thread = (messages) => ({ selectedDm: { ...dmProps().selectedDm, messages } });
const asked = (over = {}) => dmProps({ notifStatus: 'default', ...thread([MINE]), ...over });
const row = () => screen.queryByText('Know when they answer');

beforeEach(() => {
  mockAskForNotifications.mockReset();
  mockPermissionNow.mockReset();
  mockPermissionNow.mockReturnValue('default');
  mockCountPermission.mockReset();
});

describe('the notifications row in a direct message thread', () => {
  test('is drawn once this person has sent a message, and says what it would tell them', () => {
    render(React.createElement(DmDetail, asked()));
    expect(row()).not.toBeNull();
    expect(screen.getByText('Flock can tell you when they reply here.')).toBeTruthy();
  });

  test('is not drawn in a thread they have only read, or an empty one', () => {
    const { unmount } = render(React.createElement(DmDetail, asked(thread([THEIRS]))));
    expect(row()).toBeNull();
    unmount();
    render(React.createElement(DmDetail, asked(thread([]))));
    expect(row()).toBeNull();
  });

  test('is not drawn once the phone has answered, once it was tapped, or where no reply can come', () => {
    const not = (over) => {
      const { unmount } = render(React.createElement(DmDetail, asked(over)));
      expect(row()).toBeNull();
      unmount();
    };
    not({ notifStatus: 'granted' });
    not({ notifStatus: 'denied' });
    not({ notifStatus: 'unsupported' });
    not({ notifAskDismissed: true });
    not({ dmBlocked: { 7: true } });
    not({ dmNotConnected: { 7: true } });
  });

  test('Continue is its one button, and the only thing that reaches the prompt', async () => {
    mockAskForNotifications.mockResolvedValue('a-device-token');
    const p = asked();
    render(React.createElement(DmDetail, p));
    expect(mockAskForNotifications).not.toHaveBeenCalled();
    const bar = row().parentElement.parentElement;
    const buttons = within(bar).getAllByRole('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0].textContent.trim()).toBe('Continue');

    await act(async () => { fireEvent.click(buttons[0]); });
    expect(mockAskForNotifications).toHaveBeenCalledTimes(1);
    // The tap is remembered whatever the phone answers.
    expect(p.dismissNotifAsk).toHaveBeenCalledTimes(1);
    expect(p.setNotifStatus).toHaveBeenCalledWith('granted');
    expect(p.showToast).toHaveBeenCalledWith('Notifications are on.');
    expect(mockCountPermission).toHaveBeenCalledWith('granted', 'dm');
  });

  test('a no, or a yes with no device behind it, is said as not on', async () => {
    mockAskForNotifications.mockResolvedValue(null);
    mockPermissionNow.mockReturnValue('denied');
    const p = asked();
    render(React.createElement(DmDetail, p));
    await act(async () => { fireEvent.click(within(row().parentElement.parentElement).getByRole('button')); });
    expect(p.setNotifStatus).toHaveBeenCalledWith('denied');
    expect(p.showToast).toHaveBeenCalledWith("Notifications aren't on. Check your device settings.", 'error');
    expect(mockCountPermission).toHaveBeenCalledWith('denied', 'dm');
  });

  test('a prompt that throws is said too, and nothing is left unhandled', async () => {
    mockAskForNotifications.mockRejectedValue(new Error('no plugin'));
    const p = asked();
    render(React.createElement(DmDetail, p));
    await act(async () => { fireEvent.click(within(row().parentElement.parentElement).getByRole('button')); });
    expect(p.showToast).toHaveBeenCalledWith("Notifications aren't on. Check your device settings.", 'error');
    expect(p.setNotifStatus).not.toHaveBeenCalled();
  });

  test('the prompt is reached from the tap and from nowhere else in the file', () => {
    const calls = SOURCE.match(/requestNotificationPermission\(\)/g) || [];
    expect(calls).toHaveLength(1);
    const at = SOURCE.indexOf('requestNotificationPermission()');
    expect(SOURCE.slice(Math.max(0, at - 200), at)).toMatch(/onClick=\{/);
  });
});
