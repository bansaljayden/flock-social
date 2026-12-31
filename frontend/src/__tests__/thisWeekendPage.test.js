/** The weekend near a town: /this-weekend and /this-weekend/<area>. */
const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, screen, fireEvent, cleanup, within } = require('@testing-library/react');
const WEEKEND = require('../website/thisWeekend.json');
const TONIGHT = require('../website/tonight.json');
const WINTER = require('../website/winter.json');
const WINTER_PAGES = require('../website/winterPages.json');
const DAY = require('../website/newYearsDay.json');
const { headOf, weekendHref, weekendWords } = require('../website/weekendList');
const { shortDay, weekendNow } = require('../website/tonightNow');
const { PAGE_CARDS } = require('../website/shareCard');
const { forWeekend } = require('../../functions/_lib/tonight.js');
const ThisWeekend = require('../website/ThisWeekend').default;

jest.mock('../lib/consentBarHold', () => ({ holdConsentBar: jest.fn() }));

const FRONTEND = path.join(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(FRONTEND, ...p), 'utf8').replace(/\r\n/g, '\n');
const AREAS = TONIGHT.areas;
const ROUTES = ['/this-weekend', ...AREAS.map(({ id }) => `/this-weekend/${id}`)];
const asked = (href) => new URLSearchParams(new URL(href, 'https://flockcorp.com').hash.slice(1));
const wordOf = (date) => ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(`${date}T12:00:00Z`).getUTCDay()];

// A Wednesday, a Saturday, a Sunday night, a Monday, a Friday, and a week whose weekend has nothing but its weekly nights.
const TIMES = ['2026-12-30T17:00:00Z', '2027-01-09T17:00:00Z', '2027-01-25T03:30:00Z', '2027-02-08T12:00:00Z', '2027-03-26T16:00:00Z', '2027-03-30T16:00:00Z'];
const at = (now) => { jest.useFakeTimers('modern'); jest.setSystemTime(new Date(now)); };
const open = (address, now = TIMES[0]) => {
  at(now);
  window.history.pushState(null, '', address);
  return render(React.createElement(ThisWeekend));
};
const partsIn = (container) => [...container.querySelectorAll('.tn-day')];
const namesIn = (part) => [...part.querySelectorAll('.tn-place')].map((a) => a.textContent);

beforeEach(() => {
  document.head.innerHTML = '<meta name="description" content="Before.">';
  window.sessionStorage.clear();
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  delete window.flockWritesFile;
  jest.useRealTimers();
  window.history.pushState(null, '', '/');
});

test('the weekend is this week\'s until its Sunday is over, and a part whose day is over says so', () => {
  const on = (now) => { const { said, parts } = weekendNow(new Date(now)); return [said, parts.filter(({ over }) => !over).map(({ title }) => title)]; };
  expect(on('2027-01-05T17:00:00Z')).toEqual(['Jan 8 to 10', ['All weekend', 'Friday, January 8', 'Saturday, January 9', 'Sunday, January 10']]);
  expect(on('2027-01-10T04:59:00Z')).toEqual(['Jan 8 to 10', ['All weekend', 'Saturday, January 9', 'Sunday, January 10']]);
  expect(on('2027-01-11T04:59:00Z')).toEqual(['Jan 8 to 10', ['All weekend', 'Sunday, January 10']]);
  expect(on('2027-01-11T05:00:00Z')[0]).toBe('Jan 15 to 17');
  expect(on('2027-04-28T16:00:00Z')[0]).toBe('Apr 30 to May 2');
  expect(weekendNow(new Date(TIMES[0])).parts.map(({ id, holiday }) => [id, holiday])).toEqual([['weekend', false], ['fri', true], ['sat', false], ['sun', false]]);
});

