/** New Year's Day: /new-years-day and its lists of hikes, plunges, dinners and runs. */
const fs = require('fs');
const path = require('path');
const React = require('react');
const { act, render, screen, fireEvent, cleanup, within } = require('@testing-library/react');
const DATA = require('../website/newYearsDay.json');
const WINTER_PAGES = require('../website/winterPages.json');
const { dayAhead, NEW_YEARS_DAY, NEW_YEARS_EVE } = require('../website/tonightNow');
const { hourText } = require('../website/tonightList');
const { dayHead, dayHref, dayWords, ELSE, listLinks, LISTS, STATE_LISTS } = require('../website/newYearsDayList');
const { PAGE_CARDS } = require('../website/shareCard');
const { forNewYearsDay, forToday, forTonight } = require('../../functions/_lib/tonight.js');
const NewYearsDay = require('../website/NewYearsDay').default;
const NewYearsEve = require('../website/NewYearsEve').default;
const ThingsToDo = require('../website/ThingsToDo').default;
const Tonight = require('../website/Tonight').default;
const SiteFooter = require('../website/SiteFooter').default;

jest.mock('../lib/consentBarHold', () => ({ holdConsentBar: jest.fn() }));

const FRONTEND = path.join(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(FRONTEND, ...p), 'utf8').replace(/\r\n/g, '\n');
const IDS = DATA.lists.map(({ id }) => id);
const ROUTES = ['/new-years-day', ...IDS.map((id) => `/new-years-day/${id}`)];
const placesOf = (groups) => groups.flatMap(({ places }) => places);
const everyPlace = [...LISTS.flatMap(({ parts }) => placesOf(parts)), ...placesOf(ELSE)];
const listOf = (id) => LISTS.find((list) => list.id === id);
const asked = (href) => new URLSearchParams(new URL(href, 'https://flockcorp.com').hash.slice(1));
const plain = (text) => text.replace(/\s+/g, ' ');

const BEFORE = '2026-12-26T17:00:00Z';
const open = (address, Page = NewYearsDay, now = BEFORE) => {
  jest.useFakeTimers('modern');
  jest.setSystemTime(new Date(now));
  window.history.pushState(null, '', address);
  return render(React.createElement(Page));
};
const rowsOf = (container) => [...container.querySelectorAll('.tn-row')];
const add = (name) => fireEvent.click(screen.getAllByRole('button', { name: `Add to vote: ${name}` })[0]);
const planned = () => asked(within(screen.getByRole('region', { name: 'Your plan' })).getByRole('link').getAttribute('href'));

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

describe('what is on', () => {
  test('each has a town, an hour, a page that says so and a name the start form takes', () => {
    const hour = /^([01]\d|2[0-3]):[0-5]\d$/;
    expect(everyPlace.length).toBeGreaterThan(100);
    for (const place of everyPlace) {
      const { n, t, u, w, at, g, to, p, r, o, e } = place;
      expect([n, /^https?:\/\/[^\s"<>]+$/.test(u), /^\S.*, (PA|NJ|DE|NY|CT|MD)$/.test(t), n.length <= 44, w.length <= 46, /[<>"\u2013\u2014!]|\.$/.test(n + w)]).toEqual([n, true, true, true, true, false]);
      expect([n, hour.test(at), !g || (hour.test(g) && g < at), !to || (hour.test(to) && (to > at || to < '04:00')), e >= at]).toEqual([n, true, true, true, true]);
      expect([n, !p || /^(Free|(From )?\$\d+(\.\d\d)?)$/.test(p), r === undefined || r === 1, [undefined, 16, 18, 21].includes(o)]).toEqual([n, true, true, true]);
      const q = asked(dayHref([place]));
      expect([n, q.get('where'), q.get('where').length <= 80]).toEqual([n, `${n}, ${t}`, true]);
      const minutes = (clock) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));
      if (!g) expect([n, q.get('at')]).toEqual([n, at]);
      else expect([n, q.get('at') >= g, q.get('at') < at, minutes(at) - minutes(q.get('at')) < 90]).toEqual([n, true, true, true]);
    }
  });

  test('a list holds a thing once, each part by the hour', () => {
    for (const { id, parts } of [...LISTS, { id: 'else', parts: ELSE }]) {
      const keys = placesOf(parts).map(({ n, t, at }) => `${n}|${t}|${at}`);
      expect([id, keys.filter((key, i) => keys.indexOf(key) !== i)]).toEqual([id, []]);
      for (const part of parts) expect([id, part.id, part.places.map(({ at }) => at)]).toEqual([id, part.id, part.places.map(({ at }) => at).sort()]);
      expect([id, new Set(parts.map((part) => part.id)).size]).toEqual([id, parts.length]);
    }
  });

  test('a row says the town, what it is and what to know before setting out', () => {
    const row = { t: 'Media, PA', w: 'Two miles around the lake' };
    expect(plain(dayWords(row))).toBe('Media \u00b7 Two miles around the lake');
    expect(plain(dayWords({ ...row, g: '09:30', to: '14:00', r: 1, o: 21 }))).toBe('Media \u00b7 Two miles around the lake, sign-in from 9:30 AM, until 2 PM, sign up first, 21 and over');
  });
});

