/**
 * A people search that finds nobody offers the invite, wherever it is.
 *
 * Most of a new account's friends are not on Flock yet, so "nobody" is the
 * ordinary answer. Add Friends offered the link there; New Message and
 * Discover's people search said "No users found" and stopped.
 */
import React from 'react';
import { render, fireEvent, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import NewDmModal from '../components/NewDmModal';

const fs = require('fs');
const path = require('path');
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = read('App.js');
const noop = () => {};

const sheet = (over) => render(React.createElement(NewDmModal, {
  DialogBehavior: () => null,
  SearchInputLocal: () => null,
  colors: { navy: '#0d2847', navyBg: '#0d2847', cream: '#f4ede4', creamDark: '#e5dccd' },
  dmModalResults: [],
  dmModalSearching: false,
  dmSearchError: '',
  dmSearchText: 'sam',
  handleDmSearch: noop,
  inviteFromSearch: noop,
  inviteWaiting: false,
  setDmModalResults: noop,
  setDmSearchText: noop,
  setShowNewDmModal: noop,
  showNewDmModal: true,
  startNewDmWithUser: noop,
  suggestedUsers: [],
  ...over,
}));
const invite = () => screen.queryByRole('button', { name: 'Invite a friend' });

test('New Message: a search that found nobody sends the invite', () => {
  const inviteFromSearch = jest.fn();
  sheet({ inviteFromSearch });
  fireEvent.click(invite());
  expect(inviteFromSearch).toHaveBeenCalledTimes(1);
});

test('New Message: so does a new account with nobody suggested', () => {
  sheet({ dmSearchText: '' });
  expect(invite()).toBeInTheDocument();
});

test('New Message: it waits for the code it sends', () => {
  sheet({ inviteWaiting: true });
  expect(invite()).toBeDisabled();
});

test('New Message: never over people it found, a search still out, or one that failed', () => {
  for (const over of [{ dmModalResults: [{ id: 1, name: 'Sam' }] }, { dmModalSearching: true }, { dmSearchError: 'Search is not responding.' }]) {
    const { unmount } = sheet(over);
    expect(invite()).toBeNull();
    unmount();
  }
});

test('Discover offers it under the same answer', () => {
  const explore = read('screens', 'ExploreScreen.js');
  const at = explore.indexOf('No users found for "${connectSearch}"');
  expect(explore.slice(at, at + 260)).toContain('<InviteFriendButton colors={colors} onClick={inviteFromSearch} waiting={inviteWaiting} />');
});

// The share sheet opens only from inside a tap, so a code fetched after the tap
// is one the phone refuses to share.
test('both read the code as they open, not on the tap', () => {
  expect(APP).toContain('if ((showNewDmModal || showConnectPanel) && !myFriendCodeRef.current) loadMyFriendCode();');
});
