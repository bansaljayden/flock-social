/**
 * The confirmation link in the signup email lands on
 * src/components/auth/VerifyEmailPage.js, and the page must not confirm anything until a
 * person presses its button.
 */

const React = require('react');
const { render, fireEvent, waitFor } = require('@testing-library/react');

// CRA's jest config resets mock implementations before every test, so each
// test sets its own answer with mock*ValueOnce. isLoggedIn is the real one, so a
// session is stored for it the way a sign-in stores one.
jest.mock('../services/api', () => {
  const actual = jest.requireActual('../services/api');
  return { __esModule: true, default: jest.fn(), userMessage: actual.userMessage, isLoggedIn: actual.isLoggedIn };
});

const request = require('../services/api').default;
const VerifyEmailPage = require('../components/auth/VerifyEmailPage').default;

// The shape the server mints: 32 hex characters, a dot, a base64url verifier.
const TOKEN = `${'0123456789abcdef'.repeat(2)}.${'Ab-_'.repeat(11)}`;

const realLocation = window.location;
const realReplaceState = window.history.replaceState;
let replaced;

function landOnPage(hash) {
  replaced = [];
  delete window.location;
  window.location = {
    hash,
    search: '',
    pathname: '/verify-email',
    replace: (url) => { replaced.push(url); },
  };
  window.history.replaceState = jest.fn();
}

// What a sign-in leaves in this browser, as far as isLoggedIn() reads it.
const signIn = () => window.localStorage.setItem('flockToken', 'a-stored-session');
const signOut = () => window.localStorage.removeItem('flockToken');

const press = (page) => fireEvent.click(page.getByRole('button', { name: 'Confirm my email' }));
const confirmed = () => request.mockResolvedValueOnce({ message: 'Email confirmed.', email_verified: true });
const refused = (reason) => request.mockRejectedValueOnce(Object.assign(new Error('refused'), { status: 400, data: { reason } }));
const unreachable = () => request.mockRejectedValueOnce(Object.assign(new Error("Couldn't reach Flock. Check your connection."), { isNetworkError: true }));

afterEach(() => {
  window.location = realLocation;
  window.history.replaceState = realReplaceState;
  signOut();
});

test('opening the page sends nothing: only the button spends the token', async () => {
  landOnPage(`#token=${TOKEN}`);
  const { getByRole } = render(React.createElement(VerifyEmailPage));

  // What a link scanner that runs the page's scripts gets as far as.
  await new Promise((r) => setTimeout(r, 20));
  expect(request).not.toHaveBeenCalled();
  expect(replaced).toEqual([]);
  // And the token is taken out of the address bar.
  expect(window.history.replaceState).toHaveBeenCalledWith({}, '', '/verify-email');

  request.mockResolvedValueOnce({ message: 'Email confirmed.', email_verified: true });
  fireEvent.click(getByRole('button', { name: 'Confirm my email' }));

  await waitFor(() => expect(replaced).toEqual(['/?email_verified=1']));
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith('/api/auth/verify-email', {
    method: 'POST',
    body: JSON.stringify({ token: TOKEN }),
  });
});

test('the server\'s verdict on a dead link goes to the outcome App.js already explains', async () => {
  landOnPage(`#token=${TOKEN}`);
  const { getByRole } = render(React.createElement(VerifyEmailPage));
  const expired = Object.assign(new Error('That link has expired. Ask for a new one.'), {
    status: 400, data: { reason: 'expired' },
  });
  request.mockRejectedValueOnce(expired);
  fireEvent.click(getByRole('button', { name: 'Confirm my email' }));
  await waitFor(() => expect(replaced).toEqual(['/?email_verified=expired']));
});

test('a network failure keeps the person on the page with the button, rather than calling the link dead', async () => {
  landOnPage(`#token=${TOKEN}`);
  const { getByRole, findByRole } = render(React.createElement(VerifyEmailPage));
  request.mockRejectedValueOnce(Object.assign(new Error("Couldn't reach Flock. Check your connection."), { isNetworkError: true }));
  fireEvent.click(getByRole('button', { name: 'Confirm my email' }));

  expect((await findByRole('alert')).textContent).toMatch(/reach Flock/);
  expect(replaced).toEqual([]);
  expect(getByRole('button', { name: 'Confirm my email' }).disabled).toBe(false);
});

test('a link with no usable token goes straight to "did not work" and never asks the server', async () => {
  landOnPage('#token=cut-in-half');
  render(React.createElement(VerifyEmailPage));
  await waitFor(() => expect(replaced).toEqual(['/?email_verified=invalid']));
  expect(request).not.toHaveBeenCalled();
});

