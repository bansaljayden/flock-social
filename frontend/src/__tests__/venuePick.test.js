/** @jest-environment jsdom */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { onlySuggests, plansTakingAPlace, samePlace, withMyVoteOn, withoutMyVote, withPlansPlace } from '../lib/venuePick';
import PlanChooserHost, { closePlanChooser, openPlanChooser } from '../components/ui/PlanChooser';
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
      pickingVenueSuggests: false,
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

test('on a place locked in, a member\'s pick is a card in the chat and casts no vote', () => {
  const app = source('App.js');
  const from = app.indexOf('const pickVenueForFlock = useCallback(');
  const body = app.slice(app.indexOf('(flockId, venue) =>', from), app.indexOf('}, [shareVenueToChat', from) + 1);
  for (const status of ['confirmed', 'locked']) {
    const calls = [];
    const spy = (name) => (...args) => { calls.push([name, ...args]); };
    const deps = {
      flocksRef: { current: [{ id: FLOCK, creatorId: 7, status, votes: [{ venue: 'Corvid', voters: ['You'] }] }] },
      meRef: { current: { id: 8 } },
      onlySuggests,
      withMyVoteOn,
      pickingVenueSuggests: false,
      updateFlockVenue: spy('save'),
      shareVenueToChat: spy('share'),
      updateFlockVotes: spy('vote'),
      showToast: spy('toast'),
    };
    // eslint-disable-next-line no-new-func
    new Function(...Object.keys(deps), `return (${body});`)(...Object.values(deps))(FLOCK, { name: 'The Copper Finch', place_id: 'f' });
    expect(calls.map((c) => c[0])).toEqual(['share', 'toast']);
    expect(calls[1][1]).toBe('The Copper Finch is in the chat.');
  }
});

test('a pick started as a suggestion goes on the vote for the host too, and the plan keeps its place', () => {
  const app = source('App.js');
  const from = app.indexOf('const pickVenueForFlock = useCallback(');
  const body = app.slice(app.indexOf('(flockId, venue) =>', from), app.indexOf('}, [shareVenueToChat', from) + 1);
  const pick = ({ status, flockId = FLOCK }) => {
    const calls = [];
    const spy = (name) => (...args) => { calls.push([name, ...args]); };
    const deps = {
      flocksRef: { current: [{ id: FLOCK, creatorId: 7, status, venue: 'Corvid', votes: [{ venue: 'Corvid', voters: ['You', 'Bo'] }] }] },
      meRef: { current: { id: 7 } },
      onlySuggests,
      withMyVoteOn,
      pickingVenueSuggests: true,
      updateFlockVenue: spy('save'),
      shareVenueToChat: spy('share'),
      updateFlockVotes: spy('vote'),
      showToast: spy('toast'),
    };
    // eslint-disable-next-line no-new-func
    new Function(...Object.keys(deps), `return (${body});`)(...Object.values(deps))(flockId, { name: 'The Copper Finch', place_id: 'f' });
    return calls;
  };
  const host = pick({ status: 'planning' });
  expect(host.map((c) => c[0])).toEqual(['share', 'vote', 'toast']);
  expect(host[0][2]).toEqual(expect.objectContaining({ name: 'The Copper Finch', place_id: 'f' }));
  // The host's one vote leaves the plan's own place for the one they suggested.
  expect(host[1][2].map((v) => [v.venue, v.voters])).toEqual([['Corvid', ['Bo']], ['The Copper Finch', ['You']]]);
  expect(host[2][1]).toBe('The Copper Finch is on the table, with your vote.');
  // A place locked in takes no more votes from the host either.
  for (const status of ['confirmed', 'locked', 'completed', 'cancelled']) {
    const closed = pick({ status });
    expect(closed.map((c) => c[0])).toEqual(['share', 'toast']);
    expect(closed[1][1]).toBe('The Copper Finch is in the chat.');
  }
  // A plan that is not on the list has no vote to go on.
  expect(pick({ status: 'planning', flockId: 99 }).map((c) => c[0])).toEqual(['save']);
});

test('a place found on Discover can go into a plan that is still deciding', () => {
  const plans = [
    { id: 1, name: 'Friday dinner', status: 'planning' },
    { id: 2, name: 'Locked', status: 'confirmed' },
    { id: 3, name: 'Done', status: 'completed' },
    { id: 4, name: 'Off', status: 'cancelled' },
    { id: 5, name: 'Last week', status: 'planning', finished: true },
    null,
  ];
  expect(plansTakingAPlace(plans).map((f) => f.id)).toEqual([1]);
  expect(plansTakingAPlace(undefined)).toEqual([]);
});

