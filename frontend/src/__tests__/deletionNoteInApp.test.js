const React = require('react');
const fs = require('fs');
const path = require('path');
const { render, screen, act } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  deleteAccount: jest.fn(),
  trackNotificationPermission: jest.fn(),
  updatePaymentMethods: jest.fn(),
  logoutAll: jest.fn(),
  getCurrentUser: jest.fn(),
  clearLocalSession: jest.fn(),
  getProStatus: jest.fn(),
  openProPortal: jest.fn(),
  cancelProSubscription: jest.fn(),
  resumeProSubscription: jest.fn(),
  appleLogin: jest.fn(),
  googleLogin: jest.fn(),
  googleLoginWithToken: jest.fn(),
  getAnalyticsChoice: jest.fn(),
  setAnalyticsChoice: jest.fn(),
  knownAnalyticsChoice: jest.fn(),
}));
jest.mock('../services/firebase', () => ({
  getNotificationStatus: jest.fn(),
  requestNotificationPermission: jest.fn(),
}));
jest.mock('@react-oauth/google', () => ({
  useGoogleLogin: () => () => {},
  GoogleOAuthProvider: ({ children }) => children,
}));
jest.mock('@capacitor-community/apple-sign-in', () => ({ SignInWithApple: { authorize: () => Promise.resolve({}) } }));
jest.mock('@capgo/capacitor-social-login', () => ({
  SocialLogin: { initialize: () => Promise.resolve(), login: () => Promise.resolve({ result: {} }) },
}));
jest.mock('../components/ui/BirdieBird', () => {
  const Stub = () => null;
  return { __esModule: true, default: Stub, BirdieStill: Stub, BirdNote: Stub, WARM_BIRD: {} };
});

const api = require('../services/api');
const ProfileSettings = require('../screens/ProfileSettings').default;

const SRC = path.join(__dirname, '..');
const PROFILE_SRC = fs.readFileSync(path.join(SRC, 'screens', 'ProfileSettings.js'), 'utf8');

const PARAMS = (() => {
  const start = PROFILE_SRC.indexOf('export default function ProfileSettings({');
  const block = PROFILE_SRC.slice(start, PROFILE_SRC.indexOf('}) {', start));
  return [...block.matchAll(/^\s+([A-Za-z_]\w*),/gm)].map((m) => m[1]);
})();
const COMPONENTS = new Set(['DialogBehavior', 'ListSkeleton', 'SearchInputLocal', 'Toggle', 'BottomNav', 'SafetyButton']);
const ARRAYS = new Set(['blockedUsers', 'flocks', 'pendingRequests', 'trustedContacts', 'userInterests', 'suggestedInterests']);

function sheet({ entitlements, isPro, entitlementsUnknown }) {
  const props = {};
  for (const name of PARAMS) {
    if (COMPONENTS.has(name)) props[name] = () => null;
    else if (ARRAYS.has(name)) props[name] = [];
    else if (name === 'showToast' || /^(set|handle|load|on[A-Z]|toggle|switch|confirm|open|needs|session|answer)/.test(name)) props[name] = jest.fn();
    else props[name] = undefined;
  }
  return render(React.createElement(ProfileSettings, {
    ...props,
    colors: {},
    styles: { card: {}, input: {}, gradientButton: {} },
    PROFILE_SUBSCREEN_TITLES: {},
    deleteAlertRef: React.createRef(),
    newContact: {},
    profileScreen: 'main',
    sessionEndCopy: (reason) => `ended: ${reason}`,
    needsEmailVerification: () => false,
    authUser: { id: 42, sign_in_method: 'password' },
    showDeleteAccount: true,
    deleteConfirmText: '',
    deletePassword: '',
    entitlements,
    isPro,
    entitlementsUnknown,
  }));
}

// The sheet's own words, so nothing else on the You tab can answer for it.
const sheetText = () => screen.getByText('Delete your account?').parentElement.textContent;

const APP_STORE_NOTE = 'Deleting your account does not cancel Flock Pro bought in the App Store. It keeps renewing until you cancel it in your Apple ID settings, under Subscriptions. If Flock bills you directly, your subscription is cancelled with the account.';
const WEB_NOTE = 'Flock Pro bought on flockcorp.com is cancelled when you delete your account. Flock Pro bought in the App Store is not: cancel it first in your Apple ID settings, under Subscriptions.';
const NEUTRAL_NOTE = 'Deleting your account does not cancel a subscription paid through the App Store. Cancel it first in the Settings app: tap your name, then Subscriptions.';

