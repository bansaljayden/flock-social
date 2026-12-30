/** The weekly nights out near a town: /tonight, /tonight/<area> and /tonight/<area>/<kind>. */
const fs = require('fs');
const path = require('path');
const React = require('react');
const { act, render, screen, fireEvent, cleanup, within } = require('@testing-library/react');
const DATA = require('../website/tonight.json');
const { DAYS, clockThere, momentThere, nightNow } = require('../website/tonightNow');
const { headOf, headOfKind, hourText, inTown, kindsIn, kindsOf, nightsByDay, nightsWithin, onlyKind, pagesIn, startHref } = require('../website/tonightList');
const { forTonight } = require('../../functions/_lib/tonight.js');
const Tonight = require('../website/Tonight').default;

const FRONTEND = path.join(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(FRONTEND, ...p), 'utf8').replace(/\r\n/g, '\n');
const CSS = read('src', 'website', 'Tonight.css');
const DAY_IDS = DAYS.map(([id]) => id);
const areaOf = (id) => DATA.areas.find((a) => a.id === id);
const everyNight = DATA.areas.flatMap((area) => area.places.flatMap((place) => place.on.map((night) => ({ area, place, night }))));

const NOON_THU = '2026-12-03T17:00:00Z';
const open = (address, now = NOON_THU) => {
  jest.useFakeTimers('modern');
  jest.setSystemTime(new Date(now));
  window.history.pushState({}, '', address);
  return render(React.createElement(Tonight));
};
const list = (container) => container.querySelector('.tn-list');
const without = (kind) => DATA.areas.find((a) => !kindsIn(a).some(([id]) => id === kind));
// One more night in an area for the length of a test.
const withNight = (area, night, test) => {
  area.places[0].on.push(night);
  try { test(); } finally { area.places[0].on.pop(); }
};

beforeEach(() => {
  document.head.innerHTML = '<meta name="description" content="Before.">';
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  window.history.pushState({}, '', '/');
});

describe('a place somebody runs on Flock', () => {
  const area = DATA.areas.find((a) => a.places.some((p) => p.on.length > 1 && p.on.every((night) => night.length === 3)));
  const place = area.places.find((p) => p.on.length > 1 && p.on.every((night) => night.length === 3));
  const [stays, goes] = place.on;
  const visit = async (answer) => {
    global.fetch = jest.fn(answer);
    const { container } = open(`/tonight/${area.id}`);
    await act(async () => {});
    return container;
  };
  const says = (body) => async () => ({ ok: true, json: async () => body });
  const nightsIn = (container) => [...container.querySelectorAll('.tn-row')]
    .filter((row) => row.querySelector('.tn-place').textContent === place.n && !row.hidden)
    .map((row) => [row.closest('.tn-day').id, row.querySelector('.tn-hour').textContent, row.querySelector('.tn-what').textContent]);
  const asListed = ([day, at, what]) => [day, hourText(at), `${what} ${inTown(place.t)}`];
  const total = area.places.flatMap((p) => p.on).length;
  afterEach(() => { delete global.fetch; });

  test('shows the nights in its own account, at their hours', async () => {
    const own = ['sat', '21:15', 'Drag bingo', '2026-12-05', '2026-12-05'];
    const later = ['mon', '18:00', 'Chess night', '2027-01-04'];
    const container = await visit(says({ places: [{ name: place.n, town: place.t, same: [stays.slice(0, 2)], nights: [own, later] }] }));
    expect(global.fetch.mock.calls.map(([url, { credentials }]) => [new URL(url).pathname, credentials])).toEqual([['/api/venues/public-nights', 'omit']]);
    expect(nightsIn(container).sort()).toEqual([asListed(stays), asListed(own)].sort());
    const plan = within(container.querySelector('#sat')).getByRole('link', { name: `Start a plan for Drag bingo at ${place.n}` });
    expect(Object.fromEntries(new URLSearchParams(plan.getAttribute('href').split('#')[1]))).toMatchObject({ plan: 'Drag bingo', on: 'sat', at: '21:15' });
    expect(container.querySelectorAll('.tn-row')).toHaveLength(total - place.on.length + 3);
  });

  test('is as listed when nobody has changed anything, and when the answer fails', async () => {
    const listed = place.on.map(asListed).sort();
    for (const answer of [says({ places: [] }), says({ places: [{ name: place.n, town: 'Elsewhere', same: [], nights: [] }] }), says(null), async () => ({ ok: false }), async () => { throw new Error('offline'); }]) {
      expect(nightsIn(await visit(answer)).sort()).toEqual(listed);
      cleanup();
    }
    expect(listed).toContainEqual(asListed(goes));
  });
});

