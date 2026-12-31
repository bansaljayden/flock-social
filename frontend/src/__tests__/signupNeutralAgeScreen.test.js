const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, fireEvent, waitFor } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  // The real one, so the sign-in buttons choose their words as in the app.
  userMessage: jest.requireActual('../services/api').userMessage,
  // The auth screens report their own arrival (auth_screen_viewed, added
  // 2026-08-27); a factory that omits the tracker crashes the mount effect.
  trackAuthScreen: jest.fn(),
  login: jest.fn(),
  signup: jest.fn(),
  resendVerificationEmail: jest.fn(),
  googleLogin: jest.fn(),
  googleLoginWithToken: jest.fn(),
  appleLogin: jest.fn(),
}));

// Stands in for Google Identity Services: hands the config back so a test can
// fire the success callback the real library would fire, with no popup.
const mockWebStart = jest.fn();
// The library is mocked, so Google's script counts as loaded.
window.google = { accounts: { oauth2: {} } };

jest.mock('@react-oauth/google', () => ({
  useGoogleLogin: (config) => {
    mockWebStart.mockImplementation(() => config.onSuccess({ access_token: 'web-access-token' }));
    return mockWebStart;
  },
}));

const mockAppleAuthorize = jest.fn();
jest.mock('@capacitor-community/apple-sign-in', () => ({
  SignInWithApple: { authorize: (...args) => mockAppleAuthorize(...args) },
}));

const api = require('../services/api');
// The web Google flow exists only in a build that carries a client id
// (useGoogleAuth reads it once, at load), so these load the module as one.
process.env.REACT_APP_GOOGLE_CLIENT_ID = process.env.REACT_APP_GOOGLE_CLIENT_ID || 'web-client.apps.googleusercontent.com';
const SignupScreen = require('../components/auth/SignupScreen').default;
const VenueLoginScreen = require('../components/auth/VenueLoginScreen').default;

const REPO = path.resolve(__dirname, '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(REPO, ...p), 'utf8');
const SIGNUP_SRC = read('frontend', 'src', 'components', 'auth', 'SignupScreen.js');
const VENUE_SRC = read('frontend', 'src', 'components', 'auth', 'VenueLoginScreen.js');
const SHELL_SRC = read('frontend', 'src', 'components', 'auth', 'AuthShell.js');
const AUTH_ROUTE_SRC = read('backend', 'routes', 'auth.js');

// The refusal a 12-year-old actually receives, taken from the server rather
// than typed here. If somebody rewrites that sentence, these tests move with it.
const UNDERAGE_MSG = (() => {
  const m = AUTH_ROUTE_SRC.match(/const UNDERAGE_MSG = "([^"]+)";/);
  if (!m) throw new Error('UNDERAGE_MSG is no longer declared in backend/routes/auth.js');
  return m[1];
})();

// Shaped as services/api.js throws it: the server's sentence is marked
// userFacing, which is what lets userMessage show it word for word.
const refusal = () => Object.assign(new Error(UNDERAGE_MSG), { status: 403, data: {}, userFacing: true });

// The field takes a YEAR now, and the screen derives December 31 of it before anything is
// sent.
const yearForAge = (n) => {
  const now = new Date();
  const lastDayPassed = now.getMonth() === 11 && now.getDate() === 31;
  return String(now.getFullYear() - n - (lastDayPassed ? 0 : 1));
};
// What the screen sends for a given year.
const dobOf = (year) => `${year}-12-31`;
// A year nobody alive can have been born in, for the typo tests.
const yearAhead = () => String(new Date().getFullYear() + 1);

const asWeb = () => { delete window.Capacitor; };
const asNativeIos = () => {
  window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'ios' };
};

// The screen's own words, without AuthShell's injected <style> block.
const visibleText = (container) => {
  const clone = container.cloneNode(true);
  clone.querySelectorAll('style, script').forEach((node) => node.remove());
  return clone.textContent;
};

// Comments explain the old arrangement by quoting it, so a threshold pin has to
// run on the code rather than on the file.
const codeOnly = (src) => src
  .split('\n')
  .filter((line) => !line.trim().startsWith('//') && !line.trim().startsWith('*'))
  .join('\n');

