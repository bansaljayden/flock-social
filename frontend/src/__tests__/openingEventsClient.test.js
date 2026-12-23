/** index.js asks for services/api.js only on the routes that send one of its opening events. */

process.env.REACT_APP_POSTHOG_KEY = 'phc_opening_events_test';
// jsdom's origin is http://localhost, which index.js refuses to report from.
process.env.REACT_APP_POSTHOG_ALLOW_LOCAL = 'true';

jest.mock('react-dom/client', () => ({
  createRoot: () => ({ render: () => {} }),
}));

let mockClientLoads = 0;
const mockTrackAppOpened = jest.fn();
const mockTrackInviteLinkOpened = jest.fn();
jest.mock('../services/api', () => {
  mockClientLoads += 1;
  return { trackAppOpened: mockTrackAppOpened, trackInviteLinkOpened: mockTrackInviteLinkOpened };
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function boot(path) {
  jest.resetModules();
  mockClientLoads = 0;
  mockTrackAppOpened.mockClear();
  mockTrackInviteLinkOpened.mockClear();
  window.history.pushState({}, '', path);
  require('../index');
  // The event waits for the page's load, then for the client's own chunk.
  for (let i = 0; i < 5; i += 1) await flush();
}

beforeEach(() => { localStorage.clear(); });
afterAll(() => { window.history.pushState({}, '', '/'); });

test.each([
  ['the home page', '/'],
  ['the start form', '/start'],
  ["a venue's link", '/plan/ChIJFUTkSAAvxIkR_Ns7sFOyMBg'],
  ['a legal page', '/privacy'],
  ['a wrong address', '/no-such-page'],
])('%s does not ask for the client', async (_label, path) => {
  await boot(path);
  expect(mockClientLoads).toBe(0);
});

test.each([
  ['an invite link', '/i/abcdefgh123', true],
  ['the link of a plan started on the website', `/w/${'k'.repeat(12)}`, true],
  ['an invite link with its token cut off', '/i', false],
])('%s asks for it and sends the link-opened event', async (_label, path, hasToken) => {
  await boot(path);
  expect(mockClientLoads).toBe(1);
  expect(mockTrackInviteLinkOpened.mock.calls).toEqual([[hasToken]]);
  expect(mockTrackAppOpened).not.toHaveBeenCalled();
});

test.each([
  ['the app', '/app'],
  ['the sign-up screen', '/signup'],
])('%s asks for it and sends the app-opened event', async (_label, path) => {
  await boot(path);
  expect(mockClientLoads).toBe(1);
  expect(mockTrackAppOpened.mock.calls).toEqual([['web']]);
  expect(mockTrackInviteLinkOpened).not.toHaveBeenCalled();
});
