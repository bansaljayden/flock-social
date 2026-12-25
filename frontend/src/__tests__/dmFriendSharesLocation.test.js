/** A friend's location share is said on the thread whether or not this person shares back. */

const React = require('react');
const { render, screen, fireEvent, within } = require('@testing-library/react');

// The screen imports these at module scope. None is under test and both reach
// the network or the socket.
jest.mock('../services/api', () => ({
  __esModule: true,
  isOffline: jest.fn(() => false),
  sendFriendRequest: jest.fn(),
  trackDmVenueVote: jest.fn(),
  getDmMessageImage: jest.fn(),
}));
jest.mock('../services/socket', () => ({
  __esModule: true,
  dmStopSharingLocation: jest.fn(),
  dmVoteVenue: jest.fn(),
  getSocket: jest.fn(() => ({ connected: true })),
}));

const DmDetail = require('../screens/DmDetail').default;
const socketMock = require('../services/socket');
const { dmDefaults } = require('./helpers/screenProps.cjs');

const COLORS = {
  navy: '#0d2847', navyBg: '#0d2847', navyMid: '#1b4a7a', navyMidBg: '#1b4a7a',
  steel: '#3d6b96', cream: '#f0ead8', creamDark: '#d9d0b8', red: '#b91c1c',
  redText: '#b91c1c', amber: '#f59e0b', amberText: '#92400e',
  textSecondary: '#5b6b7c', textTertiary: '#8a97a5',
};

const DM = { id: 7, userId: 7, name: 'Sam Diaz', profile_image_url: null, messages: [] };
const THEIR_PIN = { lat: 40.6, lng: -75.4, name: 'Sam Diaz', timestamp: 1 };

function dmProps(over = {}) {
  return {
    ...dmDefaults(),
    colorsLight: COLORS,
    colors: COLORS,
    selectedDm: DM,
    ...over,
  };
}

const theirLine = () => screen.queryByText('Sam Diaz is sharing their location');
const ownLine = () => screen.queryByText('Sharing your location with Sam Diaz');
const tooLine = () => screen.queryByText('Sam Diaz sharing too');

beforeEach(() => {
  socketMock.dmStopSharingLocation.mockClear();
});

describe("a friend's shared location in a direct message thread", () => {
  test('is said to someone who is not sharing, with nothing of theirs to stop', () => {
    render(React.createElement(DmDetail, dmProps({ dmMemberLocation: THEIR_PIN })));
    expect(theirLine()).not.toBeNull();
    expect(ownLine()).toBeNull();
    expect(tooLine()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  });

  test('is not said while nobody is sharing', () => {
    render(React.createElement(DmDetail, dmProps()));
    expect(theirLine()).toBeNull();
    expect(ownLine()).toBeNull();
  });

  test('this person sharing alone reads as before, and Stop ends it', () => {
    const p = dmProps({ dmSharingLocation: 7 });
    render(React.createElement(DmDetail, p));
    expect(theirLine()).toBeNull();
    expect(tooLine()).toBeNull();
    fireEvent.click(within(ownLine().parentElement).getByRole('button', { name: 'Stop' }));
    expect(socketMock.dmStopSharingLocation).toHaveBeenCalledWith(7);
    expect(p.setDmSharingLocation).toHaveBeenCalledWith(null);
  });

  test('both sharing reads as before: one strip, theirs beside this person\'s, and Stop', () => {
    render(React.createElement(DmDetail, dmProps({ dmSharingLocation: 7, dmMemberLocation: THEIR_PIN })));
    const strip = ownLine().parentElement;
    expect(within(strip).getByText('Sam Diaz sharing too')).toBeTruthy();
    expect(within(strip).getByRole('button', { name: 'Stop' })).toBeTruthy();
    expect(theirLine()).toBeNull();
  });

  test.each(['in the strip', 'beside the composer'])("Stop %s ends this person's share and the friend's is still said", (where) => {
    const base = dmProps();
    // The thread with the two values its parent keeps, so a Stop can be followed to what shows next.
    function Thread() {
      const [dmSharingLocation, setDmSharingLocation] = React.useState(7);
      const [dmMemberLocation, setDmMemberLocation] = React.useState(THEIR_PIN);
      return React.createElement(DmDetail, { ...base, dmSharingLocation, setDmSharingLocation, dmMemberLocation, setDmMemberLocation });
    }
    render(React.createElement(Thread));
    const strip = ownLine().parentElement;
    const stops = screen.getAllByRole('button', { name: 'Stop' });
    expect(stops).toHaveLength(2);
    fireEvent.click(stops.find((button) => strip.contains(button) === (where === 'in the strip')));
    expect(socketMock.dmStopSharingLocation).toHaveBeenCalledWith(7);
    expect(ownLine()).toBeNull();
    expect(theirLine()).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  });
});