// Everything below this runs against both.
const optsFor = (door, extra = {}) => {
  const opts = { ...extra, ...door.sends };
  return Object.keys(opts).length ? opts : undefined;
};

const DOORS = [
  {
    label: 'the consumer signup screen',
    src: SIGNUP_SRC,
    fieldId: 'id="signup-dob"',
    hintId: 'signup-dob-hint',
    nameLabel: 'Name',
    // The consumer screen names its intent (opts.intent in services/api.js);
    // the venue portal sends none.
    sends: { intent: 'create' },
    signupExtra: [],
    open: () => {
      const onCreated = jest.fn();
      const utils = render(
        React.createElement(SignupScreen, { onSignupSuccess: onCreated, onSwitchToLogin: jest.fn() })
      );
      return { ...utils, onCreated };
    },
  },
  {
    label: 'the venue portal signup screen',
    src: VENUE_SRC,
    fieldId: 'id="venue-dob"',
    hintId: 'venue-dob-hint',
    nameLabel: 'Your name',
    sends: {},
    // The portal marks its sign-ups, so the confirm link opens the venue sign-in.
    signupExtra: [{ venue: true }],
    open: () => {
      const onCreated = jest.fn();
      const utils = render(
        React.createElement(VenueLoginScreen, { onLoginSuccess: onCreated, onSwitchToUserLogin: jest.fn() })
      );
      // The portal opens on its sign-in half. The signup half is behind this.
      fireEvent.click(utils.getByText('Create an account'));
      return { ...utils, onCreated };
    },
  },
];

beforeEach(asWeb);
afterEach(asWeb);

