/** The own page of one thing on in winter: /winter/<list>/<id>. */
const fs = require('fs');
const path = require('path');
const React = require('react');
const { cleanup, fireEvent, render, screen, within } = require('@testing-library/react');
const PAGES = require('../website/winterPages.json');
const { LISTS, winterHref } = require('../website/winterList');
const { closesBy, datesText, eventHead, eventOf, hoursText, inRows, openText, othersOf, passedBy, pathOf, rowOf, rowText } = require('../website/winterEvents');
const { hourText } = require('../website/tonightList');
const { PAGE_CARDS } = require('../website/shareCard');
const { forWinter, winterPage } = require('../../functions/_lib/tonight.js');
const Winter = require('../website/Winter').default;
const WinterEvent = require('../website/WinterEvent').default;

jest.mock('../lib/consentBarHold', () => ({ holdConsentBar: jest.fn() }));

const FRONTEND = path.join(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(FRONTEND, ...p), 'utf8').replace(/\r\n/g, '\n');
const HOUR = /^([01]\d|2[0-3]):[0-5]\d$/;
const BEFORE = '2026-12-26T17:00:00Z';
const byId = (id) => PAGES.find((page) => page.id === id);
const lititz = byId('lititz-fire-and-ice-festival');
const open = (address, now = BEFORE, Page = WinterEvent) => {
  jest.useFakeTimers('modern');
  jest.setSystemTime(new Date(now));
  window.history.pushState(null, '', address);
  return render(React.createElement(Page));
};
const factsIn = (container) => Object.fromEntries([...container.querySelectorAll('.ed-facts > div')].map((div) => [div.querySelector('dt').textContent, div.querySelector('dd').textContent]));

beforeEach(() => { document.head.innerHTML = '<meta name="description" content="Before.">'; window.sessionStorage.clear(); });
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  delete navigator.share;
  window.history.pushState(null, '', '/');
});

test('each says what its row says, at an address of its own, and only its row leads to it', () => {
  expect(PAGES.length).toBeGreaterThan(60);
  expect(new Set(PAGES.map(pathOf)).size).toBe(PAGES.length);
  for (const page of PAGES) {
    const row = rowOf(page);
    expect([page.id, /^[a-z0-9]+(-[a-z0-9]+)*$/.test(page.id), row.n, row.t, row.d, row.e, row.p, row.page]).toEqual([page.id, true, page.row, page.t, page.d, page.e, page.p, pathOf(page)]);
    // The hour of the row is one the page knows.
    if (row.h) expect([page.id, [...page.days.flat(), ...page.hours.map(([, hour]) => hour)].includes(row.h)]).toEqual([page.id, true]);
  }
  const rows = LISTS.flatMap(({ parts }) => parts.flatMap(({ places }) => places)).filter(({ page }) => page);
  expect(rows.filter((row) => !row.in)).toHaveLength(PAGES.length);
  // On a second list a show says what it says on the first, and leads to the same page.
  for (const { k, in: first, ...row } of rows.filter((one) => one.in)) {
    expect(first).not.toBe(k);
    expect(rows.filter((one) => !one.in && one.page === row.page).map(({ k: list, ...one }) => one)).toEqual([row]);
  }
});

