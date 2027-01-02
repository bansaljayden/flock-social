/** Winter: /winter and its lists of ice festivals, restaurant weeks, shows and plunges. */
const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, screen, fireEvent, cleanup, within } = require('@testing-library/react');
const DATA = require('../website/winter.json');
const { WINTER_ENDS } = require('../website/tonightNow');
const { byMonth, daysText, LISTS, winterHref, winterWords } = require('../website/winterList');
const { PAGE_CARDS } = require('../website/shareCard');
const { START_DAYS_AHEAD } = require('../lib/planLink');
const { forToday, forWinter, winterPage } = require('../../functions/_lib/tonight.js');
const Winter = require('../website/Winter').default;
const ThingsToDo = require('../website/ThingsToDo').default;

jest.mock('../lib/consentBarHold', () => ({ holdConsentBar: jest.fn() }));

const FRONTEND = path.join(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(FRONTEND, ...p), 'utf8').replace(/\r\n/g, '\n');
const IDS = DATA.lists.map(({ id }) => id);
const ROUTES = ['/winter', ...IDS.map((id) => `/winter/${id}`)];
const placesOf = (groups) => groups.flatMap(({ places }) => places);
const everyPlace = LISTS.flatMap(({ parts }) => placesOf(parts));
// A train or reptile show may stand on the shows and fairs as well, where its page is.
const eachOnce = everyPlace.filter((place) => !place.in);
const asked = (href) => new URLSearchParams(new URL(href, 'https://flockcorp.com').hash.slice(1));
const plain = (text) => text.replace(/\s+/g, ' ');

const BEFORE = '2026-12-26T17:00:00Z';
// The calendar day a link's plan falls on: the start form reads an hour before 4 AM as the end of the night it is given.
const fallsOn = (q) => {
  const day = new Date(`${q.get('on')}T12:00:00Z`);
  if (q.get('at') < '04:00') day.setUTCDate(day.getUTCDate() + 1);
  return day.toISOString().slice(0, 10);
};
const open = (address, Page = Winter, now = BEFORE) => {
  jest.useFakeTimers('modern');
  jest.setSystemTime(new Date(now));
  window.history.pushState(null, '', address);
  return render(React.createElement(Page));
};
const namesOf = (container) => [...container.querySelectorAll('.tn-row .tn-place')].map((a) => a.textContent);

beforeEach(() => {
  document.head.innerHTML = '<meta name="description" content="Before.">';
  window.sessionStorage.clear();
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  window.history.pushState(null, '', '/');
});

test('each thing has a town, its days, a page that says so and a name the start form takes', () => {
  jest.useFakeTimers('modern');
  jest.setSystemTime(new Date(BEFORE));
  expect(everyPlace.length).toBeGreaterThan(80);
  for (const place of everyPlace) {
    const { n, t, u, w, d, e, h, p, r, o, k } = place;
    const day = /^2027-0[1-3]-[0-3]\d$/;
    expect([n, /^https?:\/\/[^\s"<>]+$/.test(u), /^\S.*, (PA|NJ|DE|NY|CT|MD)$/.test(t), n.length <= 44, w.length <= 46, /[<>"\u2013\u2014!]|\.$/.test(n + w)]).toEqual([n, true, true, true, true, false]);
    expect([n, day.test(d), day.test(e), d >= '2027-01-01' && d <= e && e <= WINTER_ENDS, !h || /^([01]\d|2[0-3]):[0-5]\d$/.test(h)]).toEqual([n, true, true, true, true]);
    expect([n, !p || /^(Free|(From )?\$\d+(\.\d\d)?)$/.test(p), r === undefined || r === 1, [undefined, 16, 18, 21].includes(o)]).toEqual([n, true, true, true]);
    const q = asked(winterHref([place]));
    expect(q.get('plan')).toBe({ 'ice-rinks': 'Ice skating', 'igloo-dining': 'Igloo dining' }[k] || n);
    expect([n, q.get('where'), q.get('where').length <= 80, fallsOn(q) >= d && fallsOn(q) <= e]).toEqual([n, `${n}, ${t}`, true, true]);
  }
  expect(new Set(everyPlace.map(({ n, t }) => `${n}|${t}`)).size).toBe(eachOnce.length);
});

