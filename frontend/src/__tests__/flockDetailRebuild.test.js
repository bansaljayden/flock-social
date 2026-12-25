/** Chat's primary action is the Open Chat pill; the venue action is one quiet row. */

const React = require('react');
const { render, screen, fireEvent } = require('@testing-library/react');

jest.mock('../components/ui/MapsChooser', () => ({
  __esModule: true,
  default: () => null,
  openMapsChooser: jest.fn(() => true),
  closeMapsChooser: jest.fn(),
}));
jest.mock('../services/api', () => ({
  __esModule: true,
  submitVenueFeedback: jest.fn(),
  getTableSummaries: jest.fn(() => Promise.resolve({})),
  getTableSummary: jest.fn(() => Promise.resolve(null)),
  isLoggedIn: jest.fn(() => false),
}));

const FlockDetail = require('../screens/FlockDetail').default;
const { flockDetailProps } = require('./helpers/screenProps.cjs');

const AT = new Date(Date.now() + 2 * 24 * 3600 * 1000);
const HOST = 9;
const MEMBER = 11;

const plan = (extra = {}) => ({
  id: 52,
  name: 'Bowling',
  host: 'Casey Hart',
  creatorId: HOST,
  status: 'planning',
  venue: 'Strike & Spare Lanes',
  venueId: 'ChIJstrikeSpare01',
  eventTime: AT.toISOString(),
  time: 'Thu 8:00 PM',
  members: [{ id: HOST, name: 'Casey Hart', status: 'accepted' }],
  guests: [],
  votes: [],
  ...extra,
});

const props = (flock, me) => flockDetailProps(flock, {
  authUser: { id: me },
  resolveEventTime: () => new Date(AT),
  voteTotal: (v) => (v.voters || []).length,
});

it('one venue action row remains, with all three role-honest labels', () => {
  const host = render(<FlockDetail {...props(plan(), HOST)} />);
  expect(screen.getByRole('button', { name: /^Change the venue/ })).toBeInTheDocument();
  host.rerender(<FlockDetail {...props(plan({ venue: 'TBD', venueId: null }), HOST)} />);
  expect(screen.getByRole('button', { name: /^Pick a venue/ })).toBeInTheDocument();
  host.unmount();

  // Non-creators must keep the vote flow, not the creator-only picker.
  const p = props(plan(), MEMBER);
  render(<FlockDetail {...p} />);
  fireEvent.click(screen.getByRole('button', { name: /^Vote on venues/ }));
  expect(p.setCurrentScreen).toHaveBeenCalledWith('chatDetail');
  expect(p.setShowVotePanel).toHaveBeenCalledWith(true);
  expect(p.setPickingVenueForFlockId).not.toHaveBeenCalled();
});

it('justYou is derived from identity, not from count alone', () => {
  const host = render(<FlockDetail {...props(plan(), HOST)} />);
  expect(screen.getByText(/Just you so far/)).toBeInTheDocument();
  host.unmount();
  // A lone accepted member who is somebody else must not be told they are "you".
  render(<FlockDetail {...props(plan(), MEMBER)} />);
  expect(screen.queryByText(/Just you so far/)).toBeNull();
});
