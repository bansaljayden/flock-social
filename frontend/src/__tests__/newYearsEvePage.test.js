/** New Year's Eve out near a town: /new-years-eve, /new-years-eve/<area> and the three lists of every area. */
const fs = require('fs');
const path = require('path');
const React = require('react');
const { act, render, screen, fireEvent, cleanup, within } = require('@testing-library/react');
const DATA = require('../website/newYearsEve.json');
const AREA_IDS = require('../website/newYearsEveAreas.json');
const TONIGHT = require('../website/tonight.json');
const { eveAhead, NEW_YEARS_EVE } = require('../website/tonightNow');
const { hourText, inTown } = require('../website/tonightList');
const { PICKS_MAX } = require('../website/keptPicks');
const { dropsHead, dropsIn, EVERYWHERE, groupsOf, headOf, kidsHead, planHour, planHref, showsHead, showsIn, withTown, wordsFor } = require('../website/newYearsEveList');
const { forEve, forTonight } = require('../../functions/_lib/tonight.js');
const NewYearsEve = require('../website/NewYearsEve').default;
const DROPS = require('../website/newYearsEveDrops.json');
const NewYearsEveDrops = require('../website/NewYearsEveDrops').default;
const KIDS = require('../website/newYearsEveKids.json');
const NewYearsEveKids = require('../website/NewYearsEveKids').default;
const Tonight = require('../website/Tonight').default;
const SiteFooter = require('../website/SiteFooter').default;

jest.mock('../lib/consentBarHold', () => ({ holdConsentBar: jest.fn() }));
const { holdConsentBar } = require('../lib/consentBarHold');

const FRONTEND = path.join(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(FRONTEND, ...p), 'utf8').replace(/\r\n/g, '\n');
const areaOf = (id) => DATA.areas.find((a) => a.id === id);
const everyPlace = DATA.areas.flatMap((area) => area.places.map((place) => ({ area, place })));
const EVERYWHERE_PAGES = EVERYWHERE.map(({ id }) => `/new-years-eve/${id}`);
const asked = (href) => new URLSearchParams(new URL(href, 'https://flockcorp.com').hash.slice(1));

const BEFORE = '2026-12-26T17:00:00Z';
const clock = (now) => { jest.useFakeTimers('modern'); jest.setSystemTime(new Date(now)); };
const open = (address, Page = NewYearsEve, now = BEFORE) => {
  clock(now);
  window.history.pushState(null, '', address);
  return render(React.createElement(Page));
};
const add = (n) => fireEvent.click(screen.getAllByRole('button', { name: /^Add to vote/ })[n]);
const bar = () => screen.queryByRole('region', { name: 'Your plan' });
// A drop leads to its own page here, and anything else to the place's own site.
const linkOf = (place) => (place.s ? `/new-years-eve/${place.s}` : place.u);
// Midnight is the end of the night.
const order = (at) => (at < '06:00' ? `24${at}` : at);

beforeEach(() => {
  document.head.innerHTML = '<meta name="description" content="Before.">';
  window.sessionStorage.clear();
  window.localStorage.clear();
  holdConsentBar.mockClear();
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  window.history.pushState(null, '', '/');
});

describe('a place somebody runs on Flock', () => {
  const area = areaOf('lehigh-valley');
  const once = (p) => area.places.filter((q) => q.n === p.n).length === 1;
  const [place, other] = area.places.filter((p) => p.p && once(p));
  const rowOf = (container, name) => [...container.querySelectorAll('.tn-row')].find((row) => row.querySelector('.tn-place').textContent === name);
  const answer = (...places) => { global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ places }) })); };
  const says = (p, same, nights = []) => ({ name: p.n, town: p.t, same, nights });
  afterEach(() => { delete global.fetch; });

  test('has the hour and the name its account gives, and no price that was read before', async () => {
    answer(
      says(place, [], [['thu', '22:45', 'Masked ball', NEW_YEARS_EVE, NEW_YEARS_EVE], ['tue', '19:00', 'Trivia', '2027-01-05'], ['wed', '19:00', 'Party eve', '2026-12-30', '2026-12-30']]),
      says(other, [[NEW_YEARS_EVE, other.at]]),
    );
    const { container } = open('/new-years-eve/lehigh-valley');
    await act(async () => {});
    const row = rowOf(container, place.n);
    expect([row.querySelector('.tn-hour').textContent, row.querySelector('.tn-what').textContent]).toEqual(['10:45 PM', expect.stringMatching(/^Masked ball/)]);
    expect(row.querySelector('.tn-place')).toHaveAttribute('href', place.u);
    expect(rowOf(container, other.n).textContent).toContain(other.p);
    expect(container.querySelectorAll('.tn-row')).toHaveLength(area.places.length);
    expect(asked(within(row).getByRole('button').getAttribute('href')).get('at')).toBe('22:45');
  });

  test('is gone once its owner takes the party off, and out of a plan it was added to', async () => {
    let tell;
    global.fetch = jest.fn(() => new Promise((resolve) => { tell = resolve; }));
    const { container } = open('/new-years-eve/lehigh-valley');
    fireEvent.click(within(rowOf(container, place.n)).getByRole('button'));
    fireEvent.click(within(rowOf(container, other.n)).getByRole('button'));
    expect(bar().textContent).toContain('2 picked, up to 4');
    await act(async () => { tell({ ok: true, json: async () => ({ places: [says(place, [])] }) }); });
    expect(rowOf(container, place.n)).toBeUndefined();
    expect(bar().textContent).toContain('1 picked, up to 4');
    expect(bar().textContent).not.toContain(place.n);
    fireEvent.click(within(rowOf(container, other.n)).getByRole('button'));
    expect(bar()).toBeNull();
  });
});