test('a plan can be made today for the last day of it', () => {
  expect((Date.parse(WINTER_ENDS) - Date.parse('2026-12-26')) / 864e5).toBeLessThanOrEqual(START_DAYS_AHEAD);
});

test('a row says its days, and the hour only when there is one', () => {
  const place = { t: 'Media, PA', w: 'Carvers at work', d: '2027-01-29', e: '2027-02-07', h: '16:00', k: 'ice-festivals' };
  const one = { ...place, e: place.d };
  expect([place, { ...place, e: '2027-01-31' }, one].map((p) => plain(daysText(p)))).toEqual(['Jan 29 to Feb 7', 'Jan 29 to 31', 'Jan 29']);
  // One that comes back names its days, and its hour holds on each.
  const again = { ...place, x: ['2027-01-29', '2027-02-07'] };
  expect([daysText(again), winterWords(again)].map(plain)).toEqual(['Jan 29, Feb 7', 'Media \u00b7 Carvers at work, from 4 PM']);
  // One that comes back all winter leaves its dates to its page.
  const often = { ...place, x: ['01-08', '01-15', '01-22', '01-29', '02-05', '02-12', '02-19'].map((day) => `2027-${day}`), d: '2027-01-08', e: '2027-02-19' };
  expect([daysText(often), daysText({ ...often, x: often.x.slice(0, 6) })].map(plain)).toEqual(['Jan 8 to Feb 19', 'Jan 8, Jan 15, Jan 22, Jan 29, Feb 5, Feb 12']);
  // One that was on before the winter says its last day.
  expect(plain(daysText({ ...place, since: 1 }))).toBe('until Feb 7');
  expect(daysText({ ...place, since: 1, til: 'to mid-March' })).toBe('to\u00a0mid\u2011March');
  // What is on every week says which days, and its date stays in one piece.
  expect([{ every: 'Every Fri, Sun to Mar 26' }, { every: 'Every Sat from Jan 9' }, { every: 'Every Sat' }].map((said) => daysText({ ...often, ...said }))).toEqual(['Every Fri, Sun to\u00a0Mar\u00a026', 'Every Sat from\u00a0Jan\u00a09', 'Every Sat']);
  // An hour its words name already is not said again, and another one is.
  expect(['Shows at 4 and 6 PM', 'Shows at 2, 3 and 4 PM', 'Doors at 4 PM', 'The first at 4 PM, the last at 14 PM', 'Shows at 14 PM', 'Shows at 4 AM', 'Shows at 4:30 PM'].map((w) => plain(winterWords({ ...one, w })).endsWith(', from 4 PM'))).toEqual([false, false, false, false, true, true, true]);
  expect(plain(winterWords({ ...one, w: 'One mile at noon, two miles at 12:30', h: '12:00', k: 'runs' }))).toBe('Media \u00b7 One mile at noon, two miles at 12:30');
  expect([place, one, { ...one, k: 'polar-plunges', r: 1, o: 18 }, { ...one, k: 'runs' }].map((p) => plain(winterWords(p)))).toEqual([
    'Media \u00b7 Carvers at work', 'Media \u00b7 Carvers at work, from 4 PM', 'Media \u00b7 Carvers at work, in at 4 PM, sign up first, 18 and over', 'Media \u00b7 Carvers at work, at 4 PM']);
});

test('/winter leads to its lists and holds everything on them by month', () => {
  const { container } = open('/winter');
  const links = within(screen.getByRole('region', { name: 'What to do' })).getAllByRole('link');
  expect(links.map((a) => a.getAttribute('href'))).toEqual(IDS.map((id) => `/winter/${id}`));
  links.forEach((a, i) => {
    const src = a.querySelector('img').getAttribute('src');
    expect([src, fs.existsSync(path.join(FRONTEND, 'public', src))]).toEqual([src, true]);
    expect(plain(a.textContent)).toContain(`${placesOf(LISTS[i].parts).length} `);
  });
  // The rinks' and the igloos' is the last day any of them names.
  expect(links.slice(0, 4).map((a) => /(from|until) [A-Z][a-z]+ \d+$/.exec(plain(a.textContent))[0])).toEqual(['until Jan 31', 'until Mar 16', 'until Mar 31', 'from Jan 8']);
  expect(namesOf(container)).toEqual(placesOf(byMonth()).map(({ n }) => n));
  // The rinks and the igloos are open all winter and stay on their own lists.
  expect(namesOf(container)).toHaveLength(eachOnce.filter(({ k }) => !['ice-rinks', 'igloo-dining'].includes(k)).length);
});