describe('/new-years-day', () => {
  test('leads to its lists, each with its painting, how many it holds and when the first starts', () => {
    open('/new-years-day');
    const links = within(screen.getByRole('region', { name: 'What to do' })).getAllByRole('link');
    expect(links.map((a) => a.getAttribute('href'))).toEqual(IDS.map((id) => `/new-years-day/${id}`));
    links.forEach((a, i) => {
      const src = a.querySelector('img').getAttribute('src');
      expect([src, fs.existsSync(path.join(FRONTEND, 'public', src))]).toEqual([src, true]);
      const places = placesOf(LISTS[i].parts);
      const first = places.map(({ at }) => at).sort()[0];
      expect(plain(a.textContent).toLowerCase()).toContain(`${places.length} `);
      expect(plain(a.textContent).toLowerCase()).toContain(`the first at ${hourText(first).toLowerCase()}`);
    });
  });

  test('holds what is on no list of its own', () => {
    const { container } = open('/new-years-day');
    expect(rowsOf(container).map((row) => row.querySelector('.tn-place').textContent)).toEqual(placesOf(ELSE).map(({ n }) => n));
  });
});

describe('a list', () => {
  test.each(IDS)('%s has every place, short links to its parts, and leads to the others', (id) => {
    const { container } = open(`/new-years-day/${id}`);
    const { parts } = listOf(id);
    const rows = rowsOf(container);
    expect(rows.map((row) => [row.querySelector('.tn-place').textContent, row.querySelector('.tn-place').getAttribute('href')])).toEqual(placesOf(parts).map(({ n, u, page }) => [n, page || u]));
    const chips = [...container.querySelectorAll('.tn-kind')];
    expect(chips.map((a) => a.getAttribute('href'))).toEqual(parts.length > 1 ? parts.map((part) => `#${part.id}`) : []);
    expect(chips.map((a) => a.textContent).filter((text) => text.length > 16)).toEqual([]);
    expect(within(screen.getByRole('region', { name: "Also on New Year's Day" })).getAllByRole('link').map((a) => a.getAttribute('href')))
      .toEqual([...IDS.filter((other) => other !== id).map((other) => `/new-years-day/${other}`), '/new-years-day']);
  });

  test('a plunge with a page of its own leads there, and the page is about the same plunge', () => {
    const own = placesOf(listOf('polar-plunges').parts).filter(({ page }) => page);
    expect(own.length).toBeGreaterThan(20);
    expect(own.map(({ n, t, at, page }) => [n, t, at, page])).toEqual(own.map(({ page }) => {
      const at = WINTER_PAGES.find(({ list, id }) => page === `/winter/${list}/${id}`);
      return [at.row, at.t, at.days[0][1], page];
    }));
  });

  test('the hikes lead on to the lists the states keep themselves, and no other list does', () => {
    const { unmount } = open('/new-years-day/first-day-hikes');
    const links = within(screen.getByRole('region', { name: 'More from the state parks' })).getAllByRole('link');
    expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual(STATE_LISTS.map(({ name, href }) => [name, href]));
    expect(STATE_LISTS.filter(({ href }) => !/^https:\/\/[a-z.]+\.gov\//.test(href))).toEqual([]);
    unmount();
    open('/new-years-day/runs');
    expect(screen.queryByRole('region', { name: 'More from the state parks' })).toBeNull();
  });

  test('nobody is asked what a walk costs, and a dinner without a price leads to who knows', () => {
    const { container, unmount } = open('/new-years-day/first-day-hikes');
    expect(container.querySelector('a.pk-price')).toBeNull();
    unmount();
    const dinners = placesOf(listOf('pork-and-sauerkraut').parts);
    const { container: page } = open('/new-years-day/pork-and-sauerkraut');
    expect([...page.querySelectorAll('a.pk-price')].map((a) => a.getAttribute('href'))).toEqual(dinners.filter(({ p }) => !p).map(({ u }) => u));
  });

  test('an address that is not one is the page of all of them', () => {
    open('/new-years-day/sleeping-in');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(dayHead(null).heading);
  });
});

describe('a plan', () => {
  const two = (id) => placesOf(listOf(id).parts).filter(({ at }) => at >= '04:00').filter((place, i, all) => all.findIndex((other) => other.n === place.n) === i).slice(0, 2);

  test('of one kind goes by its name, at the first hour of what was picked', () => {
    const [a, b] = two('first-day-hikes');
    open('/new-years-day/first-day-hikes');
    add(b.n);
    add(a.n);
    const q = planned();
    expect([q.get('plan'), q.get('on'), q.get('at'), q.getAll('where').sort()]).toEqual(['First Day Hike', NEW_YEARS_DAY, [a.at, b.at].sort()[0], [`${a.n}, ${a.t}`, `${b.n}, ${b.t}`].sort()]);
  });

  test('of two kinds is New Year\'s Day, and what was picked on one list is there on the next', () => {
    const [hike] = two('first-day-hikes');
    const [dinner] = two('pork-and-sauerkraut');
    const { unmount } = open('/new-years-day/first-day-hikes');
    add(hike.n);
    unmount();
    open('/new-years-day/pork-and-sauerkraut');
    add(dinner.n);
    const q = planned();
    expect([q.get('plan'), q.getAll('where')]).toEqual(["New Year's Day", [`${hike.n}, ${hike.t}`, `${dinner.n}, ${dinner.t}`]]);
  });

  test('starts an hour before a swim, or when sign-in opens if that is later', () => {
    const at = (g, swim) => asked(dayHref([{ n: 'Lake', t: 'Media, PA', at: swim, g, k: 'polar-plunges' }])).get('at');
    expect([at('09:00', '13:00'), at('10:00', '13:05'), at('11:30', '12:00'), at(undefined, '12:00')]).toEqual(['12:00', '12:00', '11:30', '12:00']);
  });

  test('for one swim knows when the swim is, for the last hour before it', () => {
    for (const place of placesOf(listOf('polar-plunges').parts)) expect([place.n, asked(dayHref([place])).get('by')]).toEqual([place.n, place.g ? place.at : null]);
    expect(dayHref(placesOf(listOf('polar-plunges').parts).slice(0, 2))).not.toContain('by=');
  });

  test('that starts with the year is on the night before, which the start form ends at midnight', () => {
    const place = { n: 'Lake', t: 'Media, PA', at: '00:00', k: 'first-day-hikes' };
    expect([asked(dayHref([place])).get('on'), asked(dayHref([{ ...place, at: '05:00' }])).get('on')]).toEqual([NEW_YEARS_EVE, NEW_YEARS_DAY]);
  });
});

describe('the title and description each page is found by', () => {
  test('each has its own, short enough for a search result, with its own address and picture', () => {
    const seen = new Set();
    for (const route of ROUTES) {
      const { unmount } = open(route);
      const description = document.head.querySelector('meta[name="description"]').getAttribute('content');
      expect([route, document.title, document.title.length <= 65, description, description.length <= 160]).toEqual([route, document.title, true, description, true]);
      expect(document.title).toMatch(/2027.* \| Flock$/);
      seen.add(document.title).add(description);
      expect(document.head.querySelector('meta[property="og:url"]').getAttribute('content')).toBe(`https://www.flockcorp.com${route}`);
      expect(document.head.querySelector('meta[property="og:image"]').getAttribute('content')).toBe(PAGE_CARDS[route].image);
      unmount();
    }
    expect(seen.size).toBe(2 * ROUTES.length);
  });

  test('a list counts what is on it', () => {
    for (const list of LISTS) expect(dayHead(list).description).toContain(` ${placesOf(list.parts).length} `.trim());
    for (const { towns } of listLinks()) expect(plain(towns)).toMatch(/^\d+ [a-z]+, the first at (noon|midnight|\d+(:\d\d)? [AP]M)$/);
  });
});

describe('on the day itself', () => {
  const AT_NOON = '2027-01-01T17:00:00Z';
  const AT_THREE = '2027-01-01T20:00:00Z';
  const LAST = '2027-01-02T04:59:00Z';
  const OVER = '2027-01-02T05:00:00Z';

  test('what is over leaves, in the page and in the file as it is served', () => {
    for (const route of ROUTES) {
      const page = (now) => { const { container, unmount } = open(route, NewYearsDay, now); const html = container.innerHTML; unmount(); return html; };
      const file = page(BEFORE);
      expect(forNewYearsDay(file, new Date(BEFORE))).toBe(file);
      for (const now of [AT_NOON, AT_THREE]) expect([route, forNewYearsDay(file, new Date(now)) === page(now)]).toEqual([route, true]);
    }
    const hikes = placesOf(listOf('first-day-hikes').parts);
    const { container } = open('/new-years-day/first-day-hikes', NewYearsDay, AT_NOON);
    expect(rowsOf(container)).toHaveLength(hikes.filter(({ e }) => e > '12:00').length);
    expect(rowsOf(container).length).toBeLessThan(hikes.length);
  });

  test('one with a later start stays until that one', () => {
    const until = (name) => everyPlace.find(({ n }) => n === name).e;
    expect(['Coney Island Polar Bear Plunge', 'Paupack Polar Plunge', 'Cowans Gap State Park', "Savage New Year's Day Walk"].map(until)).toEqual(['13:00', '13:00', '14:00', '12:00']);
    for (const { n, w, at, e } of placesOf(listOf('first-day-hikes').parts)) if (/\bagain at \d/.test(w)) expect([n, e > at]).toEqual([n, true]);
  });

  test('a list with nothing left on it says so', () => {
    const over = 'These are over for this year.';
    for (const [id, now] of [['polar-plunges', AT_THREE], ['runs', AT_THREE], ['first-day-hikes', '2027-01-02T00:30:00Z']]) {
      const before = open(`/new-years-day/${id}`);
      expect(screen.queryByText(over)).toBeNull();
      const file = before.container.innerHTML;
      before.unmount();
      const { container, unmount } = open(`/new-years-day/${id}`, NewYearsDay, now);
      expect([id, rowsOf(container).length, container.querySelector('h1').nextElementSibling.textContent]).toEqual([id, 0, over]);
      expect([id, forNewYearsDay(file, new Date(now)) === container.innerHTML]).toEqual([id, true]);
      unmount();
    }
  });

  test('a page left open is read again when somebody comes back to it', () => {
    const { container } = open('/new-years-day/polar-plunges');
    expect(rowsOf(container).length).toBeGreaterThan(20);
    jest.setSystemTime(new Date(AT_THREE));
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(rowsOf(container)).toHaveLength(0);
  });

  test('the other lists and the footer lead here until it is over', () => {
    expect([BEFORE, LAST, OVER].map((iso) => dayAhead(new Date(iso)))).toEqual([true, true, false]);
    const led = (address, Page, now) => { const { container, unmount } = open(address, Page, now); const { innerHTML } = container; unmount(); return innerHTML; };
    for (const [address, Page, asServed] of [['/tonight/poconos', Tonight, (html, now) => forTonight(html, null, now)], ['/things-to-do/poconos', ThingsToDo, forToday], ['/new-years-eve/poconos', NewYearsEve]]) {
      expect([address, led(address, Page, LAST).includes('href="/new-years-day"'), led(address, Page, OVER).includes('href="/new-years-day"')]).toEqual([address, true, false]);
      if (asServed) expect([address, asServed(led(address, Page, BEFORE), new Date(OVER)).includes('/new-years-day')]).toEqual([address, false]);
    }
    const footer = (now) => {
      jest.setSystemTime(new Date(now));
      const { container, unmount } = render(React.createElement(SiteFooter, { variant: 'landing' }));
      const link = container.querySelector('a[href="/new-years-day"]');
      unmount();
      return Boolean(link);
    };
    expect([LAST, OVER].map(footer)).toEqual([true, false]);
  });
});

describe('where the pages live', () => {
  test('on the website, never in the iPhone app', () => {
    expect(read('src', 'index.js').match(/id: 'new-years-day',\n\s*test: \(p\) => (?:p === '\/new-years-day'|p\.startsWith\('\/new-years-day\/'\)) && !isNativeShell,/g)).toHaveLength(2);
  });

  test('search is sent to each of them, under its own address', () => {
    const { PRERENDER } = require('../../scripts/build-cloudflare.js');
    const sitemap = read('public', 'sitemap.xml');
    for (const route of ROUTES) {
      expect([route, sitemap.includes(`<loc>https://www.flockcorp.com${route}</loc>`), PRERENDER.some((p) => p.route === route)]).toEqual([route, true, true]);
      expect([route, read('public', 'llms.txt').includes(`(https://www.flockcorp.com${route})`)]).toEqual([route, true]);
    }
    expect(sitemap.match(/\/new-years-day/g)).toHaveLength(ROUTES.length);
    const headers = read('cloudflare', '_headers');
    expect(headers).toContain('\n/new-years-day\n  Link: <https://www.flockcorp.com/new-years-day>; rel="canonical"\n  Cache-Control: public, max-age=0, must-revalidate\n');
    expect(headers).toContain('\n/new-years-day/:list\n  Link: <https://www.flockcorp.com/new-years-day/:list>; rel="canonical"\n  Cache-Control: public, max-age=0, must-revalidate\n');
    expect(require('../../api/marketing-page.js').NAV_LINKS.map(([href]) => href)).toContain('/new-years-day');
  });
});