test('everything with a date is on the lists it was made from, with the same words, price and hours', () => {
  const pages = new Map(WINTER_PAGES.map((page) => [`${page.list}/${page.id}`, page]));
  const winter = new Map(WINTER.lists.flatMap(({ id, parts }) => parts.flatMap(({ places }) => places.map((place) => [`${id}|${place.n}|${place.t}`, place]))));
  const day = new Map([...DAY.lists, { id: 'more', parts: DAY.more }].flatMap(({ id, parts }) => parts.flatMap(({ places }) => places.map((place) => [`day-${id}|${place.n}|${place.t}|${place.at}`, place]))));
  expect(WEEKEND.events.length).toBeGreaterThan(400);
  for (const { n, t, w, k, p, s, u, r, o, last, on } of WEEKEND.events.filter((event) => event.k !== 'stage')) {
    const from = day.get(`${k}|${n}|${t}|${on[0][1]}`) || winter.get(`${k}|${n}|${t}`);
    expect([n, Boolean(from)]).toEqual([n, true]);
    expect([n, w.endsWith(from.w), p, r, o, s || u]).toEqual([n, true, from.p, from.r, from.o, k.startsWith('day-') ? from.u : from.s || from.u]);
    expect([n, on.length > 0, on.every(([date]) => ['fri', 'sat', 'sun'].includes(wordOf(date)))]).toEqual([n, true, true]);
    if (k.startsWith('day-')) { expect([n, on]).toEqual([n, [['2027-01-01', from.at, from.to || '']]]); continue; }
    expect([n, on.every(([date]) => date >= from.d && date <= from.e && (!from.x || from.x.includes(date))), last]).toEqual([n, true, from.d === from.e || from.x ? undefined : from.e]);
    if (!s || k === 'polar-plunges' || k === 'restaurant-weeks') continue;
    const hours = new Map(pages.get(`${k}/${s}`).days.map(([date, opens, shuts]) => [date, [opens || '', shuts || '']]));
    const open = [...hours].filter(([date]) => ['fri', 'sat', 'sun'].includes(wordOf(date)));
    // A mystery weekend at a hotel stands on its Friday.
    if (hours.size > 0) expect([n, on.map(([date, ...rest]) => [date, rest])]).toEqual([n, k === 'murder-mystery-dinners' && last ? open.slice(0, 1) : open]);
  }
});

test('a show has its hall, the hour of each day and a page of the hall\'s own', () => {
  const shows = WEEKEND.events.filter(({ k }) => k === 'stage');
  expect(shows.length).toBeGreaterThan(400);
  const seen = new Set();
  for (const { n, t, v, w, p, u, o, on } of shows) {
    expect([n, n.length <= 44, w.length <= 66, `${n}, ${v}, ${t}`.length <= 80, / at .{3,}/.test(w), /[!<>|\u2013\u2014]/.test(n + w)]).toEqual([n, true, true, true, true, false]);
    expect([n, p === undefined || /^(Free|(From )?\$\d+(\.\d\d)?)$/.test(p), [undefined, 18, 21].includes(o)]).toEqual([n, true, true]);
    expect([n, new URL(u).protocol, /ticketmaster|etix|eventbrite|axs\.com|feverup|showclix|ovationtix|thundertix/.test(u)]).toEqual([n, 'https:', false]);
    for (const [date, from, till] of on) {
      expect([n, date >= '2027-01-02' && date <= '2027-03-31', wordOf(date)]).toEqual([n, true, expect.stringMatching(/^(fri|sat|sun)$/)]);
      expect([n, from, till]).toEqual([n, expect.stringMatching(/^(0[89]|1\d|2[0-3]):[0-5]\d$/), expect.stringMatching(/^(\d\d:[0-5]\d)?$/)]);
      expect([n, date, seen.has(`${n}|${v}|${date}|${from}`)]).toEqual([n, date, false]);
      seen.add(`${n}|${v}|${date}|${from}`);
    }
  }
});

test('a play on all three days stands under each with the hour of that day', () => {
  const { container } = open('/this-weekend/south-jersey', '2027-02-24T17:00:00Z');
  const hours = partsIn(container).flatMap((part) => [...part.querySelectorAll('.tn-place')].filter((a) => a.textContent === 'A Chorus Line')
    .map((a) => [part.querySelector('h2').textContent, a.closest('li').textContent.match(/^\d+(:\d\d)? [AP]M/)[0]]));
  expect(hours).toEqual([['Friday, February 26', '7 PM'], ['Saturday, February 27', '2 PM'], ['Sunday, February 28', '3 PM']]);
});