describe('Add to Flock on a place found on Discover', () => {
  const plans = [
    { id: 11, name: 'Friday dinner', status: 'planning', time: 'Fri 7:00 PM' },
    { id: 12, name: 'Birthday', status: 'planning', time: 'TBD' },
    { id: 13, name: 'Saturday', status: 'confirmed', time: 'Sat 8:00 PM' },
  ];
  const fromDiscover = (flocks) => sheet({ pickingVenueForFlockId: null, pickingVenueForCreate: false, pickSuggests: false, flocks });
  const open = (p) => {
    render(<><PlanChooserHost /><VenueDetailSheet {...p} /></>);
    fireEvent.click(screen.getByRole('button', { name: /Add to Flock/ }));
  };

  test('with no plan deciding, it starts a new plan as it did', () => {
    const p = fromDiscover([plans[2]]);
    open(p);
    expect(screen.queryByText('A new plan')).toBeNull();
    expect(p.setSelectedVenueForCreate).toHaveBeenCalledWith(expect.objectContaining({ name: 'The Copper Finch', place_id: 'ChIJcopper' }));
    expect(p.setCurrentScreen).toHaveBeenCalledWith('create');
  });

  test('the plans still deciding are offered, and the one picked gets the place', () => {
    const p = fromDiscover(plans);
    open(p);
    expect(screen.getByText('Add The Copper Finch to')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Saturday/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Birthday/ }).textContent).toContain('Time still open');
    fireEvent.click(screen.getByRole('button', { name: /Friday dinner/ }));
    expect(p.pickVenueForFlock).toHaveBeenCalledTimes(1);
    expect(p.pickVenueForFlock).toHaveBeenCalledWith(11, expect.objectContaining({
      name: 'The Copper Finch', addr: '214 Main St', place_id: 'ChIJcopper', price_level: 2, location: WHERE,
    }));
    expect(p.setSelectedFlockId).toHaveBeenCalledWith(11);
    expect(p.setCurrentScreen).toHaveBeenCalledWith('chatDetail');
    expect(p.setSelectedVenueForCreate).not.toHaveBeenCalled();
    expect(screen.queryByText('A new plan')).toBeNull();
  });

  test('Cancel leaves the place open, and a new plan is still one tap away', () => {
    const p = fromDiscover(plans);
    open(p);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('A new plan')).toBeNull();
    expect(p.pickVenueForFlock).not.toHaveBeenCalled();
    expect(p.setCurrentScreen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Add to Flock/ }));
    fireEvent.click(screen.getByRole('button', { name: /A new plan/ }));
    expect(p.pickVenueForFlock).not.toHaveBeenCalled();
    expect(p.setCurrentScreen).toHaveBeenCalledWith('create');
  });

  test('with no chooser mounted the button still starts a plan', () => {
    const onNew = jest.fn();
    openPlanChooser({ venueName: 'The Copper Finch', plans: [{ id: 1, name: 'Friday dinner', when: 'Fri' }], onPick: jest.fn(), onNew });
    expect(onNew).toHaveBeenCalledTimes(1);
    expect(() => closePlanChooser()).not.toThrow();
  });

  test('the app mounts the chooser and closes it wherever it closes the maps sheet', () => {
    const app = source('App.js');
    expect(app).toContain('<PlanChooserHost DialogBehavior={DialogBehavior} />');
    const count = (re) => (app.match(re) || []).length;
    expect(count(/closePlanChooser\(\);/g)).toBe(count(/closeMapsChooser\(\);/g));
  });
});

