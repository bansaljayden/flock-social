/**
 * The analytics switch that moves on the tap is in usageAnalyticsSwitch.test.js and the
 * Pro row's cancel in purchaseSurfacesTruth.test.js.
 */
const React = require('react');
const fs = require('fs');
const path = require('path');
const { render, screen, fireEvent, act } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  deleteAccount: jest.fn(),
  trackNotificationPermission: jest.fn(),
  updatePaymentMethods: jest.fn(),
  logoutAll: jest.fn(),
  currentAccount: jest.fn(),
  getCurrentUser: jest.fn(),
  clearLocalSession: jest.fn(),
  getProStatus: jest.fn(),
  openProPortal: jest.fn(),
  cancelProSubscription: jest.fn(),
  resumeProSubscription: jest.fn(),
  getAnalyticsChoice: jest.fn(),
  setAnalyticsChoice: jest.fn(),
  knownAnalyticsChoice: jest.fn(),
  userMessage: jest.requireActual('../services/api').userMessage,
}));
jest.mock('../services/firebase', () => ({
  getNotificationStatus: jest.fn(),
  requestNotificationPermission: jest.fn(),
  // This device holds no registered token, so a grant alone is not set up.
  pushSetupStatus: (permission) => (permission === 'granted' ? 'default' : permission),
}));
jest.mock('@react-oauth/google', () => ({
  useGoogleLogin: () => () => {},
  GoogleOAuthProvider: ({ children }) => children,
}));
jest.mock('@capacitor-community/apple-sign-in', () => ({
  SignInWithApple: { authorize: () => Promise.resolve({}) },
}));
jest.mock('@capgo/capacitor-social-login', () => ({
  SocialLogin: { initialize: () => Promise.resolve(), login: () => Promise.resolve({}) },
}));
jest.mock('../components/ui/BirdieBird', () => {
  const Stub = () => null;
  return { __esModule: true, default: Stub, BirdieStill: Stub, BirdNote: Stub, WARM_BIRD: {} };
});

const api = require('../services/api');
const firebase = require('../services/firebase');
const ProfileSettings = require('../screens/ProfileSettings').default;

const PROFILE_SRC = fs.readFileSync(path.join(__dirname, '..', 'screens', 'ProfileSettings.js'), 'utf8').replace(/\r\n/g, '\n');

const Toggle = ({ on, onChange, label }) => (
  React.createElement('button', { className: 'hit44', role: 'switch', 'aria-checked': !!on, 'aria-label': label, onClick: onChange })
);

const PARAMS = (() => {
  const start = PROFILE_SRC.indexOf('export default function ProfileSettings({');
  const block = PROFILE_SRC.slice(start, PROFILE_SRC.indexOf('}) {', start));
  return [...block.matchAll(/^\s+([A-Za-z_]\w*),/gm)].map((m) => m[1]);
})();
const COMPONENTS = new Set(['DialogBehavior', 'ListSkeleton', 'SearchInputLocal', 'BottomNav', 'SafetyButton']);
const ARRAYS = new Set(['blockedUsers', 'flocks', 'pendingRequests', 'trustedContacts', 'userInterests', 'suggestedInterests']);
function props(over = {}) {
  const out = {};
  for (const name of PARAMS) {
    if (COMPONENTS.has(name)) out[name] = () => null;
    else if (ARRAYS.has(name)) out[name] = [];
    else if (name === 'showToast' || /^(set|handle|load|on[A-Z]|toggle|switch|confirm|open|needs|session|answer)/.test(name)) out[name] = jest.fn();
    else out[name] = undefined;
  }
  return {
    ...out,
    Toggle,
    colors: { navy: '#16283d', redText: '#b91c1c' },
    styles: { card: {}, input: {}, gradientButton: {} },
    entitlements: {},
    PROFILE_SUBSCREEN_TITLES: {},
    deleteAlertRef: React.createRef(),
    newContact: {},
    profileScreen: 'main',
    authUser: { id: 42, name: 'Ren' },
    sessionEndCopy: (reason) => `ended: ${reason}`,
    needsEmailVerification: () => false,
    ...over,
  };
}

// react-scripts resets every mock between tests, so the answers go in here.
beforeEach(() => {
  process.env.REACT_APP_PURCHASES = 'off'; // no Pro row, nothing else fetching
  api.getProStatus.mockResolvedValue({});
  api.knownAnalyticsChoice.mockReturnValue(null);
  api.getAnalyticsChoice.mockResolvedValue({ optOut: false });
  api.currentAccount.mockReturnValue('42');
});
afterEach(() => {
  delete process.env.REACT_APP_PURCHASES;
  delete window.Capacitor;
});

