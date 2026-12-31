/** A public review is the one thing a person confirms an address for: the venue sheet makes way for the ask. */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import VenueDetailSheet from '../components/overlays/VenueDetailSheet';
import { submitVenueReview } from '../services/api';

jest.mock('../services/api', () => ({
  ...jest.requireActual('../services/api'),
  submitVenueReview: jest.fn(),
}));

const fs = require('fs');
const path = require('path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = read('App.js');
const SHEET = read('components', 'overlays', 'VenueDetailSheet.js');
const PARAMS = SHEET.slice(SHEET.indexOf('const VenueDetailSheet = ({'), SHEET.indexOf('}) => {', SHEET.indexOf('const VenueDetailSheet = ({')))
  .split('\n').map((l) => l.trim()).filter((l) => /^[A-Za-z_]\w*,$/.test(l)).map((l) => l.slice(0, -1));

function review(refusal) {
  submitVenueReview.mockRejectedValueOnce(refusal);
  const p = {};
  for (const name of PARAMS) p[name] = jest.fn();
  Object.assign(p, {
    DialogBehavior: () => null, SearchInputLocal: () => null, httpUrl: () => null, colors: {}, crowdColorFor: () => null, crowdInkFor: () => null,
    venueDetailPhotoIdx: 0, venueDetailPlaceId: 'p_finch', venueDetailPromos: [], venueDetailEvents: [], venueDetailReviews: [], venueDetailReviewTotal: 0,
    venueDetailReviewsError: null, venueDetailReturnTo: null, pickingVenueForDm: null, pickingVenueForFlockId: null, showReviewForm: true, reviewRating: 4,
    reviewText: 'Good room', reviewSubmitting: false, flocks: [], pickSuggests: false, venueDetailCrowd: null, partySize: null, venueOwnerView: false,
    venueDetailModal: { place_id: 'p_finch', name: 'The Copper Finch', loading: false },
    needsEmailVerification: jest.fn((e) => Boolean(e.data && e.data.emailVerificationRequired)),
  });
  render(<VenueDetailSheet {...p} />);
  fireEvent.click(screen.getByRole('button', { name: 'Submit Review' }));
  return p;
}

test('refused for the address: the venue sheet closes, so the ask is not under it, and nothing calls it a failure', async () => {
  const p = review(Object.assign(new Error('Confirm your email first.'), { status: 403, data: { emailVerificationRequired: true } }));
  await waitFor(() => expect(p.setVenueDetailModal).toHaveBeenCalledWith(null));
  expect(p.needsEmailVerification).toHaveBeenCalledWith(expect.any(Error), 'post a review');
  expect(p.showToast).not.toHaveBeenCalled();
});

test('any other refusal is said on the sheet, which stays', async () => {
  const p = review(Object.assign(new Error('down'), { status: 500, data: {} }));
  await waitFor(() => expect(p.showToast).toHaveBeenCalledWith("That review didn't post. Try again.", 'error'));
  expect(p.setVenueDetailModal).not.toHaveBeenCalled();
});

test('App.js hands the sheet the ask', () => {
  const at = APP.indexOf('<VenueDetailSheet');
  expect(at).toBeGreaterThan(-1);
  const el = APP.slice(at, APP.indexOf('/>', at));
  expect(`${el}${APP.slice(APP.indexOf('venueDetailSheetProps = {'), APP.indexOf('};', APP.indexOf('venueDetailSheetProps = {')))}`).toMatch(/needsEmailVerification/);
});