test('every area has a page, and something with a date on it on nearly every weekend of the winter', () => {
  expect(Object.keys(WEEKEND.areas)).toEqual(AREAS.map(({ id }) => id));
  const fridays = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(2027, 0, 1 + 7 * i)).toISOString().slice(0, 10));
  for (const [id, list] of Object.entries(WEEKEND.areas)) {
    expect([id, new Set(list).size]).toEqual([id, list.length]);
    const dates = list.flatMap((i) => WEEKEND.events[i].on.map(([date]) => date));
    const without = fridays.filter((friday) => !dates.some((date) => date >= friday && date <= new Date(Date.parse(friday) + 2 * 864e5).toISOString().slice(0, 10)));
    expect([id, without.length <= 1]).toEqual([id, true]);
  }
});

test('one run held in many towns is named three times in an area at most', () => {
  for (const [id, list] of Object.entries(WEEKEND.areas)) {
    const names = list.map((i) => WEEKEND.events[i]).filter(({ k }) => k === 'runs').map(({ n }) => n);
    expect([id, names.filter((n) => names.filter((other) => other === n).length > 3)]).toEqual([id, []]);
  }
});

test('nothing across open water is on a list, and Connecticut has all of its own', () => {
  const towns = (id) => WEEKEND.areas[id].map((i) => WEEKEND.events[i].t);
  const has = (id, wanted) => wanted.filter((t) => towns(id).includes(t));
  // The Sound, the lower bay of New York and the mouth of the Delaware.
  for (const id of ['connecticut', 'hudson-valley']) expect([id, has(id, ['Huntington, NY', 'Glen Cove, NY', 'Montauk, NY', 'Stony Brook, NY', 'Port Washington, NY'])]).toEqual([id, []]);
  for (const id of ['queens', 'brooklyn']) expect([id, has(id, ['Highlands, NJ', 'Port Monmouth, NJ', 'Rumson, NJ', 'Manasquan, NJ'])]).toEqual([id, []]);
  expect(has('south-jersey', ['Dewey Beach, DE', 'Rehoboth Beach, DE', 'Rockaway Beach, NY'])).toEqual([]);
  expect([has('connecticut', ['Putnam, CT', 'Salisbury, CT']), has('queens', ['Huntington, NY'])]).toEqual([['Putnam, CT', 'Salisbury, CT'], ['Huntington, NY']]);
});

test('/this-weekend lists the areas, and an address that is not one does too', () => {
  for (const address of ['/this-weekend', '/this-weekend/atlantis']) {
    const { container, unmount } = open(address);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Things to do this weekend near you, Jan 1 to 3');
    const links = [...container.querySelectorAll('.tn-area')].map((a) => a.getAttribute('href'));
    expect(links).toEqual(expect.arrayContaining(AREAS.map(({ id }) => `/this-weekend/${id}`)));
    expect(container.querySelector('.tn-row')).toBeNull();
    unmount();
  }
});

test('the file holds every weekend, and is served as the page draws the one it is', () => {
  // Where a plan starts is worked out again on the day by the page itself.
  const noStart = (html) => html.replace(/href="\/start#[^"]*"/g, '');
  for (const route of ROUTES) {
    const page = (now, writes) => {
      window.flockWritesFile = writes;
      const { container, unmount } = open(route, now);
      const html = noStart(container.innerHTML);
      unmount();
      return html;
    };
    for (const built of [TIMES[0], '2027-01-16T17:00:00Z']) {
      const file = page(built, true);
      for (const now of TIMES.filter((time) => time >= built)) expect([route, built, now, forWeekend(file, new Date(now)) === page(now, false)]).toEqual([route, built, now, true]);
    }
  }
});

test('the title, the description and the heading name the weekend, and go with it', () => {
  const seen = new Set();
  for (const area of [null, ...AREAS]) {
    const { title, description, heading } = headOf(area, 'Jan 29 to 31');
    expect([title, title.length <= 76, description.length <= 165]).toEqual([title, true, true]);
    for (const text of [title, description, heading]) expect([text, text.includes('Jan 29 to 31')]).toEqual([text, true]);
    seen.add(title).add(description);
    const file = `<head><title>${title}</title><meta name="description" content="${description}"></head><body><h1>${heading}</h1><p>Jan 29 to 31</p>`;
    const said = headOf(area, 'Feb 26 to 28');
    expect(forWeekend(file, new Date('2027-02-23T17:00:00Z'))).toBe(`<head><title>${said.title}</title><meta name="description" content="${said.description}"></head><body><h1>${said.heading}</h1><p>Jan 29 to 31</p>`);
  }
  expect(seen.size).toBe(2 * ROUTES.length);
  const { unmount } = open('/this-weekend/harrisburg', '2027-01-05T17:00:00Z');
  expect(document.title).toBe('Things to do in Harrisburg and York this weekend, Jan 8 to 10');
  expect(document.head.querySelector('meta[property="og:image"]').getAttribute('content')).toBe(PAGE_CARDS['/this-weekend'].image);
  unmount();
});

