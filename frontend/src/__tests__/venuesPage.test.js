import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import VenuesPage from '../website/VenuesPage';

global.IS_REACT_ACT_ENVIRONMENT = true;

let host;
let root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => { root.render(<VenuesPage />); });
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

const button = (words) => [...host.querySelectorAll('.vn-card button')].find((b) => b.textContent.includes(words));
const press = (words) => act(() => { button(words).click(); });
const feed = () => host.querySelector('.vn-feed').textContent;

test('a vote for the place and Lock it in turn its badge from considering to confirmed', () => {
  expect(feed()).toContain('Considering you');
  expect(button('Lock it in').disabled).toBe(true);
  press('The Copper Finch');
  expect(button('The Copper Finch').textContent).toContain('3 of 5');
  expect(feed()).toContain('Considering you');
  press('Lock it in');
  expect(feed()).toContain('Confirmed');
  press('Start over');
  expect(feed()).toContain('Considering you');
});

test('a group that locks in somewhere else leaves the list, as it does in the dashboard', () => {
  press('Juniper Bowl');
  press('Lock it in');
  expect(feed()).toBe('This group locked in Juniper Bowl, so it left your list.');
});

test('the name typed goes on the sign and in the vote, and the sample comes back when it is cleared', () => {
  const input = host.querySelector('.vn-name input');
  const type = (value) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  type('Main Street Lanes');
  expect(host.querySelector('.vn-sign-board').textContent).toBe('Main Street Lanes');
  expect(button('Main Street Lanes')).toBeTruthy();
  type('   ');
  expect(host.querySelector('.vn-sign-board').textContent).toBe('The Copper Finch');
});