describe("a venue sign-up's link", () => {
  test('lands on the venue sign-in with the result, on a device that never saw the sign-up', async () => {
    landOnPage(`#token=${TOKEN}&venue=1`);
    const { getByRole } = render(React.createElement(VerifyEmailPage));
    request.mockResolvedValueOnce({ message: 'Email confirmed.', email_verified: true });
    fireEvent.click(getByRole('button', { name: 'Confirm my email' }));
    await waitFor(() => expect(replaced).toEqual(['/?email_verified=1&venue=true']));
    expect(request).toHaveBeenCalledWith('/api/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify({ token: TOKEN }),
    });
  });

  test('keeps the flag when the link is refused, and when it was cut in half', async () => {
    landOnPage(`#token=${TOKEN}&venue=1`);
    const first = render(React.createElement(VerifyEmailPage));
    request.mockRejectedValueOnce(Object.assign(new Error('expired'), { status: 400, data: { reason: 'expired' } }));
    fireEvent.click(first.getByRole('button', { name: 'Confirm my email' }));
    await waitFor(() => expect(replaced).toEqual(['/?email_verified=expired&venue=true']));
    first.unmount();

    landOnPage('#token=short&venue=1');
    render(React.createElement(VerifyEmailPage));
    await waitFor(() => expect(replaced).toEqual(['/?email_verified=invalid&venue=true']));
  });

  test('only venue=1 is the flag', async () => {
    for (const hash of [`#token=${TOKEN}`, `#token=${TOKEN}&venue=true`, `#token=${TOKEN}&venue=0`, `#token=${TOKEN}&venue=`]) {
      landOnPage(hash);
      const page = render(React.createElement(VerifyEmailPage));
      request.mockResolvedValueOnce({ message: 'Email confirmed.', email_verified: true });
      fireEvent.click(page.getByRole('button', { name: 'Confirm my email' }));
      // eslint-disable-next-line no-await-in-loop
      await waitFor(() => expect(replaced).toEqual(['/?email_verified=1']));
      page.unmount();
    }
  });

  // Each answer the server can give to the press, and the outcome the page lands on.
  const ANSWERS = [
    ['a link that confirms', confirmed, '1'],
    ['a link that has expired', () => refused('expired'), 'expired'],
    ['a link the server calls not valid', () => refused('invalid'), 'invalid'],
  ];

  test.each(ANSWERS)('%s lands on the venue sign-in when the browser holds no session', async (_name, answer, outcome) => {
    landOnPage(`#token=${TOKEN}&venue=1`);
    const page = render(React.createElement(VerifyEmailPage));
    answer();
    press(page);
    await waitFor(() => expect(replaced).toEqual([`/?email_verified=${outcome}&venue=true`]));
  });

  test.each(ANSWERS)('%s lands without the flag in a browser that is signed in', async (_name, answer, outcome) => {
    signIn();
    landOnPage(`#token=${TOKEN}&venue=1`);
    const page = render(React.createElement(VerifyEmailPage));
    answer();
    press(page);
    await waitFor(() => expect(replaced).toEqual([`/?email_verified=${outcome}`]));
  });

  test('a link cut in half lands without the flag in a browser that is signed in', async () => {
    signIn();
    landOnPage('#token=short&venue=1');
    render(React.createElement(VerifyEmailPage));
    await waitFor(() => expect(replaced).toEqual(['/?email_verified=invalid']));
    expect(request).not.toHaveBeenCalled();
  });

  test('a try that could not reach the server stays on the page, and the next press lands as its browser decides', async () => {
    for (const [arrive, landing] of [[signOut, '/?email_verified=1&venue=true'], [signIn, '/?email_verified=1']]) {
      arrive();
      landOnPage(`#token=${TOKEN}&venue=1`);
      const page = render(React.createElement(VerifyEmailPage));
      unreachable();
      press(page);
      // eslint-disable-next-line no-await-in-loop
      expect((await page.findByRole('alert')).textContent).toMatch(/reach Flock/);
      expect(replaced).toEqual([]);
      confirmed();
      press(page);
      // eslint-disable-next-line no-await-in-loop
      await waitFor(() => expect(replaced).toEqual([landing]));
      page.unmount();
    }
  });

  test('the session is read when the page lands, not when it opens', async () => {
    // Signed in when the link opened, signed out in another tab before the press.
    signIn();
    landOnPage(`#token=${TOKEN}&venue=1`);
    const first = render(React.createElement(VerifyEmailPage));
    signOut();
    confirmed();
    press(first);
    await waitFor(() => expect(replaced).toEqual(['/?email_verified=1&venue=true']));
    first.unmount();

    // And the other way round.
    landOnPage(`#token=${TOKEN}&venue=1`);
    const second = render(React.createElement(VerifyEmailPage));
    signIn();
    confirmed();
    press(second);
    await waitFor(() => expect(replaced).toEqual(['/?email_verified=1']));
  });
});

test('a link with no venue flag lands the same with a session in the browser', async () => {
  signIn();
  for (const [answer, outcome] of [[confirmed, '1'], [() => refused('expired'), 'expired'], [() => refused('invalid'), 'invalid']]) {
    landOnPage(`#token=${TOKEN}`);
    const page = render(React.createElement(VerifyEmailPage));
    answer();
    press(page);
    // eslint-disable-next-line no-await-in-loop
    await waitFor(() => expect(replaced).toEqual([`/?email_verified=${outcome}`]));
    page.unmount();
  }
  landOnPage('#token=cut-in-half');
  render(React.createElement(VerifyEmailPage));
  await waitFor(() => expect(replaced).toEqual(['/?email_verified=invalid']));
});