test('what is on from Friday to Sunday stands once, what is on two days stands on both, and nothing weekly on a holiday', () => {
  const now = '2027-01-27T17:00:00Z';
  const { container, unmount } = open('/this-weekend/harrisburg', now);
  const parts = partsIn(container);
  expect(parts.map((part) => part.querySelector('h2').textContent)).toEqual(['All weekend', 'Friday, January 29', 'Saturday, January 30', 'Sunday, January 31']);
  expect(namesIn(parts[0])).toContain('Pennsylvania Auto Show');
  for (const part of parts.slice(1)) expect(namesIn(part)).not.toContain('Pennsylvania Auto Show');
  // The days are links once there is more than one.
  expect([...container.querySelectorAll('.tn-kind')].map((a) => [a.getAttribute('href'), a.textContent])).toEqual([['#weekend', 'All weekend'], ['#fri', 'Friday'], ['#sat', 'Saturday'], ['#sun', 'Sunday']]);
  unmount();
  const { container: week } = open('/this-weekend/harrisburg', '2027-01-12T17:00:00Z');
  expect(partsIn(week).filter((part) => namesIn(part).includes('Cabin Fever Expo')).map((part) => part.id)).toEqual(['fri', 'sat']);
  cleanup();
  const { container: holiday } = open('/this-weekend/harrisburg', TIMES[0]);
  const weekly = new Set(AREAS.find(({ id }) => id === 'harrisburg').places.map(({ n }) => n));
  const [friday, saturday] = ['fri', 'sat'].map((id) => namesIn(partsIn(holiday).find((part) => part.id === id)));
  expect(friday.length).toBeGreaterThan(5);
  expect(friday.filter((n) => weekly.has(n))).toEqual([]);
  expect(saturday.filter((n) => weekly.has(n)).length).toBeGreaterThan(0);
});

test('a row says its hour, its price, its town and when it ends', () => {
  const show = { t: 'York, PA', w: 'Reptiles and supplies for sale', from: '2027-01-30', e: '2027-01-30', till: '15:00' };
  expect([show, { ...show, till: '', r: 1, o: 21 }, { ...show, w: 'Skating, open until 1 AM' }, { ...show, till: '', last: '2027-02-11', e: '2027-01-31' }, { t: 'York', what: 'Trivia' }].map(weekendWords)).toEqual([
    'York \u00b7 Reptiles and supplies for sale, until 3 PM', 'York \u00b7 Reptiles and supplies for sale, sign up first, 21 and over', 'York \u00b7 Skating, open until 1 AM',
    'York \u00b7 Reptiles and supplies for sale, until Feb 11', 'Trivia in York']);
  const { container } = open('/this-weekend/harrisburg', '2027-01-27T17:00:00Z');
  const row = [...container.querySelectorAll('.tn-row')].find((li) => li.textContent.includes('Reptiles at the York Expo'));
  expect(row.querySelector('.tn-hour').textContent).toBe('9 AM$10');
  expect(row.querySelector('.tn-place').getAttribute('href')).toBe('/winter/reptile-shows/reptiles-at-the-york-expo');
});

test('the light shows still on stand once on the first weekend, with New Year\'s Day\'s own list beside them', () => {
  const { container } = open('/this-weekend/main-line');
  const [whole, ...days] = partsIn(container).map(namesIn);
  expect(whole.filter((name) => name === 'A Longwood Christmas')).toHaveLength(1);
  expect(days.flat()).not.toContain('A Longwood Christmas');
  const row = [...container.querySelectorAll('.tn-row')].find((one) => one.querySelector('.tn-place').textContent === 'A Longwood Christmas');
  const q = asked(row.querySelector('.tn-go').getAttribute('href'));
  expect([q.get('on'), q.get('at')]).toEqual(['2027-01-02', '16:00']);
  // On New Year's Day's list one has the name of the evening's program.
  expect(WEEKEND.events.filter(({ t }) => t === 'Ocean City, MD').map(({ n }) => n)).not.toContain('Fire & Ice Night, Winterfest of Lights');
});