// The row says On and nothing more; the denied note, which is the only way back from a
// refusal, stays (notificationSettingsTruth.test.js).
describe('push notifications that are on', () => {
  test('inside the app the row says On, with no line under it', async () => {
    window.Capacitor = { isNativePlatform: () => true };
    render(React.createElement(ProfileSettings, props({ notifStatus: 'granted' })));
    await act(async () => {});
    expect(screen.getByText('On')).toBeTruthy();
    expect(screen.queryByText(/Turn them off/)).toBeNull();
  });

  test('on the web the same', async () => {
    render(React.createElement(ProfileSettings, props({ notifStatus: 'granted' })));
    await act(async () => {});
    expect(screen.getByText('On')).toBeTruthy();
    expect(screen.queryByText(/Turn them off/)).toBeNull();
  });

  test('a row that is not on yet says nothing about turning them off', async () => {
    render(React.createElement(ProfileSettings, props({ notifStatus: 'default' })));
    await act(async () => {});
    expect(screen.queryByText(/Turn them off/)).toBeNull();
  });

  // Brave: the permission is granted and every FCM getToken fails, so Set up gets no
  // token back.
  test('a browser that said yes but could not register keeps Set up and never reads On', async () => {
    firebase.getNotificationStatus.mockReturnValue('granted');
    firebase.requestNotificationPermission.mockResolvedValue(null);
    const p = props({ notifStatus: 'default' });
    const { rerender } = render(React.createElement(ProfileSettings, p));
    await act(async () => {});
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Set up' })); });
    expect(p.showToast).toHaveBeenCalledWith("Notifications aren't on. Check your device settings.", 'error');
    expect(p.setNotifStatus).not.toHaveBeenCalledWith('granted');
    expect(p.setNotifStatus).toHaveBeenCalledWith('default');
    rerender(React.createElement(ProfileSettings, { ...p, notifStatus: p.setNotifStatus.mock.calls[0][0] }));
    await act(async () => {});
    expect(screen.getByRole('button', { name: 'Set up' })).toBeTruthy();
    expect(screen.queryByText('On')).toBeNull();
    expect(screen.queryByText(/Turn them off/)).toBeNull();
  });
});

describe('push Set up', () => {
  test('says it is setting up from the tap, one tap is one ask, and a yes is confirmed', async () => {
    let answer;
    firebase.requestNotificationPermission.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    const p = props({ notifStatus: 'default' });
    render(React.createElement(ProfileSettings, p));
    await act(async () => {});
    const button = screen.getByRole('button', { name: 'Set up' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(firebase.requestNotificationPermission).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(true);
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button.textContent).toBe('Setting up…');
    // No consent word: the phone's own prompt is up while this label shows.
    expect(button.textContent).not.toMatch(/Allow|Enable|Turn on/);
    expect(p.showToast).not.toHaveBeenCalled();
    await act(async () => { answer('push-token'); });
    expect(api.trackNotificationPermission).toHaveBeenCalledWith('granted', 'settings');
    expect(p.setNotifStatus).toHaveBeenCalledWith('granted');
    expect(p.showToast).toHaveBeenCalledWith('Notifications are on.');
  });

  test('a failed ask keeps the error toast and gives the button back', async () => {
    firebase.requestNotificationPermission.mockRejectedValue(new Error('no registration'));
    const p = props({ notifStatus: 'default' });
    render(React.createElement(ProfileSettings, p));
    await act(async () => {});
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Set up' })); });
    expect(p.showToast).toHaveBeenCalledWith("Notifications aren't on. Check your device settings.", 'error');
    expect(p.showToast).not.toHaveBeenCalledWith('Notifications are on.');
    const button = screen.getByRole('button', { name: 'Set up' });
    expect(button.disabled).toBe(false);
    expect(button).not.toHaveAttribute('aria-busy');
  });
});

describe('Sign out everywhere', () => {
  test('says it is signing out from the tap, and one tap is one request', async () => {
    let answer;
    api.logoutAll.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    const p = props();
    render(React.createElement(ProfileSettings, p));
    await act(async () => {});
    const button = screen.getByRole('button', { name: 'Sign out everywhere' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(api.logoutAll).toHaveBeenCalledTimes(1);
    expect(api.logoutAll).toHaveBeenCalledWith({ account: '42' });
    expect(button.disabled).toBe(true);
    expect(button.textContent).toContain('Signing out…');
    await act(async () => { answer({}); });
    expect(p.onLogout).toHaveBeenCalledWith('ended: signed_out_everywhere');
  });

  test('a failed server call still signs this phone out, and says it was this phone only', async () => {
    api.logoutAll.mockRejectedValue(new Error('offline'));
    const p = props();
    render(React.createElement(ProfileSettings, p));
    await act(async () => {});
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sign out everywhere' })); });
    expect(p.onLogout).toHaveBeenCalledWith('ended: signed_out_here_only');
  });
});
