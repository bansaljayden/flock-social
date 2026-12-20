/** Roost's question list and its consent buttons answer for the account that asked. */

const React = require('react');
const { render, screen, act, waitFor, fireEvent } = require('@testing-library/react');

const VenueAdvisorChat = require('../components/VenueAdvisorChat').default;
const { clearAdvisorThread } = require('../components/VenueAdvisorChat');

const FIRST = 'a'.repeat(40);
const SECOND = 'b'.repeat(40);

const later = () => {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const list = (label, extra = {}) => ({ name: 'Roost', freeText: false, aiConsent: false, lead: [{ id: 'peak_hours', label }], groups: [], ...extra });

const mount = (props) => render(React.createElement(VenueAdvisorChat, {
  ask: jest.fn(async () => ({ mode: 'phrased', text: 'Friday.', sources: [] })),
  askQuestion: jest.fn(async () => ({ mode: 'phrased', text: 'Friday.', sources: [] })),
  grantConsent: jest.fn(async () => ({ consented: true })),
  withdrawConsent: jest.fn(async () => ({ consented: false })),
  colors: { navy: '#0d2847' },
  ...props,
}));

// What another tab does when it signs a different owner in.
const signInAs = async (token) => {
  window.localStorage.setItem('flockToken', token);
  await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: 'flockToken' })); });
};

beforeEach(() => {
  clearAdvisorThread();
  window.localStorage.setItem('flockToken', FIRST);
});
afterEach(() => window.localStorage.removeItem('flockToken'));

test('a list read for the owner who signed out cannot draw over the next owner\'s', async () => {
  const reads = [later(), later()];
  let n = 0;
  const fetchQuestions = jest.fn(() => reads[n++].promise);
  mount({ fetchQuestions });
  expect(fetchQuestions).toHaveBeenCalledTimes(1);

  await signInAs(SECOND);
  await waitFor(() => expect(fetchQuestions).toHaveBeenCalledTimes(2));
  await act(async () => { reads[1].resolve(list('What does the second venue do best?')); });
  await screen.findByRole('button', { name: 'What does the second venue do best?' });

  // The first owner's answer arrives last.
  await act(async () => { reads[0].resolve(list('What does the first venue do best?')); });
  expect(screen.queryByRole('button', { name: 'What does the first venue do best?' })).toBeNull();
  expect(screen.getByRole('button', { name: 'What does the second venue do best?' })).toBeTruthy();
});

test('a failed read for the earlier owner does not turn the next owner\'s card into an error', async () => {
  const reads = [later(), later()];
  let n = 0;
  mount({ fetchQuestions: jest.fn(() => reads[n++].promise) });
  await signInAs(SECOND);
  await act(async () => { reads[1].resolve(list('What does the second venue do best?')); });
  await screen.findByRole('button', { name: 'What does the second venue do best?' });
  await act(async () => { reads[0].reject(Object.assign(new Error('Server error'), { status: 500 })); });
  expect(screen.getByRole('button', { name: 'What does the second venue do best?' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
});

test('a yes given by the earlier owner is not recorded on the next owner\'s card', async () => {
  const grant = later();
  const fetchQuestions = jest.fn(async () => list('When do we peak this week?', { freeText: true }));
  mount({ fetchQuestions, grantConsent: jest.fn(() => grant.promise) });
  fireEvent.click(await screen.findByRole('button', { name: 'Allow' }));

  await signInAs(SECOND);
  await waitFor(() => expect(fetchQuestions).toHaveBeenCalledTimes(2));
  await screen.findByRole('button', { name: 'Allow' });
  await act(async () => { grant.resolve({ consented: true }); });
  // The second owner is still asked, and has no box to type in.
  expect(screen.getByRole('button', { name: 'Allow' })).toBeTruthy();
  expect(screen.queryByRole('textbox', { name: /ask roost a question/i })).toBeNull();
});