describe('the places', () => {
  test('each has a town, an hour, a kind and a page that announces it', () => {
    expect(everyPlace.length).toBeGreaterThan(300);
    const seen = new Set();
    for (const { area, place } of everyPlace) {
      const key = [area.id, place.n, place.t, place.at, place.w].join('|');
      expect([key, seen.has(key)]).toEqual([key, false]);
      seen.add(key);
      expect([key, /^([01]\d|2[0-3]):[0-5]\d$/.test(place.at), /^https?:\/\/[^\s"<>]+$/.test(place.u), /[<>"—]/.test(place.n + place.t + place.w), /!$/.test(place.w)])
        .toEqual([key, true, true, false, false]);
      expect([key, place.p === undefined || /^(Free|(From )?\$\d+(\.\d\d)?( .+)?)$/.test(place.p), [undefined, 18, 21].includes(place.o)]).toEqual([key, true, true]);
    }
  });

  test('every one is under a heading, once, in clock order', () => {
    for (const area of DATA.areas) {
      const groups = groupsOf(area);
      expect([area.id, groups.flatMap((g) => g.places).length]).toEqual([area.id, area.places.length]);
      for (const { places } of groups) {
        const hours = places.map((p) => order(p.at));
        expect(hours).toEqual([...hours].sort());
      }
    }
  });

  test('a plan starts an hour before the thing falls, and not when the street opens', () => {
    expect(planHour([{ at: '16:00', falls: '00:00' }])).toBe('23:00');
    expect(planHour([{ at: '15:00', falls: '17:35' }])).toBe('16:30');
    expect(planHour([{ at: '19:00', falls: '00:10' }])).toBe('23:00');
    expect(planHour([{ at: '21:00', falls: '21:30' }])).toBe('21:00');
    // A party for children of two hours or so is for the whole of it.
    expect(planHour([{ at: '09:30', falls: '12:00' }])).toBe('09:30');
    expect(planHour([{ at: '11:00', falls: '12:00' }])).toBe('11:00');
    // One that is all there is: half an hour is enough.
    expect(planHour([{ at: '00:00', falls: '00:00' }])).toBe('23:30');
    expect(planHour([{ at: '00:00' }])).toBe('23:30');
    expect(planHour([{ at: '20:00' }])).toBe('20:00');
  });

  test('one event that begins at a set hour is met at its start, on every list it is on', () => {
    const lists = [...everyPlace.map(({ place }) => place), ...DROPS.parts.flatMap(({ places }) => places), ...KIDS.parts.flatMap(({ places }) => places)];
    for (const [n, at] of [['Adventure Park USA', '12:00'], ['Buck Motorsports Park', '20:00'], ['Moon Tavern', '20:00'], ['Stateside Live', '19:00'],
      ['The Iron Masquerade', '20:00'], ['The Kartrite', '21:00'], ['Valley Tavern Chicken Drop', '20:00']]) {
      const rows = lists.filter((place) => place.n === n && place.falls);
      expect([n, rows.length > 0, rows.filter((place) => planHour([place]) !== at)]).toEqual([n, true, []]);
    }
  });

  test('a kids\' plan is for the early one where the big one falls at midnight', () => {
    const kids = KIDS.parts.flatMap(({ places }) => places);
    expect(planHour(kids.filter(({ n }) => n === 'Dillsburg Pickle Drop'))).toBe('18:00');
    expect(kids.filter(({ falls }) => falls === '00:00').map(({ n }) => n)).toEqual([]);
  });

  test('a plan with several places starts when most of them do, else at the first, and in the evening', () => {
    const at = (...hours) => planHour(hours.map((hour) => ({ at: hour })));
    expect(at('18:00', '21:00', '21:00', '21:00')).toBe('21:00');
    expect(at('21:00', '20:00', '22:00')).toBe('20:00');
    expect(at('12:00', '20:00')).toBe('20:00');
    expect(at('13:00', '12:00')).toBe('12:00');
    expect(at('00:30', '22:00')).toBe('22:00');
  });

  test('the areas are ones the weekly nights have a page for, and the short list names the same', () => {
    expect(DATA.areas.map((a) => a.id)).toEqual(AREA_IDS);
    const weekly = TONIGHT.areas.map((a) => a.id);
    expect(AREA_IDS.filter((id) => !weekly.includes(id))).toEqual([]);
    for (const area of DATA.areas) {
      expect([area.id, area.near.length > 0, area.near.every((id) => id !== area.id && areaOf(id))]).toEqual([area.id, true, true]);
    }
  });

  test('a plan with it fits the start form', () => {
    for (const { area, place } of everyPlace) {
      const q = asked(planHref([place], area));
      expect([place.n, q.get('plan'), q.get('on'), q.get('at'), q.get('where').length <= 80]).toEqual([place.n, "New Year's Eve", NEW_YEARS_EVE, planHour([place]), true]);
      expect(q.get('where')).toMatch(/, (PA|NJ|DE|NY|CT|MD|Baltimore)$/);
    }
  });
});

describe('/new-years-eve', () => {
  test('lists the areas by state, each with a page of its own', () => {
    const { container } = open('/new-years-eve');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe("New Year's Eve 2026 near you");
    expect([...container.querySelectorAll('.tn-area')].map((a) => a.getAttribute('href')).sort()).toEqual([...AREA_IDS.map((id) => `/new-years-eve/${id}`), ...EVERYWHERE_PAGES, '/winter', '/new-years-day', '/this-weekend', '/things-to-do', '/tonight'].sort());
    expect(container.querySelector('.tn-row')).toBeNull();
  });

  test('so does an area that is not one', () => {
    const { container } = open('/new-years-eve/atlantis');
    expect(container.querySelectorAll('.tn-area[href^="/new-years-eve/"]')).toHaveLength(AREA_IDS.length + EVERYWHERE.length);
  });
});