test('/winter opens on a dozen things of each month, what is soon over first, and the rest a tap away', () => {
  const { container } = open('/winter', Winter, '2027-01-20T17:00:00Z');
  for (const day of container.querySelectorAll('.tn-day')) {
    const rest = day.querySelector('details.pk-rest');
    if (!rest) { expect(day.querySelectorAll('.tn-row').length).toBeLessThanOrEqual(12); continue; }
    expect(rest.open).toBe(false);
    expect(rest.querySelector('summary').textContent).toBe(`Everything else in ${day.querySelector('h2').textContent}`);
    expect(day.querySelectorAll('.tn-row').length - rest.querySelectorAll('.tn-row').length).toBe(12);
  }
  expect(container.querySelector('.pk-rest')).not.toBeNull();
  for (const { places } of byMonth()) {
    const long = places.map(({ d, e, since }) => Boolean(since) || Date.parse(e) - Date.parse(d) > 7 * 864e5);
    expect(long).toEqual([...long].sort());
  }
  // One list on its own page is shown whole.
  cleanup();
  expect(open('/winter/reptile-shows').container.querySelector('.pk-rest')).toBeNull();
});

test('a month that is over leaves the served page with the rest of it', () => {
  const row = (until) => `<li class="tn-row" data-until="${until}"><a>x</a></li>`;
  const month = (id, a, b) => `<section class="tn-day" id="${id}" aria-labelledby="pk-${id}"><h2 id="pk-${id}">${id}</h2><ul>${row(a)}</ul><details class="pk-rest"><summary>Everything else in ${id}</summary><ul>${row(b)}</ul></details></section>`;
  const html = month('january', '2027-01-09', '2027-01-31') + month('february', '2027-02-09', '2027-02-20');
  const left = forWinter(html, new Date('2027-02-01T17:00:00Z'));
  expect([left.includes('id="january"'), left.includes('id="february"')]).toEqual([false, true]);
});

test.each(IDS)('/winter/%s has every one of its own by place, soonest first, and leads to the others', (id) => {
  const { container } = open(`/winter/${id}`);
  const { parts } = LISTS.find((list) => list.id === id);
  expect(namesOf(container)).toEqual(placesOf(parts).map(({ n }) => n));
  // What is on already comes first, by its last day.
  const soonest = ({ d, e, since }) => (since ? `on already until ${e}` : `starts ${d}`);
  for (const part of parts) expect(part.places.map(soonest)).toEqual(part.places.map(soonest).sort());
  expect([...container.querySelectorAll('.tn-kind')].map((a) => a.textContent).filter((text) => text.length > 16)).toEqual([]);
  expect(within(screen.getByRole('region', { name: 'Also this winter' })).getAllByRole('link').map((a) => a.getAttribute('href')))
    .toEqual([...IDS.filter((other) => other !== id).map((other) => `/winter/${other}`), '/winter']);
});

test('a plan of one thing goes by its name and of several by their kind, on the last Saturday still ahead, or else the last day, and a restaurant week on a Thursday', () => {
  jest.useFakeTimers('modern');
  const place = { n: 'Fire and Ice', t: 'Media, PA', d: '2027-02-12', e: '2027-02-21', h: '16:00', k: 'ice-festivals' };
  const on = (now, ...places) => { jest.setSystemTime(new Date(now)); const q = asked(winterHref(places)); return [q.get('plan'), q.get('on'), q.get('at')]; };
  expect(on(BEFORE, place)).toEqual(['Fire and Ice', '2027-02-20', '13:00']);
  expect(on('2027-02-21T15:00:00Z', place)).toEqual(['Fire and Ice', '2027-02-21', '13:00']);
  expect(on(BEFORE, place, { ...place, n: 'Ice Walk' })).toEqual(['Ice festival', '2027-02-20', '13:00']);
  expect(on(BEFORE, { ...place, n: 'Media Restaurant Week', k: 'restaurant-weeks' })).toEqual(['Media Restaurant Week', '2027-02-18', '19:00']);
  expect(on(BEFORE, place, { ...place, n: 'Dip', d: '2027-02-06', e: '2027-02-06', h: '11:00', k: 'polar-plunges' })).toEqual(['Winter day out', '2027-02-06', '10:00']);
  const plunge = (h) => on(BEFORE, { ...place, d: '2027-02-06', e: '2027-02-06', h, k: 'polar-plunges' })[2];
  expect([plunge('12:30'), plunge('10:15'), plunge(undefined)]).toEqual(['11:30', '09:00', '13:00']);
});