describe('the plan\'s own place among the vote rows', () => {
  const rows = [{ venue: 'Copper Finch', place_id: 'ChIJa', voters: ['Jo'], guestCount: 1 }];

  test('it is listed with no votes once another place has some, with the plan\'s place id', () => {
    expect(withPlansPlace(rows, 'Lantern Room', 'ChIJb')).toEqual([
      rows[0],
      { venue: 'Lantern Room', type: 'Venue', place_id: 'ChIJb', voters: [], guestCount: 0 },
    ]);
    // A plan made with a place that has no id has none to give.
    expect(withPlansPlace(rows, 'Lantern Room')[1].place_id).toBeNull();
  });

  test('a row it already has is left alone', () => {
    expect(withPlansPlace(rows, 'Copper Finch')).toBe(rows);
    expect(withPlansPlace(rows, 'Copper Finch', 'ChIJa')).toBe(rows);
    // Under its own name there is one row, whichever branch's id that row carries.
    expect(withPlansPlace(rows, 'Copper Finch', 'ChIJother')).toBe(rows);
  });

  test('a row only the plan\'s link has voted on is given the plan\'s place id', () => {
    const fromTheLink = [rows[0], { venue: 'Lantern Room', place_id: null, voters: [], guestCount: 2 }];
    expect(withPlansPlace(fromTheLink, 'Lantern Room', 'ChIJb')).toEqual([
      rows[0],
      { venue: 'Lantern Room', place_id: 'ChIJb', voters: [], guestCount: 2 },
    ]);
    // The rows handed in are the tally on screen, and stay as they were.
    expect(fromTheLink[1].place_id).toBeNull();
    // An id another row already carries is not given to a second one.
    const twice = [
      { venue: 'lantern room', place_id: null, voters: [], guestCount: 1 },
      { venue: 'Lantern Room', place_id: 'ChIJb', voters: ['Jo'] },
    ];
    expect(withPlansPlace(twice, 'Lantern Room', 'ChIJb')).toBe(twice);
  });

  test('with no votes, no place or a place still to be decided there is nothing to add', () => {
    expect(withPlansPlace([], 'Lantern Room')).toEqual([]);
    expect(withPlansPlace(undefined, 'Lantern Room')).toEqual([]);
    expect(withPlansPlace(rows, null)).toBe(rows);
    expect(withPlansPlace(rows, 'TBD')).toBe(rows);
  });

  test('the vote sheet asks for it with no votes at all', () => {
    const alone = [{ venue: 'Lantern Room', type: 'Venue', place_id: 'ChIJb', voters: [], guestCount: 0 }];
    expect(withPlansPlace([], 'Lantern Room', 'ChIJb', { alone: true })).toEqual(alone);
    expect(withPlansPlace(undefined, 'Lantern Room', 'ChIJb', { alone: true })).toEqual(alone);
    expect(withPlansPlace([], 'TBD', null, { alone: true })).toEqual([]);
    expect(withPlansPlace(rows, 'Lantern Room', 'ChIJb', { alone: true })).toEqual([rows[0], alone[0]]);
  });

  test('a row for the same place under another spelling is its row, and no second one is added', () => {
    const sameId = [{ venue: 'The Lantern Room', place_id: 'ChIJb', voters: ['Jo'] }];
    expect(withPlansPlace(sameId, 'Lantern Room', 'ChIJb')).toBe(sameId);
    const sameName = [{ venue: ' lantern  ROOM', place_id: 'ChIJb', voters: ['Jo'] }];
    expect(withPlansPlace(sameName, 'Lantern Room')).toBe(sameName);
    const noId = [{ venue: 'lantern room', voters: [], guestCount: 1 }];
    expect(withPlansPlace(noId, 'Lantern Room', 'ChIJb')).toEqual([
      { venue: 'lantern room', place_id: 'ChIJb', voters: [], guestCount: 1 },
    ]);
  });
});

describe('two names for one place', () => {
  test('the place ids decide when both sides have one', () => {
    expect(samePlace('The Lantern Room', 'Lantern Room', 'ChIJb', 'ChIJb')).toBe(true);
    expect(samePlace('Lantern Room', 'lantern room', 'ChIJb', 'ChIJc')).toBe(false);
  });

  test('the names decide when an id is missing, whatever their case and spacing', () => {
    expect(samePlace('Lantern Room', '  lantern   ROOM ')).toBe(true);
    expect(samePlace('Lantern Room', 'lantern room', 'ChIJb')).toBe(true);
    expect(samePlace('Lantern Room', 'lantern room', null, 'ChIJc')).toBe(true);
    expect(samePlace('Lantern Room', 'Lantern Rooms')).toBe(false);
    expect(samePlace('Lantern Room', 'LanternRoom')).toBe(false);
  });

  test('one name is one vote option, whatever ids come with it', () => {
    // Votes are kept by name, so a second row under the same name could never hold a vote.
    expect(samePlace('Starbucks', 'Starbucks', 'ChIJa', 'ChIJb')).toBe(true);
  });

  test('no name is no place', () => {
    expect(samePlace('', '')).toBe(false);
    expect(samePlace(null, undefined, 'ChIJb', 'ChIJb')).toBe(false);
    expect(samePlace('Lantern Room', null)).toBe(false);
  });
});

test('taking a vote back leaves every place up, mine at no votes until the server answers', () => {
  const votes = [
    { venue: 'Kome', place_id: 'k', voters: ['You'] },
    { venue: 'Bolete', place_id: 'b', voters: [] },
    { venue: 'Corvid', place_id: 'c', voters: ['Ana', 'You'] },
  ];
  expect(withoutMyVote(votes).map((v) => [v.venue, v.voters])).toEqual([['Kome', []], ['Bolete', []], ['Corvid', ['Ana']]]);
  expect(votes[0].voters).toEqual(['You']);
  expect(withoutMyVote(undefined)).toEqual([]);
});
