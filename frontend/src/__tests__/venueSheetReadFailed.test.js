/** A venue sheet whose details did not come: it says so and can ask again from where it stands. */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import VenueDetailSheet from '../components/overlays/VenueDetailSheet';

const fs = require('fs');
const path = require('path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = read('App.js');
const SHEET = read('components', 'overlays', 'VenueDetailSheet.js');
const FINCH = { place_id: 'p_finch', name: 'The Copper Finch', formatted_address: '214 Main St' };

/** openVenueDetail and its "Try again", lifted out of App.js with the two reads in our hands. */
function lift({ details, crowd }) {
  const start = APP.indexOf('const venueDetailSeqRef = useRef(0);');
  const end = APP.indexOf('const handleVenueQueryChange = useCallback(', start);
  const shown = [];
  const asked = [];
  const ref = (v) => ({ current: v });
  const api = new Function(
    'useRef', 'useCallback', 'setVenueDetailLoading', 'setVenueDetailPhotoIdx', 'setVenueDetailCrowd', 'setVenueDetailModal',
    'getVenueDetails', 'getCrowdPrediction', 'setAllVenues', 'setCrowdPredictions', 'withVenueCrowd', 'lockedCrowdPrediction', 'forecastLockedAtRef', 'window', 'console',
    `${APP.slice(start, end)}\nreturn { openVenueDetail, retryVenueDetail };`
  )(
    ref, (fn) => fn, () => {}, () => {}, () => {}, (v) => shown.push(v),
    (id) => { asked.push(id); return details(asked.length); }, crowd || (() => Promise.resolve(null)), () => {}, () => {}, (v) => v, () => ({}), ref(0), {}, { error() {} }
  );
  return { ...api, shown, asked, last: () => shown[shown.length - 1] };
}

describe('openVenueDetail when the details do not come', () => {
  test('a place opened by name keeps what is known and is marked, then Try again reads it in full', async () => {
    const s = lift({ details: (n) => (n === 1 ? Promise.reject(new Error('down')) : Promise.resolve({ venue: { ...FINCH, formatted_phone_number: '610' } })) });
    await s.openVenueDetail('p_finch', FINCH, { panMap: true });
    expect(s.last()).toMatchObject({ name: 'The Copper Finch', loading: false, detailsFailed: true });
    s.retryVenueDetail();
    await new Promise((r) => { setTimeout(r, 0); });
    expect(s.asked).toEqual(['p_finch', 'p_finch']);
    expect(s.last()).toMatchObject({ formatted_phone_number: '610', loading: false, detailsFailed: false });
  });

  test('a place opened with no name stays open as one that did not load, instead of closing without a word', async () => {
    const s = lift({ details: () => Promise.reject(new Error('down')) });
    await s.openVenueDetail('p_finch', null, { panMap: true });
    expect(s.shown).not.toContain(null);
    expect(s.last()).toEqual({ name: '', loading: false, detailsFailed: true });
  });

  test('a read that came back is not marked', async () => {
    const s = lift({ details: () => Promise.resolve({ venue: FINCH }) });
    await s.openVenueDetail('p_finch', null);
    expect(s.last().detailsFailed).toBe(false);
  });
});

describe('what the sheet draws', () => {
  const PARAMS = SHEET.slice(SHEET.indexOf('const VenueDetailSheet = ({'), SHEET.indexOf('}) => {', SHEET.indexOf('const VenueDetailSheet = ({')))
    .split('\n').map((l) => l.trim()).filter((l) => /^[A-Za-z_]\w*,$/.test(l)).map((l) => l.slice(0, -1));
  const props = (over = {}) => {
    const p = {};
    for (const name of PARAMS) p[name] = jest.fn();
    return Object.assign(p, {
      DialogBehavior: () => null, SearchInputLocal: () => null, httpUrl: () => null, colors: {}, crowdColorFor: () => null, crowdInkFor: () => null,
      venueDetailPhotoIdx: 0, venueDetailPlaceId: 'p_finch', venueDetailPromos: [], venueDetailEvents: [], venueDetailReviews: [], venueDetailReviewTotal: 0,
      venueDetailReviewsError: null, venueDetailReturnTo: null, pickingVenueForDm: null, pickingVenueForFlockId: null, showReviewForm: false, reviewRating: 0,
      reviewText: '', reviewSubmitting: false, flocks: [], pickSuggests: false, venueDetailCrowd: null, partySize: null, venueOwnerView: false,
    }, over);
  };

  test('with a name: the line and a button that asks again', () => {
    const p = props({ venueDetailModal: { ...FINCH, loading: false, detailsFailed: true } });
    render(<VenueDetailSheet {...p} />);
    expect(screen.getByRole('heading', { name: 'The Copper Finch' })).toBeTruthy();
    expect(screen.getByText("Couldn't load the hours and phone number.")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(p.retryVenueDetail).toHaveBeenCalledTimes(1);
  });

  test('with no name: a short notice with Try again and Close, and no way to start a plan at a nameless place', () => {
    const p = props({ venueDetailModal: { name: '', loading: false, detailsFailed: true } });
    render(<VenueDetailSheet {...p} />);
    expect(screen.getByRole('heading', { name: "This place didn't load" })).toBeTruthy();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Close', 'Try again']);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(p.retryVenueDetail).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(p.setVenueDetailModal).toHaveBeenCalledWith(null);
  });

  test('a sheet that loaded says neither', () => {
    render(<VenueDetailSheet {...props({ venueDetailModal: { ...FINCH, loading: false, detailsFailed: false } })} />);
    expect(screen.queryByText("Couldn't load the hours and phone number.")).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });
});