test('a light show is planned for the next of the evenings named for it, at the hour of that evening', () => {
  jest.useFakeTimers('modern');
  const show = { n: 'Farm Lights', t: 'Media, PA', d: '2027-01-01', e: '2027-01-10', since: 1, k: 'christmas-lights', y: { '2027-01-02': '17:00', '2027-01-09': '18:00', '2027-01-10': '17:30' } };
  const on = (now, ...places) => { jest.setSystemTime(new Date(now)); const q = asked(winterHref(places)); return [q.get('plan'), q.get('on'), q.get('at')]; };
  expect(on(BEFORE, show)).toEqual(['Farm Lights', '2027-01-02', '17:00']);
  expect(on('2027-01-02T17:00:00Z', show)).toEqual(['Farm Lights', '2027-01-02', '17:00']);
  expect(on('2027-01-03T17:00:00Z', show)).toEqual(['Farm Lights', '2027-01-09', '18:00']);
  expect(on('2027-01-10T17:00:00Z', show)).toEqual(['Farm Lights', '2027-01-10', '17:30']);
  expect(on(BEFORE, show, { ...show, n: 'Zoo Lights' })).toEqual(['Christmas lights', '2027-01-02', '17:00']);
  // Every one has its evenings: its last night among them, and none in the morning.
  const shows = placesOf(LISTS.find(({ id }) => id === 'christmas-lights').parts);
  expect(shows.length).toBeGreaterThan(40);
  for (const { n, d, e, y } of shows) {
    const days = Object.keys(y);
    expect([n, days, days[days.length - 1], days.every((day) => day >= d), Object.values(y).filter((hour) => hour < '13:00')]).toEqual([n, [...days].sort(), e, true, []]);
  }
});

test('skating is planned for the next Saturday the rink is open, and goes by what people do there', () => {
  jest.useFakeTimers('modern');
  const rinks = placesOf(LISTS.find(({ id }) => id === 'ice-rinks').parts);
  expect(rinks.length).toBeGreaterThan(25);
  const [foxwoods, simsbury, rothman] = ['Foxwoods Ice Rink', 'Simsbury Farms Ice Rink', 'Rothman Rink at Dilworth Park'].map((name) => rinks.find(({ n }) => n === name));
  const on = (now, ...places) => { jest.setSystemTime(new Date(now)); const q = asked(winterHref(places)); return [q.get('plan'), q.get('on'), q.get('at')]; };
  expect(on(BEFORE, rothman)).toEqual(['Ice skating', '2027-01-02', '19:00']);
  // Closed on Saturday the 9th, and no Saturday session at all.
  expect(on('2027-01-03T17:00:00Z', foxwoods)).toEqual(['Ice skating', '2027-01-16', '18:00']);
  expect(on('2027-01-04T17:00:00Z', simsbury)).toEqual(['Ice skating', '2027-01-10', '14:00']);
  expect(on('2027-02-21T15:00:00Z', rothman)).toEqual(['Ice skating', '2027-02-21', '13:00']);
  expect(on(BEFORE, rothman, foxwoods)[0]).toBe('Ice skating');
  expect(on(BEFORE, rothman, placesOf(LISTS.find(({ id }) => id === 'ice-festivals').parts)[0])[0]).toBe('Winter day out');
  for (const { n, d, e, y } of rinks) {
    const days = Object.keys(y);
    const weekdays = new Set(days.slice(0, -1).map((day) => new Date(`${day}T12:00:00Z`).getUTCDay()));
    expect([n, days, days[days.length - 1], days[0] >= d, [...weekdays]]).toEqual([n, [...days].sort(), e, true, [n === simsbury.n ? 0 : 6]]);
  }
});

