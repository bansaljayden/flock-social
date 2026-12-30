/** Things to do with friends near a town: /things-to-do and /things-to-do/<area>. */
const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, screen, fireEvent, cleanup, within } = require('@testing-library/react');
const DATA = require('../website/thingsToDo.json');
const TONIGHT = require('../website/tonight.json');
const EVE_AREAS = require('../website/newYearsEveAreas.json');
const { groupsOf, headOf, planHref, planNameOf } = require('../website/thingsToDoList');
const { forToday } = require('../../functions/_lib/tonight.js');
const ThingsToDo = require('../website/ThingsToDo').default;
const Tonight = require('../website/Tonight').default;
const ThisWeekend = require('../website/ThisWeekend').default;
const NewYearsEve = require('../website/NewYearsEve').default;
const SiteFooter = require('../website/SiteFooter').default;

jest.mock('../lib/consentBarHold', () => ({ holdConsentBar: jest.fn() }));

const FRONTEND = path.join(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(FRONTEND, ...p), 'utf8').replace(/\r\n/g, '\n');
const areaOf = (id) => DATA.areas.find((a) => a.id === id);
const everyPlace = DATA.areas.flatMap((area) => area.places.map((place) => ({ area, place })));
const asked = (href) => new URLSearchParams(new URL(href, 'https://flockcorp.com').hash.slice(1));

const TODAY = '2026-12-26T17:00:00Z';
const clock = (now) => { jest.useFakeTimers('modern'); jest.setSystemTime(new Date(now)); };
const open = (address, Page = ThingsToDo, now = TODAY) => {
  clock(now);
  window.history.pushState(null, '', address);
  return render(React.createElement(Page));
};
const namesOf = (container) => [...container.querySelectorAll('.tn-row .tn-place')].map((a) => a.textContent);

beforeEach(() => { window.sessionStorage.clear(); document.head.innerHTML = '<meta name="description" content="Before.">'; });
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  window.history.pushState(null, '', '/');
});

describe('the places', () => {
  test('each has a town, a kind, a page of its own and a few words', () => {
    expect(everyPlace.length).toBeGreaterThan(300);
    const seen = new Set();
    for (const { area, place } of everyPlace) {
      const key = [area.id, place.n, place.t].join('|');
      expect([key, seen.has(key)]).toEqual([key, false]);
      seen.add(key);
      expect([key, /^https?:\/\/[^\s"<>]+$/.test(place.u), place.t.length > 0, place.w.length > 0 && place.w.length <= 60, /[<>"—]/.test(place.n + place.t + place.w), /[!.]$/.test(place.w)])
        .toEqual([key, true, true, true, false, false]);
      expect([key, place.e === undefined || /^2027-\d\d-\d\d$/.test(place.e)]).toEqual([key, true]);
    }
  });

  test('every one is under a heading, once', () => {
    for (const area of DATA.areas) {
      expect([area.id, groupsOf(area, '2026-12-24').flatMap((g) => g.places).length]).toEqual([area.id, area.places.length]);
    }
  });

  test('the areas are the ones the weekly nights have a page for, so each list leads to the other', () => {
    expect(DATA.areas.map((a) => a.id)).toEqual(TONIGHT.areas.filter((a) => !a.alone).map((a) => a.id));
    for (const area of DATA.areas) {
      expect([area.id, area.near.length > 0, area.near.every((id) => id !== area.id && Boolean(areaOf(id)))]).toEqual([area.id, true, true]);
    }
  });

  // Sites taken over by gambling adverts, and addresses that were let go.
  test('none leads to a site that is no longer the place itself', () => {
    const gone = /jiblanes|glenburniebowl|colonyparklanesnorth|maplelanes\.com\/jib|hexnyc|thevaultvirtualreality|norwichbowling|rollermagicct|apexgokarting|superioringredients/i;
    expect(everyPlace.filter(({ place }) => gone.test(place.u)).map(({ place }) => place.n)).toEqual([]);
  });

  test('a plan with it fits the start form', () => {
    for (const { area, place } of everyPlace) {
      const q = asked(planHref([place], area));
      expect([place.n, q.get('plan').length > 0, q.has('on'), q.has('at'), q.get('where').length <= 80]).toEqual([place.n, true, false, false, true]);
      expect(q.get('where')).toMatch(/, (PA|NJ|DE|NY|CT|MD)$/);
    }
  });
});

