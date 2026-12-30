/** A plan's places as friends see them: what is on at each that night, or what there is to do, with the place's own site. */
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import NIGHTS from '../website/tonight.json';
import EVE from '../website/newYearsEve.json';
import DROPS from '../website/newYearsEveDrops.json';
import NEW_YEARS_DAY from '../website/newYearsDay.json';
import THINGS from '../website/thingsToDo.json';
import { DAYS } from '../website/tonightNow';
import { hourText, whereOf } from '../website/tonightList';
import { wordsFor } from '../website/newYearsEveList';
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
    expect(found).toEqual({ [listed.name]: { line: what, site: siteOf(listed.place.u), href: listed.place.u } });
  });

  test('its hour too where the plan has another one, and what it is the hour of', async () => {
    const [h, m] = hour.split(':').map(Number);
    const early = new Date(2027, 0, dayFor(weekday), h - 1, m);
    expect(shown((await whatsThere([listed.name], early))[listed.name].line)).toBe(shown(`Starts at ${hourText(hour)}${SEP}${what}`));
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
      expect(here.filter((p) => p.at === place.at).map((p) => [wordsFor({ ...p, o: 0 }), p.p, p.o && `${p.o}+`].filter(Boolean).join(SEP))).toContain(line);
    }
  });

  test('midnight ends the night, so it is nearest the last thing on', async () => {
    const rows = every(EVE);
    const later = (at) => (at < '04:00' ? `24${at}` : at);
    const twice = rows.filter((row) => rows.some((r) => r.name === row.name && r.place.at !== row.place.at)).map((row) => row.name);
    expect(twice.length).toBeGreaterThan(20);
    for (const name of new Set(twice)) {
      const here = rows.filter((row) => row.name === name).map((row) => row.place);
      const last = here.map((place) => place.at).sort((a, b) => later(a).localeCompare(later(b))).pop();
      const { line } = (await whatsThere([name], new Date(2027, 0, 1, 0)))[name];
      const words = here.filter((place) => place.at === last).map((place) => shown(wordsFor({ ...place, o: 0 })));
      expect([name, words.some((said) => shown(line).includes(said))]).toEqual([name, true]);
    }
  });

  test('to somebody on another clock the hour is the one there, and says so', async () => {
    const [h, m] = hour.split(':').map(Number);
    // The reader's own clock, an hour behind the one there.
    const readBehind = (at) => Object.assign(at, { getHours: () => (new Date(at).getHours() + 23) % 24 });
    expect((await whatsThere([listed.name], readBehind(planAt(dayFor(weekday), hour))))[listed.name].line).toBe(what);
    const early = readBehind(new Date(2027, 0, dayFor(weekday), h - 1, m));
    expect(shown((await whatsThere([listed.name], early))[listed.name].line)).toBe(shown(`Starts at ${hourText(hour)} ET${SEP}${what}`));
  });

  test('what falls that night in a town without a page of its own', async () => {
    const onAreas = new Set(every(EVE).map((row) => row.name));
    const lines = {};
    for (const { places } of DROPS.parts) {
      for (const place of places) {
        const name = `${place.n}, ${place.t}`;
        const { line, href } = (await whatsThere([name], new Date(2026, 11, 31, 17, 1)))[name];
        expect([name, line.length > 10]).toEqual([name, true]);
        if (!onAreas.has(name)) { lines[place.n] = shown(line); expect([name, href]).toEqual([name, place.s ? `/new-years-eve/${place.s}` : place.u]); }
      }
    }
    expect(lines['First Night Bradford']).toBe('At midnight \u00b7 A gazebo');
    expect(lines["Krumpe's Donut Drop"]).toBe('Starts at 5 PM \u00b7 A giant donut \u00b7 Free');
    expect(lines['First Night Oil City']).toMatch(/^At 6:30 PM \u00b7 Fireworks with a bonfire/);
  });

  test('what is on there on New Year\'s Day, and at midnight on the night before it', async () => {
    const all = [...NEW_YEARS_DAY.lists.flatMap(({ parts }) => parts), ...NEW_YEARS_DAY.more].flatMap(({ places }) => places);
    expect(all.length).toBeGreaterThan(100);
    for (const { n, t, at, w } of all) {
      const [h, m] = at.split(':').map(Number);
      const name = `${n}, ${t}`;
      expect([name, (await whatsThere([name], new Date(2027, 0, 1, h, m)))[name].line.length >= w.length - 20]).toEqual([name, true]);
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
    expect(found[listed.name].line).toMatch(/^Starts at 8:15\sPM\s\u00b7 Open mic night$/);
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
  const open = (plan, now = new Date(2027, 0, 5, 12)) => {
    window.history.pushState({}, '', `/w/${TOKEN}`);
    jest.spyOn(Date, 'now').mockImplementation(() => now.getTime());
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
    expect(await screen.findByText(what)).toBeInTheDocument();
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
    const line = await screen.findByText(what);
    const where = line.closest('.gi-fact');
    expect(within(where).getByRole('link', { name: 'Google Maps' })).toHaveAttribute('href', `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(listed.name)}`);
    expect(within(where).getByRole('link', { name: 'Apple Maps' })).toHaveAttribute('href', `https://maps.apple.com/?q=${encodeURIComponent(listed.name)}`);
    expect(within(where).getByRole('link', { name: siteOf(listed.place.u) })).toHaveAttribute('href', listed.place.u);
    expect(within(row(listed.name)).queryByRole('link')).toBeNull();
    expect(within(row(other.name)).getByText(other.place.w)).toBeInTheDocument();
  });

  test.each([
    ['its line and link take the room kept for them', listed.name, true],
    ['the room goes when no list has the place', 'Our Kitchen, York, PA', false],
  ])('nothing below the Where line waits for the lists: %s', async (_, name, found) => {
    let answer;
    owners = [];
    open(planOf({ status: 'confirmed', chosenVenue: name }, [name]));
    const { fetch } = global;
    global.fetch = jest.fn((url, init) => (/public-nights$/.test(url) ? new Promise((done) => { answer = () => done(fetch(url, init)); }) : fetch(url, init)));
    const where = (await screen.findByText(name, { selector: '.gi-fact-v > span' })).closest('.gi-fact');
    const lines = () => [...where.querySelectorAll('.gi-fact-what')].map((line) => line.textContent);
    const kept = () => where.querySelectorAll('.gi-fact-coming').length;
    expect([lines(), kept()]).toEqual([['\u00a0'], 1]);
    await waitFor(() => expect(answer).toBeDefined());
    expect([lines(), kept()]).toEqual([['\u00a0'], 1]);
    answer();
    await waitFor(() => expect(kept()).toBe(0));
    expect(lines()).toEqual(found ? [what] : []);
  });

  test('what has a page here leads to that page, where the whole night is', async () => {
    const [picked, other2] = DROPS.parts.flatMap(({ places }) => places).filter((place) => place.s && place.falls === '00:00');
    const nameOf = (place) => `${place.n}, ${place.t}`;
    const eve = new Date(2026, 11, 31, 23).toISOString();
    open(planOf({ when: eve, chosenVenue: nameOf(picked) }, [nameOf(picked), nameOf(other2)]), new Date(2026, 11, 30, 12));
    const mine = await screen.findByRole('link', { name: 'Details' });
    expect(mine).toHaveAttribute('href', `/new-years-eve/${picked.s}`);
    expect(mine.closest('.gi-fact')).not.toBeNull();
    expect(within(mine.closest('.gi-fact')).queryByRole('link', { name: siteOf(picked.u) })).toBeNull();
    const theirs = within(row(nameOf(other2))).getByRole('link', { name: `Details of ${nameOf(other2)}` });
    expect(theirs).toHaveAttribute('href', `/new-years-eve/${other2.s}`);
    expect(theirs).toHaveTextContent('Details');
  });

  test('names with no town in them ask the lists for nothing', async () => {
    open(planOf({ chosenVenue: 'Good Dog Bar' }, ['Good Dog Bar', 'Corner Tap']));
    await screen.findByText('Good Dog Bar', { selector: '.gi-venue-name' });
    expect(screen.queryByRole('link', { name: /Maps/ })).toBeNull();
    expect(global.fetch.mock.calls.some(([url]) => /public-nights/.test(url))).toBe(false);
  });
});