describe('/new-years-eve/<area>', () => {
  test('holds every place, under links to each kind', () => {
    for (const area of DATA.areas) {
      const { container, unmount } = open(`/new-years-eve/${area.id}`);
      expect([area.id, container.querySelectorAll('.tn-row').length]).toEqual([area.id, area.places.length]);
      const kinds = within(screen.getByRole('navigation', { name: 'What kind of night' })).getAllByRole('link');
      expect(kinds.map((a) => a.getAttribute('href').slice(1))).toEqual([...container.querySelectorAll('.tn-day')].map((s) => s.id));
      expect(within(screen.getByRole('region', { name: 'Nearby' })).getAllByRole('link').map((a) => a.getAttribute('href')))
        .toEqual([...area.near.map((id) => `/new-years-eve/${id}`), ...EVERYWHERE_PAGES, '/new-years-eve']);
      unmount();
    }
  });

  test('a row has the hour, the price, the town and who may come', () => {
    const area = { ...areaOf('philadelphia') };
    const { container } = open('/new-years-eve/philadelphia');
    const rows = [...container.querySelectorAll('.tn-row')];
    const inOrder = groupsOf(area).flatMap((g) => g.places);
    rows.forEach((row, i) => {
      const place = inOrder[i];
      expect(row.querySelector('.tn-hour').textContent).toBe(hourText(place.at) + (place.p || (place.k === 'drop' ? '' : 'Price?')));
      expect(row.querySelector('.tn-place').getAttribute('href')).toBe(linkOf(place));
      const what = row.querySelector('.tn-what').textContent;
      expect(what.startsWith(place.w)).toBe(true);
      // The page is Philadelphia's already.
      expect([place.n, / in Philadelphia/.test(what.slice(place.w.length))]).toEqual([place.n, false]);
      expect([place.n, / and over$/.test(what)]).toEqual([place.n, Boolean(place.o)]);
    });
  });

  test('a town stands with what is on there, and what holds for all of it after the town', () => {
    for (const [words, town, said] of [
      ['Comedy with Dov Davidoff, two shows', 'Rutherford', 'Comedy with Dov Davidoff in Rutherford, two shows'],
      ['Live jazz trio, no cover, $75 minimum spend', 'Harlem', 'Live jazz trio in Harlem, no cover, $75 minimum spend'],
      ['Dinner and Arpeggio Jazz, 6:30 and 9:30', 'Reading', 'Dinner and Arpeggio Jazz in Reading, 6:30 and 9:30'],
      ['Live band, buffet and open bar, 8 PM to 1 AM', 'North Wildwood', 'Live band, buffet and open bar in North Wildwood, 8 PM to 1 AM'],
      ['Bowling parties at 1, 3:30, 6:30 and 9:30', 'York', 'Bowling parties at 1, 3:30, 6:30 and 9:30 in York'],
      ['Buffet, live band or DJ, belly dancer', 'Lake Hopatcong', 'Buffet, live band or DJ, belly dancer in Lake Hopatcong'],
      ['Kids get pizza, face painting and balloons', 'North Wildwood', 'Kids get pizza, face painting and balloons in North Wildwood'],
    ]) expect(withTown(words, town)).toBe(said);
    for (const { place } of everyPlace) expect(withTown(place.w, place.t).replace(` ${inTown(place.t)}`, '')).toBe(place.w);
  });

  test('a row says until when and for whom where the place says so, and the price or who to ask', () => {
    expect(loose(wordsFor({ w: 'Crafts and a noon countdown', to: '14:00', a: 'ages 4 to 10' }, 'Dover'))).toBe('Crafts and a noon countdown in Dover, until 2 PM, ages 4 to 10');
    expect(loose(wordsFor({ w: 'A DJ and a toast', to: '12:00', o: 21 }))).toBe('A DJ and a toast, until noon, 21 and over');
    const { container } = open('/new-years-eve/kids', NewYearsEveKids);
    const places = KIDS.parts.flatMap((part) => part.places);
    // Philadelphia's own list does not name Philadelphia, and only Delaware's has towns of another state.
    const towns = KIDS.parts.flatMap(({ title, state, places: here }) => here.map(({ t }) => (t === `${title}, ${state}` ? '' : t.replace(`, ${state}`, ''))));
    expect([...new Set(towns.filter((town) => town.includes(',')))].sort()).toEqual(['Berlin, MD', 'Salisbury, MD']);
    [...container.querySelectorAll('.tn-row')].forEach((row, i) => {
      const place = places[i];
      const price = row.querySelector('.pk-price');
      expect([place.n, loose(row.querySelector('.tn-what').textContent)]).toEqual([place.n, loose(wordsFor(place, towns[i]))]);
      expect([place.n, price && price.textContent, price && price.getAttribute('href')])
        .toEqual([place.n, place.p || (place.k === 'drop' ? null : 'Price?'), place.p || place.k === 'drop' ? null : place.u]);
    });
  });

  test('before the scripts are here each button is a link to the start form with that place in it', () => {
    const area = areaOf('lehigh-valley');
    open('/new-years-eve/lehigh-valley');
    const [first] = groupsOf(area)[0].places;
    const link = screen.getAllByRole('button', { name: /^Add to vote/ })[0];
    expect(link.getAttribute('href')).toBe(planHref([first], area));
    // Opened in a new tab it is still that link.
    fireEvent.click(link, { ctrlKey: true });
    expect(bar()).toBeNull();
  });

  test('places are added to one plan, four at most, and taken off again', () => {
    const area = areaOf('lehigh-valley');
    open('/new-years-eve/lehigh-valley');
    expect(bar()).toBeNull();
    add(3);
    expect(within(bar()).getByRole('link').textContent).toBe('Plan it with friends');
    add(0);
    add(0);
    const go = within(bar()).getByRole('link');
    expect(go.textContent).toBe('Put 3 places to a vote');
    const inOrder = groupsOf(area).flatMap((g) => g.places);
    const picked = [inOrder[3], inOrder[0], inOrder[1]];
    expect(go.getAttribute('href')).toBe(planHref(picked, area));
    expect(asked(go.getAttribute('href')).getAll('where')).toHaveLength(3);
    expect(within(bar()).getByRole('status').textContent).toBe(`${picked.map((p) => p.n).join(', ')}3 picked, up to 4`);

    add(0);
    expect(screen.getAllByRole('button', { name: /^Added/ })).toHaveLength(PICKS_MAX);
    const rest = screen.getAllByRole('button', { name: /^Add to vote/ });
    expect(rest.every((b) => b.getAttribute('aria-disabled') === 'true')).toBe(true);
    fireEvent.click(rest[0]);
    expect(screen.getAllByRole('button', { name: /^Added/ })).toHaveLength(PICKS_MAX);

    expect(within(bar()).getByRole('status').textContent).toMatch(/4 picked$/);
    for (const b of screen.getAllByRole('button', { name: /^Added/ })) fireEvent.click(b);
    expect(bar()).toBeNull();
    add(0);
    fireEvent.click(within(bar()).getByRole('button', { name: 'Clear' }));
    expect([bar(), screen.queryAllByRole('button', { name: /^Added/ })]).toEqual([null, []]);
  });

  test('another party at a place already in the plan goes in instead of the first', () => {
    const twoAt = (area) => {
      const rows = groupsOf(area).flatMap((g) => g.places);
      const second = rows.findIndex((p, i) => rows.findIndex((q) => q.n === p.n && q.t === p.t) < i);
      return second < 0 ? null : { rows, second, first: rows.findIndex((q) => q.n === rows[second].n && q.t === rows[second].t) };
    };
    const area = DATA.areas.find(twoAt);
    const { rows, first, second } = twoAt(area);
    open(`/new-years-eve/${area.id}`);
    const buttons = () => screen.getAllByRole('button', { name: /^Add/ });
    const elsewhere = rows.map((p, i) => i).filter((i) => rows[i].n !== rows[first].n).filter((i, at, all) => all.findIndex((j) => rows[j].n === rows[i].n) === at).slice(0, 3);
    for (const i of [first, ...elsewhere]) fireEvent.click(buttons()[i]);
    expect(within(bar()).getByRole('link').textContent).toBe('Put 4 places to a vote');
    expect(buttons()[second].getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(buttons()[second]);
    expect([buttons()[first], buttons()[second]].map((b) => b.textContent)).toEqual(['Add to vote', 'Added']);
    const go = within(bar()).getByRole('link');
    expect([go.textContent, go.getAttribute('href')]).toEqual(['Put 4 places to a vote', planHref([...elsewhere, second].map((i) => rows[i]), area)]);
  });

  test('Space presses it too, and the picks are there after Back from the start form', () => {
    const { unmount } = open('/new-years-eve/lehigh-valley');
    const button = screen.getAllByRole('button', { name: /^Add to vote/ })[0];
    fireEvent.keyDown(button, { key: 'a' });
    expect(bar()).toBeNull();
    fireEvent.keyDown(button, { key: ' ' });
    expect(bar()).toBeTruthy();
    const said = bar().textContent;
    unmount();
    render(React.createElement(NewYearsEve));
    expect(bar().textContent).toBe(said);
  });

  test('a place added on one page is in the plan on the next, and the same thing there is added already', () => {
    const drop = DROPS.parts.flatMap((part) => part.places).find((p) => p.t.endsWith(', PA') && areaOf('lehigh-valley').places.some((q) => q.n === p.n));
    const drops = open('/new-years-eve/drops', NewYearsEveDrops);
    fireEvent.click(screen.getByRole('button', { name: `Add to vote: ${drop.d}, ${drop.n}` }));
    drops.unmount();
    open('/new-years-eve/lehigh-valley');
    expect(screen.getAllByRole('button', { name: /^Added/ }).map((b) => b.getAttribute('aria-label'))).toEqual([`Added: ${drop.n}`]);
    add(3);
    expect(asked(within(bar()).getByRole('link').getAttribute('href')).getAll('where')[0]).toBe(`${drop.n}, ${drop.t}`);
    const said = bar().textContent;
    cleanup();
    open('/new-years-eve/philadelphia');
    expect(bar().textContent).toBe(said);
  });

  test('what is over by then has left the plan too', () => {
    const early = KIDS.parts[0].places.find((p) => p.e && p.e < '16:00');
    open('/new-years-eve/kids', NewYearsEveKids);
    fireEvent.click(screen.getByRole('button', { name: `Add to vote: ${early.n}` }));
    cleanup();
    open('/new-years-eve/philadelphia', NewYearsEve, '2026-12-31T14:00:00Z');
    expect(bar().textContent).toContain(early.n);
    cleanup();
    open('/new-years-eve/philadelphia', NewYearsEve, '2027-01-01T01:00:00Z');
    expect(bar()).toBeNull();
  });

  test('the page-view question waits while the plan is at the foot of the page', () => {
    const { unmount } = open('/new-years-eve/lehigh-valley');
    expect(holdConsentBar).toHaveBeenLastCalledWith(false);
    add(0);
    expect(holdConsentBar).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: /^Added/ }));
    expect(holdConsentBar).toHaveBeenLastCalledWith(false);
    add(0);
    unmount();
    expect(holdConsentBar).toHaveBeenLastCalledWith(false);
  });

  test('the start form opens with them, at the hour of the plan', () => {
    clock(BEFORE);
    const area = areaOf('lehigh-valley');
    const places = groupsOf(area).flatMap((g) => g.places).slice(0, 4);
    const StartPlan = require('../website/StartPlan').default;
    window.history.pushState(null, '', planHref(places, area));
    render(React.createElement(StartPlan));
    expect(screen.getByLabelText('What is the plan?').value).toBe("New Year's Eve");
    const boxes = ['Where', 'Place 2', 'Place 3', 'Place 4'].map((label) => screen.getByLabelText(label).value);
    expect(boxes).toEqual(asked(planHref(places, area)).getAll('where'));
    expect(screen.getByRole('group', { name: /^When/ }).querySelector('.gi-when-at').textContent.replace(/ ET$/, ''))
      .toBe(new Date(2026, 11, 31, ...planHour(places).split(':').map(Number)).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }));
  });
});