DOORS.forEach((door) => {
  // Everything except the date, so each test says only what it is about.
  const fillEverythingBut = (utils) => {
    fireEvent.change(utils.getByLabelText(door.nameLabel), { target: { value: 'Sam' } });
    fireEvent.change(utils.getByLabelText('Email'), { target: { value: 'sam@example.com' } });
    fireEvent.change(utils.getByLabelText('Password'), { target: { value: 'Password1' } });
  };
  const setYear = (utils, value) =>
    fireEvent.change(utils.getByLabelText('Year of birth'), { target: { value } });
  const submit = (utils) => fireEvent.submit(utils.container.querySelector('form'));

  describe(`${door.label}: the field is neutral, it takes any year and teaches nothing`, () => {
    it('the field is not capped, so a truthful under-13 year can be entered', () => {
      const utils = door.open();
      expect(utils.getByLabelText('Year of birth').hasAttribute('max')).toBe(false);

      // Source too, because the rendered attribute would also be absent if the
      // field were replaced by something that computes the cap another way.
      const field = door.src.slice(door.src.indexOf(door.fieldId), door.src.indexOf(door.hintId));
      expect(field).not.toMatch(/max=/);
    });

    it('no threshold number is printed anywhere on the screen', () => {
      const utils = door.open();
      // The password rules are the only numbers this screen may print.
      const text = visibleText(utils.container);
      expect(text).not.toMatch(/\b13\b/);
      expect(text).not.toMatch(/or older/i);
      expect(text).not.toMatch(/at least \d+ to use/i);
      expect(text).not.toMatch(/must be \d+/i);
    });

    it('the hint says what the year is for, names no number, and stays described on the field', () => {
      const utils = door.open();
      const field = utils.getByLabelText('Year of birth');
      expect(field.getAttribute('aria-describedby')).toBe(door.hintId);
      const hint = utils.container.querySelector(`#${door.hintId}`);
      expect(hint.textContent).toMatch(/check your age/);
      expect(hint.textContent).not.toMatch(/\d/);
    });
  });

  describe(`${door.label}: nothing changes for someone 13 or older`, () => {
    it('the form sends the same four values it always did and the account is created', async () => {
      const year = yearForAge(13);
      const dob = dobOf(year);
      api.signup.mockResolvedValueOnce({ user: { id: 7, name: 'Sam' } });

      const utils = door.open();
      fillEverythingBut(utils);
      setYear(utils, year);
      submit(utils);

      await waitFor(() => expect(api.signup).toHaveBeenCalledTimes(1));
      expect(api.signup).toHaveBeenCalledWith('Sam', 'sam@example.com', 'Password1', dob, ...door.signupExtra);
      await waitFor(() => expect(utils.onCreated).toHaveBeenCalledWith({ id: 7, name: 'Sam' }));
    });

    const asks = door.signupExtra.length > 0;
    it(asks ? 'the confirm-your-email screen still follows a signup that needs one' : 'no confirm-your-email screen follows', async () => {
      api.signup.mockResolvedValueOnce({ emailVerificationRequired: true, user: { id: 7 } });

      const utils = door.open();
      fillEverythingBut(utils);
      setYear(utils, yearForAge(21));
      submit(utils);

      if (!asks) {
        await waitFor(() => expect(utils.onCreated).toHaveBeenCalledWith({ id: 7 }));
        expect(utils.queryByText('Confirm your email')).toBeNull();
        return;
      }
      await waitFor(() => expect(utils.getByText('Confirm your email')).toBeTruthy());
      expect(utils.onCreated).not.toHaveBeenCalled();
    });

    it('the empty year is still answered on the device', async () => {
      const utils = door.open();
      fillEverythingBut(utils);
      submit(utils);

      await waitFor(() => expect(utils.getByRole('alert').textContent).toBe('Add the year you were born.'));
      expect(api.signup).not.toHaveBeenCalled();
    });
  });

  describe(`${door.label}: a 12 year old reaches the server, and the server answers`, () => {
    it('the real year is sent rather than refused on the device', async () => {
      const year = yearForAge(12);
      const dob = dobOf(year);
      api.signup.mockRejectedValueOnce(refusal());

      const utils = door.open();
      fillEverythingBut(utils);
      setYear(utils, year);
      submit(utils);

      // The date leaves the device exactly as typed.
      await waitFor(() => expect(api.signup).toHaveBeenCalledTimes(1));
      expect(api.signup).toHaveBeenCalledWith('Sam', 'sam@example.com', 'Password1', dob, ...door.signupExtra);
      await waitFor(() => expect(utils.getByRole('alert').textContent).toBe(UNDERAGE_MSG));
    });

    it('the second try with an older year is sent too, so the lockout is what answers it', async () => {
      api.signup.mockRejectedValueOnce(refusal());
      api.signup.mockRejectedValueOnce(refusal());

      const utils = door.open();
      fillEverythingBut(utils);
      setYear(utils, yearForAge(12));
      submit(utils);
      await waitFor(() => expect(api.signup).toHaveBeenCalledTimes(1));

      // Back-button behaviour, on a screen that never unmounts: change the year to one
      // that passes and submit again.
      setYear(utils, yearForAge(30));
      submit(utils);
      await waitFor(() => expect(api.signup).toHaveBeenCalledTimes(2));
      expect(api.signup.mock.calls[1][3]).toBe(dobOf(yearForAge(30)));
      await waitFor(() => expect(utils.getByRole('alert').textContent).toBe(UNDERAGE_MSG));
    });

    it('the refusal is shown as the server wrote it, with nothing added', async () => {
      api.signup.mockRejectedValueOnce(refusal());

      const utils = door.open();
      fillEverythingBut(utils);
      setYear(utils, yearForAge(9));
      submit(utils);

      await waitFor(() => expect(utils.getByRole('alert').textContent).toBe(UNDERAGE_MSG));
      expect(visibleText(utils.container)).not.toMatch(/\b13\b/);
      expect(visibleText(utils.container)).not.toMatch(/or older/i);
    });
  });

  describe(`${door.label}: Google and Apple do exactly what the form does`, () => {
    it('Google carries an under-13 year to the server instead of stopping at the button', async () => {
      const year = yearForAge(12);
      const dob = dobOf(year);
      api.googleLoginWithToken.mockRejectedValueOnce(refusal());

      const utils = door.open();
      setYear(utils, year);
      fireEvent.click(utils.getByRole('button', { name: /continue with google/i }));

      await waitFor(() => expect(api.googleLoginWithToken).toHaveBeenCalledTimes(1));
      expect(api.googleLoginWithToken).toHaveBeenCalledWith('web-access-token', dob, optsFor(door, { dobGranularity: 'year' }));
      await waitFor(() => expect(utils.getByRole('alert').textContent).toBe(UNDERAGE_MSG));
    });

    it('Google with a year that passes signs the account in, unchanged', async () => {
      const year = yearForAge(20);
      const dob = dobOf(year);
      api.googleLoginWithToken.mockResolvedValueOnce({ user: { id: 9 } });

      const utils = door.open();
      setYear(utils, year);
      fireEvent.click(utils.getByRole('button', { name: /continue with google/i }));

      await waitFor(() => expect(api.googleLoginWithToken).toHaveBeenCalledWith('web-access-token', dob, optsFor(door, { dobGranularity: 'year' })));
      await waitFor(() => expect(utils.onCreated).toHaveBeenCalledWith({ id: 9 }));
    });

    it('Google still asks for the year first, because the server requires a date to create an account', async () => {
      const utils = door.open();
      fireEvent.click(utils.getByRole('button', { name: /continue with google/i }));

      await waitFor(() => expect(utils.getByRole('alert').textContent)
        .toBe('Add the year you were born above first, then continue with Google.'));
      expect(api.googleLoginWithToken).not.toHaveBeenCalled();
    });

    // A refusal from the server is still shown exactly as written.
    it('Apple, in the iPhone app, carries no year at all, and a refusal is shown as written', async () => {
      asNativeIos();
      mockAppleAuthorize.mockResolvedValueOnce({ response: { identityToken: 'apple-token' } });
      api.appleLogin.mockRejectedValueOnce(refusal());

      const utils = door.open();
      expect(utils.queryByLabelText('Year of birth')).toBeNull();
      fireEvent.click(utils.getByRole('button', { name: /continue with apple/i }));

      await waitFor(() => expect(api.appleLogin).toHaveBeenCalledTimes(1));
      expect(api.appleLogin.mock.calls[0][3]).toBeUndefined();
      // No granularity either: only the screen's intent rides in the options.
      expect(api.appleLogin.mock.calls[0][4]).toEqual(optsFor(door));
      await waitFor(() => expect(utils.getByRole('alert').textContent).toBe(UNDERAGE_MSG));
    });
  });

  describe(`${door.label}: a year nobody alive can have is a typo, not an age claim`, () => {
    // The server reads any date short of the minimum as knowledge that a child is signing
    // up, and remembers the mailbox for 24 hours.
    const NOT_RIGHT = 'That year does not look right. Check it and try again.';

    it('the form says the year does not look right and sends nothing', async () => {
      const utils = door.open();
      fillEverythingBut(utils);
      setYear(utils, yearAhead());
      submit(utils);

      await waitFor(() => expect(utils.getByRole('alert').textContent).toBe(NOT_RIGHT));
      expect(api.signup).not.toHaveBeenCalled();
    });

    it('Google says the same thing and never opens the provider', async () => {
      const utils = door.open();
      setYear(utils, yearAhead());
      fireEvent.click(utils.getByRole('button', { name: /continue with google/i }));

      await waitFor(() => expect(utils.getByRole('alert').textContent).toBe(NOT_RIGHT));
      expect(mockWebStart).not.toHaveBeenCalled();
      expect(api.googleLoginWithToken).not.toHaveBeenCalled();
    });

    it('Apple, in the iPhone app, has no year to mistype: the door draws no year field there', () => {
      asNativeIos();
      const utils = door.open();
      expect(utils.queryByLabelText('Year of birth')).toBeNull();
      expect(utils.container.querySelector(`[${door.fieldId}]`)).toBeNull();
      expect(visibleText(utils.container)).not.toMatch(/year you were born|year of birth/i);
    });

    it('an empty year opens the Apple sheet, and the year asked after it teaches nothing either', async () => {
      // appleOneSheetSignIn.test.js and venueAppleOneSheet.test.js pin the rest of the
      // flow.
      asNativeIos();
      mockAppleAuthorize.mockResolvedValueOnce({
        response: { identityToken: 'apple-token', authorizationCode: 'apple-code', user: 'apple-user' },
      });
      api.appleLogin.mockRejectedValueOnce(Object.assign(
        new Error('No Flock account yet. Add the year you were born, then tap Continue with Apple again.'),
        { status: 403, data: { needsDob: true, dobGranularity: 'year' } },
      ));
      const utils = door.open();
      fireEvent.click(utils.getByRole('button', { name: /continue with apple/i }));
      await waitFor(() => expect(utils.getByRole('button', { name: /^continue$/i })).toBeTruthy());
      // The first post carries no year: the app has no field to read one from.
      expect(api.appleLogin.mock.calls[0][3]).toBeUndefined();
      expect(visibleText(utils.container)).not.toMatch(/\b13\b/);
      expect(visibleText(utils.container)).not.toMatch(/or older/i);

      const year = yearForAge(12);
      api.appleLogin.mockRejectedValueOnce(refusal());
      setYear(utils, year);
      fireEvent.click(utils.getByRole('button', { name: /^continue$/i }));
      await waitFor(() => expect(utils.getByRole('alert').textContent).toBe(UNDERAGE_MSG));
      expect(api.appleLogin.mock.calls[1][3]).toBe(dobOf(year));
      expect(api.appleLogin.mock.calls[1][4]).toEqual(optsFor(door, { dobGranularity: 'year' }));
      expect(mockAppleAuthorize).toHaveBeenCalledTimes(1);
    });
  });
});

