/** The pay-back handles page: what is on the account is in the boxes however the page was opened,
 *  and saving one handle leaves the others alone. */
const React = require('react');
const fs = require('fs');
const path = require('path');
const { render, screen, fireEvent, act } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  updatePaymentMethods: jest.fn(),
  getProStatus: jest.fn(),
  getAnalyticsChoice: jest.fn(),
  knownAnalyticsChoice: jest.fn(),
  getPrivacySettings: jest.fn(),
  userMessage: jest.requireActual('../services/api').userMessage,
}));
jest.mock('../services/firebase', () => ({ getNotificationStatus: jest.fn(), requestNotificationPermission: jest.fn() }));
jest.mock('@react-oauth/google', () => ({ useGoogleLogin: () => () => {}, GoogleOAuthProvider: ({ children }) => children }));
jest.mock('@capacitor-community/apple-sign-in', () => ({ SignInWithApple: { authorize: () => Promise.resolve({}) } }));
jest.mock('@capgo/capacitor-social-login', () => ({ SocialLogin: { initialize: () => Promise.resolve(), login: () => Promise.resolve({}) } }));
jest.mock('../components/ui/BirdieBird', () => {
  const Stub = () => null;
  return { __esModule: true, default: Stub, BirdieStill: Stub, BirdNote: Stub, WARM_BIRD: {} };
});

const api = require('../services/api');
const ProfileSettings = require('../screens/ProfileSettings').default;

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'screens', 'ProfileSettings.js'), 'utf8').replace(/\r\n/g, '\n');
const PARAMS = (() => {
  const start = SOURCE.indexOf('export default function ProfileSettings({');
  return [...SOURCE.slice(start, SOURCE.indexOf('}) {', start)).matchAll(/^\s+([A-Za-z_]\w*),/gm)].map((m) => m[1]);
})();
const ARRAYS = new Set(['blockedUsers', 'flocks', 'pendingRequests', 'trustedContacts', 'userInterests', 'suggestedInterests']);
// App.js's field, without its wait: what is typed is handed over at once.
const SearchInputLocal = ({ initialValue, onCommit, transform, ...rest }) => (
  <input {...rest} value={initialValue} onChange={(e) => onCommit(transform ? transform(e.target.value) : e.target.value)} />
);
const props = (overrides = {}) => {
  const out = {};
  for (const name of PARAMS) {
    if (/^[A-Z]/.test(name)) out[name] = () => null;
    else if (ARRAYS.has(name)) out[name] = [];
    else if (name === 'showToast' || /^(set|handle|load|on[A-Z]|toggle|switch|confirm|open|needs|session|answer)/.test(name)) out[name] = jest.fn();
  }
  return {
    ...out,
    SearchInputLocal,
    colors: {},
    styles: { card: {}, input: {}, gradientButton: {} },
    PROFILE_SUBSCREEN_TITLES: { payment: 'Pay-back handles' },
    profileScreen: 'payment',
    needsEmailVerification: () => false,
    ...overrides,
  };
};

const SAVED = { id: 42, name: 'Ren', venmo_username: 'ren-v', cashapp_cashtag: 'rencash', zelle_identifier: null };
/** The page as App.js holds it: a save's patch goes onto the account. */
const Page = (p) => {
  const [authUser, setAuthUser] = React.useState(SAVED);
  return <ProfileSettings {...props(p)} authUser={authUser} onUserUpdated={(patch) => setAuthUser((u) => ({ ...u, ...patch }))} />;
};
const box = (name) => screen.getByLabelText(name);
const boxes = () => ['Venmo username', 'Cash App cashtag', 'Zelle email or phone number'].map((n) => box(n).value);
const typeIn = (name, value) => fireEvent.change(box(name), { target: { value } });
const save = async () => { await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); }); };

beforeEach(() => {
  jest.clearAllMocks();
  api.updatePaymentMethods.mockImplementation(async (sent) => ({ ...sent }));
});

test('the page opens on what the account holds, with nothing filled in for it first', () => {
  render(<Page />);
  expect(boxes()).toEqual(['ren-v', 'rencash', '']);
});

test('saving one handle sends that one, and the others stay', async () => {
  const showToast = jest.fn();
  render(<Page showToast={showToast} />);
  typeIn('Zelle email or phone number', 'ren@example.com');
  await save();
  expect(api.updatePaymentMethods.mock.calls).toEqual([[{ zelle_identifier: 'ren@example.com' }]]);
  expect(showToast).toHaveBeenCalledWith('Pay-back handles saved');
  expect(boxes()).toEqual(['ren-v', 'rencash', 'ren@example.com']);
});

test('a handle taken out is sent as empty, and stays out', async () => {
  api.updatePaymentMethods.mockResolvedValue({ venmo_username: null });
  const { unmount } = render(<Page />);
  typeIn('Venmo username', '');
  await save();
  expect(api.updatePaymentMethods.mock.calls).toEqual([[{ venmo_username: '' }]]);
  expect(boxes()).toEqual(['', 'rencash', '']);
  unmount();
});

test('Save with nothing typed sends nothing', async () => {
  const showToast = jest.fn();
  render(<Page showToast={showToast} />);
  await save();
  expect(api.updatePaymentMethods).not.toHaveBeenCalled();
  expect(showToast).toHaveBeenCalledWith('Pay-back handles saved');
});

test('a save that fails keeps what was typed and says so', async () => {
  const showToast = jest.fn();
  api.updatePaymentMethods.mockRejectedValue(Object.assign(new Error('Failed to save pay-back handles'), { status: 500 }));
  render(<Page showToast={showToast} />);
  typeIn('Cash App cashtag', 'newtag');
  await save();
  expect(boxes()).toEqual(['ren-v', 'newtag', '']);
  expect(showToast).toHaveBeenCalledWith(expect.any(String), 'error');
  expect(screen.getByRole('button', { name: 'Save' }).disabled).toBe(false);
});
