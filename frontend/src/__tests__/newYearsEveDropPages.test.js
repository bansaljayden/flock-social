/** One drop's or show's own page: /new-years-eve/drops/<id> and /new-years-eve/fireworks/<id>. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const React = require('react');
const { act, cleanup, fireEvent, render, screen, within } = require('@testing-library/react');
const PAGES = require('../website/newYearsEveDropPages.json');
const DROPS = require('../website/newYearsEveDrops.json');
const EVE = require('../website/newYearsEve.json');
const KIDS = require('../website/newYearsEveKids.json');
const { hourText } = require('../website/tonightList');
const { dropHead, endsAt, eventOf, fallsWord, pageOf, planHref, startOf, tooLateToPlan, wordsFor } = require('../website/newYearsEveList');
const WINTER = require('../website/winterPages.json');
const { daysText } = require('../website/winterList');
const NewYearsEveDrop = require('../website/NewYearsEveDrop').default;

const FRONTEND = path.join(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(FRONTEND, ...p), 'utf8').replace(/\r\n/g, '\n');
const loose = (text) => text.replace(/\u00a0/g, ' ');
const HOUR = /^([01]\d|2[0-3]):[0-5]\d$/;
// Midnight is the end of the night.
const order = (at) => (at < '06:00' ? `24${at}` : at);
const listed = DROPS.parts.flatMap(({ id, places }) => places.map((place) => ({ ...place, list: id === 'fireworks' ? 'fireworks' : 'drops' })));
const rowFor = (page) => listed.find((place) => place.n === page.n && place.t === page.t);
const withNear = PAGES.find((page) => page.near.length > 2 && page.also.length > 2 && page.falls === '00:00' && page.list === 'drops');

const BEFORE = '2026-12-26T17:00:00Z';
const open = (page, now = BEFORE, tree = React.createElement(NewYearsEveDrop)) => {
  jest.useFakeTimers('modern');
  jest.setSystemTime(new Date(now));
  window.history.pushState(null, '', pageOf(page));
  return render(tree);
};
const fact = (container, name) => {
  const row = [...container.querySelectorAll('.ed-facts > div')].find((div) => div.querySelector('dt').textContent === name);
  return row && loose(row.querySelector('dd').textContent);
};

test('each leads to what is on nearby later in the winter, as its own page has it', () => {
  const led = PAGES.filter(({ later }) => later);
  expect(led.length).toBeGreaterThan(120);
  for (const { id, later } of led) {
    for (const [at, days, name, town] of later) {
      const page = WINTER.find((one) => `${one.list}/${one.id}` === at);
      expect([id, at, page && loose(daysText({ ...page, x: page.x && page.days.map(([day]) => day) })), page && page.n, page && page.t]).toEqual([id, at, days, name, town]);
    }
    expect([id, later.length <= 4]).toEqual([id, true]);
  }
  const { container } = open(PAGES.find(({ id }) => id === 'harrisburg-strawberry-drop'));
  const links = [...container.querySelectorAll('#later a')].map((a) => a.getAttribute('href'));
  expect(links).toContain('/winter/shows-and-fairs/pennsylvania-farm-show-harrisburg');
  cleanup();
  expect(open(PAGES.find(({ later }) => !later)).container.querySelector('#later')).toBeNull();
});

beforeEach(() => { document.head.innerHTML = '<meta name="description" content="Before.">'; });
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  delete navigator.share;
  delete navigator.clipboard;
  window.history.pushState(null, '', '/');
});

describe('what the pages say', () => {
  test('each stands on what its list says of it, at an address of its own', () => {
    expect(PAGES.length).toBeGreaterThan(60);
    expect(new Set(PAGES.map(pageOf)).size).toBe(PAGES.length);
    for (const page of PAGES) {
      const { d, falls, at, p, e, a, list, s } = rowFor(page);
      expect([page.id, /^[a-z0-9]+(-[a-z0-9]+)*$/.test(page.id), page.list, page.d, page.falls, page.at, page.p, page.e, page.a, s])
        .toEqual([page.id, true, list, d, falls, at, p, e, a, `${list}/${page.id}`]);
    }
  });

  test('a row of any list leads to the page of what it names, and to no other', () => {
    const pages = new Map(PAGES.map((page) => [`${page.list}/${page.id}`, page]));
    const townOf = (place, state) => (/, [A-Z]{2}$/.test(place.t) ? place.t : `${place.t}, ${state}`);
    const rows = [...listed, ...EVE.areas.flatMap(({ state, places }) => places.map((place) => ({ ...place, t: townOf(place, state) }))), ...KIDS.parts.flatMap(({ places }) => places)];
    for (const { n, t, s } of rows.filter((row) => row.s)) expect([n, t]).toEqual([(pages.get(s) || {}).n, (pages.get(s) || {}).t]);
    expect(new Set(rows.map((row) => row.s).filter(Boolean)).size).toBe(PAGES.length);
  });

  test('each has the street, the hours in order and something its list does not say', () => {
    for (const { id, h, t, spot, hours, more, falls, u } of PAGES) {
      expect([id, typeof spot, spot.length > 4, /, [A-Z]{2}$/.test(t), h.length <= 52, /^https?:\/\/[^\s"<>]+$/.test(u)]).toEqual([id, 'string', true, true, true, true]);
      expect([id, hours.every(([at, what]) => HOUR.test(at) && what.length > 3), hours.length > 1 || more.length > 1]).toEqual([id, true, true]);
      expect([id, hours.map(([at]) => order(at))]).toEqual([id, hours.map(([at]) => order(at)).sort()]);
      if (falls) expect([id, hours.map(([at]) => at)]).toEqual([id, expect.arrayContaining([falls])]);
      const said = [h, spot, ...hours.map(([, what]) => what), ...more];
      expect([id, said.filter((words) => /[<>"\u2014\u2013!]|undefined|\.$/.test(words))]).toEqual([id, []]);
      expect([id, new Set(more).size]).toEqual([id, more.length]);
    }
  });

  test('one that calls itself free lower down gives Free as its price', () => {
    const FREE = /^(Free(,| and | to (get in|watch)|$)|It(['\u2019]s| is) free|Admission is free|The fireworks( and the activities)? are free)/;
    const said = PAGES.filter(({ more }) => more.some((line) => FREE.test(line)));
    expect(said.length).toBeGreaterThan(20);
    expect(said.filter(({ p }) => p !== 'Free').map(({ id }) => id)).toEqual([]);
  });

  test('the weather comes first, for the hour of the event itself, and names who says so', () => {
    const hourOf = ({ falls, at }) => {
      const hour = falls || at;
      if (hour >= '23:45' || hour < '01:00') return 'midnight';
      return hour === '11:59' ? 'noon' : loose(hourText(hour)).replace('Noon', 'noon');
    };
    const told = PAGES.filter(({ more }) => more.some((line) => /degrees|Weather Service/.test(line)));
    expect(told.length).toBeGreaterThan(90);
    for (const page of told) {
      const [, degrees, hour] = /^[A-Z][a-z ]+,? (?:and )?about (\d+) degrees(?: and a \d+ mph wind)? at (.+), says the National Weather Service$/.exec(page.more[0]) || [];
      expect([page.id, Number(degrees) > 0 && Number(degrees) < 70, hour, page.more.slice(1).filter((line) => /Weather Service/.test(line))]).toEqual([page.id, true, hourOf(page), []]);
    }
  });

  test('what is near is a page too, never itself, the nearest first', () => {
    for (const { id, near, also } of PAGES) {
      expect([id, near.every(([other, miles]) => other !== id && PAGES.some((page) => page.id === other) && miles >= 0 && miles <= 75)]).toEqual([id, true]);
      expect([id, near.map(([, miles]) => miles)]).toEqual([id, near.map(([, miles]) => miles).sort((a, b) => a - b)]);
      expect([id, also.length <= 6, also.every(({ n, w, at, u }) => n && w && HOUR.test(at) && /^https?:/.test(u))]).toEqual([id, true, true]);
    }
  });

  test('each has its painting and its own share picture, and none is left over', () => {
    const big = fs.readdirSync(path.join(FRONTEND, 'public', 'art', 'drops', 'big'));
    expect(big.sort()).toEqual([...new Set(PAGES.map(({ a }) => `${a}.webp`))].sort());
    for (const list of ['drops', 'fireworks']) {
      const cards = fs.readdirSync(path.join(FRONTEND, 'public', 'cards', list));
      expect(cards.sort()).toEqual(PAGES.filter((page) => page.list === list).map(({ id }) => `${id}.jpg`).sort());
    }
    for (const { list, id, v } of PAGES) {
      const bytes = fs.readFileSync(path.join(FRONTEND, 'public', 'cards', list, `${id}.jpg`));
      expect([id, v]).toEqual([id, crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 8)]);
    }
  });

  test('titles and descriptions are their own, and short enough for a search result', () => {
    const heads = PAGES.map((page) => ({ id: page.id, ...dropHead(page) }));
    expect(new Set(heads.map(({ title }) => title)).size).toBe(heads.length);
    expect(heads.filter(({ title, description }) => title.length > 75 || description.length > 240)).toEqual([]);
    for (const { description } of heads) expect(description).toMatch(/ on New Year's Eve: .+\. See what else is near\.$/);
  });

  test('a description names the town once, and every hour the thing falls', () => {
    const said = (id) => dropHead(PAGES.find((page) => page.id === id)).description;
    expect(said('waterfront-fireworks-philadelphia')).toMatch(/^Fireworks on the Waterfront, Philadelphia, PA on New Year's Eve: fireworks at 6 PM and midnight\./);
    expect(said('long-island-childrens-museum-garden-city')).toContain('drops at noon, 2 PM and 4 PM, starts at');
    expect(said('dillsburg-pickle-drop')).toMatch(/^Dillsburg Pickle Drop in Dillsburg, PA on New Year's Eve: drops at midnight, an early one at 7 PM, starts at/);
    expect(said('lewistown-chip-drop')).toContain('drops at midnight, an early one at 9 PM, starts at 8 PM');
    expect(said('sunbury-light-bulb-drop')).toContain('drops at midnight, an early one at 7 PM');
    expect(said('easton-crab-crawl')).toContain('at 9 PM and midnight');
    expect(said('westchester-childrens-museum-rye')).toContain('drops at noon and 3 PM');
    expect(said('childrens-museum-of-manhattan-upper-west-side')).toContain('drops at noon and 1 PM');
    for (const { h, t } of PAGES) expect(dropHead(PAGES.find((page) => page.h === h && page.t === t)).description).not.toContain(`${t.split(', ')[0]} in ${t}`);
  });
});

describe('the page', () => {
  test('says when and where first, and leads to the map, to a plan and to the town itself', () => {
    const { container } = open(withNear);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(withNear.h);
    expect(document.title).toBe(dropHead(withNear).title);
    expect(screen.getByText('Thursday, December 31, 2026')).toBeInTheDocument();
    expect(fact(container, 'What')).toBe(withNear.d);
    expect(fact(container, withNear.up ? 'Goes up' : 'Drops')).toBe('Midnight');
    expect(fact(container, 'Starts')).toBe(hourText(withNear.at));
    expect(fact(container, 'Where')).toContain(`${withNear.spot}, ${withNear.t}`);
    expect(decodeURIComponent(container.querySelector('.ed-maps a').getAttribute('href'))).toContain(withNear.m || `${withNear.spot}, ${withNear.t}`);
    expect(screen.getByRole('link', { name: 'Plan it with friends' })).toHaveAttribute('href', planHref([withNear]));
    expect(container.querySelector('.ed-from a')).toHaveAttribute('href', withNear.u);
    expect(container.querySelector('.ed-plate img')).toHaveAttribute('src', `/art/drops/big/${withNear.a}.webp`);
    expect(document.head.querySelector('meta[property="og:image"]').getAttribute('content')).toBe(`https://www.flockcorp.com/cards/drops/${withNear.id}.jpg?v=${withNear.v}`);
    expect(document.head.querySelector('meta[property="og:image:type"]').getAttribute('content')).toBe('image/jpeg');
    expect(document.head.querySelector('meta[property="og:url"]').getAttribute('content')).toBe(`https://www.flockcorp.com${pageOf(withNear)}`);
  });

  test('every one of them opens', () => {
    for (const page of PAGES) {
      const { container, unmount } = open(page);
      expect([page.id, screen.getByRole('heading', { level: 1 }).textContent, fact(container, page.full ? 'Tickets' : 'Price')]).toEqual([page.id, page.h, page.p]);
      expect([page.id, container.querySelectorAll('.ed-hour').length]).toEqual([page.id, page.hours.length > 1 ? page.hours.length : 0]);
      unmount();
    }
  });

  test('a show names no thing of its own, and a picture is called what it shows', () => {
    const alt = () => document.head.querySelector('meta[property="og:image:alt"]').getAttribute('content');
    const show = PAGES.find((page) => page.list === 'fireworks' && !page.a.startsWith('drone'));
    const first = open(show);
    expect([fact(first.container, 'What'), fact(first.container, 'Fireworks')]).toEqual([undefined, hourText(show.falls)]);
    expect(alt()).toBe(`${show.h}. A painting of fireworks.`);
    first.unmount();
    for (const [page, painted] of [
      [PAGES.find(({ d }) => /^A [a-z][^,]+$/.test(d)), (d) => `a${d.slice(1)}`],
      [PAGES.find(({ d, list }) => list === 'drops' && /^A [a-z]+,/.test(d)), (d) => `a${d.slice(1, d.indexOf(','))}`],
      [PAGES.find(({ d }) => /^[A-Z]\S+'s /.test(d)), (d) => d],
      [PAGES.find(({ d }) => /^[A-Z][a-z]+ [a-z][^,]+$/.test(d) && !/^(An?|The) /.test(d)), (d) => d.charAt(0).toLowerCase() + d.slice(1)],
    ]) {
      const { container, unmount } = open(page);
      expect([fact(container, 'What'), alt()]).toEqual([page.d, `${page.h}. A painting of ${painted(page.d)}.`]);
      unmount();
    }
  });

  test('the hour goes by what happens then, and the day by when it starts', () => {
    const words = new Set(PAGES.map(fallsWord));
    expect([...words]).toEqual(expect.arrayContaining(['Drops', 'Goes up', 'Fireworks', 'Drones', 'Parade', 'Lights up', 'Countdown']));
    const day = (container) => container.querySelector('.ed-day').textContent;
    const hours = (container) => (container.querySelector('#ed-hours') || {}).textContent;
    for (const page of PAGES.filter(({ say, first, at, hours: all }) => say || first || at < '06:00' || all.every(([hour]) => hour < '17:00'))) {
      const { container, unmount } = open(page);
      const starts = startOf(page);
      if (page.falls) expect([page.id, fact(container, fallsWord(page))]).toEqual([page.id, hourText(page.falls)]);
      expect([page.id, fact(container, 'Starts')]).toEqual([page.id, starts === page.falls ? undefined : hourText(starts)]);
      expect([page.id, day(container)]).toEqual([page.id, starts < '06:00' ? 'The night of Thursday, December 31, 2026' : 'Thursday, December 31, 2026']);
      if (page.hours.length > 1) expect([page.id, hours(container)]).toEqual([page.id, page.hours.every(([hour]) => hour >= '06:00' && hour < '17:00') ? 'The day' : 'The night']);
      unmount();
    }
  });

  test('the nearest are named without the hour that stands before them, and a neighbor by its town', () => {
    const near = PAGES.find(({ id }) => id === 'city-view-park-hazleton') || PAGES.find((page) => page.list === 'fireworks' && page.near.length > 1);
    const first = open(near);
    expect(first.container.querySelector('#ed-near').textContent).toBe('The nearest drops and fireworks');
    first.unmount();
    const names = new Set();
    const wheres = new Set();
    for (const page of PAGES.filter(({ near: others }) => others.length > 0)) {
      const { container, unmount } = open(page);
      container.querySelectorAll('#near .tn-place').forEach((a) => names.add(a.textContent));
      container.querySelectorAll('#near .tn-what').forEach((words) => wheres.add(words.textContent));
      unmount();
    }
    expect([...names].filter((name) => /\b(noon|midnight) |^Noon /.test(name))).toEqual([]);
    expect([...names]).toEqual(expect.arrayContaining(['Ball drop at the Brandywine Zoo', 'Patchogue Midnight on Main Ball Drop']));
    expect([...wheres].filter((words) => !/^Also (in|on) [A-Z]|, [A-Z]{2}, about \d+ miles? away$/.test(words))).toEqual([]);
  });

  test('a map is asked for what it can find', () => {
    const hard = PAGES.find((page) => page.m);
    const { container } = open(hard);
    const links = [...container.querySelectorAll('.ed-maps a')].map((a) => decodeURIComponent(a.getAttribute('href')));
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expect(link).toContain(hard.m);
    expect(fact(container, 'Where')).toContain(`${hard.spot}, ${hard.t}`);
    for (const { id, m } of PAGES) expect([id, m === undefined || (m.length > 8 && /, [A-Z]{2}$/.test(m))]).toEqual([id, true]);
    // Followed on both maps: the names of these squares and parks open somewhere else.
    const pins = {
      'first-night-bradford': 'Veterans Square, 2 Main Street, Bradford, PA',
      'york-white-rose-drop': 'George Street and Market Street, York, PA',
      'hershey-kiss-raise': '1 W. Chocolate Avenue, Hershey, PA',
      'downtown-salisbury-ball-drop': 'Main Street and Division Street, Salisbury, MD',
      'first-night-oil-city': 'Justus Park, 1 Seneca Street, Oil City, PA',
      'reading-fireworks': '5th Street and Penn Street, Reading, PA',
      'avalon-beach-fireworks': '30th Street and Avalon Avenue, Avalon, NJ',
    };
    for (const [id, m] of Object.entries(pins)) expect([id, PAGES.find((page) => page.id === id).m]).toEqual([id, m]);
  });

  test('what else is near names its town, and its state only when that is another one', () => {
    const { container } = open(withNear);
    const state = withNear.t.slice(-4);
    const said = [...container.querySelectorAll('#also .tn-what')].map((words) => words.textContent);
    expect(said).toEqual(withNear.also.map((place) => wordsFor(place, place.t.endsWith(state) ? place.t.slice(0, -4) : place.t)));
    expect(said.filter((words) => words.includes(state))).toEqual([]);
  });

  test('what is near and over by the hour leaves, in the page and in the file as it is served', () => {
    const { forEve } = require('../../functions/_lib/tonight.js');
    const until = (at) => PAGES.find(({ id }) => id === at).e;
    const early = PAGES.find((page) => page.near.some(([id]) => until(id) < '20:00') && page.near.some(([id]) => !until(id)));
    const names = (container) => [...container.querySelectorAll('.tn-row .tn-place')].map((a) => a.textContent);
    const before = open(early);
    const all = names(before.container);
    const file = `<main>${before.container.innerHTML}</main>`;
    before.unmount();
    const eight = '2027-01-01T01:00:00Z';
    const { container } = open(early, eight);
    const left = names(container);
    expect(left.length).toBeLessThan(all.length);
    const served = document.createElement('div');
    served.innerHTML = forEve(file, new Date(eight));
    expect(names(served)).toEqual(left);
    // With nothing left near it the heading goes too.
    served.innerHTML = forEve(file.replace(/<li class="tn-row"[^>]*>/g, '<li class="tn-row" data-until="12:00">'), new Date(eight));
    expect([names(served), served.querySelector('#near'), served.querySelector('#also')]).toEqual([[], null, null]);
    expect(served.querySelectorAll('.ed-hour').length).toBe(early.hours.length > 1 ? early.hours.length : 0);
  });

  test('once its own hour has passed it says so and asks for no plan', () => {
    const early = PAGES.find((page) => page.e < '20:00');
    const before = open(early);
    expect(screen.getByRole('link', { name: 'Plan it with friends' })).toBeInTheDocument();
    expect(before.container.querySelector('.ed-over')).toBeNull();
    before.unmount();
    open(early, '2027-01-01T01:00:00Z');
    expect(screen.queryByRole('link', { name: 'Plan it with friends' })).toBeNull();
    expect(screen.getByText(`This one was at ${hourText(early.falls)}.`)).toBeInTheDocument();
    cleanup();
    // Noon is written small inside the sentence.
    const atNoon = PAGES.filter((page) => page.falls === '12:00' && page.e);
    expect(atNoon.length).toBeGreaterThan(10);
    for (const page of atNoon) {
      const { container, unmount } = open(page, '2027-01-01T04:00:00Z');
      expect([page.id, container.querySelector('.ed-over').textContent]).toEqual([page.id, 'This one was at noon.']);
      unmount();
    }
    open(withNear, '2027-01-01T01:00:00Z');
    expect(screen.getByRole('link', { name: 'Plan it with friends' })).toBeInTheDocument();
  });

  test('once a plan could only be for its end it asks for none, and never before the thing has fallen', () => {
    // [the page, the clock there on December 31, what stands where the button was once no plan is asked for]
    for (const [id, clock, said] of [
      ['patchogue-ball-drop', '19:35', ''],
      ['patchogue-ball-drop', '20:10', 'This one was at 8 PM.'],
      // A second ball at 8.
      ['haddonfield-family-ball-drop', '18:10', ''],
      ['haddonfield-family-ball-drop', '19:35', ''],
      ['haddonfield-family-ball-drop', '20:10', 'This one was at 6 PM.'],
      ['carlisle-hot-chee-dog-drop', '20:10', ''],
      ['carlisle-hot-chee-dog-drop', '21:05', 'This one was at 9 PM.'],
      // Parties that print no hour for the thing itself: 5 to 7, 6 to 8 and 7 to 9.
      ['krumpes-donut-drop-hagerstown', '17:05', ''],
      ['krumpes-donut-drop-hagerstown', '18:10', 'This one ends at 7 PM.'],
      ['krumpes-donut-drop-hagerstown', '19:05', 'This one is over for this year.'],
      ['snow-hill-goat-drop', '18:10', ''],
      ['snow-hill-goat-drop', '19:35', 'This one ends at 8 PM.'],
      ['lindenhurst-ball-drop', '18:10', ''],
      ['lindenhurst-ball-drop', '19:35', ''],
      ['lindenhurst-ball-drop', '20:10', 'This one ends at 9 PM.'],
      // Its own hours end at 6.
      ['hatboro-hat-drop', '17:05', ''],
      ['hatboro-hat-drop', '18:10', 'This one is over for this year.'],
    ]) {
      const page = PAGES.find((one) => one.id === id);
      const [h, min] = clock.split(':').map(Number);
      const { container, unmount } = open(page, new Date(Date.UTC(2026, 11, 31, h + 5, min)).toISOString());
      const over = container.querySelector('.ed-over');
      expect([id, clock, Boolean(screen.queryByRole('link', { name: 'Plan it with friends' })), over ? over.textContent : '']).toEqual([id, clock, !said, said]);
      unmount();
    }
    const clocks = Array.from({ length: 18 * 12 }, (_, i) => `${String(6 + Math.floor(i / 12)).padStart(2, '0')}:${String((i % 12) * 5).padStart(2, '0')}`);
    const ended = PAGES.filter((page) => page.e);
    expect(ended.length).toBeGreaterThan(60);
    // Nothing is said to be over while it has yet to fall, and before the day nothing is.
    expect(ended.filter((page) => clocks.some((clock) => clock < page.falls && tooLateToPlan(page, clock))).map(({ id }) => id)).toEqual([]);
    expect(ended.filter((page) => tooLateToPlan(page, '')).map(({ id }) => id)).toEqual([]);
    // Once it has fallen, with its end half an hour on, the next hour is too late.
    const minutes = (at) => Number(at.slice(0, 2)) * 60 + Number(at.slice(3));
    const once = ended.filter((page) => page.falls && minutes(page.e) - minutes(page.falls) === 30);
    expect(once.length).toBeGreaterThan(50);
    expect(once.filter((page) => !tooLateToPlan(page, `${page.falls.slice(0, 2)}:59`)).map(({ id }) => id)).toEqual([]);
    // One with no end is planned for until midnight.
    const kept = PAGES.filter((page) => !page.e);
    expect(kept.length).toBeGreaterThan(60);
    expect(kept.filter((page) => clocks.some((clock) => tooLateToPlan(page, clock))).map(({ id }) => id)).toEqual([]);
    // One whose hour nobody printed is planned for from before it starts, then for as long as the next hour leaves half an hour of it.
    const unsaid = ended.filter((page) => !page.falls);
    expect(unsaid.length).toBeGreaterThan(0);
    const nextHour = (clock) => (Number(clock.slice(0, 2)) + 1) * 60;
    for (const page of unsaid) {
      const late = clocks.filter((clock) => tooLateToPlan(page, clock));
      expect([page.id, late.some((clock) => clock < page.at)]).toEqual([page.id, false]);
      expect([page.id, clocks.filter((clock) => clock >= page.at && !late.includes(clock) && nextHour(clock) + 30 > minutes(page.e))]).toEqual([page.id, []]);
      expect([page.id, late.filter((clock) => nextHour(clock) + 30 <= minutes(page.e))]).toEqual([page.id, []]);
      // Its page says when it ends only where its own last hour is that, in words that say so.
      const [hour, words] = page.hours[page.hours.length - 1];
      expect([page.id, endsAt(page, page.at), /ends$/.test(words)]).toEqual([page.id, hour === page.e ? page.e : '', true]);
      expect([page.id, endsAt(page, page.e)]).toEqual([page.id, '']);
    }
    expect(PAGES.filter((page) => page.falls && endsAt(page, '')).map(({ id }) => id)).toEqual([]);
    // A short one is planned for until it starts: the form sets its own hour till then.
    const short = { at: '18:30', e: '19:00', hours: [['18:30', 'Doors'], ['19:00', 'It ends']] };
    expect(['18:10', '18:29', '18:30'].map((clock) => tooLateToPlan(short, clock))).toEqual([false, false, true]);
    expect(endsAt({ ...short, falls: '18:45' }, '18:40')).toBe('');
  });

  test('one that is sold out says so, asks for no plan and leads on to what is near', () => {
    const page = PAGES.find(({ id }) => id === 'bethlehem-peeps-drop');
    const { container } = open(page);
    expect(fact(container, 'Tickets')).toBe('Sold out');
    expect(fact(container, 'Price')).toBeFalsy();
    expect(container.querySelector('.ed-over')).toHaveTextContent('December 31 is sold out.');
    expect(screen.queryByText('Plan it with friends')).toBeNull();
    expect(container.querySelector('.ed-go')).toHaveAttribute('href', '#near');
    expect(container.querySelector('#near')).not.toBeNull();
    expect(dropHead(page).title).toBe("Bethlehem Peeps Drop 2026: sold out for New Year's Eve");
    expect(dropHead(page).description.startsWith(`${page.full} Bethlehem Peeps Drop on New Year's Eve: drops at 5:35 PM`)).toBe(true);
    cleanup();
    expect(open(page, '2027-01-01T02:00:00Z').container.querySelector('.ed-over')).toHaveTextContent(`This one was at ${hourText(page.falls)}.`);
  });

  test('a single show asks for no plan once it has started, and one with a second at midnight still does', () => {
    const shows = PAGES.filter(({ list, falls }) => list === 'fireworks' && falls === '18:00');
    expect(new Set(shows.map(({ e }) => Boolean(e))).size).toBe(2);
    for (const page of shows) {
      const { unmount } = open(page, '2026-12-31T23:05:00Z');
      expect([page.id, Boolean(screen.queryByRole('link', { name: 'Plan it with friends' }))]).toEqual([page.id, !page.e]);
      unmount();
    }
  });

  test('a page left open is read again when somebody comes back to it', () => {
    const early = PAGES.find((page) => page.e < '20:00' && !page.full);
    open(early);
    jest.setSystemTime(new Date('2027-01-01T01:00:00Z'));
    act(() => { window.dispatchEvent(new Event('pageshow')); });
    expect(screen.queryByRole('link', { name: 'Plan it with friends' })).toBeNull();
  });

  test('a row that leads to a page with an end has one of its own', () => {
    const ends = new Map(PAGES.map(({ list, id, e }) => [`${list}/${id}`, e]));
    const rows = [...EVE.areas, ...KIDS.parts].flatMap(({ places }) => places).filter(({ s }) => ends.get(s));
    expect(rows.length).toBeGreaterThan(40);
    expect(rows.filter(({ e }) => !e).map(({ n }) => n)).toEqual([]);
  });

  test('one that is sold out says so on its list alone, and no other page leads to it', () => {
    const sold = PAGES.filter(({ full }) => full);
    for (const page of sold) {
      expect([page.id, rowFor(page).p]).toEqual([page.id, 'Sold out']);
      expect([page.id, PAGES.filter(({ near }) => near.some(([id]) => id === page.id))]).toEqual([page.id, []]);
    }
    const ways = new Set(sold.map(({ list, id }) => `${list}/${id}`));
    expect([...EVE.areas, ...KIDS.parts].flatMap(({ places }) => places).filter(({ s }) => ways.has(s))).toEqual([]);
    expect(listed.filter(({ s, p }) => s && p === 'Sold out').map(({ s }) => s).sort()).toEqual([...ways].sort());
  });

  test('a plan for one that falls before midnight says when, so it is never set for after', () => {
    const askedOf = (page) => new URL(planHref([page]).replace('#', '?'), 'https://x').searchParams;
    for (const page of PAGES) expect([page.id, askedOf(page).get('by')]).toEqual([page.id, page.falls >= '06:00' ? page.falls : null]);
    expect(PAGES.some((page) => askedOf(page).get('by'))).toBe(true);
    // Two places fall at hours of their own.
    expect(planHref(PAGES.filter((page) => page.falls >= '06:00').slice(0, 2))).not.toContain('by=');
  });

  test('one that starts minutes before midnight still gives friends half an hour', () => {
    const late = PAGES.filter(({ at, falls }) => falls === '00:00' && at > '23:50');
    expect(late.length).toBeGreaterThan(0);
    for (const page of late) expect([page.id, planHref([page])]).toEqual([page.id, expect.stringContaining('at=23%3A30')]);
  });

  test('a phone is asked to share the page, and any other browser copies its address', async () => {
    navigator.share = jest.fn(async () => {});
    const first = open(withNear);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Share this page' })); });
    expect(navigator.share).toHaveBeenCalledWith({ title: withNear.h, url: `https://www.flockcorp.com${pageOf(withNear)}` });
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    first.unmount();

    delete navigator.share;
    navigator.clipboard = { writeText: jest.fn(async () => {}) };
    open(withNear);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Share this page' })); });
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(`https://www.flockcorp.com${pageOf(withNear)}`);
    expect(screen.getByRole('status')).toHaveTextContent('Link copied.');
  });

  test('closing the share sheet copies nothing', async () => {
    navigator.share = jest.fn(async () => { throw Object.assign(new Error('closed'), { name: 'AbortError' }); });
    navigator.clipboard = { writeText: jest.fn(async () => {}) };
    open(withNear);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Share this page' })); });
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  test('one named for midnight that drops hours before it says so beside the hour', () => {
    const ahead = PAGES.filter(({ h, falls }) => /midnight/i.test(h) && falls >= '06:00' && falls < '23:00');
    expect(ahead.length).toBeGreaterThan(0);
    for (const page of ahead) {
      const { container, unmount } = open(page);
      expect([page.id, fact(container, 'Drops early'), fact(container, 'Drops')]).toEqual([page.id, hourText(page.falls), undefined]);
      expect(dropHead(page).description).toContain(`drops early at ${hourText(page.falls)}`);
      unmount();
    }
  });

  test('leads to its area and to every list', () => {
    const { container } = open(withNear);
    const links = within(container.querySelector('[aria-labelledby="tn-near"]')).getAllByRole('link').map((a) => a.getAttribute('href'));
    expect(withNear.area).toBeTruthy();
    expect(links).toEqual([`/new-years-eve/${withNear.area.id}`, '/new-years-eve/drops', '/new-years-eve/fireworks', `/new-years-eve/kids#${withNear.area.id}`, '/new-years-eve']);
    for (const { id, area } of PAGES) expect([id, !area || EVE.areas.some((a) => a.id === area.id)]).toEqual([id, true]);
  });

  test('the list for kids opens at the part a page belongs to: its own row\'s, else its area\'s, else one that is near', () => {
    const partOf = (page) => (KIDS.parts.find((part) => part.places.some((place) => place.s === `${page.list}/${page.id}`)) || {}).id;
    for (const page of PAGES) {
      const { id, area, kids } = page;
      expect([id, !kids || KIDS.parts.some((part) => part.id === kids)]).toEqual([id, true]);
      if (partOf(page) || area) expect([id, kids]).toEqual([id, partOf(page) || area.id]);
    }
    const linksOf = (page) => {
      const { container, unmount } = open(page);
      const links = within(container.querySelector('[aria-labelledby="tn-near"]')).getAllByRole('link').map((a) => a.getAttribute('href'));
      unmount();
      return links;
    };
    const lists = (kids) => ['/new-years-eve/drops', '/new-years-eve/fireworks', kids ? `/new-years-eve/kids#${kids}` : '/new-years-eve/kids', '/new-years-eve'];
    const inNoArea = PAGES.filter(({ area }) => !area);
    expect(inNoArea.some(({ kids }) => kids) && inNoArea.some(({ kids }) => !kids)).toBe(true);
    for (const page of inNoArea) expect([page.id, linksOf(page)]).toEqual([page.id, lists(page.kids)]);
    // A museum on Long Island that the page of Queens lists is with the children of Long Island.
    const elsewhere = PAGES.filter(({ area, kids }) => area && kids !== area.id);
    expect(elsewhere.length).toBeGreaterThan(0);
    for (const page of elsewhere) expect([page.id, linksOf(page)]).toEqual([page.id, [`/new-years-eve/${page.area.id}`, ...lists(page.kids)]]);
  });
});

describe('the page-view question', () => {
  const ConsentBanner = require('../components/ConsentBanner').default;
  const { consentBarHeld, holdConsentBar } = require('../lib/consentBarHold');
  const question = () => screen.queryByRole('dialog', { name: 'Analytics choice' });
  const button = () => screen.queryByRole('link', { name: 'Plan it with friends' });
  // As index.js has it: held from the boot, with the question after the page.
  const openAsked = (page, now) => {
    holdConsentBar(true);
    return open(page, now, React.createElement(React.StrictMode, null, React.createElement(NewYearsEveDrop), React.createElement(ConsentBanner)));
  };
  // jsdom lays nothing out, so a test says whether the top of the page is in the window.
  let watching;
  const inWindow = (...said) => act(() => watching.forEach(({ tell }) => tell(said.map((isIntersecting) => ({ isIntersecting })))));

  beforeEach(() => {
    window.localStorage.clear();
    watching = new Set();
    window.IntersectionObserver = class {
      constructor(tell) { this.tell = tell; }
      observe(target) { this.target = target; watching.add(this); }
      disconnect() { watching.delete(this); }
    };
  });
  afterEach(() => { delete window.IntersectionObserver; });

  test('waits while any of the hour, the place and the button to plan is in the window, and comes once they have left', () => {
    const { container } = openAsked(withNear);
    const [{ target }] = watching;
    expect(watching.size).toBe(1);
    expect([container.querySelector('.ed-facts'), button()].every((part) => target.contains(part))).toBe(true);
    expect(target.nextElementSibling).toBe(screen.getByRole('button', { name: 'Share this page' }));
    expect([question(), consentBarHeld()]).toEqual([null, true]);
    inWindow(true);
    expect(question()).toBeNull();
    inWindow(false);
    expect(question()).toBeInTheDocument();
    inWindow(true);
    expect(question()).toBeNull();
    // A fast scroll is told in one go, the latest last.
    inWindow(true, false);
    expect(question()).toBeInTheDocument();
    expect(window.localStorage.getItem('flock_analytics_consent')).toBeNull();
  });

  test('never shows while the page opens, not even for one frame', () => {
    const watch = new MutationObserver(() => {});
    watch.observe(document.body, { childList: true, subtree: true });
    const timesShown = () => watch.takeRecords().flatMap(({ addedNodes }) => [...addedNodes]).filter((node) => node.className === 'cb-wrap').length;
    openAsked(withNear);
    expect(timesShown()).toBe(0);
    inWindow(false);
    expect(timesShown()).toBe(1);
    watch.disconnect();
  });

  test('leaves the foot of the page room to scroll clear of it', () => {
    openAsked(withNear);
    inWindow(false);
    const [, padded] = question().querySelector('style').textContent.match(/#root:has\(([^)]+)\) \{ padding-bottom: var\(--cb-height, 0px\); \}/);
    expect(screen.getByRole('main').matches(padded)).toBe(true);
  });

  test('waits for the hour and the place of an event that is over, which has no button', () => {
    openAsked(PAGES.find((page) => page.e < '20:00'), '2027-01-01T01:00:00Z');
    expect([button(), watching.size, question()]).toEqual([null, 1, null]);
    inWindow(false);
    expect(question()).toBeInTheDocument();
  });

  test('comes at once at an address with no page, on the way to the list', () => {
    const real = window.location;
    delete window.location;
    window.location = { pathname: '/new-years-eve/drops/no-such-drop', replace: jest.fn() };
    try {
      openAsked({ list: 'drops', id: 'no-such-drop' });
      expect(window.location.replace).toHaveBeenCalledWith('/new-years-eve/drops');
      expect([watching.size, consentBarHeld()]).toEqual([0, false]);
      expect(question()).toBeInTheDocument();
    } finally {
      window.location = real;
    }
  });

  test('comes as it did in a browser that cannot say what is in the window', () => {
    delete window.IntersectionObserver;
    openAsked(withNear);
    expect(button()).toBeInTheDocument();
    expect(question()).toBeInTheDocument();
  });

  test('is let go when the page is left', () => {
    render(React.createElement(ConsentBanner));
    const { unmount } = open(withNear);
    inWindow(true);
    expect([question(), consentBarHeld()]).toEqual([null, true]);
    unmount();
    expect([watching.size, consentBarHeld()]).toEqual([0, false]);
    expect(question()).toBeInTheDocument();
  });

  test('is held back at the boot, before the page has loaded, and on none of the lists', () => {
    jest.doMock('react-dom/client', () => ({ createRoot: () => ({ render: () => {} }) }));
    const heldAt = (address) => {
      window.history.pushState(null, '', address);
      let held;
      jest.isolateModules(() => {
        require('../index');
        held = require('../lib/consentBarHold').consentBarHeld();
      });
      return held;
    };
    const pages = [withNear, PAGES.find(({ list }) => list === 'fireworks')].map(pageOf);
    expect(pages.filter((address) => heldAt(address))).toEqual(pages);
    const lists = ['/new-years-eve', '/new-years-eve/drops', '/new-years-eve/fireworks', '/new-years-eve/kids', '/new-years-eve/lehigh-valley'];
    expect(lists.filter((address) => heldAt(address))).toEqual([]);
    jest.dontMock('react-dom/client');
  });
});

describe('what a search engine is told', () => {
  const events = PAGES.map((page) => ({ page, event: eventOf(page, 'https://www.flockcorp.com') }));

  test('each is one event with its hour, its street and its picture', () => {
    for (const { page, event } of events) {
      expect([page.id, event.name, event.location.address.streetAddress, `${event.location.address.addressLocality}, ${event.location.address.addressRegion}`]).toEqual([page.id, page.h, page.spot, page.t]);
      const starts = startOf(page);
      expect([page.id, event.startDate]).toEqual([page.id, `${starts < '06:00' ? '2027-01-01' : '2026-12-31'}T${starts}:00-05:00`]);
      expect(event.image).toEqual([`https://www.flockcorp.com/cards/${page.list}/${page.id}.jpg?v=${page.v}`]);
    }
  });

  test('it ends at the last hour on its program, and one with a single hour names no end', () => {
    const endOf = (id) => events.find(({ page }) => page.id === id).event.endDate;
    expect(endOf('red-lion-lion-raise')).toBe('2027-01-01T00:00:00-05:00');
    expect(endOf('hammonton-blueberry-drop')).toBe('2027-01-01T00:30:00-05:00');
    expect(endOf('berlin-ball-drop')).toBe('2026-12-31T19:00:00-05:00');
    expect(endOf('tropicana-balloon-drop-atlantic-city')).toBeUndefined();
    const ending = events.filter(({ event }) => event.endDate);
    expect(ending.length).toBeGreaterThan(110);
    for (const { page, event } of ending) {
      const hour = event.endDate.slice(11, 16);
      expect([page.id, event.endDate > event.startDate, [page.falls, ...page.hours.map(([at]) => at)].includes(hour)]).toEqual([page.id, true, true]);
    }
  });

  test('the price is a number, and nothing is said of one nobody prints', () => {
    const priced = events.filter(({ page }) => page.p && !page.full);
    expect(priced.length).toBeGreaterThan(10);
    for (const { page, event } of priced) {
      expect([page.id, event.offers.price, event.isAccessibleForFree]).toEqual([page.id, page.p === 'Free' ? 0 : Number(page.p.match(/\d+(\.\d+)?/)[0]), page.p === 'Free']);
    }
    for (const { page, event } of events.filter(({ page: { p } }) => !p)) expect([page.id, event.offers, event.isAccessibleForFree]).toEqual([page.id, undefined, undefined]);
  });

  test('one that is sold out is offered to nobody', () => {
    const sold = events.filter(({ page }) => page.full);
    expect(sold.length).toBeGreaterThan(0);
    for (const { page, event } of sold) {
      expect([page.id, event.offers]).toEqual([page.id, { '@type': 'Offer', url: page.u, availability: 'https://schema.org/SoldOut' }]);
      expect(event).not.toHaveProperty('isAccessibleForFree');
    }
  });

  test('whoever runs it is named, as an organization with a name of its own', () => {
    const hosted = events.filter(({ page }) => page.by);
    expect(hosted.length).toBeGreaterThan(50);
    for (const { page, event } of hosted) {
      const names = event.organizer.map(({ name }) => name);
      expect([page.id, names]).toEqual([page.id, [].concat(page.by)]);
      expect([page.id, names.filter((name) => !/^[A-Z]/.test(name) || name.length > 60 || /,| and the /.test(name))]).toEqual([page.id, []]);
    }
    expect(events.filter(({ page, event }) => !page.by && 'organizer' in event)).toEqual([]);
  });

  test('it is in the page as it is served', () => {
    const { container } = open(withNear);
    const tag = container.querySelector('script[type="application/ld+json"]');
    expect(JSON.parse(tag.textContent)).toEqual(eventOf(withNear, 'https://www.flockcorp.com'));
    expect(tag.textContent).not.toContain('<');
  });
});

describe('where the pages live', () => {
  test('on the website only, each written out and in the sitemap', () => {
    const src = read('src', 'index.js');
    for (const list of ['drops', 'fireworks']) expect(src).toContain(`test: (p) => p.startsWith('/new-years-eve/${list}/') && !isNativeShell,`);
    const { PRERENDER } = require('../../scripts/build-cloudflare.js');
    const sitemap = read('public', 'sitemap.xml');
    for (const page of PAGES) {
      expect([page.id, sitemap.includes(`<loc>https://www.flockcorp.com${pageOf(page)}</loc>`), PRERENDER.some(({ route }) => route === pageOf(page))]).toEqual([page.id, true, true]);
    }
    expect(sitemap.match(/\/new-years-eve\/(drops|fireworks)\//g)).toHaveLength(PAGES.length);
    expect(read('cloudflare', '_headers')).toContain('\n/new-years-eve/:list/:drop\n  Link: <https://www.flockcorp.com/new-years-eve/:list/:drop>; rel="canonical"\n  Cache-Control: public, max-age=0, must-revalidate\n');
  });

  test('the iPhone app is built without their pictures', () => {
    const steps = fs.readFileSync(path.join(FRONTEND, '..', 'codemagic.yaml'), 'utf8').match(/npx cap sync ios/g);
    const without = fs.readFileSync(path.join(FRONTEND, '..', 'codemagic.yaml'), 'utf8').match(/rm -rf build\/screenshots build\/cards build\/art\/drops build\/art\/day build\/art\/winter\r?\n\s+npx cap sync ios/g);
    expect(without).toHaveLength(steps.length);
    const app = ['App.js', 'screens', 'components'].map((name) => path.join(FRONTEND, 'src', name));
    const files = (at) => (fs.statSync(at).isDirectory() ? fs.readdirSync(at).flatMap((name) => files(path.join(at, name))) : [at]);
    expect(app.flatMap(files).filter((file) => /\.jsx?$/.test(file) && /['"`(]\/(art\/(drops|day|winter)|cards)\//.test(fs.readFileSync(file, 'utf8')))).toEqual([]);
  });
});