// Source pins, per door, because the two files hold the threshold differently.
describe('neither screen holds a second opinion on age', () => {
  it('the server refusal both screens rely on names no age either', () => {
    expect(UNDERAGE_MSG).not.toMatch(/\d/);
    expect(UNDERAGE_MSG).not.toMatch(/age|old|birth/i);
  });

  it('the consumer screen keeps no minimum-age constant and no local age refusal', () => {
    expect(SIGNUP_SRC).not.toMatch(/MIN_AGE/);
    expect(SIGNUP_SRC).not.toMatch(/maxDob/);
    // The one piece of age arithmetic left is dobLooksReal's "a living person
    // could have been born on this date" check, and it compares against zero.
    expect(SHELL_SRC).toMatch(/export const dobLooksReal = \(value\) => \{\s*const years = ageFromDob\(value\);\s*return years !== null && years >= 0;\s*\};/);
    expect(SIGNUP_SRC).toMatch(/!dobLooksReal\(dob\)/);
    expect(codeOnly(SIGNUP_SRC)).not.toMatch(/\b13\b/);
  });

  it('the venue screen keeps MIN_AGE for its sign-in read-back and for nothing else', () => {
    expect(VENUE_SRC).not.toMatch(/maxDob/);
    expect(VENUE_SRC).toMatch(/askAge && !dobLooksReal\(dob\)/);
    expect(codeOnly(VENUE_SRC)).not.toMatch(/\b13\b/);

    // Two mentions survive: the import, and the line that decides whether the SIGN-IN
    // half shows its read-back panel.
    const mentions = codeOnly(VENUE_SRC).split('\n').filter((line) => line.includes('MIN_AGE'));
    expect(mentions).toHaveLength(2);
    expect(mentions[0]).toMatch(/^\s+[\w, ]+,\s*$/);
    expect(mentions[1]).toMatch(/venueDobAge < MIN_AGE/);
  });

  it('the venue sign-in half still draws its own hint, which is not an age hint', () => {
    // Rendered on the sign-in half only, and it warns that the date cannot be changed
    // later.
    const signIn = render(
      React.createElement(VenueLoginScreen, { onLoginSuccess: jest.fn(), onSwitchToUserLogin: jest.fn() })
    );
    expect(visibleText(signIn.container)).not.toMatch(/\b13\b/);
    expect(VENUE_SRC).toMatch(/This is saved to your account and cannot be changed later/);
  });
});