test('a mystery weekend at a hotel stands on its Friday, and a plan of it is for that evening', () => {
  const seen = (path, now, name) => {
    const { container, unmount } = open(path, now);
    const rows = partsIn(container).flatMap((part) => [...part.querySelectorAll('.tn-row')].filter((row) => row.querySelector('.tn-place').textContent === name).map((row) => [part, row]));
    const [part, row] = rows[0]; const q = asked(row.querySelector('.tn-go').getAttribute('href'));
    const said = [rows.length, part.querySelector('h2').textContent, row.querySelector('.tn-hour').textContent, row.querySelector('.tn-what').textContent, q.get('on'), q.get('at')];
    unmount(); return said;
  };
  expect(seen('/this-weekend/hudson-valley', '2027-03-03T17:00:00Z', 'Mystery Weekend at Mohonk Mountain House')).toEqual([1, 'Friday, March 5', '9 PMPrice?', 'New Paltz \u00b7 A witch trial mystery for overnight guests, until Mar 7', '2027-03-05', '21:00']);
  expect(seen('/this-weekend/poconos', '2027-03-17T17:00:00Z', 'Murder Mystery Weekend at The French Manor')).toEqual([1, 'Friday, March 19', 'Price?', 'Newfoundland \u00b7 Two nights at an inn, and you play a part, until Mar 21', '2027-03-19', '18:00']);
});

test('a star night of every week is on the weekend\'s own days, each at its hour', () => {
  const { container } = open('/this-weekend/south-jersey', '2027-02-10T17:00:00Z');
  const said = partsIn(container).flatMap((part) => [...part.querySelectorAll('.tn-row')].filter((row) => /Edelman/.test(row.textContent)).map((row) => [part.querySelector('h2').textContent.split(',')[0], row.querySelector('.tn-place').textContent.split(/ at |:/)[0], row.querySelector('.tn-hour').textContent]));
  expect(said).toEqual([['Friday', 'Laser Floyd', '$8'], ['Friday', 'Laser Taylor Swift', '7 PM$8'], ['Saturday', 'Saturday star shows', '4 PM$8'], ['Sunday', 'Laser Taylor Swift', '4:30 PM$8']]);
});

test('each plan fits the start form and falls on a day the thing is on', () => {
  for (const now of TIMES) {
    for (const { id } of AREAS) {
      const { container, unmount } = open(`/this-weekend/${id}`, now);
      const days = weekendNow(new Date(now)).parts;
      for (const part of partsIn(container)) {
        for (const row of part.querySelectorAll('.tn-row')) {
          const q = asked(row.querySelector('.tn-go').getAttribute('href'));
          const name = row.querySelector('.tn-place').textContent;
          expect([id, name, q.getAll('where').length, q.get('where').length <= 80, q.get('plan').length > 0 && q.get('plan').length <= 60, /^([01]\d|2[0-3]):[0-5]\d$/.test(q.get('at')), q.get('zone')]).toEqual([id, name, 1, true, true, true, 'ET']);
          const on = q.get('on').length === 3 ? days.find((day) => day.id === q.get('on')) : days.slice(1).find(({ day }) => day === q.get('on'));
          expect([id, name, Boolean(on) && !on.over, part.id === 'weekend' || on.id === part.id]).toEqual([id, name, true, true]);
        }
      }
      unmount();
    }
  }
});