describe('what day it is where the places are', () => {
  const noteDays = (iso) => Object.fromEntries(Object.entries(nightNow(new Date(iso)).notes).map(([day, note]) => [day, note.split(',')[0]]));

  test.each([
    ['2026-12-25T04:59:00Z', 'thu'], ['2026-12-25T05:00:00Z', 'fri'],
    ['2027-07-01T03:59:00Z', 'wed'], ['2027-07-01T04:00:00Z', 'thu'],
    ['2027-03-14T12:00:00Z', 'sun'], ['2027-02-28T17:00:00Z', 'sun'], ['2027-03-01T17:00:00Z', 'mon'],
  ])('%s is %s', (iso, day) => {
    expect(nightNow(new Date(iso)).day).toBe(day);
  });

  test.each([
    ['2026-12-28T00:00:00Z', [2026, 11, 27, 19, 0, 0]], ['2027-01-01T05:00:00Z', [2027, 0, 1, 0, 0, 0]], ['2027-07-01T03:59:30Z', [2027, 5, 30, 23, 59, 30]],
  ])('%s is on the clock there, and back', (iso, shown) => {
    const there = clockThere(new Date(iso));
    expect([there.getFullYear(), there.getMonth(), there.getDate(), there.getHours(), there.getMinutes(), there.getSeconds()]).toEqual(shown);
    expect(momentThere(there).toISOString()).toBe(new Date(iso).toISOString());
  });

  test('a holiday today or in the six days ahead has a line under its day', () => {
    expect(nightNow(new Date('2026-12-24T17:00:00Z')).notes).toEqual({
      thu: 'Christmas Eve, so check with the place first.', fri: 'Christmas Day, so check with the place first.',
    });
    expect(noteDays('2026-12-26T17:00:00Z')).toEqual({ thu: "New Year's Eve", fri: "New Year's Day" });
    expect(noteDays('2027-05-25T17:00:00Z')).toEqual({ mon: 'Memorial Day' });
    expect(noteDays('2027-07-01T17:00:00Z')).toEqual({ sun: 'July 4' });
    expect(noteDays('2027-08-31T17:00:00Z')).toEqual({ mon: 'Labor Day' });
    expect(noteDays('2027-11-22T17:00:00Z')).toEqual({ thu: 'Thanksgiving' });
    expect(noteDays('2027-11-26T17:00:00Z')).toEqual({});
    expect(noteDays(NOON_THU)).toEqual({});
  });

  test('the week goes through the sixth day ahead', () => {
    expect(['2026-12-24T17:00:00Z', '2026-12-25T04:59:00Z', '2027-02-24T17:00:00Z'].map((iso) => nightNow(new Date(iso)).through)).toEqual(['2026-12-30', '2026-12-30', '2027-03-02']);
  });

  test('Easter is the Sunday it is, each year the list goes to', () => {
    // The Gregorian computus.
    const easter = (y) => {
      const a = y % 19; const b = Math.floor(y / 100); const c = y % 100;
      const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
      const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
      const m = Math.floor((a + 11 * h + 22 * l) / 451);
      const n = h + l - 7 * m + 114;
      return new Date(Date.UTC(y, Math.floor(n / 31) - 1, (n % 31) + 1, 17));
    };
    for (const year of [2027, 2028, 2029, 2030, 2031, 2032]) {
      const { day, notes } = nightNow(easter(year));
      expect([year, day, notes]).toEqual([year, 'sun', { sun: 'Easter, so check with the place first.' }]);
    }
  });
});

