/** @jest-environment jsdom */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { onlySuggests, withMyVoteOn } from '../lib/venuePick';
import VenueDetailSheet from '../components/overlays/VenueDetailSheet';
import ConsumerVenueCard from '../components/venue/ConsumerVenueCard';

const fs = require('fs');
const path = require('path');

const source = (...rel) => fs.readFileSync(path.join(__dirname, '..', ...rel), 'utf8').replace(/\r\n/g, '\n');

// Every prop the component takes, as a spy, with the ones a pick needs filled in.
const propsFor = (src, opening, over) => {
  const from = src.indexOf(opening);
  const list = src.slice(from, src.indexOf('\n}) ', from));
  const props = Object.fromEntries([...list.matchAll(/^\s+([A-Za-z_]+)(?: = [^,]+)?,/gm)].map((m) => [m[1], jest.fn()]));
  return { ...props, colors: {}, ...over };
};

const FLOCK = 5;
const WHERE = { latitude: 40.6197, longitude: -75.3699 };

const sheet = (over) => propsFor(source('components', 'overlays', 'VenueDetailSheet.js'), 'const VenueDetailSheet = ({', {
  DialogBehavior: () => null,
  SearchInputLocal: () => null,
  httpUrl: () => null,
  // What GET /api/venues/details answers.
  venueDetailModal: { place_id: 'ChIJcopper', name: 'The Copper Finch', formatted_address: '214 Main St', price_level: 2, rating: 4.4, location: WHERE, loading: false, photos: [], photo_url: null },
  venueDetailPhotoIdx: 0,
  venueDetailPromos: [],
  venueDetailEvents: [],
  venueDetailReviews: [],
  venueDetailReviewTotal: 0,
  venueDetailReviewsError: null,
  venueDetailReturnTo: null,
  venueDetailCrowd: null,
  venueOwnerView: false,
  pickingVenueForDm: false,
  pickingVenueForFlockId: FLOCK,
  showReviewForm: false,
  reviewRating: 0,
  reviewText: '',
  reviewSubmitting: false,
  flocks: [],
  partySize: null,
  ...over,
});

const card = (over) => propsFor(source('components', 'venue', 'ConsumerVenueCard.js'), 'export default function ConsumerVenueCard({', {
  activeVenue: { id: 1, place_id: 'ChIJcopper', name: 'The Copper Finch', type: 'Bar', addr: '214 Main St', stars: 4.4, price_level: 2, location: WHERE, photo_url: null },
  allVenues: [],
  crowdAlternatives: [],
  crowdData: null,
  crowdFetchFailed: true,
  crowdLoading: false,
  checkinSaving: false,
  checkinJustSaved: false,
  lastCheckinAt: () => null,
  partySize: null,
  tableParty: 2,
  sensorData: null,
  sensorHistory: [],
  selectedDmId: null,
  pickingVenueForCreate: true,
  pickingVenueForDm: false,
  pickingVenueForFlockId: FLOCK,
  venueDetailHistory: [],
  venueDetailReturnTo: null,
  venueOwnerView: false,
  ...over,
});

test('only the host of a plan sets where it goes', () => {
  expect(onlySuggests({ creatorId: 7 }, { id: '7' })).toBe(false);
  expect(onlySuggests({ creatorId: 7 }, { id: 8 })).toBe(true);
  expect(onlySuggests(undefined, { id: 8 })).toBe(false);
});

test('my one vote moves to the venue, onto the row it already has', () => {
  const votes = [
    { venue: 'Corvid', place_id: 'c', voters: ['You', 'Bo'] },
    { venue: 'The Copper Finch', place_id: 'f', voters: ['Cal'] },
  ];
  expect(withMyVoteOn(votes, { name: 'The Copper Finch', place_id: 'f' }).map((v) => [v.venue, v.voters])).toEqual([
    ['Corvid', ['Bo']],
    ['The Copper Finch', ['Cal', 'You']],
  ]);
  expect(withMyVoteOn(votes, { name: 'Elsewhere', place_id: 'e' })[2]).toEqual({ venue: 'Elsewhere', type: 'Venue', place_id: 'e', voters: ['You'] });
  // The tiles a refusal goes back to are left as they were.
  expect(votes[0].voters).toEqual(['You', 'Bo']);
});

