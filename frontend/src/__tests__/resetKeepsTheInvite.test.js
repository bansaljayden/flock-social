// A password reset on the way into a plan must not cost the guest the plan.
import React from 'react';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { PasswordResetPage } from '../components/auth/PasswordReset';

const LINK = 'linktoken1234';
const realLocation = window.location;
const realFetch = global.fetch;
let assigned;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  assigned = [];
  delete window.location;
  window.location = {
    pathname: '/reset-password',
    search: '',
    hash: `#token=${'0a'.repeat(16)}.${'reset'.repeat(6)}`,
    origin: 'http://localhost',
    assign: (to) => assigned.push(to),
  };
  global.fetch = jest.fn(async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    json: async () => ({ valid: true, email: 'ren@example.test' }),
    text: async () => JSON.stringify({ valid: true, email: 'ren@example.test' }),
  }));
});
afterEach(() => {
  cleanup();
  window.location = realLocation;
  global.fetch = realFetch;
});

const keep = (at) => {
  localStorage.setItem('flock_pending_invite', JSON.stringify({ token: LINK, at }));
  localStorage.setItem('flock_pending_friend_code', JSON.stringify({ code: 'FLOCK-ABCDEFGH', at }));
  localStorage.setItem(`flock_guest_${LINK}`, JSON.stringify({ guestToken: 'g1', name: 'Ren' }));
  localStorage.setItem('flock_guest_anotherplan1', JSON.stringify({ guestToken: 'g2', name: 'Ren' }));
};
const left = () => ['flock_pending_invite', 'flock_pending_friend_code', `flock_guest_${LINK}`, 'flock_guest_anotherplan1']
  .map((key) => localStorage.getItem(key) !== null);
const storeTokenExpiring = (ms) => localStorage.setItem('flockToken',
  `x.${btoa(JSON.stringify({ userId: 7, exp: Math.floor(ms / 1000) }))}.x`);

const resetAndSignIn = async () => {
  render(<PasswordResetPage />);
  const typed = () => [...document.querySelectorAll('input:not([readonly])')];
  await waitFor(() => expect(typed()).toHaveLength(2));
  typed().forEach((el) => fireEvent.change(el, { target: { value: 'Password2' } }));
  fireEvent.click(document.querySelector('.auth-primary'));
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
  expect(assigned).toEqual(['/app']);
};

test('signed out, the invite, the friend code and every guest answer are still there to sign in with', async () => {
  keep(Date.now());
  await resetAndSignIn();
  expect(left()).toEqual([true, true, true, true]);
});

test('an ended session is cleared, and the invite opened after it ended stays', async () => {
  storeTokenExpiring(Date.now() - 60 * 60 * 1000);
  localStorage.setItem('flock_plan_draft', 'old');
  keep(Date.now());
  await resetAndSignIn();
  expect([localStorage.getItem('flockToken'), localStorage.getItem('flock_plan_draft')]).toEqual([null, null]);
  expect(left()).toEqual([true, true, true, false]);
});

test('an invite kept during the account\'s own session goes with that session', async () => {
  storeTokenExpiring(Date.now() + 60 * 60 * 1000);
  keep(Date.now());
  await resetAndSignIn();
  expect(left()).toEqual([false, false, false, false]);
});