test('a plan for somewhere open by day says so, and one with a bowling alley in it does not', () => {
  const area = areaOf('lehigh-valley');
  const open = (...kinds) => asked(planHref(kinds.map((k) => ({ k, n: k, t: 'Bethlehem', w: '' })), area)).get('open');
  expect([open('museums'), open('outside', 'make'), open('make', 'sports'), open('bowling'), open('museums', 'bowling'), open('shows')])
    .toEqual(['day', 'day', 'afternoon', null, null, null]);
});

describe('what a plan is called', () => {
  const place = (k, n, w) => ({ k, n, w });
  test.each([
    ['Bowling', [place('bowling', 'Hampton Lanes', 'Arcade games and pool'), place('bowling', 'Strikes', '24 lanes; laser tag on Wednesdays')]],
    ['Skiing', [place('outside', 'Blue Mountain', 'Skiing, snowboarding and over 55 tubing lanes')]],
    ['Mini golf', [place('golf', 'Monster', 'Black light mini golf, bowling and a laser maze')]],
    ['Bowling', [place('golf', 'Monster', 'Black light mini golf, bowling and a laser maze'), place('bowling', 'Strikes', '24 lanes')]],
    ['Skating', [place('skating', 'Sunset Rink', 'Roller rink with a student night'), place('skating', 'Ice Works', 'Public skating on Fridays')]],
    ['Escape room', [place('escape', 'Cipher Seeker', 'Private rooms'), place('escape', 'Escapology', 'Private 60-minute rooms')]],
    ['Hang out', [place('museums', 'Art Museum', 'Free for everyone')]],
    ['Hang out', [place('bowling', 'Strikes', '24 lanes'), place('shows', 'Roxy', 'Movies in a theater from 1921')]],
  ])('%s', (name, places) => {
    expect(planNameOf(places)).toBe(name);
  });
});

describe('/things-to-do', () => {
  test('lists the areas by state, each with a page of its own', () => {
    const { container } = open('/things-to-do');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Things to do with friends near you');
    expect(within(container).getAllByRole('region').flatMap((r) => within(r).getAllByRole('link')).map((a) => a.getAttribute('href')).sort())
      .toEqual([...DATA.areas.map((a) => `/things-to-do/${a.id}`), '/this-weekend', '/tonight', '/winter', '/new-years-day'].sort());
    expect(container.querySelector('.tn-row')).toBeNull();
    expect(container.querySelector('.tn-eve a').getAttribute('href')).toBe('/new-years-eve');
  });

  test('so does an area that is not one', () => {
    open('/things-to-do/atlantis');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Things to do with friends near you');
  });
});