describe('the nights themselves', () => {
  test('each has a place, a page that lists it, a day, an hour, and an area with a state', () => {
    expect(new Set(DATA.areas.map((a) => a.id)).size).toBe(DATA.areas.length);
    expect(everyNight.length).toBeGreaterThan(300);
    for (const area of DATA.areas) {
      expect([area.id, /^[a-z]+(-[a-z]+)*$/.test(area.id), /^(PA|NJ|DE|NY|CT|MD)$/.test(area.state)]).toEqual([area.id, true, true]);
      expect([area.id, area.near.length, new Set(area.near).size, area.near.every((id) => id !== area.id && areaOf(id))]).toEqual([area.id, area.alone ? 0 : 5, area.alone ? 0 : 5, true]);
    }
    const seen = new Set();
    for (const { area, place, night: [day, at, what, from = '', until = ''] } of everyNight) {
      const key = [area.id, place.n, place.t, day, at, what].join('|');
      expect([key, seen.has(key)]).toEqual([key, false]);
      seen.add(key);
      // A first date and a last one are that night's own days.
      for (const date of [from, until].filter(Boolean)) expect([key, new Date(`${date}T12:00:00Z`).getUTCDay()]).toEqual([key, (DAY_IDS.indexOf(day) + 1) % 7]);
      expect([key, DAY_IDS.includes(day), /^([01]\d|2[0-3]):[0-5]\d$/.test(at), /^https?:\/\/[^\s"<>]+$/.test(place.u), /[<>"—]/.test(place.n + place.t + what)])
        .toEqual([key, true, true, true, false]);
    }
  });

  test('every kind of night falls under a chip of its own, and only these under Other', () => {
    const other = new Set(everyNight.map(({ night }) => night[2]).filter((what) => kindsOf(what).includes('other')));
    expect([...other].sort()).toEqual([
      'Bird walk for beginners', 'Improv comedy', 'Open hack night', 'Open house at the makerspace', 'Open singing with the Sunnyside Singers',
      'Quiet reading', 'Student ski night', 'Ukulele night', 'Unlimited go-karts',
    ]);
    expect(kindsOf('Trivia or music bingo')).toEqual(['trivia', 'bingo']);
    expect(kindsOf('Jazz jam')).toEqual(['music', 'open-mic']);
    expect(kindsOf('Quizzo')).toEqual(['trivia']);
    expect(kindsOf('DJ bingo')).toEqual(['bingo']);
    expect(kindsOf('DJ ice skating')).toEqual(['skating']);
    expect(kindsOf('Trivia and game night')).toEqual(['trivia', 'games']);
    expect(kindsOf('Game show')).toEqual(['trivia']);
    expect(kindsOf('Glow jump night')).toEqual(['climbing']);
    expect(kindsOf('Salsa and bachata')).toEqual(['dancing']);
    expect(kindsOf('Group run with Delco RRC')).toEqual(['running']);
    expect(kindsOf('Chess night')).toEqual(['games']);
    expect(kindsIn(areaOf('harford-county'))).toEqual([['trivia', 'Trivia'], ['karaoke', 'Karaoke'], ['bingo', 'Bingo']]);
  });

  test('hours read the way people say them', () => {
    expect(['12:00', '13:30', '19:00', '19:45', '22:00', '09:05', '00:00'].map(hourText)).toEqual(['Noon', '1:30 PM', '7 PM', '7:45 PM', '10 PM', '9:05 AM', 'Midnight']);
  });

  test('a neighborhood has its article', () => {
    expect(['Bethlehem', 'Upper East Side', 'Lower East Side', 'East Village', 'Financial District', 'Greenwich Village', 'the Bronx'].map(inTown)).toEqual([
      'in Bethlehem', 'on the Upper East Side', 'on the Lower East Side', 'in the East Village', 'in the Financial District', 'in Greenwich Village', 'in the Bronx',
    ]);
    const plain = new Set(everyNight.map(({ place }) => place.t).filter((town) => / (Side|District|Village)$/.test(town) && inTown(town) === `in ${town}`));
    expect([...plain]).toEqual(['Greenwich Village']);
  });

  test("a night's Start a plan fits the start form, and fills it in", () => {
    for (const { area, place, night } of everyNight) {
      const q = new URLSearchParams(startHref(area, place, night).split('#')[1]);
      expect([place.n, q.get('plan').length <= 60, q.get('where').length <= 80, q.get('on'), q.get('at')]).toEqual([place.n, true, true, night[0], night[1]]);
      expect(q.get('where')).toMatch(/, (PA|NJ|DE|NY|CT|MD|Baltimore)$/);
    }
    const lv = areaOf('lehigh-valley');
    const where = (n) => { const place = lv.places.find((p) => p.n === n); return new URLSearchParams(startHref(lv, place, place.on[0]).split('#')[1]).get('where'); };
    expect(where('50 Yard Line')).toBe('50 Yard Line, Bethlehem, PA');
    expect(where('Apple Mountain Country Club')).toBe('Apple Mountain Country Club, Belvidere, NJ');

    jest.useFakeTimers('modern');
    jest.setSystemTime(new Date(NOON_THU));
    const StartPlan = require('../website/StartPlan').default;
    const place = lv.places.find((p) => p.n === '50 Yard Line');
    window.history.pushState({}, '', startHref(lv, place, place.on.find(([day]) => day === 'wed')));
    render(React.createElement(StartPlan));
    expect(screen.getByLabelText('What is the plan?').value).toBe('Trivia night');
    expect(screen.getByLabelText('Where').value).toBe('50 Yard Line, Bethlehem, PA');
    expect(screen.getByRole('group', { name: /^When/ }).querySelector('.gi-when-at').textContent).toMatch(/Wed, Dec 9.*7:00/);
    // The link to these pages is for somebody who has no place yet.
    expect(screen.queryByRole('link', { name: 'Things to do near you' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Where'), { target: { value: '' } });
    expect(screen.getByRole('link', { name: 'Things to do near you' }).getAttribute('href')).toBe('/things-to-do');
  });
});

describe('/tonight', () => {
  test('lists the areas by state, each with a page of its own', () => {
    const { container } = open('/tonight');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Trivia nights and live music near you');
    expect([...container.querySelectorAll('.tn-area')].map((a) => a.getAttribute('href')).sort()).toEqual([...DATA.areas.map((a) => `/tonight/${a.id}`), '/this-weekend', '/things-to-do', '/winter', '/new-years-day'].sort());
    const under = (title) => within(screen.getByRole('region', { name: title })).getAllByRole('link').map((a) => areaOf(a.getAttribute('href').split('/').pop()).state);
    expect(new Set(under('Pennsylvania'))).toEqual(new Set(['PA']));
    expect(new Set(under('New York and Connecticut'))).toEqual(new Set(['NY', 'CT']));
    expect(new Set(under('New Jersey and Delaware'))).toEqual(new Set(['NJ', 'DE']));
    expect(new Set(under('Maryland'))).toEqual(new Set(['MD']));
    expect(list(container)).toBeNull();
  });

  test('so does an area that is not one, for a page served without its function', () => {
    const { container } = open('/tonight/atlantis');
    expect(container.querySelectorAll('.tn-area[href^="/tonight/"]')).toHaveLength(DATA.areas.length);
  });
});

describe('/tonight/<area>', () => {
  test('holds every night of the week, in clock order, and opens on today', () => {
    const { container } = open('/tonight/lehigh-valley');
    const area = areaOf('lehigh-valley');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Things to do tonight in the Lehigh Valley');
    expect(container.querySelectorAll('.tn-row')).toHaveLength(area.places.reduce((n, p) => n + p.on.length, 0));
    expect([...container.querySelectorAll('.tn-day')].map((d) => d.getAttribute('data-day'))).toEqual(DAY_IDS);
    expect(list(container).getAttribute('data-day')).toBe('thu');
    for (const { nights } of nightsByDay(area)) {
      const hours = nights.map(({ night }) => night[1]);
      expect(hours).toEqual([...hours].sort());
    }
    const row = [...container.querySelectorAll('.tn-day[data-day="tue"] .tn-row')].find((r) => r.textContent.includes('Bethlehem Barrel & Drafthouse'));
    expect(row.querySelector('.tn-hour').textContent).toBe('7 PM');
    expect(row.querySelector('.tn-what').textContent).toBe('Trivia in Bethlehem');
    expect(within(row).getByRole('link', { name: 'Start a plan for Trivia at Bethlehem Barrel & Drafthouse' }).textContent).toBe('Start a plan');
    expect(within(screen.getByRole('region', { name: 'Nearby' })).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual([...area.near.map((id) => `/tonight/${id}`), '/tonight']);
  });

  test('a night that starts after midnight comes last on its day', () => {
    const on = [['fri', '00:00', 'DJ set'], ['fri', '20:00', 'Live music'], ['fri', '01:30', 'Jam'], ['fri', '23:00', 'Karaoke']];
    const [{ nights }] = nightsByDay({ places: [{ n: 'The Copper Finch', t: 'Bethlehem', on }] });
    expect(nights.map(({ night }) => night[2])).toEqual(['Live music', 'Karaoke', 'DJ set', 'Jam']);
  });

  test('an area on no other list leads to the lists themselves', () => {
    const area = DATA.areas.find((a) => a.alone);
    open(`/tonight/${area.id}`);
    expect(within(screen.getByRole('region', { name: 'More near you' })).getAllByRole('link').map((a) => a.getAttribute('href'))).toContain('/things-to-do');
    expect(within(screen.getByRole('region', { name: 'Nearby' })).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['/tonight']);
  });

  test('a day with nothing on has no heading', () => {
    for (const area of DATA.areas) {
      const { container, unmount } = open(`/tonight/${area.id}`);
      const days = DAY_IDS.filter((id) => area.places.some((p) => p.on.some(([day]) => day === id)));
      expect([area.id, [...container.querySelectorAll('.tn-day')].map((d) => d.id)]).toEqual([area.id, days]);
      unmount();
    }
  });

  test('a night with a first date shows from the week it begins in', () => {
    const area = areaOf('lehigh-valley');
    withNight(area, ['tue', '05:15', 'Trivia', '2027-01-05'], () => {
      const row = (now) => {
        const { container, unmount } = open('/tonight/lehigh-valley', now);
        const found = [...container.querySelectorAll('.tn-row')].find((r) => r.textContent.startsWith('5:15 AM'));
        unmount();
        return [found.hidden, found.getAttribute('data-from')];
      };
      expect(row('2026-12-29T17:00:00Z')).toEqual([true, '2027-01-05']);
      expect(row('2026-12-30T04:30:00Z')).toEqual([true, '2027-01-05']);
      expect(row('2026-12-30T05:30:00Z')).toEqual([false, null]);
      expect(row('2027-02-01T17:00:00Z')).toEqual([false, null]);
    });
    expect(CSS).toContain('.tn-row[hidden] { display: none; }');
  });

  test('a night with a last date is there until it is over', () => {
    const area = areaOf('lehigh-valley');
    withNight(area, ['fri', '05:15', 'Ice skating', '', '2027-03-26'], () => {
      const row = (now) => {
        const { container, unmount } = open('/tonight/lehigh-valley', now);
        const found = [...container.querySelectorAll('.tn-row')].find((r) => r.textContent.startsWith('5:15 AM'));
        unmount();
        return [found.hidden, found.getAttribute('data-until')];
      };
      expect(row(NOON_THU)).toEqual([false, '2027-03-26']);
      expect(row('2027-03-27T03:30:00Z')).toEqual([false, '2027-03-26']);
      expect(row('2027-03-27T04:30:00Z')).toEqual([true, '2027-03-26']);
    });
  });

  test('a kind with no night this week has no chip, and no day a heading with nothing under it', () => {
    for (const area of DATA.areas) {
      const { container, unmount } = open(`/tonight/${area.id}`, '2026-12-24T17:00:00Z');
      const shown = [...container.querySelectorAll('.tn-row')].filter((row) => !row.hidden);
      const has = new Set(shown.flatMap((row) => row.getAttribute('data-kind').split(' ')));
      const chips = [...container.querySelectorAll('.tn-kind')].filter((chip) => !chip.hidden).map((chip) => chip.getAttribute('data-kind'));
      expect([area.id, chips.slice(1).sort()]).toEqual([area.id, [...has].sort()]);
      unmount();
    }
    const dancing = DATA.areas.filter((area) => kindsIn(area).some(([id]) => id === 'dancing')
      && !kindsIn(nightsWithin(area, { date: '2026-12-24', through: '2026-12-30' })).some(([id]) => id === 'dancing'));
    expect(dancing.map(({ id }) => id)).toContain('delaware');
    const { container } = open('/tonight/delaware?show=dancing', '2026-12-24T17:00:00Z');
    expect(list(container).getAttribute('data-show')).toBe('');
    expect(CSS).toContain('.tn a.tn-kind[hidden] { display: none; }');
    expect(CSS).toContain('.tn-list .tn-day:not(:has(.tn-row:not([hidden]))),');
  });

  test('Christmas Eve and Christmas Day say so', () => {
    const { container } = open('/tonight/lehigh-valley', '2026-12-24T17:00:00Z');
    const said = Object.fromEntries([...container.querySelectorAll('.tn-note')].map((n) => [n.getAttribute('data-for'), n.textContent]).filter(([, text]) => text));
    expect(said).toEqual({ thu: 'Christmas Eve, so check with the place first.', fri: 'Christmas Day, so check with the place first.' });
  });

  test('left open past midnight, it moves to the new day when it is looked at again', () => {
    const { container } = open('/tonight/lehigh-valley', '2026-12-04T04:30:00Z');
    expect(list(container).getAttribute('data-day')).toBe('thu');
    jest.setSystemTime(new Date('2026-12-04T15:00:00Z'));
    fireEvent(document, new Event('visibilitychange'));
    expect(list(container).getAttribute('data-day')).toBe('fri');
  });

  test('one kind of night at a time, in the address too', () => {
    const { container } = open('/tonight/lehigh-valley');
    const chips = within(screen.getByRole('navigation', { name: 'What kind of night' })).getAllByRole('link');
    expect(chips.map((c) => c.textContent)).toEqual(['All', ...kindsIn(areaOf('lehigh-valley')).map(([, chip]) => chip)]);
    expect(chips[0].getAttribute('aria-current')).toBe('true');
    const [id, name] = kindsIn(areaOf('lehigh-valley')).find(([kind]) => !areaOf('lehigh-valley').pages.includes(kind));
    fireEvent.click(chips.find((c) => c.textContent === name));
    expect(list(container).getAttribute('data-show')).toBe(id);
    expect(window.location.search).toBe(`?show=${id}`);
    expect(chips.filter((c) => c.getAttribute('aria-current')).map((c) => c.textContent)).toEqual([name]);
    fireEvent.click(chips[0]);
    expect(list(container).getAttribute('data-show')).toBe('');
    expect(window.location.search).toBe('');
  });

  test('a kind with a page of its own is a link to it, and the others narrow this one', () => {
    for (const area of DATA.areas) {
      const { container, unmount } = open(`/tonight/${area.id}`);
      const chips = [...container.querySelectorAll('.tn-kind')].slice(1).map((c) => [c.getAttribute('data-kind'), c.getAttribute('href')]);
      expect(chips).toEqual(kindsIn(area).map(([id]) => [id, `/tonight/${area.id}${area.pages.includes(id) ? `/${id}` : `?show=${id}`}`]));
      unmount();
    }
  });

  test('a link can name the kind, and one the area has none of shows everything', () => {
    let { container, unmount } = open('/tonight/lehigh-valley?show=karaoke');
    expect(list(container).getAttribute('data-show')).toBe('karaoke');
    unmount();
    for (const asked of ['karaoke', 'nothing', '"><b>', '']) {
      ({ container, unmount } = open(`/tonight/${without('karaoke').id}?show=${encodeURIComponent(asked)}`));
      expect([asked, list(container).getAttribute('data-show')]).toEqual([asked, '']);
      unmount();
    }
  });
});

describe('/tonight/<area>/<kind>', () => {
  test('there is one from five nights at three places, and every area has one of its trivia nights', () => {
    for (const area of DATA.areas) {
      const enough = kindsIn(area).map(([id]) => id).filter((id) => {
        const { places } = onlyKind(area, id);
        return places.length >= 3 && places.reduce((n, p) => n + p.on.length, 0) >= 5;
      });
      expect([area.id, area.pages]).toEqual([area.id, enough.filter((id) => !/^(games|other)$/.test(id))]);
      expect([area.id, area.pages[0]]).toEqual([area.id, 'trivia']);
    }
  });

  test('holds that kind alone, in the order of the week, and opens on today', () => {
    const area = areaOf('lehigh-valley');
    const { container } = open('/tonight/lehigh-valley/trivia');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Trivia nights in the Lehigh Valley');
    const rows = [...container.querySelectorAll('.tn-row')];
    expect(rows).toHaveLength(area.places.reduce((n, p) => n + p.on.filter(([, , what]) => kindsOf(what).includes('trivia')).length, 0));
    expect(rows.every((row) => row.getAttribute('data-kind').split(' ').includes('trivia'))).toBe(true);
    expect([...container.querySelectorAll('.tn-day')].map((d) => d.id)).toEqual(nightsByDay(onlyKind(area, 'trivia')).map(({ id }) => id));
    expect(list(container).getAttribute('data-day')).toBe('thu');
    expect(list(container).getAttribute('data-show')).toBe('');
  });

  test('leads to the other kinds here, to everything, and to the same kind nearby', () => {
    const area = areaOf('lehigh-valley');
    open('/tonight/lehigh-valley/skating');
    const chips = within(screen.getByRole('navigation', { name: 'What kind of night' })).getAllByRole('link');
    expect(chips.map((c) => [c.textContent, c.getAttribute('href')])).toEqual([['All', '/tonight/lehigh-valley'], ...pagesIn(area).map(([id, chip]) => [chip, `/tonight/lehigh-valley/${id}`])]);
    expect(chips.filter((c) => c.getAttribute('aria-current') === 'page').map((c) => c.textContent)).toEqual(['Skating']);
    expect(chips.some((c) => c.hasAttribute('data-kind'))).toBe(false);
    expect(CSS).toContain('.tn a.tn-kind[aria-current="page"]');
    const near = area.near.filter((id) => areaOf(id).pages.includes('skating'));
    expect(near.length).toBeLessThan(area.near.length);
    expect(within(screen.getByRole('region', { name: 'Nearby' })).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual([...near.map((id) => `/tonight/${id}/skating`), '/tonight']);
  });

  test('leads to the areas nearby themselves when none of them has the kind', () => {
    const [area, kind] = DATA.areas.flatMap((a) => a.pages.map((k) => [a, k]))
      .find(([a, k]) => !a.near.some((id) => DATA.areas.find((b) => b.id === id).pages.includes(k)));
    open(`/tonight/${area.id}/${kind}`);
    expect(within(screen.getByRole('region', { name: 'Nearby' })).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual([...area.near.map((id) => `/tonight/${id}`), '/tonight']);
  });

  test('a kind the area has no page for shows the area, for a page served without its function', () => {
    for (const address of ['/tonight/delaware/open-mic', '/tonight/delaware/nothing']) {
      const { container, unmount } = open(address);
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Things to do tonight in Delaware');
      expect(container.querySelectorAll('.tn-kind[data-kind]').length).toBeGreaterThan(1);
      unmount();
    }
    const { container } = open('/tonight/delaware/trivia/more');
    expect(list(container)).toBeNull();
  });

  test('each has a title and a description of its own, with the number of its nights', () => {
    const [titles, descriptions] = [new Set(), new Set()];
    for (const area of DATA.areas) {
      for (const kind of area.pages) {
        const { title, description, heading } = headOfKind(area, kind);
        const nights = onlyKind(area, kind).places.flatMap((p) => p.on);
        expect([title, title.length <= 60, title.endsWith(' | Flock') || title.length > 52]).toEqual([title, true, true]);
        expect([description, description.length >= 50 && description.length <= 155, description.startsWith(`${nights.length} weekly `)]).toEqual([description, true, true]);
        expect(heading.endsWith(` in ${area.in || area.name}`)).toBe(true);
        titles.add(title);
        descriptions.add(description);
      }
    }
    const pages = DATA.areas.reduce((n, a) => n + a.pages.length, 0);
    expect([titles.size, descriptions.size]).toEqual([pages, pages]);
    const said = (id, kind) => headOfKind(areaOf(id), kind);
    expect(['manhattan', 'brooklyn', 'queens', 'poconos'].map((id) => said(id, 'trivia').title)).toEqual([
      'Trivia nights in Manhattan, NYC | Flock', 'Trivia nights in Brooklyn, NYC | Flock', 'Trivia nights in Queens, NYC | Flock', 'Trivia nights in the Poconos | Flock',
    ]);
    expect(said('philadelphia', 'trivia').heading).toBe('Quizzo and trivia nights in Philadelphia');
    expect(said('philadelphia', 'karaoke').description).toMatch(/^\d+ weekly karaoke nights in Philadelphia, by day and hour\./);
    expect(said('lancaster', 'skating').heading).toBe('Roller skating in Lancaster, Reading and Lebanon');
    expect(said('lehigh-valley', 'skating').heading).toBe('Ice and roller skating in the Lehigh Valley');
    expect(said('main-line', 'skating').heading).toBe('Ice skating in Chester County and the Main Line');
  });

  test('two towns are both named, and more than three say so', () => {
    const area = (...towns) => ({ id: 'x', name: 'Here', state: 'PA', places: towns.map((t, i) => ({ n: `P${i}`, t, u: 'https://p.example', on: [['mon', '19:00', 'Trivia']] })) });
    const where = (...towns) => /trivia nights in (.*), by day/.exec(headOfKind(area(...towns), 'trivia').description)[1];
    expect(where('A', 'B', 'B')).toBe('B and A');
    expect(where('A', 'B', 'C')).toBe('A, B and C');
    expect(where('A', 'B', 'C', 'D', 'D')).toBe('D, A, B and nearby');
    expect(where('Canton, Baltimore', 'Belvidere, NJ')).toBe('Belvidere and Canton');
  });

  test('the page writes them, with its own address', () => {
    open('/tonight/poconos/trivia');
    const head = headOfKind(areaOf('poconos'), 'trivia');
    expect(document.title).toBe(head.title);
    expect(document.head.querySelector('meta[name="description"]').getAttribute('content')).toBe(head.description);
    expect(document.head.querySelector('meta[property="og:url"]').getAttribute('content')).toBe('https://www.flockcorp.com/tonight/poconos/trivia');
  });

  test('its served file is what the page would draw on another day', () => {
    const made = (now) => {
      const { container, unmount } = open('/tonight/lehigh-valley/trivia', now);
      const html = container.innerHTML;
      unmount();
      return html;
    };
    const built = made('2026-12-23T17:00:00Z');
    for (const now of ['2026-12-24T17:00:00Z', '2026-12-26T17:00:00Z', '2027-01-04T17:00:00Z', '2027-02-03T17:00:00Z']) {
      expect(forTonight(built, '', new Date(now))).toBe(made(now));
    }
  });
});

describe('the title and description each page is found by', () => {
  test('every area has its own, true to what is on there', () => {
    const titles = new Set();
    const descriptions = new Set();
    for (const area of DATA.areas) {
      const { title, description, heading } = headOf(area);
      expect([title, title.length <= 60, title.endsWith(' | Flock') || title.length > 52]).toEqual([title, true, true]);
      expect([description, description.length >= 50 && description.length <= 155, /[.]$/.test(description), /[—|]/.test(description)]).toEqual([description, true, true, false]);
      const has = new Set(kindsIn(area).map(([id]) => id));
      for (const [word, id] of [['live music', 'music'], ['karaoke', 'karaoke'], ['bingo', 'bingo'], ['open mics', 'open-mic'], ['bowling', 'bowling'], ['skating', 'skating'], ['group runs', 'running'], ['climbing', 'climbing'], ['dancing', 'dancing'], ['game nights', 'games']]) {
        if (`${heading} ${description}`.includes(word)) expect([area.id, word, has.has(id)]).toEqual([area.id, word, true]);
      }
      titles.add(title);
      descriptions.add(description);
    }
    expect(titles.size).toBe(DATA.areas.length);
    expect(descriptions.size).toBe(DATA.areas.length);
  });

  test('the description names what there is most of first', () => {
    const area = (...whats) => ({ id: 'x', name: 'Here', state: 'PA', towns: 'A and B', pages: [], places: [{ n: 'P', t: 'A', u: 'https://p.example', on: whats.map((what) => ['mon', '19:00', what]) }] });
    expect(headOf(area('Trivia', 'Karaoke', 'Karaoke', 'Live music')).description).toMatch(/^Weekly karaoke, trivia and live music around A and B\./);
    expect(headOf(area('Trivia', 'Quizzo')).description).toMatch(/^Weekly trivia around A and B\./);
  });

  test('the page writes them, with its own address and the picture the nights pages share', () => {
    const { PAGE_CARDS } = require('../website/shareCard');
    const tag = (selector) => { const el = document.head.querySelector(selector); return el && el.getAttribute('content'); };
    const { unmount } = open('/tonight/poconos');
    const head = headOf(areaOf('poconos'));
    expect(document.title).toBe(head.title);
    expect(tag('meta[name="description"]')).toBe(head.description);
    expect(tag('meta[property="og:title"]')).toBe(head.title);
    expect(tag('meta[property="og:url"]')).toBe('https://www.flockcorp.com/tonight/poconos');
    expect(tag('meta[property="og:image"]')).toBe(PAGE_CARDS['/tonight'].image);
    unmount();
    expect(tag('meta[name="description"]')).toBe('Before.');
  });
});

describe('the stylesheet does the ordering and the filtering', () => {
  test('each day and each kind has its rules', () => {
    for (const day of DAY_IDS) expect([day, CSS.includes(`.tn-list[data-day="${day}"] .tn-day[data-day="${day}"] .tn-now`)]).toEqual([day, true]);
    const kinds = [...new Set(DATA.areas.flatMap((a) => kindsIn(a).map(([id]) => id)))];
    expect(kinds.sort()).toEqual(['bingo', 'bowling', 'climbing', 'dancing', 'games', 'karaoke', 'music', 'open-mic', 'other', 'running', 'skating', 'trivia']);
    for (const kind of kinds) {
      expect(CSS).toContain(`.tn-list[data-show="${kind}"] a.tn-kind[data-kind="${kind}"]`);
      expect(CSS).toContain(`.tn-list[data-show="${kind}"] .tn-row:not([data-kind~="${kind}"])`);
      expect(CSS).toContain(`.tn-list[data-show="${kind}"] .tn-day:not(:has([data-kind~="${kind}"]:not([hidden])))`);
    }
  });

  test('the days before today come after Sunday', () => {
    const block = CSS.slice(CSS.indexOf('.tn-list[data-day="tue"] .tn-day[data-day="mon"]'), CSS.indexOf('{ order: 1; }'));
    const rules = block.split(/,\n/).map((r) => r.trim());
    const root = document.createElement('div');
    root.innerHTML = `<div class="tn-list">${DAY_IDS.map((id) => `<section class="tn-day" data-day="${id}"></section>`).join('')}</div>`;
    DAY_IDS.forEach((today, i) => {
      root.firstChild.setAttribute('data-day', today);
      const last = [...root.querySelectorAll('.tn-day')].filter((d) => rules.some((rule) => d.matches(rule))).map((d) => d.getAttribute('data-day'));
      expect([today, last]).toEqual([today, DAY_IDS.slice(0, i)]);
    });
  });
});

describe('the served file, opened on another day than the build', () => {
  const made = (now, address = '/tonight/lehigh-valley') => {
    const { container, unmount } = open(address, now);
    const html = container.innerHTML;
    unmount();
    return html;
  };

  test('is what the page would draw that day', () => {
    const built = made('2026-12-23T17:00:00Z');
    for (const now of ['2026-12-24T17:00:00Z', '2026-12-26T17:00:00Z', '2027-01-04T17:00:00Z', '2027-02-03T17:00:00Z']) {
      expect(forTonight(built, null, new Date(now))).toBe(made(now));
    }
  });

  test('shows a night whose first date has come since', () => {
    withNight(areaOf('lehigh-valley'), ['tue', '05:15', 'Trivia', '2027-01-05'], () => {
      const built = made('2026-12-23T17:00:00Z');
      expect(built).toContain(' data-from="2027-01-05" hidden=""');
      for (const now of ['2026-12-29T17:00:00Z', '2026-12-30T17:00:00Z', '2027-01-05T17:00:00Z']) {
        expect(forTonight(built, null, new Date(now))).toBe(made(now));
      }
    });
  });

  test('drops a night whose last date has gone', () => {
    const area = areaOf('lehigh-valley');
    withNight(area, ['fri', '05:15', 'Ice skating', '2027-01-08', '2027-03-26'], () => {
      const days = ['2026-12-23T17:00:00Z', '2027-01-06T17:00:00Z', '2027-03-26T17:00:00Z', '2027-03-27T17:00:00Z'];
      expect(made(days[0])).toContain(' data-from="2027-01-08" data-until="2027-03-26" hidden=""');
      expect(made(days[3])).toContain(' data-until="2027-03-26" hidden=""');
      days.forEach((built, i) => days.slice(i).forEach((now) => expect(forTonight(made(built), null, new Date(now))).toBe(made(now))));
    });
  });

  test('is filtered by the kind the link names, when the area has it', () => {
    const built = made(NOON_THU);
    const shown = (show) => /data-show="([^"]*)"/.exec(forTonight(built, show, new Date(NOON_THU)))[1];
    expect(['trivia', 'open-mic', 'nothing', '"><b>', '', null].map(shown)).toEqual(['trivia', 'open-mic', '', '', '', '']);
    const plain = made(NOON_THU, `/tonight/${without('karaoke').id}`);
    expect(forTonight(plain, 'karaoke', new Date(NOON_THU))).toBe(plain);
  });

  test('a kind whose first night is weeks away has its chip from the week it begins in', () => {
    const [before, after] = ['2026-12-24T17:00:00Z', '2027-01-04T17:00:00Z'];
    const built = made(before, '/tonight/delaware');
    const shown = (now) => /data-show="([^"]*)"/.exec(forTonight(built, 'dancing', new Date(now)))[1];
    expect([shown(before), shown(after)]).toEqual(['', 'dancing']);
    expect(forTonight(built, null, new Date(after))).toBe(made(after, '/tonight/delaware'));

    // And until its last night is over.
    const area = without('dancing');
    withNight(area, ['fri', '05:15', 'Salsa', '', '2027-01-01'], () => {
      const address = `/tonight/${area.id}`;
      expect(made(before, address)).toContain('?show=dancing">Dancing</a>');
      expect(forTonight(made(before, address), 'dancing', new Date(after))).toBe(made(after, address));
      expect(made(after, address)).toContain('?show=dancing" hidden="">Dancing</a>');
    });
  });

  test('a page with no list, /tonight itself, is left as it is', () => {
    const areas = made(NOON_THU, '/tonight');
    expect(forTonight(areas, 'trivia', new Date('2026-12-24T17:00:00Z'))).toBe(areas);
  });
});

describe('the copy the app reads (backend/data/weeklyNights.json)', () => {
  const app = JSON.parse(fs.readFileSync(path.join(FRONTEND, '..', 'backend', 'data', 'weeklyNights.json'), 'utf8'));

  test('it has the same places and nights, each night under the name of its plan', () => {
    const planOf = (area, place, night) => new URLSearchParams(startHref(area, place, night).split('#')[1]).get('plan');
    expect(app.places.map(([, name, town, , , nights]) => [name, town, nights])).toEqual(
      DATA.areas.flatMap((area) => area.places.map((place) => [place.n, place.t, place.on.map((night) => [night[0], night[1], planOf(area, place, night), ...night.slice(3)])])),
    );
  });

  test('each place is one listing, in a town between Pittsburgh and Connecticut', () => {
    expect(new Set(app.places.map(([id]) => id)).size).toBe(app.places.length);
    app.places.forEach(([id, name, , lat, lng]) => {
      expect([name, /^[\w-]{20,}$/.test(id), lat > 38.5 && lat < 42.5, lng > -80.5 && lng < -71.5]).toEqual([name, true, true, true]);
    });
  });

  test('and each stands near the rest of its area', () => {
    const middle = (places, i) => places.map((place) => place[i]).sort((a, b) => a - b)[Math.floor(places.length / 2)];
    let done = 0;
    DATA.areas.forEach((area) => {
      const places = app.places.slice(done, done += area.places.length);
      const [y, x] = [middle(places, 3), middle(places, 4)];
      const miles = ([, , , lat, lng]) => Math.hypot(lat - y, (lng - x) * Math.cos((y * Math.PI) / 180)) * 69;
      expect([area.id, places.filter((place) => miles(place) > 80).map(([, name, town]) => `${name}, ${town}`)]).toEqual([area.id, []]);
    });
  });

  test('its days off are the holidays the page has a line for', () => {
    const days = Array.from({ length: 366 }, (_, i) => new Date(Date.parse(app.read) + i * 24 * 60 * 60 * 1000).toISOString().slice(0, 10));
    const holiday = (day) => { const now = nightNow(new Date(`${day}T17:00:00Z`)); return Boolean(now.notes[now.day]); };
    expect(app.off).toEqual(days.filter(holiday));
  });
});

describe('where the pages live', () => {
  test('an owner is sent to where venues start, and the address to write to is there to read', () => {
    const { container } = open('/tonight');
    expect(screen.getByRole('link', { name: 'Own one of these places?' })).toHaveAttribute('href', '/#venues');
    expect(read('src', 'website', 'LandingPage.js')).toContain('id="venues"');
    expect(container.querySelector('.tn-footer a[href="mailto:social@flockcorp.com"]').textContent).toBe('social@flockcorp.com');
  });

  test('a dot in the footer is held to what it follows, so no line starts with one', () => {
    for (const address of ['/tonight', '/things-to-do']) {
      const { container, unmount } = open(address);
      const footer = container.querySelector('.tn-footer');
      expect(footer.textContent.replace(/\s+/g, ' ')).toMatch(/^Flock \u00b7 flockcorp\.com \u00b7 About \u00b7 social@flockcorp\.com \u00b7 Privacy \u00b7 Terms( \u00b7 \S.*)?$/);
      const held = [...footer.querySelectorAll('.tn-held')].map((part) => part.textContent);
      expect(held.slice(0, 5)).toEqual(['Flock \u00b7', 'flockcorp.com \u00b7', 'About \u00b7', 'social@flockcorp.com \u00b7', 'Privacy \u00b7']);
      expect([...footer.childNodes].filter((node) => node.nodeType === 3 && node.textContent.includes('\u00b7'))).toEqual([]);
      unmount();
    }
    expect(read('src', 'website', 'Tonight.css')).toContain('.tn-held { display: inline-block; white-space: nowrap; }');
  });

  test('on the website, never in the iPhone app', () => {
    expect(read('src', 'index.js').match(/id: 'tonight',\n\s*test: \(p\) => (?:p === '\/tonight'|p\.startsWith\('\/tonight\/'\)) && !isNativeShell,/g)).toHaveLength(2);
  });

  test('search is sent to each of them, under its own address', () => {
    const { PRERENDER } = require('../../scripts/build-cloudflare.js');
    const sitemap = read('public', 'sitemap.xml');
    const routes = ['/tonight', ...DATA.areas.flatMap((a) => [a.id, ...a.pages.map((kind) => `${a.id}/${kind}`)]).map((page) => `/tonight/${page}`)];
    for (const route of routes) {
      expect([route, sitemap.includes(`<loc>https://www.flockcorp.com${route}</loc>`), PRERENDER.some((p) => p.route === route)]).toEqual([route, true, true]);
    }
    expect(sitemap.match(/\/tonight/g)).toHaveLength(routes.length);
    const headers = read('cloudflare', '_headers');
    expect(headers).toContain('\n/tonight\n  Link: <https://www.flockcorp.com/tonight>; rel="canonical"\n  Cache-Control: public, max-age=0, must-revalidate\n');
    expect(headers).toContain('\n/tonight/:area\n  Link: <https://www.flockcorp.com/tonight/:area>; rel="canonical"\n  Cache-Control: public, max-age=0, must-revalidate\n');
    expect(headers).toContain('\n/tonight/:area/:kind\n  Link: <https://www.flockcorp.com/tonight/:area/:kind>; rel="canonical"\n  Cache-Control: public, max-age=0, must-revalidate\n');
    expect(read('public', 'llms.txt')).toContain('(https://www.flockcorp.com/tonight)');
  });

  test('the start form and the footer lead to them', () => {
    expect(read('src', 'website', 'SiteFooter.js')).toContain('<a href="/tonight">Trivia nights near you</a>');
    expect(require('../../api/marketing-page.js').NAV_LINKS.map(([href]) => href)).toEqual(expect.arrayContaining(['/start', '/tonight']));
  });
});