test('an igloo is planned for the next Saturday, at an hour it can be had, until the place takes it down', () => {
  jest.useFakeTimers('modern');
  const igloos = placesOf(LISTS.find(({ id }) => id === 'igloo-dining').parts);
  expect(igloos.length).toBeGreaterThan(25);
  const [renault, heifer, gurneys] = ['Renault Winery', 'Red Heifer Winery', "Gurney's Montauk"].map((name) => igloos.find(({ n }) => n === name));
  const on = (now, ...places) => { jest.setSystemTime(new Date(now)); const q = asked(winterHref(places)); return [q.get('plan'), q.get('on'), q.get('at')]; };
  expect(on(BEFORE, renault)).toEqual(['Igloo dining', '2027-01-02', '17:00']);
  // Its last day is a Monday.
  expect(on('2027-01-17T17:00:00Z', renault)).toEqual(['Igloo dining', '2027-01-18', '15:00']);
  expect(on(BEFORE, heifer)).toEqual(['Igloo dining', '2027-01-02', '15:30']);
  expect(on('2027-01-10T17:00:00Z', heifer, gurneys)).toEqual(['Igloo dining', '2027-01-16', '15:30']);
  expect(on(BEFORE, gurneys, placesOf(LISTS.find(({ id }) => id === 'ice-rinks').parts)[0])[0]).toBe('Winter day out');
  expect([gurneys, renault].map((place) => plain(daysText(place)))).toEqual(['until April 4', 'until Jan 18']);
  for (const { n, d, e, y } of igloos) {
    const days = Object.keys(y);
    expect([n, days, days[days.length - 1], days[0] >= d, days.slice(0, -1).filter((day) => new Date(`${day}T12:00:00Z`).getUTCDay() !== 6)]).toEqual([n, [...days].sort(), e, true, []]);
    expect([n, Object.values(y).filter((hour) => hour < '12:00' || hour > '20:00')]).toEqual([n, []]);
  }
});

test('a dinner show is planned for its next evening, at the hour of that evening', () => {
  jest.useFakeTimers('modern');
  const shows = placesOf(LISTS.find(({ id }) => id === 'murder-mystery-dinners').parts);
  expect(shows.length).toBeGreaterThan(25);
  const show = (name, town = '') => shows.find(({ n, t }) => n.includes(name) && t.startsWith(town));
  const on = (now, ...places) => { jest.setSystemTime(new Date(now)); const q = asked(winterHref(places)); return [q.get('plan'), q.get('on'), q.get('at')]; };
  const carmines = show("Carmine's");
  expect(on(BEFORE, carmines)).toEqual(["Murder Mystery Dinner at Carmine's", '2027-01-01', '18:30']);
  // Two shows that Saturday, and the plan is for the evening one.
  expect(on('2027-01-16T15:00:00Z', carmines).slice(1)).toEqual(['2027-01-16', '19:30']);
  expect(on('2027-01-25T15:00:00Z', carmines).slice(1)).toEqual(['2027-01-29', '18:30']);
  expect(on('2027-02-05T15:00:00Z', show("Casey's")).slice(1)).toEqual(['2027-02-12', '19:30']);
  expect(on(BEFORE, show('Golden Girls', 'West Chester')).slice(1)).toEqual(['2027-01-09', '19:00']);
  // A weekend at a hotel is one thing, and people go there on the Friday.
  expect(on(BEFORE, show('Mohonk')).slice(1)).toEqual(['2027-03-05', '21:00']);
  expect(on(BEFORE, carmines, show('M8 Beer'))[0]).toBe('Murder mystery dinner');
  for (const { n, d, e, x, y } of shows) {
    const days = Object.keys(y || {});
    if (x) expect([n, days, x.length > 1, days[0], days[days.length - 1]]).toEqual([n, x, true, d, e]);
    expect([n, days.every((day) => day >= d && day <= e), Object.values(y || {}).filter((hour) => hour < '15:00' || hour > '21:00')]).toEqual([n, true, []]);
  }
});

