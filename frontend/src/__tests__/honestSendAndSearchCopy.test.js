/** Nothing on the client read it. */

const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, fireEvent, waitFor } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  // The auth screens report their own arrival (auth_screen_viewed, added
  // 2026-08-27); a factory that omits the tracker crashes the mount effect.
  trackAuthScreen: jest.fn(),
  login: jest.fn(),
  signup: jest.fn(),
  resendVerificationEmail: jest.fn(),
  getCurrentUser: jest.fn(),
  googleLogin: jest.fn(),
  googleLoginWithToken: jest.fn(),
  appleLogin: jest.fn(),
}));

jest.mock('@react-oauth/google', () => ({
  useGoogleLogin: () => jest.fn(),
}));

jest.mock('@capacitor-community/apple-sign-in', () => ({
  SignInWithApple: { authorize: jest.fn() },
}));

const api = require('../services/api');
const SignupScreen = require('../components/auth/SignupScreen').default;
const VenueLoginScreen = require('../components/auth/VenueLoginScreen').default;

const SRC = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(SRC, ...p), 'utf8');

const yearsAgo = (n) => {
  const d = new Date();
  d.setFullYear(d.getFullYear() - n);
  return d.toISOString().split('T')[0];
};

beforeEach(() => {
  jest.clearAllMocks();
  delete window.Capacitor;
});


/** Drive the consumer signup form to its confirm screen. */
function signUpConsumer(signupReply) {
  api.signup.mockResolvedValueOnce(signupReply);
  const utils = render(
    React.createElement(SignupScreen, {
      onSignupSuccess: jest.fn(),
      onSwitchToLogin: jest.fn(),
    })
  );
  fireEvent.change(utils.getByLabelText('Name'), { target: { value: 'Sam' } });
  fireEvent.change(utils.getByLabelText('Email'), { target: { value: 'sam@example.com' } });
  fireEvent.change(utils.getByLabelText('Password'), { target: { value: 'Password1' } });
  fireEvent.change(utils.getByLabelText('Year of birth'), { target: { value: String(new Date().getFullYear() - 25) } });
  fireEvent.submit(utils.container.querySelector('form'));
  return utils;
}

/** Drive the venue portal's registration form to the same screen. */
function signUpVenue(signupReply, onLoginSuccess = jest.fn()) {
  api.signup.mockResolvedValueOnce(signupReply);
  const utils = render(
    React.createElement(VenueLoginScreen, {
      onLoginSuccess,
      onSwitchToSignup: jest.fn(),
      onSwitchToVenueLogin: jest.fn(),
    })
  );
  fireEvent.click(utils.getByText('Create an account'));
  fireEvent.change(utils.getByLabelText('Your name'), { target: { value: 'Sam' } });
  fireEvent.change(utils.getByLabelText('Email'), { target: { value: 'venue@example.com' } });
  fireEvent.change(utils.getByLabelText('Password'), { target: { value: 'Password1' } });
  fireEvent.change(utils.getByLabelText('Year of birth'), { target: { value: String(new Date().getFullYear() - 30) } });
  fireEvent.submit(utils.container.querySelector('form'));
  return utils;
}

const SCREENS = [
  ['the signup screen', signUpConsumer],
  ['the venue portal', signUpVenue],
];

