// The app's half of what public/firebase-messaging-sw.js says to a window.

let deliver;
const active = { postMessage: jest.fn() };

function startApp() {
  jest.resetModules();
  jest.doMock('../services/api', () => ({ trackPushOpened: jest.fn() }));
  active.postMessage.mockClear();
  Object.defineProperty(window.navigator, 'serviceWorker', {
    configurable: true,
    value: {
      addEventListener: (type, fn) => { if (type === 'message') deliver = fn; },
      ready: Promise.resolve({ active }),
    },
  });
  const nav = require('../services/pushNavigation');
  nav.startPushNavigation();
  return nav;
}

afterEach(() => { delete window.navigator.serviceWorker; });

test('the app answers when the worker asks which window it is running in', () => {
  const nav = startApp();
  const port = { postMessage: jest.fn() };
  deliver({ data: { type: 'FLOCK_APP_PING' }, ports: [port] });
  expect(port.postMessage).toHaveBeenCalledTimes(1);
  expect(nav.peekPendingNavigation()).toBeNull();
});