test('a star night is planned for its next evening, at an hour it is on', () => {
  jest.useFakeTimers('modern');
  const nights = placesOf(LISTS.find(({ id }) => id === 'laser-shows-and-stargazing').parts);
  expect(nights.length).toBeGreaterThan(40);
  const night = (name) => nights.find(({ n }) => n.includes(name));
  const on = (now, ...places) => { jest.setSystemTime(new Date(now)); const q = asked(winterHref(places)); return [q.get('plan'), q.get('on'), q.get('at')]; };
  // Fridays and Sundays keep their own hours.
  expect([BEFORE, '2027-01-09T15:00:00Z', '2027-01-11T15:00:00Z'].map((now) => on(now, night('Laser Taylor Swift')).slice(1))).toEqual([['2027-01-08', '19:00'], ['2027-01-10', '16:30'], ['2027-01-15', '19:00']]);
  // The children's show is in the morning, and the plan is for the other one.
  expect(on('2027-02-02T15:00:00Z', night('Yahn')).slice(1)).toEqual(['2027-02-06', '11:30']);
  // This one starts at sunset, which its page says.
  expect(on('2027-02-20T15:00:00Z', night('Starway')).slice(1)).toEqual(['2027-02-27', '18:00']);
  expect(on(BEFORE, night('Laser Led Zeppelin'), night('Laser Pink Floyd'))[0]).toBe('Night under the stars');
  // Five of them are on the list of owl walks too, and lead to the pages they have there.
  expect(nights.filter((place) => place.in).map((place) => place.page.split('/')[2])).toEqual(Array(5).fill('owl-prowls-and-moon-hikes'));
  // Every other one has a page of its own.
  expect(nights.filter(({ page }) => !page).map(({ n }) => n)).toEqual([]);
});

test('an MLK Day event is planned for its own day, the breakfast in the morning and the concert at night', () => {
  jest.useFakeTimers('modern');
  const events = placesOf(LISTS.find(({ id }) => id === 'mlk-day').parts);
  const event = (name) => events.find(({ n }) => n.includes(name));
  const on = (now, place) => { jest.setSystemTime(new Date(now)); const q = asked(winterHref([place])); return [q.get('on'), q.get('at')]; };
  expect(['Ta-Nehisi Coates', 'Constitution Center', 'Let Freedom Sing', 'Hartford', 'Fierce Urgency'].filter(event).map((name) => on(BEFORE, event(name)))).toEqual([['2027-01-18', '07:45'], ['2027-01-18', '10:00'], ['2027-01-18', '19:30'], ['2027-01-21', '19:00']]);
  // The music at the old prison is on the Monday, at noon.
  expect(['2027-01-16T15:00:00Z', '2027-01-18T14:00:00Z'].map((now) => on(now, event('Eastern State')))).toEqual([['2027-01-16', '11:00'], ['2027-01-18', '12:00']]);
  // The two runs of the day lead to the pages they have on the list of runs, every other one has its own.
  expect(events.filter((place) => place.in).map(({ page }) => page.split('/')[2])).toEqual(['runs', 'runs']);
  expect(events.filter(({ page }) => !page)).toEqual([]);
  expect(events.every(({ d, e }) => d >= '2027-01-13' && e <= '2027-01-23')).toBe(true);
});

test('something before dawn is planned as the end of the night before, so it falls on its own morning', () => {
  jest.useFakeTimers('modern');
  const knob = everyPlace.find(({ n }) => n === "Groundhog Day at Gobbler's Knob");
  expect([knob.d, knob.h]).toEqual(['2027-02-02', '03:00']);
  const on = (now) => { jest.setSystemTime(new Date(now)); const q = asked(winterHref([knob])); return [q.get('on'), q.get('at'), fallsOn(q)]; };
  expect(on(BEFORE)).toEqual(['2027-02-01', '03:00', '2027-02-02']);
  // At 2 AM that morning the night before is still the one running.
  expect(on('2027-02-02T07:00:00Z')).toEqual(['2027-02-01', '03:00', '2027-02-02']);
  const noon = { ...knob, h: '12:00' };
  jest.setSystemTime(new Date(BEFORE));
  expect(asked(winterHref([noon])).get('on')).toBe('2027-02-02');
});