test('a row only the plan\'s link has voted on learns which place it is from mine', () => {
  const fromTheLink = [{ venue: 'The Copper Finch', place_id: null, voters: [], guestVotes: 2 }];
  const mine = { venue: 'The Copper Finch', voters: ['You'], guestVotes: 2 };
  expect(withMyVoteOn(fromTheLink, { name: 'The Copper Finch', place_id: 'f' })).toEqual([{ ...mine, place_id: 'f' }]);
  expect(withMyVoteOn(fromTheLink, { name: 'The Copper Finch' })).toEqual([{ ...mine, place_id: null }]);
  expect(withMyVoteOn([{ ...fromTheLink[0], place_id: 'first' }], { name: 'The Copper Finch', place_id: 'f' })[0].place_id).toBe('first');
});

test('every way of voting in the chat goes through it', () => {
  const chat = source('screens', 'ChatDetail.js');
  expect(chat).toContain('updateFlockVotes(selectedFlockId, withMyVoteOn(flockVotesAll, { name: venueName, type: venueType, place_id: venuePlaceId }));');
  expect(chat).toContain('updateFlockVotes(selectedFlockId, withMyVoteOn(current, vc));');
  expect(chat).not.toMatch(/voters: \['You'\]/);
});

describe.each([
  ['the venue sheet', VenueDetailSheet, sheet, 'Add to Flock'],
  ['the map card', ConsumerVenueCard, card, 'Select Venue'],
])('%s', (_, Component, props, hostLabel) => {
  test.each([[false, hostLabel], [true, 'Suggest to flock']])('hands the pick over, with where it is (suggests: %s)', (pickSuggests, label) => {
    const p = props({ pickSuggests });
    render(<Component {...p} />);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(label) }));
    expect(p.pickVenueForFlock).toHaveBeenCalledTimes(1);
    expect(p.pickVenueForFlock).toHaveBeenCalledWith(FLOCK, expect.objectContaining({
      name: 'The Copper Finch', addr: '214 Main St', place_id: 'ChIJcopper', price_level: 2, location: WHERE,
    }));
    expect(p.setPickingVenueForFlockId).toHaveBeenCalledWith(null);
    expect(p.setCurrentScreen).toHaveBeenCalledWith('chatDetail');
  });
});

test('a host\'s pick is saved, and a member\'s is a card in the chat with their vote', () => {
  const app = source('App.js');
  const from = app.indexOf('const pickVenueForFlock = useCallback(');
  const body = app.slice(app.indexOf('(flockId, venue) =>', from), app.indexOf('}, [shareVenueToChat', from) + 1);
  const pick = (me) => {
    const calls = [];
    const spy = (name) => (...args) => { calls.push([name, ...args]); };
    const deps = {
      flocksRef: { current: [{ id: FLOCK, creatorId: 7, votes: [{ venue: 'Corvid', voters: ['You'] }] }] },
      meRef: { current: { id: me } },
      onlySuggests,
      withMyVoteOn,
      updateFlockVenue: spy('save'),
      shareVenueToChat: spy('share'),
      updateFlockVotes: spy('vote'),
      showToast: spy('toast'),
    };
    // eslint-disable-next-line no-new-func
    new Function(...Object.keys(deps), `return (${body});`)(...Object.values(deps))(FLOCK, { name: 'The Copper Finch', place_id: 'f' });
    return calls;
  };
  expect(pick(7).map((c) => c[0])).toEqual(['save']);
  const member = pick(8);
  expect(member.map((c) => c[0])).toEqual(['share', 'vote', 'toast']);
  expect(member[1][2].map((v) => v.voters)).toEqual([[], ['You']]);
  expect(member[2][1]).toBe('The Copper Finch is on the table, with your vote.');
});