describe('/things-to-do/<area>', () => {
  test('holds every place, under links to each kind', () => {
    for (const area of DATA.areas) {
      const { container, unmount } = open(`/things-to-do/${area.id}`);
      expect([area.id, namesOf(container).sort()]).toEqual([area.id, area.places.map((p) => p.n).sort()]);
      const kinds = within(screen.getByRole('navigation', { name: 'What kind of place' })).getAllByRole('link');
      expect(kinds.map((a) => a.getAttribute('href').slice(1))).toEqual([...container.querySelectorAll('.tn-day')].map((s) => s.id));
      expect(within(screen.getByRole('region', { name: 'Nearby' })).getAllByRole('link').map((a) => a.getAttribute('href')))
        .toEqual([...area.near.map((id) => `/things-to-do/${id}`), '/things-to-do']);
      expect(Boolean(container.querySelector('.tn-eve'))).toBe(EVE_AREAS.includes(area.id));
      unmount();
    }
  });

  test('a row has the place, its town and what is there, and no hour', () => {
    const { container } = open('/things-to-do/philadelphia');
    const inOrder = groupsOf(areaOf('philadelphia'), '2026-12-26').flatMap((g) => g.places);
    [...container.querySelectorAll('.tn-row')].forEach((row, i) => {
      const place = inOrder[i];
      expect(row.querySelector('.tn-hour')).toBeNull();
      expect(row.querySelector('.tn-place').getAttribute('href')).toBe(place.u);
      // The page is Philadelphia's already.
      expect(row.querySelector('.tn-what').textContent).toBe(place.t === 'Philadelphia' ? place.w : `${place.t} · ${place.w}`);
    });
  });

  test('two places added go to a vote, on a plan named after what both have', () => {
    const area = areaOf('lehigh-valley');
    open('/things-to-do/lehigh-valley');
    const add = (n) => fireEvent.click(screen.getAllByRole('button', { name: /^Add to vote/ })[n]);
    add(0);
    add(0);
    const [first, second] = groupsOf(area, '2026-12-26')[0].places;
    const go = within(screen.getByRole('region', { name: 'Your plan' })).getByRole('link');
    expect([go.textContent, go.getAttribute('href')]).toEqual(['Put 2 places to a vote', planHref([first, second], area)]);
    expect(asked(go.getAttribute('href')).getAll('where')).toHaveLength(2);
  });

  test('the start form opens with them', () => {
    clock(TODAY);
    const area = areaOf('lehigh-valley');
    const places = groupsOf(area, '2026-12-26').find((g) => g.id === 'skating').places.slice(0, 2);
    const StartPlan = require('../website/StartPlan').default;
    window.history.pushState(null, '', planHref(places, area));
    render(React.createElement(StartPlan));
    expect(screen.getByLabelText('What is the plan?').value).toBe('Skating');
    expect(['Where', 'Place 2'].map((label) => screen.getByLabelText(label).value)).toEqual(asked(planHref(places, area)).getAll('where'));
  });
});

describe('a place with a season', () => {
  const ends = everyPlace.filter(({ place }) => place.e);
  const dayAfter = (key) => new Date(Date.parse(`${key}T17:00:00Z`) + 86400000).toISOString();

  test('is on the page to its last day and not after it', () => {
    expect(ends.length).toBeGreaterThan(5);
    for (const { area, place } of ends) {
      const on = (now) => { const { container, unmount } = open(`/things-to-do/${area.id}`, ThingsToDo, now); const has = namesOf(container).includes(place.n); unmount(); return has; };
      expect([place.n, on(`${place.e}T17:00:00Z`), on(dayAfter(place.e))]).toEqual([place.n, true, false]);
    }
  });

  test('a file made before it shows the same places as the page does after it', () => {
    for (const id of new Set(ends.map(({ area }) => area.id))) {
      const made = (now) => { const { container, unmount } = open(`/things-to-do/${id}`, ThingsToDo, now); const html = container.innerHTML; unmount(); return html; };
      const shown = (html) => { const box = document.createElement('div'); box.innerHTML = html; return namesOf(box); };
      const built = made(TODAY);
      for (const now of [TODAY, ...ends.filter(({ area }) => area.id === id).map(({ place }) => dayAfter(place.e))]) {
        expect([id, now, shown(forToday(built, new Date(now)))]).toEqual([id, now, shown(made(now))]);
      }
    }
  });
});

describe('the title and description each page is found by', () => {
  test('every area has its own, true to what is there', () => {
    const titles = new Set();
    const descriptions = new Set();
    for (const area of [null, ...DATA.areas]) {
      const { title, description, heading } = headOf(area);
      expect([title, title.length <= 60, title.startsWith('Things to do with friends '), title.endsWith(' | Flock')]).toEqual([title, true, true, true]);
      expect([description, description.length >= 50 && description.length <= 155, /[.]$/.test(description), /[—|]/.test(description)]).toEqual([description, true, true, false]);
      expect(heading.startsWith('Things to do with friends ')).toBe(true);
      titles.add(title);
      descriptions.add(description);
    }
    expect([titles.size, descriptions.size]).toEqual([DATA.areas.length + 1, DATA.areas.length + 1]);
  });

  test('the page writes them, with its own address and the picture these pages share', () => {
    const { PAGE_CARDS } = require('../website/shareCard');
    const tag = (selector) => { const el = document.head.querySelector(selector); return el && el.getAttribute('content'); };
    const { unmount } = open('/things-to-do/poconos');
    const head = headOf(areaOf('poconos'));
    expect([document.title, tag('meta[name="description"]')]).toEqual([head.title, head.description]);
    expect(tag('meta[property="og:url"]')).toBe('https://www.flockcorp.com/things-to-do/poconos');
    expect(tag('meta[property="og:image"]')).toBe(PAGE_CARDS['/things-to-do'].image);
    unmount();
    expect(tag('meta[name="description"]')).toBe('Before.');
  });
});

