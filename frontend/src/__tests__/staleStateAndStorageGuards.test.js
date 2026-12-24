/** The map card could show another venue's crowd read. */

const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, fireEvent, waitFor } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  updateProfile: jest.fn(),
  resendVerificationEmail: jest.fn(),
  // The real one: which sentence reaches the error line is what section 6
  // below is about.
  userMessage: jest.requireActual('../services/api').userMessage,
}));

const api = require('../services/api');
const { lsGet, lsSet, lsRemove } = require('../lib/storage');
const EditProfileForm = require('../components/EditProfileForm').default;

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

/* Comments dropped so prose about a fix cannot pass for the fix; CRLF
   normalised first because this tree checks out with \r\n. */
function codeOnly(src) {
  return src
    .replace(/\r\n/g, '\n')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
    .join('\n');
}

function region(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  expect(start).toBeGreaterThan(-1);
  const end = src.indexOf(endMarker, start);
  expect(end).toBeGreaterThan(start);
  return src.slice(start, end + endMarker.length);
}

const APP = codeOnly(read('App.js'));
const CHAT = codeOnly(read('screens', 'ChatDetail.js'));
const throwingStorage = () => {
  const boom = () => { throw new DOMException('blocked', 'SecurityError'); };
  return [
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(boom),
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(boom),
    jest.spyOn(Storage.prototype, 'removeItem').mockImplementation(boom),
  ];
};

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
  localStorage.clear();
});


describe('lib/storage answers a blocked storage with a value, never a throw', () => {
  it('passes through when storage works', () => {
    expect(lsSet('k', 'v')).toBe(true);
    expect(lsGet('k')).toBe('v');
    expect(lsRemove('k')).toBe(true);
    expect(lsGet('k')).toBeNull();
  });

  it('returns null and false when every call throws', () => {
    throwingStorage();
    expect(() => lsGet('k')).not.toThrow();
    expect(lsGet('k')).toBeNull();
    expect(lsSet('k', 'v')).toBe(false);
    expect(lsRemove('k')).toBe(false);
  });

  it('the sign-in check at boot reads as signed out, not as a crash', () => {
    jest.isolateModules(() => {
      const realApi = jest.requireActual('../services/api');
      throwingStorage();
      expect(() => realApi.isLoggedIn()).not.toThrow();
      expect(realApi.isLoggedIn()).toBe(false);
    });
  });
});


test("every bill updater in ChatDetail hands a cleared bill, or another plan's, straight back", () => {
  const updaters = CHAT.match(/setBillSplit\(prev =>/g) || [];
  const guarded = CHAT.match(/const setMyShare = \(patch, tally = \{\}\) => setBillSplit\(prev => \{\s*if \(!prev \|\| String\(prev\.flockId\) !== String\(selectedFlockId\)\) return prev;/g) || [];
  expect(guarded).toHaveLength(1);
  expect(updaters).toHaveLength(guarded.length);
  // The answer puts the row's own flip back on with the tally, never the
  // tally alone (billRowAfterReread.test.js has why).
  expect(CHAT).toMatch(/setMyShare\(paid, tallyOf\(settled\)\);/);
  expect(CHAT).toMatch(/setMyShare\(unpaid, tallyOf\(unsettled\)\);/);
  expect(CHAT).not.toMatch(/setMyShare\(\{\}, tallyOf\(/);
  expect(CHAT).not.toMatch(/setBillSplit\(prev => \(\{\s*\.\.\.prev,/);
});


test('loadMoneyState drops a response that belongs to an earlier call', () => {
  expect(APP).toContain('const moneyStateSeqRef = useRef(0);');
  const fn = region(APP, 'const loadMoneyState = useCallback((flockId) => {', '}, []);');
  expect(fn).toContain('const seq = ++moneyStateSeqRef.current;');
  expect(fn).toContain('const current = () => seq === moneyStateSeqRef.current;');
  expect(fn).toContain('.then(data => { if (current()) setBudgetStatus(data.budgetEnabled ? { ...data, flockId } : null); })');
  expect(fn).toContain('.then(data => { if (current()) setBillSplit(data.bill); })');
  // Both catches now tell a 404 (there is genuinely no bill or budget) apart from a
  // refused read, so they are several lines rather than one.
  for (const m of ['setBudgetStatus(null);', 'setBillSplit(null);']) {
    const i = fn.indexOf(m);
    expect(i).toBeGreaterThan(-1);
    expect(fn.slice(Math.max(0, i - 140), i)).toContain('if (!current()) return;');
  }
  expect((fn.match(/if \(!current\(\)\) return;/g) || []).length).toBeGreaterThanOrEqual(2);
  // Leaving the chat retires whatever is still in flight for it.
  const exit = region(APP, "} else if (currentScreen !== 'chatDetail' && prevFlockIdRef.current) {", 'setBillSplit(null);');
  expect(exit).toContain('moneyStateSeqRef.current += 1;');
});


describe('edit profile on a 200 that carries no user', () => {
  const open = () => {
    const props = {
      authUser: { email: 'sam@example.com', sign_in_method: 'apple' },
      colors: { navy: '#000', navyBg: '#111', steel: '#222', red: '#f00', redText: '#c00', creamDark: '#eee' },
      styles: { input: {}, gradientButton: {} },
      confirmClick: jest.fn(),
      profileBio: '',
      profileName: 'Sam',
      profilePhone: '',
      profilePic: null,
      setCropImageSrc: jest.fn(),
      setCropOffset: jest.fn(),
      setCropZoom: jest.fn(),
      setProfileBio: jest.fn(),
      setProfileName: jest.fn(),
      setProfilePhone: jest.fn(),
      onUserUpdated: jest.fn(),
      setShowPicModal: jest.fn(),
    };
    return { ...render(React.createElement(EditProfileForm, props)), props };
  };

  it('says the profile did not come back, not a TypeError', async () => {
    api.updateProfile.mockResolvedValueOnce({});
    const { getByText, queryByText, props } = open();
    fireEvent.click(getByText('Save changes'));
    await waitFor(() => expect(api.updateProfile).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(getByText('The profile did not come back from the server. Try again.')).toBeTruthy());
    expect(queryByText(/Cannot read properties/)).toBeNull();
    expect(queryByText('Profile updated')).toBeNull();
    expect(props.setProfileName).not.toHaveBeenCalled();
    expect(props.onUserUpdated).not.toHaveBeenCalled();
  });

  it('keeps any other error\'s own text off the line, and the server\'s sentence on it', async () => {
    api.updateProfile.mockRejectedValueOnce(new TypeError("Cannot read properties of undefined (reading 'name')"));
    const first = open();
    fireEvent.click(first.getByText('Save changes'));
    await waitFor(() => expect(first.getByText("Your changes didn't save. Try again.")).toBeTruthy());
    expect(first.queryByText(/Cannot read properties/)).toBeNull();
    first.unmount();

    api.updateProfile.mockRejectedValueOnce(Object.assign(new Error('That email is already in use.'), { status: 409, userFacing: true }));
    const second = open();
    fireEvent.click(second.getByText('Save changes'));
    await waitFor(() => expect(second.getByText('That email is already in use.')).toBeTruthy());
  });
});
