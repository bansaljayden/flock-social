/** A plan's places as friends see them: what is on at each that night, or what there is to do, with the place's own site. */
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import NIGHTS from '../website/tonight.json';
import EVE from '../website/newYearsEve.json';
import THINGS from '../website/thingsToDo.json';
import { DAYS } from '../website/tonightNow';
import { hourText, whereOf } from '../website/tonightList';
import { whatsThere } from '../website/whatsThere';
import GuestInvite from '../website/GuestInvite';

const SEP = '\u00a0\u00b7 ';
// As testing-library reads a page: any space is one plain space.
const shown = (line) => line.replace(/\s+/g, ' ');
const reply = (status, body) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });
const every = (list) => list.areas.flatMap((area) => area.places.map((place) => ({ area, place, name: whereOf(area, place) })));
const siteOf = (url) => new URL(url).hostname.replace(/^www\./, '');
// Monday, January 11, 2027 and the six days after it, no holiday among them.
const dayFor = (weekday) => 11 + DAYS.findIndex(([id]) => id === weekday);
const planAt = (day, at) => { const [h, m] = at.split(':').map(Number); return new Date(2027, 0, day, h, m); };
const once = (rows) => rows.filter((row) => rows.filter(({ name }) => name === row.name).length === 1);

const nights = every(NIGHTS);
const things = every(THINGS);
const listed = nights.find(({ place }) => place.on.length === 1 && place.on[0].length === 3 && Number(place.on[0][1].slice(0, 2)) > 11);
const [weekday, hour, what] = listed.place.on[0];
const toDo = things.filter(({ name, place }) => !place.e && !nights.some((n) => n.name === name));

let owners;
beforeEach(() => {
  owners = [];
  window.localStorage.clear();
  global.fetch = jest.fn(() => reply(200, { places: owners }));
});
afterEach(() => { jest.restoreAllMocks(); window.history.pushState({}, '', '/'); });

describe('what the lists say of a place', () => {
  test('its weekly night, on a plan for that day', async () => {
    const found = await whatsThere([listed.name], planAt(dayFor(weekday), hour));
    expect(found).toEqual({ [listed.name]: { line: `${hourText(hour)}${SEP}${what}`, site: siteOf(listed.place.u), href: listed.place.u } });
  });

  test('not on another day, nor on a holiday', async () => {
    const other = dayFor(weekday) === 11 ? 12 : dayFor(weekday) - 1;
    expect((await whatsThere([listed.name], planAt(other, hour)))[listed.name]?.line || '').not.toContain(hourText(hour));
    const friday = nights.find(({ place }) => place.on.length === 1 && place.on[0][0] === 'fri');
    expect((await whatsThere([friday.name], new Date(2027, 0, 1, 20)))[friday.name]?.line || '').not.toContain(hourText(friday.place.on[0][1]));
  });

  test('of two things on New Year\'s Eve, the one nearest the plan\'s hour, with its price', async () => {
    const rows = every(EVE);
    const { name } = rows.find((row) => new Set(rows.filter((r) => r.name === row.name).map((r) => r.place.at)).size > 1);
    const here = rows.filter((row) => row.name === name).map((row) => row.place);
    for (const place of here) {
      const [h, m] = place.at.split(':').map(Number);
      const { line } = (await whatsThere([name], new Date(2026, 11, 31, h, m)))[name];
      expect(here.filter((p) => p.at === place.at).map((p) => [hourText(p.at), p.w, p.p, p.o && `${p.o}+`].filter(Boolean).join(SEP))).toContain(line);
    }
  });

  test('what there is to do at a place with nothing on that night, until its season ends', async () => {
    const { name, place } = once(toDo)[0];
    expect((await whatsThere([name], planAt(12, '19:00')))[name]).toEqual({ line: place.w, site: siteOf(place.u), href: place.u });
    expect((await whatsThere([name], null))[name].line).toBe(place.w);
    const winter = once(things).find((row) => row.place.e && !nights.some((n) => n.name === row.name));
    const [y, m, d] = winter.place.e.split('-').map(Number);
    expect((await whatsThere([winter.name], new Date(y, m - 1, d, 21)))[winter.name].line).toBe(winter.place.w);
    expect(await whatsThere([winter.name], new Date(y, m - 1, d + 1, 21))).toEqual({});
  });

  test('what its owner has changed since', async () => {
    owners = [{ name: listed.place.n, town: listed.place.t, same: [], nights: [[weekday, '20:15', 'Open mic night', '2027-01-04']] }];
    const found = await whatsThere([listed.name], planAt(dayFor(weekday), hour));
    expect(found[listed.name].line).toBe(`8:15 PM${SEP}Open mic night`);
  });

  test('a place on no list has nothing', async () => {
    expect(await whatsThere(['Our Kitchen, Bethlehem, PA'], planAt(12, '19:00'))).toEqual({});
  });
});