test('the days and hours are in order, and the words are whole', () => {
  for (const { id, d, e, days, hours, spot, more, u } of PAGES) {
    const dates = days.map(([date]) => date);
    expect([id, dates[0], dates[dates.length - 1], [...new Set(dates)].sort()]).toEqual([id, d, e, dates]);
    for (const [, from, to] of days) expect([id, !from || HOUR.test(from), !to || HOUR.test(to), !from || !to || from < to || to < '04:00']).toEqual([id, true, true, true]);
    expect([id, hours.map(([date, hour]) => date + hour)]).toEqual([id, hours.map(([date, hour]) => date + hour).sort()]);
    expect([id, hours.every(([date, hour, what]) => dates.includes(date) && (!hour || HOUR.test(hour)) && what.length > 3)]).toEqual([id, true]);
    expect([id, more.length > 1, new Set(more).size === more.length, spot.length > 4, /^https?:\/\/[^\s"<>]+$/.test(u)]).toEqual([id, true, true, true, true]);
    expect([id, [spot, ...more, ...hours.map(([, , what]) => what)].filter((words) => /[<>\u2013\u2014!]|undefined|\.$|\b[ap]\.m\b/.test(words))]).toEqual([id, []]);
  }
});

test('a plunge on New Year\'s Day opens with the weather for its hour, then the water and the day it was read', () => {
  const plunges = PAGES.filter(({ list, d }) => list === 'polar-plunges' && d === '2027-01-01');
  expect(plunges.length).toBeGreaterThan(20);
  for (const { id, days, more } of plunges) {
    const [, degrees, hour] = /^[A-Z][a-z ]+,? (?:and )?about (\d+) degrees(?: and a \d+ mph wind)? at (.+), says the National Weather Service$/.exec(more[0]) || [];
    expect([id, Number(degrees) > 0 && Number(degrees) < 70, hour]).toEqual([id, true, hourText(days[0][1]).replace('Noon', 'noon').replace(/\u00a0/g, ' ')]);
  }
  const water = PAGES.flatMap(({ list, more }) => more.filter((line) => /says (NOAA|the U\.S\. Geological Survey)$/.test(line)).map((line) => [list, line]));
  expect(water.length).toBeGreaterThan(15);
  expect(water.filter(([list, line]) => list !== 'polar-plunges' || !/^The .+ was (3[2-9]|[45]\d) degrees on December (30|31), says /.test(line))).toEqual([]);
});

test('titles and descriptions are their own, name the town and the dates, and are short enough', () => {
  const heads = PAGES.map((page) => ({ page, ...eventHead(page) }));
  expect(new Set(heads.map(({ title }) => title)).size).toBe(PAGES.length);
  for (const { page, title, description } of heads) {
    expect([page.id, /undefined|null|NaN/.test(title + description)]).toEqual([page.id, false]);
    if (page.list === 'ice-rinks') {
      expect([page.id, title.length <= 90, description.length <= 230, title.includes(page.t.slice(0, -4)), /: ((ice skating )?(hours|prices|hours and prices) 2027|(free )?ice skating until January \d+, 2027) \| Flock$/.test(title)]).toEqual([page.id, true, true, true, true]);
      continue;
    }
    if (page.list === 'igloo-dining') {
      expect([page.id, title.length <= 90, description.length <= 230, title.includes(page.t.slice(0, -4)), /: igloo dining ((hours|prices|hours and prices) 2027|this winter|through (February|April) 2027) \| Flock$/.test(title)]).toEqual([page.id, true, true, true, true]);
      continue;
    }
    // Every date of a show that comes back, or its first and last where they would not all fit.
    const short = (words) => words.replace(/(?<=Jan|Feb|Mar)[a-z]+/g, '');
    // What is on every week with no last day has its hours or its weekdays there.
    const dates = page.head ? [page.head] : page.x ? [short(datesText(page)), short(datesText({ ...page, x: 0 }))] : [datesText(page)];
    expect([page.id, title.length <= 90, description.length <= 230, Boolean(page.wide) || title.includes(page.t.slice(0, -4)), dates.some((said) => title.includes(said))]).toEqual([page.id, true, true, true, true]);
    if (page.x && !page.head && !title.includes(dates[0])) expect([page.id, title.length - dates[1].length + dates[0].length > 90 - ' 2027'.length]).toEqual([page.id, true]);
  }
  expect(datesText(byId('butler-carved-in-ice'))).toBe('February 19 and 20');
  expect(eventHead(lititz).title).toBe('Lititz Fire & Ice Festival 2027: February 12 to 21 | Flock');
});

test('a plan of any of them is for an hour it is open', () => {
  jest.useFakeTimers('modern');
  jest.setSystemTime(new Date(BEFORE));
  for (const page of PAGES) {
    const q = new URLSearchParams(winterHref([rowOf(page)]).split('#')[1]);
    if (page.list === 'restaurant-weeks') {
      expect([page.id, q.get('at'), q.get('on') >= page.d && q.get('on') <= page.e, new Date(`${q.get('on')}T12:00:00Z`).getUTCDay()]).toEqual([page.id, '19:00', true, 4]);
      continue;
    }
    // A rink and an igloo are open for weeks, and the row names the days to plan for.
    if (['ice-rinks', 'igloo-dining'].includes(page.list)) {
      expect([page.id, q.get('on') >= page.d, [q.get('on'), q.get('at')]]).toEqual([page.id, true, Object.entries(rowOf(page).y)[0]]);
      continue;
    }
    // An hour before 4 AM is given as the night before, which is how the start form reads it.
    const on = new Date(`${q.get('on')}T12:00:00Z`);
    if (q.get('at') < '04:00') on.setUTCDate(on.getUTCDate() + 1);
    const day = page.days.find(([date]) => date === on.toISOString().slice(0, 10));
    expect([page.id, Boolean(day)]).toEqual([page.id, true]);
    const [, from, to] = day;
    // People meet ahead of a plunge, and the link says when the plunge itself is.
    if (page.list === 'polar-plunges') expect([page.id, !from || q.get('at') < from, q.get('by')]).toEqual([page.id, true, from || null]);
    else expect([page.id, !from || q.get('at') >= from, !to || to < from || q.get('at') < to, q.get('by')]).toEqual([page.id, true, true, null]);
  }
});

test('a festival of several days shows each with its hours', () => {
  const { container } = open(pathOf(lititz));
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Lititz Fire & Ice Festival');
  expect(screen.getByText('February 12 to 21, 2027')).toBeInTheDocument();
  const days = [...container.querySelectorAll('.ed-date')].map((h) => h.textContent);
  expect(days).toHaveLength(lititz.days.length);
  expect([days[0], days[3]]).toEqual(['Friday, February 12From 4 PM', 'Monday, February 15Until 9 PM']);
  expect(factsIn(container)).not.toHaveProperty('Hours');
  expect(screen.getByRole('link', { name: 'Plan it with friends' })).toHaveAttribute('href', winterHref([rowOf(lititz)]));
  expect(document.head.querySelector('meta[property="og:image"]').getAttribute('content')).toBe(PAGE_CARDS['/winter/ice-festivals'].image);
});

test('a plunge says when people go in, what it costs, and that they sign up first', () => {
  const { container } = open('/winter/polar-plunges/ladacin-plunge-manasquan/');
  const facts = factsIn(container);
  expect([facts.Plunge, facts.Price]).toEqual(['12:30 PM', '$40, sign up first']);
  expect(container.querySelectorAll('.ed-hour')).toHaveLength(4);
  cleanup();
  expect(factsIn(open(pathOf(byId('philadelphia-polar-plunge'))).container).Entry).toBe('Sign up first');
});

test('a run says when it starts', () => {
  const run = byId('cupids-chase-5k-bethlehem');
  const facts = factsIn(open(pathOf(run)).container);
  expect([facts.Start, facts.Hours, facts.Price]).toEqual(['10 AM', undefined, '$45, sign up first']);
  expect(eventHead(run).description).toContain('Saturday, February 13, 2027, start at 10 AM. ');
});

test('a restaurant week has no opening hours, looks for its restaurants on the map, and is no event to search', () => {
  const { container } = open('/winter/restaurant-weeks/nyc-restaurant-week-new-york');
  expect(screen.queryByRole('heading', { name: 'Day by day' })).toBeNull();
  expect(container.querySelector('.ed-facts a').getAttribute('href')).toContain(encodeURIComponent('Restaurants in New York, NY'));
  expect([...container.querySelectorAll('script')].filter((s) => s.textContent.includes('"Event"'))).toEqual([]);
  expect(document.title).toBe('NYC Restaurant Week 2027: January 19 to February 11 | Flock');
  cleanup();
  const { container: show } = open('/winter/shows-and-fairs/pennsylvania-farm-show-harrisburg');
  expect(show.querySelectorAll('.ed-date')).toHaveLength(8);
  // The Farm Show keeps the cow of its list, and no other show has it.
  expect(PAGES.filter(({ list, pic }) => list === 'shows-and-fairs' && !pic).map(({ id }) => id)).toEqual(['pennsylvania-farm-show-harrisburg']);
  expect([...show.querySelectorAll('script')].filter((s) => s.textContent.includes('"Event"'))).toHaveLength(1);
});

test('every page draws, with its picture and at most five others that are not itself', () => {
  for (const page of PAGES) {
    const { container, unmount } = open(pathOf(page));
    const src = container.querySelector('.ed-plate img').getAttribute('src');
    expect([page.id, fs.existsSync(path.join(FRONTEND, 'public', src))]).toEqual([page.id, true]);
    const others = [...container.querySelectorAll('.tn-row .tn-place')].map((a) => a.getAttribute('href'));
    expect([page.id, others.length === othersOf(page).length, others.length <= 5, others.includes(pathOf(page))]).toEqual([page.id, true, true, false]);
    unmount();
  }
});

test('what is over leaves the page and the file as it is served, and the page says so of itself', () => {
  const page = byId('lehigh-valley-polar-plunge-allentown');
  const { container } = open(pathOf(page));
  const file = container.innerHTML;
  const now = '2027-02-21T17:00:00Z';
  cleanup();
  const { container: after } = open(pathOf(page), now);
  expect(after.textContent).toContain('This one is over for this winter.');
  expect(screen.queryByRole('link', { name: 'Plan it with friends' })).toBeNull();
  const rows = (html) => [...html.matchAll(/data-until="([\d-]+)"/g)].map(([, until]) => until);
  expect(rows(file).length).toBeGreaterThan(rows(after.innerHTML).length);
  expect(rows(forWinter(file, new Date(now)))).toEqual(rows(after.innerHTML));
});

test('on its own day a plunge asks for no plan once people are in, and a day with a closing hour none once a plan could only be for its close', () => {
  const plan = () => screen.queryByRole('link', { name: 'Plan it with friends' });
  // January in the East is five hours behind UTC.
  for (const [id, clock, asks, says] of [
    ['atlantic-city-polar-bear-plunge', '11:59', true],
    ['atlantic-city-polar-bear-plunge', '12:00', false, 'This one was at noon.'],
    ['sons-of-ireland-polar-bear-plunge-asbury-park', '13:04', true],
    ['sons-of-ireland-polar-bear-plunge-asbury-park', '13:05', false, 'This one was at 1:05 PM.'],
    // Open 11 to 2: a plan made in its last hour would be for 2.
    ['coney-island-polar-bear-plunge-brooklyn', '12:59', true],
    ['coney-island-polar-bear-plunge-brooklyn', '13:00', false, 'This one ends at 2 PM.'],
    ['coney-island-polar-bear-plunge-brooklyn', '13:59', false, 'This one ends at 2 PM.'],
    ['coney-island-polar-bear-plunge-brooklyn', '14:00', false, 'This one is over for this winter.'],
    ['paupack-polar-plunge-tafton', '11:59', true],
    ['paupack-polar-plunge-tafton', '12:00', false, 'This one ends at 1 PM.'],
    ['paupack-polar-plunge-tafton', '13:00', false, 'This one is over for this winter.'],
    // An hour long: asked for until it opens.
    ['rams-head-inn-polar-plunge-shelter-island', '14:59', true],
    ['rams-head-inn-polar-plunge-shelter-island', '15:00', false, 'This one ends at 4 PM.'],
    ['rams-head-inn-polar-plunge-shelter-island', '16:00', false, 'This one is over for this winter.'],
    ['lion-dance-at-chevy-chase-library', '10:59', true],
    ['lion-dance-at-chevy-chase-library', '11:00', false, 'This one ends at 11:30 AM.'],
    ['lion-dance-at-chevy-chase-library', '11:30', false, 'This one is over for this winter.'],
  ]) {
    const page = byId(id);
    const { container } = open(pathOf(page), `${page.days[0][0]}T${clock}:00-05:00`);
    expect([id, clock, Boolean(plan())]).toEqual([id, clock, asks]);
    if (!asks) expect(container.querySelector('.ed-over').textContent).toBe(says);
    cleanup();
  }
  // The evening before nothing has passed, and the day after says the winter's own sentence.
  const plunge = byId('atlantic-city-polar-bear-plunge');
  open(pathOf(plunge), '2026-12-31T23:30:00-05:00');
  expect(Boolean(plan())).toBe(true);
  cleanup();
  expect(open(pathOf(plunge), '2027-01-02T09:00:00-05:00').container.querySelector('.ed-over').textContent).toBe('This one is over for this winter.');
  cleanup();

  const clocks = Array.from({ length: 288 }, (_, i) => `${String(Math.floor(i / 12)).padStart(2, '0')}:${String((i % 12) * 5).padStart(2, '0')}`);
  const behind = [];
  for (const page of PAGES) {
    expect([page.id, passedBy(page, '')]).toEqual([page.id, false]);
    const [[, from, until]] = page.days;
    const first = clocks.find((clock) => passedBy(page, clock));
    // Several days, no hour, or an hour it starts and none it closes: the day itself is never behind us.
    const allDay = page.days.length > 1 || (!from && !until) || (page.list !== 'polar-plunges' && !(until > from));
    if (allDay) expect([page.id, first]).toEqual([page.id, undefined]);
    // Never before people go in, or before it closes.
    else {
      expect([page.id, first >= (page.list === 'polar-plunges' && !until ? from : until), passedBy(page, '23:59')]).toEqual([page.id, true, true]);
      behind.push(page.id);
    }
  }
  expect(behind.length).toBeGreaterThan(100);
  // A party that closes at midnight is on all evening.
  const late = PAGES.filter(({ days }) => days.length === 1 && days[0][2] && days[0][2] <= days[0][1]);
  expect(late.length).toBeGreaterThan(0);
  expect(late.filter((page) => clocks.some((clock) => passedBy(page, clock) || closesBy(page, clock))).map(({ id }) => id)).toEqual([]);

  // The start form sets a plan made on the day for the next full hour.
  const minutes = (at) => Number(at.slice(0, 2)) * 60 + Number(at.slice(3));
  const nextHour = (clock) => (Number(clock.slice(0, 2)) + 1) * 60;
  const closing = [];
  for (const page of PAGES) {
    const [[, from, until]] = page.days;
    expect([page.id, closesBy(page, ''), closesBy(page, '24:00')]).toEqual([page.id, '', '']);
    const said = clocks.filter((clock) => closesBy(page, clock));
    // Several days, a plunge at one moment, no closing hour or one at midnight: nothing to say.
    if (page.days.length > 1 || !(until > from)) expect([page.id, said]).toEqual([page.id, []]);
    else {
      // Only its own closing hour, only while it is open, and always in its last minutes.
      expect([page.id, said.every((clock) => closesBy(page, clock) === until && clock >= from && clock < until && !passedBy(page, clock))]).toEqual([page.id, true]);
      expect([page.id, said.includes(clocks.filter((clock) => clock < until).pop())]).toEqual([page.id, true]);
      // While it still asks after opening, the plan leaves at least half an hour of it.
      const asking = clocks.filter((clock) => clock >= from && clock < until && !closesBy(page, clock));
      expect([page.id, asking.every((clock) => minutes(until) - nextHour(clock) >= 30)]).toEqual([page.id, true]);
      // And it stops asking no sooner than that.
      expect([page.id, said.every((clock) => minutes(until) - nextHour(clock) < 30)]).toEqual([page.id, true]);
      closing.push(page.id);
    }
  }
  expect(closing.length).toBeGreaterThan(60);
  // Made up: half an hour long and off the hour, and a day with only a closing hour.
  const brief = { days: [['2027-01-09', '18:30', '19:00']] };
  expect(['18:10', '18:29', '18:30', '18:59', '19:00'].map((clock) => closesBy(brief, clock))).toEqual(['', '', '19:00', '19:00', '']);
  const closingOnly = { days: [['2027-01-09', '', '01:00']] };
  expect(['', '00:10', '01:00'].map((clock) => closesBy(closingOnly, clock))).toEqual(['', '01:00', '']);
});

test('a show that comes back on single days names each of them, and a plan is for the next one', () => {
  const page = byId('pittsburgh-reptile-show-tarentum');
  const { container } = open(pathOf(page), '2027-01-04T17:00:00Z');
  expect(container.querySelector('.ed-day').textContent).toBe('January 3, February 7 and March 7, 2027');
  expect(factsIn(container).Hours).toBe('9 AM to 3 PM');
  expect([...container.querySelectorAll('.ed-date')].map((h) => h.textContent)[1]).toBe('Sunday, February 79 AM to 3 PM');
  const q = new URLSearchParams(screen.getByRole('link', { name: 'Plan it with friends' }).getAttribute('href').split('#')[1]);
  expect([q.get('on'), q.get('at')]).toEqual(['2027-02-07', '09:00']);
  expect(eventHead(page)).toMatchObject({ title: 'Pittsburgh Reptile Show 2027 in Tarentum, PA: Jan 3, Feb 7 and Mar 7 | Flock' });
  expect(eventHead(page).description).toContain('January 3, February 7 and March 7, 2027, 9 AM to 3 PM.');
  expect(eventOf(page, '').map(({ startDate, endDate }) => [startDate, endDate])).toEqual([
    ['2027-01-03T09:00:00-05:00', '2027-01-03T15:00:00-05:00'], ['2027-02-07T09:00:00-05:00', '2027-02-07T15:00:00-05:00'], ['2027-03-07T09:00:00-05:00', '2027-03-07T15:00:00-05:00']]);
  // A restaurant week has only its first and last day, and is one thing.
  expect(PAGES.filter(({ list, x }) => x && list === 'restaurant-weeks')).toEqual([]);
});

test('a dinner show of many evenings says its first and last date, has every evening on its page, and is an event for each', () => {
  const page = byId('murder-mystery-dinner-at-carmines-new-york');
  const { container } = open(pathOf(page), '2026-12-31T17:00:00Z');
  expect(container.querySelector('.ed-day').textContent).toBe('January 1 to 31, 2027');
  const days = [...container.querySelectorAll('.ed-date')].map((h) => h.textContent);
  expect([days.length, days[0], days[5]]).toEqual([12, 'Friday, January 1From 6:30 PM', 'Saturday, January 16From 3:30 PM']);
  expect([...container.querySelectorAll('.ed-hour')].map((line) => line.textContent).slice(0, 2)).toEqual(['3:30 PMDoors open for the afternoon show', '7:30 PMDoors open for the evening show']);
  expect(factsIn(container)).toMatchObject({ Price: '$129' });
  expect(factsIn(container)).not.toHaveProperty('Hours');
  expect([...container.querySelectorAll('h2')].map((h) => h.textContent)).toContain('More murder mystery dinners');
  expect(eventHead(page).title).toBe("Murder Mystery Dinner at Carmine's 2027 in New York, NY: Jan 1 to 31 | Flock");
  const events = eventOf(page, '');
  expect(events).toHaveLength(12);
  expect([events[0], events[11]].map(({ startDate, endDate, offers }) => [startDate, endDate, offers.price])).toEqual([['2027-01-01T18:30:00-05:00', undefined, 129], ['2027-01-31T16:30:00-05:00', undefined, 129]]);
  cleanup();
  // Five dates are on its page, and its title keeps the first and the last.
  const five = byId('murder-mystery-dinner-at-m8-beer-baltimore');
  expect(open(pathOf(five)).container.querySelector('.ed-day').textContent).toBe('January 15, January 29, February 12, February 26 and March 19, 2027');
  expect(eventHead(five).title).toBe('Murder Mystery Dinner at M8 Beer 2027 in Baltimore, MD: Jan 15 to Mar 19 | Flock');
  // Two evenings in a row are said as a pair, and stay an event each.
  const pair = byId('murder-mystery-dinner-st-george-theatre-staten-island');
  expect([datesText(pair), eventOf(pair, '').length]).toEqual(['January 29 and 30', 2]);
});

test('the other dinner shows are the nearest ones, and one that plays in several towns leads to the right town', () => {
  const near = (id, date) => othersOf(byId(id), date).map(({ n, t }) => `${n}, ${t}`);
  expect(near('murder-mystery-dinner-at-caseys-drexel-hill').slice(0, 4)).toEqual(['Murder Mystery Dinner at Folsom Firehouse, Folsom, PA', 'Golden Girls Murder Mystery, West Chester, PA', 'Murder Mystery Dinner at Hartefeld, Avondale, PA', 'Golden Girls Murder Mystery, Birdsboro, PA']);
  // West Chester's is over by then.
  expect(near('murder-mystery-dinner-at-caseys-drexel-hill', '2027-01-10').slice(0, 3)).toEqual(['Murder Mystery Dinner at Folsom Firehouse, Folsom, PA', 'Murder Mystery Dinner at Hartefeld, Avondale, PA', 'Golden Girls Murder Mystery, Birdsboro, PA']);
  for (const page of PAGES.filter(({ list }) => list === 'murder-mystery-dinners')) expect([page.id, page.near.length, othersOf(page).length]).toEqual([page.id, 8, 5]);
});

test('what is on every week says which days, has its hours by the week and no list of dates, and is an event for each', () => {
  const page = byId('laser-taylor-swift-at-edelman-planetarium-glassboro');
  const { container } = open(pathOf(page));
  expect(container.querySelector('.ed-day').textContent).toBe('Every Friday at 7 PM and Sunday at 4:30 PM, January 8 to March 26, 2027');
  expect([...container.querySelectorAll('.ed-date')].map((line) => line.textContent)).toEqual(['Fridays7 PM', 'Sundays4:30 PM']);
  expect(screen.queryByRole('heading', { name: 'Day by day' })).toBeNull();
  expect(screen.getByRole('heading', { name: 'Hours' })).toBeInTheDocument();
  expect(eventHead(page).title).toBe('Laser Taylor Swift at Edelman Planetarium 2027 in Glassboro, NJ: Jan 8 to Mar 26 | Flock');
  const events = eventOf(page, '');
  expect([events.length, events[0].startDate, events[1].startDate]).toEqual([23, '2027-01-08T19:00:00-05:00', '2027-01-10T16:30:00-05:00']);
  cleanup();
  const free = byId('wednesday-nights-at-westport-observatory');
  expect([open(pathOf(free)).container.querySelector('.ed-day').textContent, eventHead(free).title]).toEqual(['Every Wednesday, when the sky is clear', 'Wednesday nights at Westport Observatory 2027: free, 8 to 10 PM | Flock']);
  for (const one of PAGES.filter(({ every }) => every)) expect([one.id, /^(every|most|three) /.test(one.every), one.days.length > 3]).toEqual([one.id, true, true]);
  // The others are the nearest: those of the same dome first, by their dates, and around the Sound by its bridges.
  expect(othersOf(byId('laser-love-branchburg')).map(({ n }) => n)).toEqual(['Sunset Meditation at RVCC Planetarium', 'Astronomy Tonight at RVCC Planetarium', 'Laser Pop Rock', 'Taylor Swift Laser Concert', 'K-Pop Laser Concert']);
  expect(othersOf(byId('laser-led-zeppelin-vanderbilt-planetarium-centerport')).map(({ t }) => t)).toEqual(['Centerport, NY', 'Centerport, NY', 'Southold, NY', 'Westport, CT', 'Stamford, CT']);
});

test('a light show that opened before New Year says until when, puts evenings alike together, and is planned for the next one', () => {
  const page = byId('shady-brook-farm-holiday-light-show-yardley');
  const { container } = open(pathOf(page), '2027-01-04T17:00:00Z');
  expect(container.querySelector('.ed-day').textContent).toBe('Until Friday, January 29, 2027');
  expect([...container.querySelectorAll('.ed-date')].map((h) => h.textContent).slice(0, 3)).toEqual([
    'Friday, January 1 and Saturday, January 25 PM to 11 PM', 'Sunday, January 35 PM to 10 PM', 'Friday, January 85 PM to 11 PM']);
  const q = new URLSearchParams(screen.getByRole('link', { name: 'Plan it with friends' }).getAttribute('href').split('#')[1]);
  expect([q.get('on'), q.get('at')]).toEqual(['2027-01-08', '17:00']);
  // The others are ones still on, though four of its neighbors closed the day before.
  const others = [...container.querySelectorAll('.tn-row .tn-place')].map((a) => a.textContent);
  expect(others).toHaveLength(5);
  expect(others).not.toContain('Holidays in Franklin Square');
  expect(eventHead(page)).toMatchObject({ title: 'Shady Brook Farm Holiday Light Show in Yardley, PA: until January 29, 2027 | Flock' });
  expect(eventOf(page, '')).toMatchObject({ startDate: '2026-11-21', endDate: '2027-01-29T23:00:00-05:00' });
  // One whose hours never change has them once, and says them at the top.
  cleanup();
  const lanterns = byId('winter-lantern-festival-at-snug-harbor-staten-island');
  const { container: next } = open(pathOf(lanterns));
  expect(factsIn(next).Hours).toBe('5 PM to 10 PM');
  expect([...next.querySelectorAll('.ed-date')].map((h) => h.textContent)).toEqual(['Friday, January 1 to Sunday, January 35 PM to 10 PM', 'Thursday, January 7 to Sunday, January 105 PM to 10 PM']);
  // One whose opening day nobody names is told to search from the first day we have.
  cleanup();
  const fairway = byId('fairway-of-lights-york');
  const { container: third } = open(pathOf(fairway));
  expect([third.querySelector('.ed-day').textContent, factsIn(third).Hours]).toEqual(['Until Sunday, January 3, 2027', '5 PM to 11 PM']);
  expect(eventOf(fairway, '').startDate).toBe('2027-01-01T17:00:00-05:00');
  // Every page with hours shows them, at the top or by the day.
  const hourless = PAGES.filter((page) => !['restaurant-weeks', 'ice-rinks', 'igloo-dining'].includes(page.list) && page.days.some(hoursText) && !openText(page) && inRows(page).length < 2);
  expect(hourless.map(({ id }) => id)).toEqual([]);
  expect(openText({ list: 'christmas-lights', hours: [], days: ['2027-01-15', '2027-01-16'].map((date) => [date, '17:00', '21:00']) })).toBe('5 PM to 9 PM');
});

test('a rink has its hours by the week, leaves a holiday out once it is past, and leads to the nearest others in any state', () => {
  const page = byId('rothman-rink-at-dilworth-park-philadelphia');
  const linesOn = (now) => [...open(pathOf(page), now).container.querySelectorAll('.ed-date')].map((line) => line.textContent);
  const lines = linesOn('2027-01-01T17:00:00Z');
  expect([lines[0], lines[4], lines.length]).toEqual(['Monday to ThursdayNoon to 9 PM', 'December 31 and January 111:30 AM to 11 PM', 6]);
  expect(screen.getByRole('heading', { name: 'Hours' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Day by day' })).toBeNull();
  expect(screen.getByText('Until Sunday, February 21, 2027')).toBeInTheDocument();
  expect([...document.querySelectorAll('script')].filter((s) => s.textContent.includes('"Event"'))).toEqual([]);
  cleanup();
  expect(linesOn('2027-01-02T17:00:00Z')).toEqual(lines.filter((line) => !line.startsWith('December 31')));
  cleanup();
  expect(linesOn('2027-01-19T17:00:00Z')).toEqual(lines.slice(0, 4));
  // Brandywine's is over, so the sixth nearest moves up, across the Delaware.
  const near = (date) => othersOf(page, date).map(({ n }) => n);
  expect(near('2027-01-01')).toEqual(['Blue Cross RiverRink Winterfest', 'Flight on Ice', 'Brandywine Ice Rink', 'Bethlehem Municipal Ice Rink', 'The Westfield Rink']);
  expect(near('2027-01-19')).toEqual(['Blue Cross RiverRink Winterfest', 'Flight on Ice', 'Bethlehem Municipal Ice Rink', 'The Westfield Rink', 'Skate Staten Island']);
});

test('the page of a rink is headed by what it can answer, and one that names no last day says so in its own words', () => {
  const said = (id) => { const { title, description } = eventHead(byId(id)); return [title.replace(' | Flock', ''), description.split('. ')[0]]; };
  expect(said('glen-burnie-ice-rink')).toEqual(['Glen Burnie Ice Rink: ice skating hours and prices 2027', 'Glen Burnie Ice Rink: ice skating until Sunday, February 28, 2027, $11']);
  // Its hours for the week are not known past the holidays.
  expect(said('wpal-rink-at-longshore-westport')).toEqual(['WPAL Rink at Longshore in Westport, CT: ice skating prices 2027', 'WPAL Rink at Longshore in Westport, CT: ice skating this winter, from $15']);
  expect(said('the-westfield-rink')).toEqual(['The Westfield Rink: ice skating hours 2027', 'The Westfield Rink: ice skating to early March 2027']);
  expect(said('winterfest-hartford')).toEqual(['Winterfest Hartford: free ice skating until January 3, 2027', 'Winterfest Hartford: ice skating until Sunday, January 3, 2027, free']);
  expect(said('flight-on-ice-newtown-square')[0]).toBe('Flight on Ice in Newtown Square, PA: ice skating until January 31, 2027');
  expect(said('cohen-skating-center-at-mill-river-park-stamford')[0]).toBe('Cohen Skating Center at Mill River Park in Stamford, CT: hours and prices 2027');
  const day = (id) => { const { container } = open(pathOf(byId(id))); const text = container.querySelector('.ed-day').textContent; cleanup(); return text; };
  expect(['the-westfield-rink', 'schenley-park-skating-rink-pittsburgh', 'newport-skates-jersey-city'].map(day)).toEqual(['Open to early March 2027', 'Open through March 2027', 'Open this winter']);
  // Every line of a week has its hours, and a dated one the day it stops being true.
  for (const { id, week = [], d, e } of PAGES.filter(({ list }) => ['ice-rinks', 'igloo-dining'].includes(list))) {
    for (const [label, hours, last] of week) expect([id, label, hours.length > 3, last ? last >= '2026-12-31' && last <= e : !/\b(January|February|March|December)\b/.test(label)]).toEqual([id, label, true, true]);
    expect([id, new Set(week.map(([label]) => label)).size, d < e]).toEqual([id, week.length, true]);
  }
});

test('the page of an igloo has its hours by the week, what it costs, and the nearest others in any state', () => {
  const page = byId('red-heifer-winery-smithsburg');
  const { container } = open(pathOf(page), '2027-01-02T17:00:00Z');
  expect([...container.querySelectorAll('.ed-date')].map((line) => line.textContent)).toEqual(['Thursday and Friday2 to 6 PM', 'Saturday and SundayNoon to 6 PM, igloos at noon and 3:30 PM']);
  expect([container.querySelector('.ed-day').textContent, factsIn(container).Price]).toEqual(['Open this winter', '$35']);
  expect(screen.queryByRole('heading', { name: 'Day by day' })).toBeNull();
  expect([...document.querySelectorAll('script')].filter((s) => s.textContent.includes('"Event"'))).toEqual([]);
  expect(within(screen.getByRole('region', { name: 'More igloo dining' })).getAllByRole('link').map((a) => a.textContent)).toEqual(['Hip Flask Rooftop Bar', 'The Tunnel Hotel', 'The Exchange', 'Yough River Brewing', 'Yinzer Valley Farms']);
  cleanup();
  const said = (id) => { const { title, description } = eventHead(byId(id)); return [title.replace(' | Flock', ''), description.split('. ')[0]]; };
  expect(said('gurneys-montauk')).toEqual(["Gurney's Montauk: igloo dining hours and prices 2027", "Gurney's Montauk: igloo dining until April 4, 2027, $50"]);
  expect(said('230-fifth-rooftop-new-york')).toEqual(['230 Fifth Rooftop in New York, NY: igloo dining through April 2027', '230 Fifth Rooftop in New York, NY: igloo dining through April 2027']);
  expect(said('renault-winery-egg-harbor-city')[1]).toBe('Renault Winery in Egg Harbor City, NJ: igloo dining until Monday, January 18, 2027, from $150');
  // A name too long for all of it keeps the igloo.
  const { title } = eventHead({ ...page, n: 'The Red Heifer Winery and Tasting Room' });
  expect(title).toBe('The Red Heifer Winery and Tasting Room in Smithsburg, MD: igloo hours and prices 2027 | Flock');
});

test('no day is lost when days alike stand together, and only a light show has them so', () => {
  for (const page of PAGES) {
    const rows = inRows(page);
    expect([page.id, rows.flat()]).toEqual([page.id, page.days]);
    if (page.list !== 'christmas-lights') expect([page.id, rows.length]).toEqual([page.id, page.days.length]);
    for (const row of rows) expect([page.id, new Set(row.map(hoursText)).size, (Date.parse(row[row.length - 1][0]) - Date.parse(row[0][0])) / 864e5]).toEqual([page.id, 1, row.length - 1]);
  }
  // A day with a program of its own stands alone.
  const parkway = byId('lights-in-the-parkway-allentown');
  expect(inRows(parkway).map(rowText)).toEqual(['Saturday, January 2 and Sunday, January 3', 'Monday, January 4', 'Tuesday, January 5 and Wednesday, January 6']);
  const evenings = ['2027-01-01', '2027-01-02', '2027-01-03'].map((date) => [date, '17:00', '21:00']);
  const shown = (hours) => inRows({ list: 'christmas-lights', days: evenings, hours }).map(rowText);
  expect(shown([])).toEqual(['Friday, January 1 to Sunday, January 3']);
  expect(shown([['2027-01-02', '18:00', 'Fire show']])).toEqual(['Friday, January 1', 'Saturday, January 2', 'Sunday, January 3']);
});

test("search is told of the event's days, place and price", () => {
  const event = eventOf(lititz, 'https://www.flockcorp.com');
  expect(event).toMatchObject({ '@type': 'Event', startDate: '2027-02-12T16:00:00-05:00', endDate: '2027-02-21T21:00:00-05:00', url: 'https://www.flockcorp.com/winter/ice-festivals/lititz-fire-and-ice-festival', organizer: { name: 'Venture Lititz' } });
  expect(event.location.address).toMatchObject({ addressLocality: 'Lititz', addressRegion: 'PA' });
  // Clocks go forward on March 14.
  expect(eventOf(byId('denville-polar-plunge'), '').startDate).toBe('2027-03-20T12:00:00-04:00');
  for (const page of PAGES) {
    for (const { offers } of [].concat(eventOf(page, ''))) expect([page.id, !offers || Number.isFinite(offers.price)]).toEqual([page.id, true]);
  }
  expect(hoursText(['', '11:00', '16:00'])).toBe('11 AM to 4 PM');
});

test('the lists lead to the pages, and sharing sends the page', async () => {
  const { container } = open('/winter/ice-festivals', BEFORE, Winter);
  expect([...container.querySelectorAll('.tn-place')].map((a) => a.getAttribute('href'))).toContain(pathOf(lititz));
  cleanup();
  navigator.share = jest.fn().mockResolvedValue();
  open(pathOf(lititz));
  fireEvent.click(screen.getByRole('button', { name: 'Share this page' }));
  expect(navigator.share).toHaveBeenCalledWith({ title: lititz.n, url: `https://www.flockcorp.com${pathOf(lititz)}` });
  expect(within(screen.getByRole('region', { name: 'Also this winter' })).getAllByRole('link').length).toBeGreaterThan(3);
});

test('the foot of a page leads to the lists of the area its town is in', () => {
  const said = new Map(require('../website/tonight.json').areas.map((a) => [a.id, a.short || a.in || a.name]));
  const towns = new Map();
  for (const { id, t, area } of PAGES) {
    expect([id, !area || said.get(area[0]) === area[1], towns.has(t) ? towns.get(t) : area]).toEqual([id, true, area]);
    towns.set(t, area);
  }
  expect([towns.get('York, PA'), towns.get('Erie, PA')]).toEqual([['harrisburg', 'Harrisburg and York'], undefined]);
  for (const [state, area] of [['CT', 'connecticut'], ['DE', 'delaware']]) expect([...towns].filter(([t, a]) => t.endsWith(`, ${state}`) && (!a || a[0] !== area))).toEqual([]);
  // Connecticut is on the other side of the Sound.
  expect(['Huntington, NY', 'Smithtown, NY', 'East Setauket, NY'].map((t) => towns.get(t))).toEqual([['queens', 'Queens'], undefined, undefined]);
  const links = (page, name) => {
    open(pathOf(page));
    const found = within(screen.getByRole('region', { name })).getAllByRole('link').map((a) => a.getAttribute('href'));
    cleanup();
    return found;
  };
  expect(links(PAGES.find(({ t }) => t === 'York, PA'), 'More in Harrisburg and York')).toEqual(expect.arrayContaining(['/this-weekend/harrisburg', '/tonight/harrisburg/trivia', '/things-to-do/harrisburg']));
  expect(links(PAGES.find(({ area }) => !area), 'More near you')).toEqual(expect.arrayContaining(['/this-weekend', '/tonight', '/things-to-do']));
});

test('each is on the website alone, in the sitemap and written as a file, and a wrong address leads to its list', async () => {
  expect(read('src', 'index.js')).toContain("id: 'winter-event',\n    test: (p) => /^\\/winter\\/[^/]+\\/./.test(p) && !isNativeShell,");
  const { PRERENDER } = require('../../scripts/build-cloudflare.js');
  const sitemap = read('public', 'sitemap.xml');
  for (const page of PAGES) expect([page.id, sitemap.includes(`<loc>https://www.flockcorp.com${pathOf(page)}</loc>`), PRERENDER.some(({ route }) => route === pathOf(page))]).toEqual([page.id, true, true]);
  expect((sitemap.match(/\/winter\/[^/<]+\/[^/<]+<\/loc>/g) || []).length).toBe(PAGES.length);
  expect(read('cloudflare', '_headers')).toContain('\n/winter/:list/:event\n  Link: <https://www.flockcorp.com/winter/:list/:event>; rel="canonical"\n  Cache-Control: public, max-age=0, must-revalidate\n');
  const env = { ASSETS: { fetch: async () => new Response('', { status: 404 }) } };
  const lead = async (at) => { const url = new URL(at, 'https://www.flockcorp.com'); return (await winterPage({ env }, new Request(url), url, new Date(BEFORE))).headers.get('Location'); };
  expect([await lead('/winter/ice-festivals/nothing'), await lead('/winter/restaurant-weeks/nothing'), await lead('/winter/nothing')]).toEqual(['/winter/ice-festivals', '/winter/restaurant-weeks', '/winter']);
  // The host still has the file of a page that was taken off.
  env.ASSETS.fetch = async () => new Response('<p>file</p>', { headers: { 'Content-Type': 'text/html' } });
  expect([await lead('/winter/ice-festivals/nothing'), await lead(pathOf(lititz)), await lead('/winter/ice-festivals')]).toEqual(['/winter/ice-festivals', null, null]);
  const lists = (pages) => pages.reduce((all, { list, id }) => ({ ...all, [list]: [...(all[list] || []), id].sort() }), {});
  expect(require('../website/eventPages.json')).toEqual({ 'new-years-eve': lists(require('../website/newYearsEveDropPages.json')), winter: lists(PAGES) });
});
