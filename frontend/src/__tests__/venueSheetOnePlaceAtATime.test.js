// The venue sheet's reviews, deals, events and review form belong to the place it shows.
// App.js's own lines are lifted and run, so this holds what ships.
import fs from 'fs';
import path from 'path';
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';

jest.mock('../services/api', () => ({
  ...jest.requireActual('../services/api'),
  submitVenueReview: jest.fn(),
  submitAttendance: jest.fn(),
  getUserStats: jest.fn(),
}));

import * as api from '../services/api';
import VenueDetailSheet from '../components/overlays/VenueDetailSheet';
import AttendanceModal from '../components/overlays/AttendanceModal';

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');
const LINES = APP.slice(
  APP.indexOf('  const venueDetailReviewsForRef = useRef(null);'),
  APP.indexOf('  const [showConnectPanel, setShowConnectPanel]'),
);

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/** The sheet's lists, mounted on `place`. Every read waits in `reads` under "kind place". */
function openSheet(place) {
  const reads = {};
  const ask = (kind) => jest.fn((id) => {
    const d = deferred();
    (reads[`${kind} ${id}`] = reads[`${kind} ${id}`] || []).push(d);
    return d.promise;
  });
  const calls = { getPublicReviews: ask('reviews'), getPublicPromotions: ask('deals'), getPublicEvents: ask('events') };
  const sheet = { reads, calls, current: null };
  function Sheet({ placeId }) {
    const [reviews, setVenueDetailReviews] = React.useState(null);
    const [total, setVenueDetailReviewTotal] = React.useState(null);
    const [error, setVenueDetailReviewsError] = React.useState('');
    const [deals, setVenueDetailPromos] = React.useState([]);
    const [events, setVenueDetailEvents] = React.useState([]);
    const [form, setShowReviewForm] = React.useState(false);
    const scope = {
      useRef: React.useRef, useCallback: React.useCallback, useEffect: React.useEffect,
      venueDetailPlaceId: placeId, ...calls, userMessage: (err) => err.message,
      setVenueDetailReviews, setVenueDetailReviewTotal, setVenueDetailReviewsError, setVenueDetailPromos, setVenueDetailEvents, setShowReviewForm,
      joinVenueContentRoom: () => {}, leaveVenueContentRoom: () => {},
    };
    const { load } = new Function(...Object.keys(scope), `${LINES}\nreturn { load: loadVenueDetailReviews };`)(...Object.values(scope));
    sheet.current = { shown: { reviews, total, error, deals, events, form }, load, setShowReviewForm };
    return null;
  }
  const view = render(<Sheet placeId={place} />);
  sheet.goTo = (placeId) => view.rerender(<Sheet placeId={placeId} />);
  sheet.answer = (read, value, nth = 0) => act(async () => { reads[read][nth].resolve(value); });
  sheet.fail = (read) => act(async () => { reads[read][0].reject(new Error('Reviews are down.')); });
  return sheet;
}

const EMPTY = { reviews: null, total: null, error: '', deals: [], events: [], form: false };

async function fill(sheet, place, name) {
  await sheet.answer(`reviews ${place}`, { reviews: [`${name} review`], total: 1 });
  await sheet.answer(`deals ${place}`, { promotions: [`${name} deal`] });
  await sheet.answer(`events ${place}`, { events: [`${name} event`] });
}
const full = (name) => ({ reviews: [`${name} review`], total: 1, error: '', deals: [`${name} deal`], events: [`${name} event`], form: false });

test.each([['straight to it', false], ['after closing the first', true]])('a second place starts empty, opened %s', async (_, close) => {
  const sheet = openSheet('vault');
  await fill(sheet, 'vault', 'Vault');
  act(() => sheet.current.setShowReviewForm('vault'));
  expect(sheet.current.shown).toEqual({ ...full('Vault'), form: 'vault' });
  if (close) sheet.goTo(undefined);
  sheet.goTo('juniper');
  expect(sheet.current.shown).toEqual(EMPTY);
  await sheet.fail('reviews juniper');
  expect(sheet.current.shown).toEqual({ ...EMPTY, error: 'Reviews are down.' });
});

test.each([['straight to it', false], ['after closing the first', true]])('the first place answering late changes nothing on the second, opened %s', async (_, close) => {
  const sheet = openSheet('vault');
  if (close) sheet.goTo(undefined);
  sheet.goTo('juniper');
  await fill(sheet, 'juniper', 'Juniper');
  await fill(sheet, 'vault', 'Vault');
  expect(sheet.current.shown).toEqual(full('Juniper'));
});