describe('the plan page', () => {
  const TOKEN = 'AbCdEfGhJkLmNpQrStUvWxYz';
  const other = once(toDo)[0];
  const when = planAt(dayFor(weekday), hour).toISOString();
  const planOf = (flock, venues) => ({
    flock: { name: 'Night out', when, status: 'planning', chosenVenue: null, ...flock },
    host: 'Maya', unclaimed: true, going: 1, people: [{ name: 'Maya', rsvp: 'in', kind: 'guest', isHost: true }], budget: null, reconfirm: null,
    venues: venues.map((venue_name) => ({ venue_name, votes: 0 })),
  });
  const open = (plan) => {
    window.history.pushState({}, '', `/w/${TOKEN}`);
    jest.spyOn(Date, 'now').mockImplementation(() => new Date(2027, 0, 5, 12).getTime());
    const sent = [];
    global.fetch = jest.fn((url, init = {}) => {
      if (/public-nights$/.test(url)) return reply(200, { places: owners });
      if (/\/vote$/.test(url)) { sent.push(JSON.parse(init.body)); return reply(201, { venues: plan.venues }); }
      return reply(200, /\/me$/.test(url) ? { status: 'in' } : plan);
    });
    render(<GuestInvite />);
    return sent;
  };
  const row = (name) => screen.getByText(name, { selector: '.gi-venue-name' }).closest('li');

  test('each place in the vote says what is on there and links to its own site, beside the button that votes', async () => {
    window.localStorage.setItem(`flock_guest_${TOKEN}`, JSON.stringify({ guestToken: '11111111-2222-4333-8444-555555555555', name: 'Sam', status: 'in' }));
    const sent = open(planOf({}, [listed.name, other.name, 'Our Kitchen']));
    expect(await screen.findByText(shown(`${hourText(hour)}${SEP}${what}`))).toBeInTheDocument();
    expect(within(row(other.name)).getByText(other.place.w)).toBeInTheDocument();
    const link = within(row(listed.name)).getByRole('link');
    expect(link).toHaveAttribute('href', listed.place.u);
    expect(link).toHaveTextContent(siteOf(listed.place.u));
    expect(link.closest('button')).toBeNull();
    expect(within(row('Our Kitchen')).queryByRole('link')).toBeNull();
    fireEvent.click(within(row(other.name)).getByText(other.place.w));
    await waitFor(() => expect(sent.map((body) => body.venueName || body.venue_name)).toEqual([other.name]));
  });

  test('a place that is picked says it once, by the maps apps in the Where line', async () => {
    open(planOf({ status: 'confirmed', chosenVenue: listed.name }, [listed.name, other.name]));
    const line = await screen.findByText(shown(`${hourText(hour)}${SEP}${what}`));
    const where = line.closest('.gi-fact');
    expect(within(where).getByRole('link', { name: 'Google Maps' })).toHaveAttribute('href', `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(listed.name)}`);
    expect(within(where).getByRole('link', { name: 'Apple Maps' })).toHaveAttribute('href', `https://maps.apple.com/?q=${encodeURIComponent(listed.name)}`);
    expect(within(where).getByRole('link', { name: siteOf(listed.place.u) })).toHaveAttribute('href', listed.place.u);
    expect(within(row(listed.name)).queryByRole('link')).toBeNull();
    expect(within(row(other.name)).getByText(other.place.w)).toBeInTheDocument();
  });

  test('names with no town in them ask the lists for nothing', async () => {
    open(planOf({ chosenVenue: 'Good Dog Bar' }, ['Good Dog Bar', 'Corner Tap']));
    await screen.findByText('Good Dog Bar', { selector: '.gi-venue-name' });
    expect(screen.queryByRole('link', { name: /Maps/ })).toBeNull();
    expect(global.fetch.mock.calls.some(([url]) => /public-nights/.test(url))).toBe(false);
  });
});
