/** The last step of Start a Flock: where its doors go. */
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
