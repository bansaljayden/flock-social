/**
 * The confirmation link in the signup email lands on
 * src/components/auth/VerifyEmailPage.js, and the page must not confirm anything until a
 * person presses its button.
 */

const React = require('react');
const { render, fireEvent, waitFor } = require('@testing-library/react');

// CRA's jest config resets mock implementations before every test, so each
// test sets its own answer with mock*ValueOnce.
jest.mock('../services/api', () => ({ __esModule: true, default: jest.fn(), userMessage: jest.requireActual('../services/api').userMessage }));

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

afterEach(() => {
  window.location = realLocation;
  window.history.replaceState = realReplaceState;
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
});
