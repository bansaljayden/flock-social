/**
 * The step after a plan is made names the friends who were invited with it, and offers the link
 * for anyone else.
 */

const React = require('react');
const { render, screen, fireEvent, cleanup, act } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  createFlock: jest.fn(),
  createFlockInviteLink: jest.fn(),
  sendMessage: jest.fn(),
  userMessage: (err, fallback) => fallback,
}));
jest.mock('../services/haptics', () => ({ hapticSuccess: jest.fn(), hapticSelection: jest.fn() }));
jest.mock('../components/ui/BirdieBird', () => {
  const Stub = () => null;
  return { __esModule: true, default: Stub, BirdieStill: Stub, BirdNote: Stub, WARM_BIRD: {} };
});

const CreateScreen = require('../screens/CreateScreen').default;

const { resolveEventTime } = require('../lib/planTime');

const ANA = { id: 2, name: 'Ana Ruiz' };
const BEN = { id: 3, name: 'Ben' };
const props = (overrides) => createProps({
  resolveEventTime, flockDate: 'Tonight', flockTime: '8 PM', flockFriends: [ANA, BEN], flockName: 'Bowling',
  ...overrides,
});

// Sunday 20 December 2026, 7 PM on this machine's clock.
const SUNDAY_EVENING = new Date(2026, 11, 20, 19, 0);

beforeEach(() => {
  jest.useFakeTimers('modern');
  jest.setSystemTime(SUNDAY_EVENING);
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

const api = require('../services/api');
const { createProps } = require('./helpers/screenProps.cjs');

async function make(resp, over = {}) {
  api.createFlock.mockResolvedValue(resp);
  api.createFlockInviteLink.mockReturnValue(new Promise(() => {}));
  render(React.createElement(CreateScreen, props(over)));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Create flock/ })); });
}
const FLOCK = { id: 5, name: 'Bowling', creator_id: 1, event_time: '2026-12-20T20:00:00' };

describe('the made step', () => {
  test('names the friends the server took an invite for', async () => {
    await make({ flock: FLOCK, invited_user_ids: [2, 3] });
    expect(screen.getByText('Ana Ruiz and Ben are invited. Send the link to anyone else.')).toBeTruthy();
    expect(screen.queryByText('Now put it where your friends already are.')).toBeNull();
  });

  test('leaves out a friend whose invite did not go through', async () => {
    await make({ flock: FLOCK, invited_user_ids: [3] });
    expect(screen.getByText('Ben is invited. Send the link to anyone else.')).toBeTruthy();
  });

  test('with nobody invited, asks for the link as before', async () => {
    await make({ flock: FLOCK, invited_user_ids: [] }, { flockFriends: [] });
    expect(screen.getByText('Now put it where your friends already are.')).toBeTruthy();
  });

  test('a long list stops at three names', async () => {
    const five = [ANA, BEN, { id: 4, name: 'Cal' }, { id: 6, name: 'Dee' }, { id: 7, name: 'Eli' }];
    await make({ flock: FLOCK, invited_user_ids: [2, 3, 4, 6, 7] }, { flockFriends: five });
    expect(screen.getByText('Ana Ruiz, Ben, Cal and 2 more are invited. Send the link to anyone else.')).toBeTruthy();
  });
});