test('what was picked on one list is there on the next', () => {
  const [a, b] = ['ice-festivals', 'shows-and-fairs'].map((id) => placesOf(LISTS.find((list) => list.id === id).parts)[0]);
  const add = ({ n }) => fireEvent.click(screen.getAllByRole('button', { name: `Add to vote: ${n}` })[0]);
  const { unmount } = open('/winter/ice-festivals');
  add(a);
  unmount();
  open('/winter/shows-and-fairs');
  add(b);
  const q = asked(within(screen.getByRole('region', { name: 'Your plan' })).getByRole('link').getAttribute('href'));
  expect(q.getAll('where')).toEqual([`${a.n}, ${a.t}`, `${b.n}, ${b.t}`]);
});

test('each page has a title and description of its own, short enough for a search result', () => {
  const seen = new Set();
  for (const route of ROUTES) {
    const { unmount } = open(route);
    const description = document.head.querySelector('meta[name="description"]').getAttribute('content');
    expect([route, document.title.length <= 65, description.length <= 160]).toEqual([route, true, true]);
    expect(document.title).toMatch(/2027.* \| Flock$/);
    seen.add(document.title).add(description);
    expect(document.head.querySelector('meta[property="og:image"]').getAttribute('content')).toBe(PAGE_CARDS[route].image);
    unmount();
  }
  expect(seen.size).toBe(2 * ROUTES.length);
});

test('what is over leaves, in the page and in the file as it is served', () => {
  // Where a plan starts is worked out again on the day by the page itself.
  const noStart = (html) => html.replace(/href="\/start#[^"]*"/g, '');
  for (const route of ROUTES) {
    const page = (now) => { const { container, unmount } = open(route, Winter, now); const html = container.innerHTML; unmount(); return noStart(html); };
    const file = page(BEFORE);
    expect([route, forWinter(file, new Date(BEFORE)) === file]).toEqual([route, true]);
    for (const now of ['2027-02-10T17:00:00Z', '2027-03-20T17:00:00Z']) expect([route, now, forWinter(file, new Date(now)) === page(now)]).toEqual([route, now, true]);
  }
});

test('after March the address leads to the weekend', async () => {
  const url = new URL('https://www.flockcorp.com/winter/ice-festivals');
  const env = { ASSETS: { fetch: async () => new Response('<p>file</p>', { headers: { 'Content-Type': 'text/html' } }) } };
  const answer = async (iso) => { const res = await winterPage({ env }, new Request(url), url, new Date(iso)); return [res.status, res.headers.get('Location')]; };
  expect(await answer('2027-04-01T03:59:00Z')).toEqual([200, null]);
  expect(await answer('2027-04-01T04:00:00Z')).toEqual([302, '/this-weekend']);
});

test('the other lists lead here', () => {
  const { container } = open('/things-to-do/poconos', ThingsToDo);
  expect(container.innerHTML).toContain('href="/winter"');
  expect(forToday(container.innerHTML, new Date('2027-02-10T17:00:00Z'))).toContain('href="/winter"');
});

test('the pages live on the website, never in the iPhone app, and search is sent to each', () => {
  expect(read('src', 'index.js').match(/id: 'winter',\n\s*test: \(p\) => (?:p === '\/winter'|p\.startsWith\('\/winter\/'\)) && !isNativeShell,/g)).toHaveLength(2);
  const { PRERENDER } = require('../../scripts/build-cloudflare.js');
  const sitemap = read('public', 'sitemap.xml');
  for (const route of ROUTES) {
    expect([route, sitemap.includes(`<loc>https://www.flockcorp.com${route}</loc>`), PRERENDER.some((p) => p.route === route), read('public', 'llms.txt').includes(`(https://www.flockcorp.com${route})`)]).toEqual([route, true, true, true]);
  }
  const headers = read('cloudflare', '_headers');
  for (const at of ['/winter', '/winter/:list']) expect(headers).toContain(`\n${at}\n  Link: <https://www.flockcorp.com${at}>; rel="canonical"\n  Cache-Control: public, max-age=0, must-revalidate\n`);
});
