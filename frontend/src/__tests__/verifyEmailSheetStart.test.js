const React = require('react');
const { render } = require('@testing-library/react');
const VerifyEmailSheet = require('../components/VerifyEmailSheet').default;

const open = (verifyPrompt) => render(React.createElement(VerifyEmailSheet, {
  DialogBehavior: () => null,
  authUser: { email: 'sam@example.com' },
  checkEmailConfirmedNow: jest.fn(),
  resendVerification: jest.fn(),
  setVerifyPrompt: jest.fn(),
  verifyCooldown: 0,
  verifyPrompt,
}));

const NAME = 'Start a plan without an account';

test('somebody stopped from starting a plan is offered the page that needs no account', () => {
  const link = open('start a flock').getByRole('link', { name: NAME });
  expect(link.getAttribute('href')).toBe('https://www.flockcorp.com/start');
  // A new tab, so the plan they typed is still on the screen behind it.
  expect(link.getAttribute('target')).toBe('_blank');
  expect(link.getAttribute('rel')).toBe('noopener noreferrer');
});

test.each(['add friends', 'join a flock', 'launch your dashboard'])('not when the thing stopped was to %s', (action) => {
  expect(open(action).queryByRole('link', { name: NAME })).toBeNull();
});