// What App.js hands the screen in each state the entitlement snapshot can be in.
const STATES = {
  unknown: { entitlements: null, isPro: false, entitlementsUnknown: true },
  failedRead: { entitlements: { error: 'Server error' }, isPro: false, entitlementsUnknown: true },
  subscriber: { entitlements: { isPremium: true, paywallEnabled: true }, isPro: true, entitlementsUnknown: false },
  onSale: { entitlements: { isPremium: false, paywallEnabled: true }, isPro: false, entitlementsUnknown: false },
  nothingSold: { entitlements: { isPremium: false, paywallEnabled: false }, isPro: false, entitlementsUnknown: false },
};

const FLAG_BEFORE = process.env.REACT_APP_PURCHASES;
const inTheApp = () => { window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'ios' }; };
const opened = async (state) => {
  const r = sheet(STATES[state]);
  // The Pro row's status read and the analytics switch's read settle first.
  await act(async () => {});
  return r;
};

beforeEach(() => {
  delete process.env.REACT_APP_PURCHASES;
  api.getProStatus.mockResolvedValue({});
  api.getAnalyticsChoice.mockResolvedValue({ optOut: false });
  api.knownAnalyticsChoice.mockReturnValue(null);
});
afterEach(() => {
  if (FLAG_BEFORE === undefined) delete process.env.REACT_APP_PURCHASES;
  else process.env.REACT_APP_PURCHASES = FLAG_BEFORE;
  delete window.Capacitor;
});

describe('inside the app, with purchases on', () => {
  beforeEach(() => { inTheApp(); });

  test.each(['unknown', 'failedRead', 'subscriber'])('%s: the warning, and nothing about the website', async (state) => {
    const { unmount } = await opened(state);
    const text = sheetText();
    expect(text).toContain(APP_STORE_NOTE);
    expect(text).not.toMatch(/flockcorp|website|on the web/i);
    expect(text).not.toContain(WEB_NOTE);
    unmount();
  });

  // Pro on sale is a switch for everybody, not a fact about this account: an
  // account the server says has no Pro is not told about a subscription.
  test.each(['onSale', 'nothingSold'])('%s, and known not to have Pro: no warning about a subscription', async (state) => {
    const { unmount } = await opened(state);
    expect(sheetText()).not.toMatch(/App Store|Subscriptions|bills you/);
    unmount();
  });

  test('the warning is true of whoever reads it, and names no place to buy', () => {
    // An App Store subscriber: it keeps renewing, and where to stop it.
    expect(APP_STORE_NOTE).toMatch(/does not cancel Flock Pro bought in the App Store\. It keeps renewing until you cancel it in your Apple ID settings, under Subscriptions\./);
    // A subscriber Flock bills itself: that one ends with the account
    // (backend/routes/users.js closes the Stripe customer on deletion).
    expect(APP_STORE_NOTE).toMatch(/If Flock bills you directly, your subscription is cancelled with the account\./);
    expect(APP_STORE_NOTE).not.toMatch(/—|\$\d|http|flockcorp|website|on the web/i);
  });
});

describe('on the website, with purchases on, as before', () => {
  test('with Pro on sale, the sentence that names both stores', async () => {
    await opened('onSale');
    expect(sheetText()).toContain(WEB_NOTE);
  });

  test('a subscriber gets it too', async () => {
    await opened('subscriber');
    expect(sheetText()).toContain(WEB_NOTE);
  });

  test('an unknown answer keeps the rule the website has always had', async () => {
    await opened('unknown');
    expect(sheetText()).not.toContain(WEB_NOTE);
    expect(sheetText()).not.toContain(APP_STORE_NOTE);
  });
});

describe('a build that sells nothing, unchanged', () => {
  beforeEach(() => { process.env.REACT_APP_PURCHASES = 'off'; });

  test.each([['on the web', false], ['in the app', true]])('%s, a subscriber or an unknown answer gets the neutral warning', async (_where, native) => {
    if (native) inTheApp();
    for (const state of ['unknown', 'subscriber']) {
      // eslint-disable-next-line no-await-in-loop
      const { unmount } = await opened(state);
      expect(sheetText()).toContain(NEUTRAL_NOTE);
      expect(sheetText()).not.toMatch(/Flock Pro|flockcorp/);
      unmount();
    }
  });

  test('an account known not to pay is not told about a subscription', async () => {
    inTheApp();
    await opened('onSale');
    expect(sheetText()).not.toContain(NEUTRAL_NOTE);
  });
});