describe('the lists lead to each other', () => {
  const others = (address, Page) => {
    const { unmount } = open(address, Page);
    const links = within(screen.getByRole('region', { name: /^More / })).getAllByRole('link').map((a) => [a.getAttribute('href'), a.textContent]);
    unmount();
    return links;
  };
  const WEEKEND = (at) => [`/this-weekend${at}`, 'This weekend'];
  const TRIVIA = (at) => [`/tonight${at}${at && '/trivia'}`, 'Trivia nights'];
  const THINGS = (at) => [`/things-to-do${at}`, 'Things to do with friends'];
  const DAY = ['/new-years-day', "New Year's Day"];
  const WINTER = ['/winter', 'Winter festivals and shows'];

  test.each([['', ''], ['/poconos', '/poconos']])('under %s', (at) => {
    expect(others(`/things-to-do${at}`, ThingsToDo)).toEqual([WEEKEND(at), TRIVIA(at), WINTER, DAY]);
    expect(others(`/tonight${at}`, Tonight)).toEqual([WEEKEND(at), THINGS(at), WINTER, DAY]);
    expect(others(`/this-weekend${at}`, ThisWeekend)).toEqual([TRIVIA(at), THINGS(at), WINTER, DAY]);
    expect(others(`/new-years-eve${at}`, NewYearsEve)).toEqual([WEEKEND(at), TRIVIA(at), THINGS(at), WINTER, DAY]);
  });

  test('and the footer of the site leads here', () => {
    const { container } = render(React.createElement(SiteFooter, { variant: 'landing' }));
    expect(container.querySelector('a[href="/things-to-do"]').textContent).toBe('Things to do near you');
    expect(container.querySelector('a[href="/this-weekend"]').textContent).toBe('This weekend near you');
  });
});

describe('where the pages live', () => {
  test('on the website, never in the iPhone app', () => {
    expect(read('src', 'index.js').match(/id: 'things-to-do',\n\s*test: \(p\) => (?:p === '\/things-to-do'|p\.startsWith\('\/things-to-do\/'\)) && !isNativeShell,/g)).toHaveLength(2);
  });

  test('search is sent to each of them, under its own address', () => {
    const { PRERENDER } = require('../../scripts/build-cloudflare.js');
    const sitemap = read('public', 'sitemap.xml');
    for (const route of ['/things-to-do', ...DATA.areas.map((a) => `/things-to-do/${a.id}`)]) {
      expect([route, sitemap.includes(`<loc>https://www.flockcorp.com${route}</loc>`), PRERENDER.some((p) => p.route === route)]).toEqual([route, true, true]);
    }
    expect(sitemap.match(/\/things-to-do/g)).toHaveLength(DATA.areas.length + 1);
    const headers = read('cloudflare', '_headers');
    expect(headers).toContain('\n/things-to-do\n  Link: <https://www.flockcorp.com/things-to-do>; rel="canonical"\n  Cache-Control: public, max-age=0, must-revalidate\n');
    expect(headers).toContain('\n/things-to-do/:area\n  Link: <https://www.flockcorp.com/things-to-do/:area>; rel="canonical"\n  Cache-Control: public, max-age=0, must-revalidate\n');
    expect(read('public', 'llms.txt')).toContain('(https://www.flockcorp.com/things-to-do)');
    expect(require('../../api/marketing-page.js').NAV_LINKS.map(([href]) => href)).toContain('/things-to-do');
  });

  test('the map the places were found on is credited', () => {
    const { container } = open('/things-to-do/poconos');
    const link = container.querySelector('.tn-footer a[href="https://www.openstreetmap.org/copyright"]');
    expect(link.textContent).toBe('© OpenStreetMap contributors');
  });
});
