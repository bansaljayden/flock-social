/** The last step of Start a Flock: where its doors go, and the words it shares. */
const React = require('react');
const { render, screen, fireEvent, act } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  createFlock: jest.fn(),
  createFlockInviteLink: jest.fn(),
  sendMessage: jest.fn(),
  userMessage: (err, fallback) => fallback,
}));
jest.mock('../services/haptics', () => ({ hapticSuccess: jest.fn() }));
jest.mock('../components/ui/BirdieBird', () => require('./helpers/tools.cjs').birdStub());

const api = require('../services/api');
const CreateScreen = require('../screens/CreateScreen').default;
const { createProps } = require('./helpers/screenProps.cjs');

const LINK = 'https://flock.test/i/abc';
const FRIENDS = [{ id: 2, name: 'Ana' }, { id: 3, name: 'Ben' }];

// Makes the plan and stops on the made step.
async function madeStep(over) {
  api.createFlock.mockResolvedValue({ flock: { id: 77, name: 'Friday', creator_id: 1, event_time: '2026-11-06T20:00:00Z' }, invited_user_ids: [2, 3] });
  api.createFlockInviteLink.mockResolvedValue({ url: LINK });
  const p = createProps({
    resolveEventTime: () => new Date('2026-11-06T20:00:00Z'), flockDate: 'today', flockTime: '20:00', flockFriends: FRIENDS, flockName: 'Friday', ...over,
  });
  render(React.createElement(CreateScreen, p));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Create flock/ })); });
  expect(screen.getByText('Friday is made.')).toBeTruthy();
  return p;
}

test('Escape on the made step goes where its other doors go, to the chat', async () => {
  // Stands in for App.js's DialogBehavior, which the screen is handed.
  const DialogBehavior = ({ onClose }) => {
    React.useEffect(() => {
      const onKey = (e) => { if (e.key === 'Escape') onClose(); };
      window.addEventListener('keydown', onKey);
      return () => window.removeEventListener('keydown', onKey);
    });
    return null;
  };
  const p = await madeStep({ DialogBehavior });
  expect(p.setCurrentScreen).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(p.setCurrentScreen.mock.calls).toEqual([['chatDetail']]);
});

describe('the share text is one line: the name, the time only when one is set, and what the link does', () => {
  // jsdom has no share sheet, so each case gives the browser its own.
  const shared = async (time) => {
    const share = jest.fn(() => Promise.resolve());
    Object.defineProperty(window.navigator, 'share', { configurable: true, value: share });
    await madeStep({ formatEventTime: () => time });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Send the link/ })); });
    delete window.navigator.share;
    return share.mock.calls;
  };

  test('a plan with a time says it', async () => {
    expect(await shared('Fri 8:00 PM')).toEqual([[{ title: 'Friday', text: "Friday, Fri 8:00 PM. Say if you're in, no app needed.", url: LINK }]]);
  });

  test('a plan with no time set is not shared as TBD', async () => {
    expect(await shared('TBD')).toEqual([[{ title: 'Friday', text: "Friday. Say if you're in, no app needed.", url: LINK }]]);
  });
});

test('a retry answered with a plan the list already holds shows it once', async () => {
  const p = await madeStep();
  const lists = p.setFlocks.mock.calls.map(([update]) => update([{ id: 5 }, { id: 77, name: 'Friday' }]));
  expect(lists[0].map((f) => f.id)).toEqual([5, 77]);
});