describe('what the confirm screen claims about the email', () => {
  SCREENS.forEach(([label, driveTo]) => {
    test(`${label} says a link was sent when the server sent one`, async () => {
      const utils = driveTo({ emailVerificationRequired: true, verificationSent: true });
      await waitFor(() => expect(utils.getByText(/confirm your email/i)).toBeTruthy());
      expect(utils.queryByText(/we sent a link/i)).not.toBeNull();
      expect(utils.queryByText(/did not go out/i)).toBeNull();
    });

    test(`${label} does NOT say a link was sent when the server says it was not`, async () => {
      // THE DEFECT. The browser suite asserts exactly this: the screen's claim
      // and `verificationSent` have to be the same answer.
      const utils = driveTo({ emailVerificationRequired: true, verificationSent: false });
      await waitFor(() => expect(utils.getByText(/confirm your email/i)).toBeTruthy());
      expect(utils.queryByText(/we sent a link/i)).toBeNull();
      // And it says what did happen, rather than going quiet.
      expect(utils.queryByText(/did not go out/i)).not.toBeNull();
      // A7: the honest no-send copy must STILL name the address, so a typo in the email
      // is recoverable and the person knows which inbox to fix.
      expect(utils.getByText(/did not go out/i).textContent).toMatch(/@example\.com/);
    });

    test(`${label} offers to send it, not to send it "again", when nothing was sent`, async () => {
      // "again" is a claim of its own, and it is the one the person is about
      // to disprove by looking in their inbox.
      const utils = driveTo({ emailVerificationRequired: true, verificationSent: false });
      await waitFor(() => expect(utils.getByText('Send the link')).toBeTruthy());
      expect(utils.queryByText('Send the link again')).toBeNull();
    });

    test(`${label} treats a reply with no such field as sent`, async () => {
      const utils = driveTo({ emailVerificationRequired: true });
      await waitFor(() => expect(utils.getByText(/confirm your email/i)).toBeTruthy());
      expect(utils.queryByText(/we sent a link/i)).not.toBeNull();
    });

    test(`${label} stops saying it did not go out once a resend does`, async () => {
      // The resend route answers with the same flag.
      const utils = driveTo({ emailVerificationRequired: true, verificationSent: false });
      const button = await waitFor(() => utils.getByText('Send the link'));
      api.resendVerificationEmail.mockResolvedValueOnce({ verificationSent: true });
      fireEvent.click(button);
      await waitFor(() => expect(utils.getByText(/sent\. check your inbox/i)).toBeTruthy());
      expect(utils.queryByText(/did not go out/i)).toBeNull();
    });

    test(`${label} does not claim a resend landed when the server says it did not`, async () => {
      const utils = driveTo({ emailVerificationRequired: true, verificationSent: false });
      const button = await waitFor(() => utils.getByText('Send the link'));
      api.resendVerificationEmail.mockResolvedValueOnce({ verificationSent: false });
      fireEvent.click(button);
      await waitFor(() => expect(utils.getByText(/did not go out either/i)).toBeTruthy());
      expect(utils.queryByText(/sent\. check your inbox/i)).toBeNull();
    });
  });
});