test('a review posted at the last place does not read that place\'s reviews into this one', async () => {
  const sheet = openSheet('vault');
  sheet.goTo('juniper');
  act(() => sheet.current.load('vault'));
  expect(sheet.calls.getPublicReviews.mock.calls).toEqual([['vault'], ['juniper']]);
  await fill(sheet, 'juniper', 'Juniper');
  expect(sheet.current.shown).toEqual(full('Juniper'));
});

test('the read after a posted review is the one shown, whichever answers last', async () => {
  const sheet = openSheet('vault');
  act(() => sheet.current.load('vault'));
  await sheet.answer('reviews vault', { reviews: ['mine'], total: 1 }, 1);
  await sheet.answer('reviews vault', { reviews: [], total: 0 }, 0);
  expect(sheet.current.shown).toMatchObject({ reviews: ['mine'], total: 1 });
});

test('a review that posts closes the form it was written in, not one opened on the next place', async () => {
  const noop = () => {};
  const setShowReviewForm = jest.fn();
  const loadVenueDetailReviews = jest.fn();
  api.submitVenueReview.mockResolvedValue({});
  const modal = { place_id: 'vault', name: 'The Vault', formatted_address: '1 Main St', photos: [], types: [] };
  const props = {
    DialogBehavior: () => null, SearchInputLocal: () => null, httpUrl: () => null,
    colors: new Proxy({}, { get: () => '#0d2847' }),
    venueDetailModal: modal, setVenueDetailModal: noop, venueDetailPhotoIdx: 0, setVenueDetailPhotoIdx: noop, venueDetailPlaceId: 'vault', venueDetailPromos: [], venueDetailEvents: [],
    venueDetailReviews: [], venueDetailReviewTotal: 0, venueDetailReviewsError: '', loadVenueDetailReviews,
    venueDetailReturnTo: null, setVenueDetailReturnTo: noop, setVenueDetailHistory: noop,
    showReviewForm: 'vault', setShowReviewForm, reviewRating: 4, setReviewRating: noop, reviewText: 'Good', setReviewText: noop, reviewSubmitting: false, setReviewSubmitting: noop,
    flocks: [], venueDetailCrowd: null, partySize: null, setPartySize: noop, setPaywallTrigger: noop, venueOwnerView: false,
    CROWD_FRESH_MS: 300000, HOUR_ORDERING_MIN_GAP: 10, crowdColorFor: () => '#22c55e', crowdInkFor: () => '#166534',
    confirmClick: noop, showToast: noop, setModerationTarget: noop,
  };
  const { rerender } = render(<VenueDetailSheet {...props} />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Submit Review' })); });
  expect(api.submitVenueReview).toHaveBeenCalledWith('vault', 4, 'Good');
  const [close] = setShowReviewForm.mock.calls[0];
  expect([close('vault'), close('juniper')]).toEqual([false, 'juniper']);
  expect(loadVenueDetailReviews).toHaveBeenCalledWith('vault');

  rerender(<VenueDetailSheet {...props} showReviewForm={false} />);
  fireEvent.click(screen.getByRole('button', { name: 'Write review' }));
  expect(setShowReviewForm).toHaveBeenLastCalledWith('vault');
});

test.each([['stays open until it saves', false, 1], ['skipped while it saves leaves the next one up', true, 0]])('an attendance sheet that %s', async (_, skipped, closes) => {
  const answer = deferred();
  api.submitAttendance.mockReturnValueOnce(answer.promise);
  api.getUserStats.mockResolvedValue({});
  const setShowAttendanceModal = jest.fn();
  const { unmount } = render(
    <AttendanceModal
      DialogBehavior={() => null}
      colors={{}}
      attendanceMembers={[{ id: 2, name: 'Ben' }]}
      attendanceChecks={{ 2: true }}
      setAttendanceChecks={() => {}}
      attendanceSubmitting={false}
      setAttendanceSubmitting={() => {}}
      attendanceFlockId={41}
      setShowAttendanceModal={setShowAttendanceModal}
      setFlocks={() => {}}
      setReliabilityScore={() => {}}
      readReliability={() => null}
      showToast={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
  if (skipped) unmount();
  await act(async () => { answer.resolve({}); });
  expect(setShowAttendanceModal).toHaveBeenCalledTimes(closes);
});
