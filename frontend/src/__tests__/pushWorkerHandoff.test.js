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

test('the app says it is listening, and an SOS handed over then becomes the alarm', async () => {
  const nav = startApp();
  await Promise.resolve();
  expect(active.postMessage).toHaveBeenCalledWith({ type: 'FLOCK_APP_READY' });
  deliver({ data: { type: 'NOTIFICATION_CLICK', url: '/app', data: { type: 'safety_alert', fromUserId: '4', fromUserName: 'Ava', latitude: '40.6', longitude: '-75.4', toUserId: '1' } } });
  expect(nav.peekPendingNavigation()).toMatchObject({ screen: 'safety', userId: 4, name: 'Ava', lat: 40.6, lng: -75.4 });
});