describe('asking for the link when the address is already confirmed', () => {
  const ALREADY = { message: 'Your email is already confirmed.', email_verified: true };

  test('the signup screen goes on into the app instead of saying a mail was sent', async () => {
    const onSignupSuccess = jest.fn();
    api.signup.mockResolvedValueOnce({ emailVerificationRequired: true, verificationSent: true });
    const utils = render(React.createElement(SignupScreen, { onSignupSuccess, onSwitchToLogin: jest.fn() }));
    fireEvent.change(utils.getByLabelText('Name'), { target: { value: 'Sam' } });
    fireEvent.change(utils.getByLabelText('Email'), { target: { value: 'sam@example.com' } });
    fireEvent.change(utils.getByLabelText('Password'), { target: { value: 'Password1' } });
    fireEvent.change(utils.getByLabelText('Year of birth'), { target: { value: String(new Date().getFullYear() - 25) } });
    fireEvent.submit(utils.container.querySelector('form'));
    const button = await waitFor(() => utils.getByText('Send the link again'));
    api.resendVerificationEmail.mockResolvedValueOnce(ALREADY);
    api.getCurrentUser.mockResolvedValueOnce({ user: { id: 7, email: 'sam@example.com', email_verified: true } });
    fireEvent.click(button);
    await waitFor(() => expect(onSignupSuccess).toHaveBeenCalledWith(expect.objectContaining({ id: 7, email_verified: true })));
    expect(utils.queryByText(/sent\. check your inbox/i)).toBeNull();
  });

  test('the venue portal goes on into the portal the same way', async () => {
    const onLoginSuccess = jest.fn();
    const utils = signUpVenue({ emailVerificationRequired: true, verificationSent: true }, onLoginSuccess);
    const button = await waitFor(() => utils.getByText('Send the link again'));
    api.resendVerificationEmail.mockResolvedValueOnce(ALREADY);
    api.getCurrentUser.mockResolvedValueOnce({ user: { id: 8, email: 'venue@example.com', email_verified: true } });
    fireEvent.click(button);
    await waitFor(() => expect(onLoginSuccess).toHaveBeenCalledWith(expect.objectContaining({ id: 8, email_verified: true })));
    expect(utils.queryByText(/sent\. check your inbox/i)).toBeNull();
  });

  test('the edit form and the dead-link resend read the same answer', () => {
    const form = read('components', 'EditProfileForm.js');
    expect(form).toMatch(/if \(data\?\.email_verified === true\) \{[\s\S]{0,260}?onUserUpdated\(\{ email_verified: true \}\);\s*setEditSuccess\('Saved\. Your address is confirmed\.'\);\s*return;/);
    const app = read('App.js');
    expect(app).toMatch(/if \(data\?\.email_verified === true\) \{\s*setAuthUser\(\(prev\) => \(prev \? \{ \.\.\.prev, email_verified: true \} : prev\)\);\s*setLinkNote\(EMAIL_VERIFIED_COPY\[1\]\);\s*return;/);
  });
});


/** Comments dropped, strings kept, so prose cannot pass or fail this sweep. */
function codeOnly(src) {
  return src
    .replace(/\r\n/g, '\n')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
    .join('\n');
}

// Every file that draws a people search box or describes one.
const SEARCH_FILES = [
  ['App.js', read('App.js')],
  ['components/NewDmModal.js', read('components', 'NewDmModal.js')],
  ['screens/AddFriends.js', read('screens', 'AddFriends.js')],
  ['screens/CreateScreen.js', read('screens', 'CreateScreen.js')],
  ['screens/ExploreScreen.js', read('screens', 'ExploreScreen.js')],
];

describe('the comment stripper is doing its job', () => {
  it('drops a line comment and a block comment, keeps a string', () => {
    const out = codeOnly([
      '// placeholder="Search by name or email..."',
      '/* aria-label="Search people by name or email" */',
      "const kept = 'Search by name...';",
    ].join('\n'));
    expect(out).not.toMatch(/or email/);
    expect(out).toContain("'Search by name...'");
  });
});

describe('nothing offers an email lookup the server cannot do', () => {
  it('the sweep is reading real files, not empty ones', () => {
    // The trap: a read that returns '' passes every "does not contain" check
    // below in perfect silence.
    SEARCH_FILES.forEach(([name, src]) => {
      expect(`${name}:${src.length > 2000}`).toBe(`${name}:true`);
    });
  });

  SEARCH_FILES.forEach(([name, src]) => {
    it(`${name} promises no email match in any string it renders`, () => {
      const code = codeOnly(src);
      expect(code).not.toMatch(/by name or email/);
      expect(code).not.toMatch(/or by the email they signed up with/);
    });
  });

  it('all three people search boxes are still labelled, by name', () => {
    // App.js stays in the sum: it is now expected to hold NEITHER, so a box that
    // reappears there unlabelled pushes the count off rather than going unseen.
    const app = codeOnly(read('App.js')) + codeOnly(read('screens', 'CreateScreen.js'))
      + codeOnly(read('screens', 'ExploreScreen.js'));
    const dm = codeOnly(read('components', 'NewDmModal.js'));
    expect((app.match(/aria-label="Search people by name"/g) || []).length).toBe(2);
    expect((app.match(/placeholder="Search by name\.\.\."/g) || []).length).toBe(2);
    expect((dm.match(/aria-label="Search people by name"/g) || []).length).toBe(1);
    expect((dm.match(/placeholder="Search by name\.\.\."/g) || []).length).toBe(1);
  });

  it('the empty state does not send anyone looking for an email either', () => {
    const app = codeOnly(read('screens', 'ExploreScreen.js'));
    const at = app.indexOf('>Search for people<');
    expect(at).toBeGreaterThan(-1);
    expect(app.slice(at - 600, at + 200)).not.toMatch(/email/i);
  });

  it('and the route this is describing really does match names only', () => {
    // If the server ever gains an email match, this goes red here and the copy
    // can be widened on purpose rather than by accident.
    const users = fs.readFileSync(
      path.join(SRC, '..', '..', 'backend', 'routes', 'users.js'),
      'utf8'
    );
    const at = users.indexOf("router.get('/search'");
    expect(at).toBeGreaterThan(-1);
    const route = users.slice(at, at + 6000);
    expect(route.length).toBe(6000);
    expect(route).not.toMatch(/email ILIKE/i);
  });
});