// An hour stays on one line with the word before it.
const loose = (text) => text.replace(/\u00a0/g, ' ');
const leadOf = (place) => (place.falls ? hourText(place.falls) : `From ${hourText(place.at)}`) + (place.p || '');

describe('what is dropped that night, and the public shows', () => {
  const all = DROPS.parts.flatMap((part) => part.places);
  const drops = dropsIn(DROPS.parts).flatMap((part) => part.places);
  const shows = showsIn(DROPS.parts).flatMap((part) => part.places);

  test('each thing has a town, an hour, a page that says so and a name for the plan', () => {
    expect(all.length).toBeGreaterThan(40);
    expect(new Set(all.map((p) => `${p.n}|${p.t}`)).size).toBe(all.length);
    for (const place of all) {
      const hour = /^([01]\d|2[0-3]):[0-5]\d$/;
      expect([place.d, hour.test(place.at), place.falls === undefined || hour.test(place.falls), /^https?:\/\/[^\s"<>]+$/.test(place.u), /, (PA|NJ|DE|NY|CT|MD|OH|WV|VA)$/.test(place.t)])
        .toEqual([place.d, true, true, true, true]);
      expect([place.d, /[<>"\u2014!]/.test(place.d + place.n + place.w), place.p === undefined || /^(Free|Sold out|(From )?\$\d+(\.\d\d)?)$/.test(place.p)]).toEqual([place.d, false, true]);
      const q = asked(planHref([place]));
      expect([q.get('where'), q.get('at'), q.get('where').length <= 80]).toEqual([`${place.n}, ${place.t}`, planHour([place]), true]);
    }
  });

  test('an event starts at the same hour and costs the same on the page of its area', () => {
    const onItsArea = all.map((place) => [place, everyPlace.filter(({ area, place: p }) => p.n === place.n && `${p.t}, ${area.state}` === place.t).map(({ place: p }) => [p.at, p.p])])
      .filter(([, there]) => there.length);
    expect(onItsArea.length).toBeGreaterThan(40);
    for (const [place, there] of onItsArea) expect([place.n, there]).toEqual([place.n, expect.arrayContaining([[place.at, place.p]])]);
  });

  test('a row leads with the hour it falls, or with the start of the night where nobody prints one', () => {
    const { container } = open('/new-years-eve/drops', NewYearsEveDrops);
    const rows = [...container.querySelectorAll('.tn-row')];
    expect(rows).toHaveLength(drops.length);
    rows.forEach((row, i) => {
      const place = drops[i];
      expect(loose(row.querySelector('.tn-hour').textContent)).toBe(leadOf(place));
      expect(row.querySelector('.tn-place').textContent).toBe(place.d);
      expect(row.querySelector('.tn-place').getAttribute('href')).toBe(linkOf(place));
      expect(loose(row.querySelector('.tn-what').textContent)).toBe(place.w);
    });
    expect(all.some((p) => p.falls === '00:00')).toBe(true);
    expect(hourText('00:00')).toBe('Midnight');
  });

  test('every row has its picture, and no picture is left over', () => {
    for (const [address, places] of [['/new-years-eve/drops', drops], ['/new-years-eve/fireworks', shows]]) {
      const { container, unmount } = open(address, NewYearsEveDrops);
      expect([...container.querySelectorAll('.tn-row .pk-pic')].map((img) => img.getAttribute('src'))).toEqual(places.map((place) => `/art/drops/${place.a}.webp`));
      unmount();
    }
    const files = fs.readdirSync(path.join(FRONTEND, 'public', 'art', 'drops')).filter((name) => name !== 'big');
    expect(files.sort()).toEqual([...new Set(all.map((place) => `${place.a}.webp`))].sort());
  });

  test('a part is in the order things fall, midnight after the evening, and the noon ones state by state', () => {
    const inOrder = (places) => { const fallen = places.filter((p) => p.falls).map((p) => order(p.falls)); return fallen.join() === [...fallen].sort().join(); };
    for (const { id, places } of DROPS.parts) {
      const states = id === 'noon' ? [...new Set(places.map((p) => p.t.slice(-2)))] : [];
      const lists = id === 'noon' ? states.map((state) => places.filter((p) => p.t.endsWith(`, ${state}`))) : [places];
      expect([id, lists.flat().map((p) => p.n), lists.every(inOrder)]).toEqual([id, places.map((p) => p.n), true]);
    }
  });

  test('what the description of the drops promises is on the page', () => {
    expect(drops.map((p) => p.d)).toEqual(expect.arrayContaining(['A 400-pound Peep', 'A 16-foot bologna']));
  });

  test('each state has a poster of what it drops, and the shows have none', () => {
    const first = open('/new-years-eve/drops', NewYearsEveDrops);
    const posters = within(screen.getByRole('region', { name: 'Posters to share' })).getAllByRole('link').map((a) => a.getAttribute('href'));
    expect(posters.map((href) => href.replace('/cards/posters/', '')).sort()).toEqual(fs.readdirSync(path.join(FRONTEND, 'public', 'cards', 'posters')).sort());
    for (const href of posters) expect([href, fs.readFileSync(path.join(FRONTEND, 'public', href)).slice(0, 3).toString('hex')]).toEqual([href, 'ffd8ff']);
    first.unmount();
    open('/new-years-eve/fireworks', NewYearsEveDrops);
    expect(screen.queryByRole('region', { name: 'Posters to share' })).toBeNull();
  });

  test('every public show is on the fireworks page in its state, by the hour, with the drops that have fireworks', () => {
    const { container } = open('/new-years-eve/fireworks', NewYearsEveDrops);
    expect(shows).toEqual(expect.arrayContaining(DROPS.parts.find(({ id }) => id === 'fireworks').places));
    expect(shows.length).toBeGreaterThan(40);
    for (const { id, places } of showsIn(DROPS.parts)) {
      const hours = places.map((p) => order(p.falls || p.at));
      expect([id, hours.length > 0, hours]).toEqual([id, true, [...hours].sort()]);
    }
    const rows = [...container.querySelectorAll('.tn-row')];
    expect(rows).toHaveLength(shows.length);
    rows.forEach((row, i) => {
      const { n, t, w } = shows[i];
      const words = loose(row.querySelector('.tn-what').textContent);
      expect([row.querySelector('.tn-place').textContent, loose(row.querySelector('.tn-hour').textContent)]).toEqual([n, leadOf(shows[i])]);
      const town = t.slice(0, -4);
      const less = words.replace(` ${inTown(town)}`, '').toLowerCase();
      expect([n, less, `${n} ${words}`.includes(town)]).toEqual([n, w.split(' \u00b7 ')[1].replace(` ${inTown(town)}`, '').toLowerCase(), true]);
      expect([n, words.split(town).length <= 2]).toEqual([n, true]);
    });
  });
});

describe('/new-years-eve/kids', () => {
  const kids = KIDS.parts.flatMap((part) => part.places);
  const townOf = ({ area, place }) => (/, [A-Z]{2}$/.test(place.t) ? place.t : `${place.t}, ${area.state}`);

  test('each one is on the page of its area or with the drops, at the same hour and price, and has no age limit', () => {
    const drops = DROPS.parts.flatMap((part) => part.places);
    for (const kid of kids) {
      const there = [...everyPlace.filter((p) => p.place.n === kid.n && townOf(p) === kid.t).map(({ place }) => place), ...drops.filter((p) => p.n === kid.n && p.t === kid.t)];
      expect([kid.n, there.some((p) => p.at === kid.at && p.p === kid.p && !p.o)]).toEqual([kid.n, true]);
    }
  });

  test('what an area has for kids is all on it', () => {
    const missing = everyPlace.filter(({ place }) => place.k === 'family')
      .filter((p) => !kids.some((kid) => kid.n === p.place.n && kid.t === townOf(p) && kid.at === p.place.at)).map(({ place }) => place.n);
    expect(missing).toEqual([]);
    for (const { id, places } of KIDS.parts) expect([id, places.map((p) => p.at)]).toEqual([id, places.map((p) => p.at).sort()]);
  });
});

describe('the lists of every area', () => {
  const { PAGE_CARDS } = require('../website/shareCard');

  test.each([
    ['/new-years-eve/drops', NewYearsEveDrops, dropsIn(DROPS.parts), dropsHead, (p) => p.d],
    ['/new-years-eve/fireworks', NewYearsEveDrops, showsIn(DROPS.parts), showsHead, (p) => p.n],
    ['/new-years-eve/kids', NewYearsEveKids, KIDS.parts, kidsHead, (p) => p.n],
  ])('%s has its own title and picture, short links to its parts, and leads to the others', (address, Page, groups, headFor, nameFor) => {
    const { container } = open(address, Page);
    const places = groups.flatMap((group) => group.places);
    const { title, description, heading } = headFor(groups);
    expect([document.title, screen.getByRole('heading', { level: 1 }).textContent]).toEqual([title, heading]);
    expect([title, title.length <= 60, description, description.length <= 155]).toEqual([title, true, description, true]);
    expect(document.head.querySelector('meta[property="og:image"]').getAttribute('content')).toBe(PAGE_CARDS[address].image);

    const links = [...container.querySelectorAll('.tn-kind')];
    expect(links.map((a) => a.getAttribute('href'))).toEqual(groups.map(({ id }) => `#${id}`));
    expect(links.map((a) => a.textContent).filter((text) => text.length > 16)).toEqual([]);
    expect([...container.querySelectorAll('.tn-place')].map((a) => a.textContent)).toEqual(places.map(nameFor));

    // Nobody votes on what is sold out.
    const toPick = places.filter(({ p }) => p !== 'Sold out');
    expect(screen.getAllByRole('button', { name: /^Add to vote/ })).toHaveLength(toPick.length);
    add(0);
    expect(within(bar()).getByRole('status').textContent).toBe(`${nameFor(toPick[0])}1 picked, up to 4`);
    expect(within(bar()).getByRole('link').getAttribute('href')).toBe(planHref([toPick[0]]));
    for (const place of places) {
      const q = asked(planHref([place]));
      expect([q.get('where'), q.get('at'), q.get('where').length <= 80]).toEqual([`${place.n}, ${place.t}`, planHour([place]), true]);
    }
    expect(within(screen.getByRole('region', { name: "Also on New Year's Eve" })).getAllByRole('link').map((a) => a.getAttribute('href')))
      .toEqual([...EVERYWHERE_PAGES.filter((other) => other !== address), '/new-years-eve']);
  });
});

describe('the title and description each page is found by', () => {
  test('every area has its own, true to what is on there', () => {
    const titles = new Set();
    const descriptions = new Set();
    for (const area of [null, ...DATA.areas]) {
      const { title, description, heading } = headOf(area);
      expect([title, title.length <= 60, title.startsWith("New Year's Eve 2026 "), title.endsWith(area ? '' : ' | Flock')]).toEqual([title, true, true, true]);
      expect([description, description.length >= 50 && description.length <= 155, /[.]$/.test(description), /[—|]/.test(description)]).toEqual([description, true, true, false]);
      if (area) expect(title).toMatch(new RegExp(`: ${area.places.length} (things to do|events)$`));
      expect(heading.startsWith("New Year's Eve 2026 ")).toBe(true);
      titles.add(title);
      descriptions.add(description);
    }
    expect(titles.size).toBe(DATA.areas.length + 1);
    expect(descriptions.size).toBe(DATA.areas.length + 1);
  });

  test('the page writes them, with its own address and the picture these pages share', () => {
    const { PAGE_CARDS } = require('../website/shareCard');
    const tag = (selector) => { const el = document.head.querySelector(selector); return el && el.getAttribute('content'); };
    const { unmount } = open('/new-years-eve/poconos');
    const head = headOf(areaOf('poconos'));
    expect(document.title).toBe(head.title);
    expect(tag('meta[name="description"]')).toBe(head.description);
    expect(tag('meta[property="og:url"]')).toBe('https://www.flockcorp.com/new-years-eve/poconos');
    expect(tag('meta[property="og:image"]')).toBe(PAGE_CARDS['/new-years-eve'].image);
    unmount();
    expect(tag('meta[name="description"]')).toBe('Before.');
  });
});

describe('the copy the app reads (backend/data/listedDays.json)', () => {
  const [eve, ...others] = JSON.parse(fs.readFileSync(path.join(FRONTEND, '..', 'backend', 'data', 'listedDays.json'), 'utf8')).days;
  // The app reads an hour before 4 AM as the end of the night before, so that night is the date it is under.
  const fallsOn = (date, at) => (at >= '04:00' ? date : new Date(Date.parse(`${date}T12:00:00Z`) + 864e5).toISOString().slice(0, 10));

  test('it is for the same night, one listing a place, in a town between Ocean City and Hartford', () => {
    expect(eve.date).toBe(NEW_YEARS_EVE);
    expect(eve.places.length).toBeGreaterThan(300);
    expect(new Set(eve.places.map(([id]) => id)).size).toBe(eve.places.length);
    eve.places.forEach(([id, name, , lat, lng]) => {
      expect([name, /^[\w-]{20,}$/.test(id), lat > 38.2 && lat < 42.5, lng > -78 && lng < -71.5]).toEqual([name, true, true, true]);
    });
  });

  test('all it says is on the page, with the age limit in the name', () => {
    const rowsOf = { SteelStacks: ['PeepsFest at SteelStacks', 'Musikfest Café'], 'Minerals Hotel': ['Canyon Buffet at Minerals Hotel'], 'Times Square': ['Times Square Ball Drop'], 'Central Park': ['Central Park midnight fireworks'], 'The Valley Tavern': ['Valley Tavern Chicken Drop'], 'Ship Bottom Brewery': ['Ship Bottom Brewery', 'Ship Bottom Brewery Keg Drop'] };
    eve.places.forEach(([, name, town, , , on]) => {
      const rows = everyPlace.map(({ place }) => place).filter((p) => p.t === town && (rowsOf[name] || [name]).includes(p.n));
      expect([name, on.length]).toEqual([name, rows.length]);
      expect(on.map(([at, title]) => [at, (/, (\d\d)\+$/.exec(title) || [])[1]]).sort()).toEqual(rows.map((p) => [p.at, p.o && String(p.o)]).sort());
      on.forEach(([, title]) => expect(title).toMatch(/^New Year's Eve [a-z ]+(, (18|21)\+)?$/));
    });
  });

  test('New Year\'s Day and the winter events follow, a date each, and all of them are on the site', () => {
    expect(others[0].date).toBe('2027-01-01');
    expect(others.map(({ date }) => date)).toEqual([...new Set(others.map(({ date }) => date))].sort());
    const day = require('../website/newYearsDay.json').lists.flatMap(({ parts }) => parts).flatMap(({ places }) => places);
    const winter = require('../website/winterPages.json');
    const bare = (title) => title.replace(/, (18|21)\+$/, '');
    others.forEach(({ date, name, places }) => {
      expect(name).toBe(date === '2027-01-01' ? "New Year's Day" : 'Winter event');
      expect(new Set(places.map(([id]) => id)).size).toBe(places.length);
      places.forEach(([id, place, town, lat, lng, on]) => {
        expect([place, /^[\w-]{20,}$/.test(id), lat > 38 && lat < 43, lng > -80.6 && lng < -71.7, on.length > 0]).toEqual([place, true, true, true, true]);
        on.forEach(([at, title]) => {
          const there = date === '2027-01-01'
            ? day.some((p) => (p.t.startsWith(`${town}, `) || p.n.startsWith(place)) && p.at === at)
            : winter.some((p) => p.n === bare(title) && p.t.startsWith(`${town}, `) && p.days.some(([d, from]) => d === fallsOn(date, at) && from === at));
          expect([date, place, title, there]).toEqual([date, place, title, true]);
        });
      });
    });
  });

  test('what opens before dawn is under the night before, so a plan made from it in the app is for its own morning', () => {
    const { eventPlanWhen } = require('../lib/venueEvents');
    const { resolveEventTime } = require('../lib/planTime');
    const early = others.flatMap(({ date, places }) => places.flatMap(([, place, , , , on]) => on.filter(([at]) => at < '04:00').map(([at, title]) => [date, at, place, title])));
    early.forEach(([date, hour, place, title]) => {
      const now = new Date(Date.parse(`${date}T17:00:00Z`) - 10 * 864e5);
      const when = eventPlanWhen({ event_date: date, starts_at: hour }, now);
      const at = resolveEventTime(when.day, when.time, now);
      const local = [at.getFullYear(), String(at.getMonth() + 1).padStart(2, '0'), String(at.getDate()).padStart(2, '0')].join('-');
      expect([place, title, local, at.getHours()]).toEqual([place, title, fallsOn(date, hour), Number(hour.slice(0, 2))]);
    });
    // Groundhog Day at Gobbler's Knob opens at 3 AM on February 2.
    early.filter(([, , place]) => place === "Gobbler's Knob").forEach(([date, hour]) => expect([fallsOn(date, hour), hour]).toEqual(['2027-02-02', '03:00']));
  });
});

describe('on the day itself', () => {
  const AT_NOON = '2026-12-31T17:00:00Z';
  const AT_THREE = '2026-12-31T20:00:00Z';
  const AT_NINE = '2027-01-01T02:00:00Z';
  const drops = dropsIn(DROPS.parts).flatMap((part) => part.places);
  const rows = (container) => [...container.querySelectorAll('.tn-row')].map((row) => `${row.querySelector('.tn-hour').textContent} ${row.querySelector('.tn-place').textContent}`);

  test('only what starts early has an end, after it starts and before the night', () => {
    const ends = [...everyPlace.map(({ place }) => place), ...drops].filter((place) => place.e);
    expect(ends.length).toBeGreaterThan(150);
    for (const place of ends) {
      expect([place.n, /^([01]\d|2[0-3]):[0-5]\d$/.test(place.e), place.e > (place.falls || place.at), place.e < '23:00']).toEqual([place.n, true, true, true]);
    }
  });

  test.each(['lehigh-valley', 'main-line'])('%s loses what is over as the day goes on, and nothing before that day', (id) => {
    const area = areaOf(id);
    const left = (now) => { const { container, unmount } = open(`/new-years-eve/${id}`, NewYearsEve, now); const n = rows(container); unmount(); return n; };
    const after = (hour) => area.places.filter((p) => !(p.e <= hour)).length;
    expect(left('2026-12-30T23:00:00Z')).toHaveLength(area.places.length);
    expect(left(AT_THREE)).toHaveLength(after('15:00'));
    expect(left(AT_NINE)).toHaveLength(after('21:00'));
    expect(after('15:00')).toBeLessThan(area.places.length);
  });

  test('the noon drops leave the page with their heading and its link once they have all fallen', () => {
    const shows = (now) => {
      const { container, unmount } = open('/new-years-eve/drops', NewYearsEveDrops, now);
      const is = [Boolean(container.querySelector('#noon')), Boolean(container.querySelector('[href="#noon"]')), rows(container).length];
      unmount();
      return is;
    };
    expect(shows(AT_NOON)).toEqual([true, true, drops.filter((p) => !(p.e <= '12:00')).length]);
    expect(shows(AT_NINE)).toEqual([false, false, drops.filter((p) => !(p.e <= '21:00')).length]);
  });

  test('the served file loses the same ones', () => {
    for (const [address, Page] of [['/new-years-eve/lehigh-valley', NewYearsEve], ['/new-years-eve/drops', NewYearsEveDrops], ['/new-years-eve/fireworks', NewYearsEveDrops], ['/new-years-eve/kids', NewYearsEveKids]]) {
      const page = (now) => { const { container, unmount } = open(address, Page, now); const html = container.innerHTML; unmount(); return html; };
      const file = page(BEFORE);
      expect(forEve(file, new Date(BEFORE))).toBe(file);
      for (const now of [AT_NOON, AT_THREE, AT_NINE]) expect(forEve(file, new Date(now))).toBe(page(now));
    }
  });
});

describe('until the night is over', () => {
  const LAST = '2027-01-01T04:59:00Z';
  const OVER = '2027-01-01T05:00:00Z';

  test('it is over at midnight where the places are', () => {
    expect([BEFORE, LAST, OVER].map((iso) => eveAhead(new Date(iso)))).toEqual([true, true, false]);
  });

  test("the weekly nights of an area lead to its New Year's Eve, and the list of areas to the list", () => {
    const led = (address, now) => {
      const { container, unmount } = open(address, Tonight, now);
      const link = container.querySelector('.tn-eve a');
      unmount();
      return link && [link.getAttribute('href'), link.textContent];
    };
    expect(led('/tonight/lehigh-valley', LAST)).toEqual(['/new-years-eve/lehigh-valley', "New Year's Eve in the Lehigh Valley"]);
    expect(led('/tonight', LAST)[0]).toBe('/new-years-eve');
    expect(led('/tonight/lehigh-valley', OVER)).toBeNull();
    expect(led('/tonight', OVER)).toBeNull();
    for (const { id } of TONIGHT.areas.filter((a) => !AREA_IDS.includes(a.id))) expect([id, led(`/tonight/${id}`, LAST)]).toEqual([id, null]);
  });

  test('a file made before it loses that link after it', () => {
    const made = (now) => {
      const { container, unmount } = open('/tonight/lehigh-valley', Tonight, now);
      const html = container.innerHTML;
      unmount();
      return html;
    };
    const built = made(BEFORE);
    expect(built).toContain('class="tn-eve"');
    for (const now of [LAST, OVER, '2027-01-20T17:00:00Z']) expect([now, forTonight(built, null, new Date(now)) === made(now)]).toEqual([now, true]);
  });

  test('the footer of the site leads to it', () => {
    const led = (now) => {
      clock(now);
      const { container, unmount } = render(React.createElement(SiteFooter, { variant: 'landing' }));
      const found = Boolean(container.querySelector('a[href="/new-years-eve"]'));
      unmount();
      return found;
    };
    expect([LAST, OVER].map(led)).toEqual([true, false]);
  });
});

describe('where the pages live', () => {
  test('on the website, never in the iPhone app', () => {
    const { length } = read('src', 'index.js').match(/id: 'new-years-eve(?:-[a-z]+)?',\n\s*test: \(p\) => (?:p === '\/new-years-eve(?:\/[a-z]+)?'|p\.startsWith\('\/new-years-eve\/'\)) && !isNativeShell,/g);
    expect(length).toBe(2 + EVERYWHERE.length);
  });

  test('search is sent to each of them, under its own address', () => {
    const { PRERENDER } = require('../../scripts/build-cloudflare.js');
    const sitemap = read('public', 'sitemap.xml');
    for (const route of ['/new-years-eve', ...EVERYWHERE_PAGES, ...AREA_IDS.map((id) => `/new-years-eve/${id}`)]) {
      expect([route, sitemap.includes(`<loc>https://www.flockcorp.com${route}</loc>`), PRERENDER.some((p) => p.route === route)]).toEqual([route, true, true]);
    }
    expect(sitemap.match(/\/new-years-eve(?!\/(drops|fireworks)\/)/g)).toHaveLength(AREA_IDS.length + EVERYWHERE.length + 1);
    const headers = read('cloudflare', '_headers');
    expect(headers).toContain('\n/new-years-eve\n  Link: <https://www.flockcorp.com/new-years-eve>; rel="canonical"\n  Cache-Control: public, max-age=0, must-revalidate\n');
    expect(headers).toContain('\n/new-years-eve/:area\n  Link: <https://www.flockcorp.com/new-years-eve/:area>; rel="canonical"\n  Cache-Control: public, max-age=0, must-revalidate\n');
    expect(read('public', 'llms.txt')).toContain('(https://www.flockcorp.com/new-years-eve)');
    expect(require('../../api/marketing-page.js').NAV_LINKS.map(([href]) => href)).toContain('/new-years-eve');
  });
});