test('a plan is for the first of what was picked, and goes by the one, by the day or by the weekend', () => {
  at('2027-01-27T17:00:00Z');
  const show = { n: 'Expo', t: 'York, PA', w: 'Cars', k: 'shows-and-fairs', part: 'sat', from: '2027-01-30', e: '2027-01-30', hour: '09:00' };
  const trivia = { n: 'Fox', t: 'York, PA', what: 'Trivia', part: 'fri', hour: '19:00' };
  const all = { n: 'Auto Show', t: 'York, PA', w: 'Cars', k: 'shows-and-fairs', part: 'weekend', from: '2027-01-29', e: '2027-01-31', days: [['2027-01-29', '10:00', ''], ['2027-01-30', '10:00', ''], ['2027-01-31', '15:00', '']] };
  const plan = (...places) => { const q = asked(weekendHref(places)); return [q.get('plan'), q.get('on'), q.get('at'), q.get('by')]; };
  expect(plan(show)).toEqual(['Expo', '2027-01-30', '09:00', null]);
  expect(plan(trivia)).toEqual(['Trivia night', 'fri', '19:00', null]);
  const play = { n: 'Othello', v: 'Appell Center', t: 'York, PA', w: 'Shakespeare at the Appell Center', k: 'stage', part: 'sat', from: '2027-01-30', e: '2027-01-30', hour: '19:00' };
  const where = (...places) => asked(weekendHref(places)).getAll('where');
  expect([plan(play), where(play), where(play, show)]).toEqual([['Othello', '2027-01-30', '19:00', null], ['Appell Center, York, PA'], ['Othello, Appell Center, York, PA', 'Expo, York, PA']]);
  expect(plan({ ...show, n: 'Dip', k: 'polar-plunges', hour: '12:30' })).toEqual(['Dip', '2027-01-30', '11:30', '12:30']);
  expect(plan(show, trivia)).toEqual(['Weekend plans', 'fri', '19:00', null]);
  expect(plan(trivia, { ...trivia, n: 'Owl', hour: '18:00' })).toEqual(['Trivia night', 'fri', '18:00', null]);
  expect(plan(show, all)).toEqual(['Saturday plans', '2027-01-30', '09:00', null]);
  expect(plan(all)).toEqual(['Auto Show', '2027-01-30', '13:00', null]);
  // A light show open since the morning, or at an hour nobody names, is for the evening.
  expect([plan({ ...show, hour: '', m: '17:00' }), plan({ ...all, m: '16:00' })]).toEqual([['Expo', '2027-01-30', '17:00', null], ['Auto Show', '2027-01-30', '16:00', null]]);
  expect(plan({ ...all, k: 'restaurant-weeks' })).toEqual(['Auto Show', '2027-01-29', '19:00', null]);
  at('2027-01-31T17:00:00Z');
  expect(plan(all)).toEqual(['Auto Show', '2027-01-31', '15:00', null]);
  expect(plan({ ...all, k: 'restaurant-weeks' })).toEqual(['Auto Show', '2027-01-31', '19:00', null]);
  at('2027-01-30T17:00:00Z');
  expect(plan({ ...all, k: 'restaurant-weeks' })).toEqual(['Auto Show', '2027-01-31', '19:00', null]);
});

test('two things picked go to one vote, and what was picked is gone once its day is', () => {
  const { unmount } = open('/this-weekend/harrisburg', '2027-01-27T17:00:00Z');
  const add = (n) => fireEvent.click(screen.getAllByRole('button', { name: `Add to vote: ${n}` })[0]);
  add('Reptiles at the York Expo');
  add('Pennsylvania Auto Show');
  const q = asked(within(screen.getByRole('region', { name: 'Your plan' })).getByRole('link').getAttribute('href'));
  expect([q.get('plan'), q.getAll('where')]).toEqual(['Saturday plans', ['Reptiles at the York Expo, York, PA', 'Pennsylvania Auto Show, Harrisburg, PA']]);
  unmount();
  open('/this-weekend/lancaster', '2027-01-31T17:00:00Z');
  expect(screen.getByRole('region', { name: 'Your plan' }).textContent).toMatch(/^Pennsylvania Auto Show1 picked/);
});

test('the pages live on the website, never in the iPhone app, and search is sent to each', () => {
  expect(read('src', 'index.js').match(/id: 'this-weekend',\n\s*test: \(p\) => (?:p === '\/this-weekend'|p\.startsWith\('\/this-weekend\/'\)) && !isNativeShell,/g)).toHaveLength(2);
  const { PRERENDER } = require('../../scripts/build-cloudflare.js');
  const sitemap = read('public', 'sitemap.xml');
  for (const route of ROUTES) expect([route, sitemap.includes(`<loc>https://www.flockcorp.com${route}</loc>`), PRERENDER.some((p) => p.route === route)]).toEqual([route, true, true]);
  expect(read('scripts', 'build-cloudflare.js')).toContain('window.flockWritesFile = true;');
  const headers = read('cloudflare', '_headers');
  for (const address of ['/this-weekend', '/this-weekend/:area']) expect(headers).toContain(`\n${address}\n  Link: <https://www.flockcorp.com${address}>; rel="canonical"\n  Cache-Control: public, max-age=0, must-revalidate\n`);
  expect(shortDay('2027-05-02')).toBe('May 2');
});
