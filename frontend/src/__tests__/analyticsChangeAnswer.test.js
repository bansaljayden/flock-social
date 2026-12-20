/** "Change your answer" on the privacy policy opens the website's analytics bar again. */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PrivacyPolicy from '../website/PrivacyPolicy';
import ConsentBanner from '../components/ConsentBanner';
import { askAgain, followOtherTabs, readConsent, setConsent } from '../services/analyticsConsent';

const onAnswer = jest.fn();
const bar = () => screen.queryByRole('dialog', { name: 'Analytics choice' });
const ask = () => screen.getByRole('button', { name: 'Change your answer' });

function open() {
  render(<><PrivacyPolicy /><ConsentBanner onAnswer={onAnswer} /></>);
}

beforeEach(() => {
  window.localStorage.clear();
  onAnswer.mockClear();
});
afterEach(() => { delete window.Capacitor; });

test('a yes can be taken back: the bar opens with the focus in it, and gives the focus back', async () => {
  setConsent('yes');
  open();
  expect(bar()).toBeNull();

  // A click alone, as in Safari, which does not focus the button.
  fireEvent.click(ask());
  expect(bar()).not.toBeNull();
  // The old answer stands until they tap.
  expect(readConsent()).toBe('yes');
  await waitFor(() => expect(screen.getByRole('button', { name: 'No thanks' })).toHaveFocus());

  fireEvent.click(screen.getByRole('button', { name: 'No thanks' }));
  expect(bar()).toBeNull();
  expect(readConsent()).toBe('no');
  expect(onAnswer).toHaveBeenCalledTimes(1);
  expect(onAnswer).toHaveBeenCalledWith('no', 'yes');
  expect(ask()).toHaveFocus();
});

test('a no can be changed too, and the bar can be asked for again', () => {
  setConsent('no');
  open();
  fireEvent.click(ask());
  fireEvent.click(screen.getByRole('button', { name: "That's fine" }));
  expect(onAnswer).toHaveBeenLastCalledWith('yes', 'no');
  fireEvent.click(ask());
  expect(bar()).not.toBeNull();
  expect(readConsent()).toBe('yes');
});

test('a first answer takes the focus nowhere', () => {
  open();
  expect(bar()).not.toBeNull();
  act(() => { screen.getByRole('button', { name: 'No thanks' }).click(); });
  expect(onAnswer).toHaveBeenCalledWith('no', null);
  expect(document.body).toHaveFocus();
});

test('an answer given in another tab closes the bar here, and one taken away there opens it', () => {
  followOtherTabs();
  open();
  expect(bar()).not.toBeNull();
  const elsewhere = (change) => act(() => {
    change();
    window.dispatchEvent(new StorageEvent('storage', { key: 'flock_analytics_consent' }));
  });
  elsewhere(() => setConsent('no'));
  expect(bar()).toBeNull();
  elsewhere(() => window.localStorage.clear());
  expect(bar()).not.toBeNull();
  expect(onAnswer).not.toHaveBeenCalled();
});

test('the iPhone app has no bar, so its copy of the page has no button', () => {
  window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'ios' };
  open();
  expect(screen.queryByRole('button', { name: 'Change your answer' })).toBeNull();
  act(() => askAgain());
  expect(bar()).toBeNull();
});
