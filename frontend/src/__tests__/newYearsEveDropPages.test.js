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
const { dropHead, eventOf, pageOf, planHref, wordsFor } = require('../website/newYearsEveList');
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
const open = (page, now = BEFORE) => {
  jest.useFakeTimers('modern');
  jest.setSystemTime(new Date(now));
  window.history.pushState(null, '', pageOf(page));
  return render(React.createElement(NewYearsEveDrop));
};
const fact = (container, name) => {
  const row = [...container.querySelectorAll('.ed-facts > div')].find((div) => div.querySelector('dt').textContent === name);
  return row && loose(row.querySelector('dd').textContent);
};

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
      expect([page.id, screen.getByRole('heading', { level: 1 }).textContent, fact(container, 'Price')]).toEqual([page.id, page.h, page.p]);
      expect([page.id, container.querySelectorAll('.ed-hour').length]).toEqual([page.id, page.hours.length > 1 ? page.hours.length : 0]);
      unmount();
    }
  });

  test('a show names no thing of its own, and a picture is called what it shows', () => {
    const alt = () => document.head.querySelector('meta[property="og:image:alt"]').getAttribute('content');
    const show = PAGES.find((page) => page.list === 'fireworks' && !page.a.startsWith('drone'));
    const first = open(show);
    expect([fact(first.container, 'What'), fact(first.container, 'Begins')]).toEqual([undefined, hourText(show.falls)]);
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

  test('a map is asked for what it can find', () => {
    const hard = PAGES.find((page) => page.m);
    const { container } = open(hard);
    const links = [...container.querySelectorAll('.ed-maps a')].map((a) => decodeURIComponent(a.getAttribute('href')));
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expect(link).toContain(hard.m);
    expect(fact(container, 'Where')).toContain(`${hard.spot}, ${hard.t}`);
    for (const { id, m } of PAGES) expect([id, m === undefined || (m.length > 8 && /, [A-Z]{2}$/.test(m))]).toEqual([id, true]);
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
    expect(screen.queryByText('This one is over for this year.')).toBeNull();
    before.unmount();
    open(early, '2027-01-01T01:00:00Z');
    expect(screen.queryByRole('link', { name: 'Plan it with friends' })).toBeNull();
    expect(screen.getByText('This one is over for this year.')).toBeInTheDocument();
    cleanup();
    open(withNear, '2027-01-01T01:00:00Z');
    expect(screen.getByRole('link', { name: 'Plan it with friends' })).toBeInTheDocument();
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

  test('leads to its area and to every list', () => {
    const { container } = open(withNear);
    const links = within(container.querySelector('[aria-labelledby="tn-near"]')).getAllByRole('link').map((a) => a.getAttribute('href'));
    expect(links).toEqual([...(withNear.area ? [`/new-years-eve/${withNear.area.id}`] : []), '/new-years-eve/drops', '/new-years-eve/fireworks', '/new-years-eve/kids', '/new-years-eve']);
    for (const { id, area } of PAGES) expect([id, !area || EVE.areas.some((a) => a.id === area.id)]).toEqual([id, true]);
  });
});

describe('what a search engine is told', () => {
  const events = PAGES.map((page) => ({ page, event: eventOf(page, 'https://www.flockcorp.com') }));

  test('each is one event with its hour, its street and its picture', () => {
    for (const { page, event } of events) {
      expect([page.id, event.name, event.location.address.streetAddress, `${event.location.address.addressLocality}, ${event.location.address.addressRegion}`]).toEqual([page.id, page.h, page.spot, page.t]);
      expect([page.id, event.startDate]).toEqual([page.id, `${page.at < '06:00' ? '2027-01-01' : '2026-12-31'}T${page.at}:00-05:00`]);
      expect(event.image).toEqual([`https://www.flockcorp.com/cards/${page.list}/${page.id}.jpg?v=${page.v}`]);
    }
  });

  test('the price is a number, and nothing is said of one nobody prints', () => {
    const priced = events.filter(({ page }) => page.p);
    expect(priced.length).toBeGreaterThan(10);
    for (const { page, event } of priced) {
      expect([page.id, event.offers.price, event.isAccessibleForFree]).toEqual([page.id, page.p === 'Free' ? 0 : Number(page.p.match(/\d+(\.\d+)?/)[0]), page.p === 'Free']);
    }
    for (const { page, event } of events.filter(({ page: { p } }) => !p)) expect([page.id, event.offers, event.isAccessibleForFree]).toEqual([page.id, undefined, undefined]);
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
    const without = fs.readFileSync(path.join(FRONTEND, '..', 'codemagic.yaml'), 'utf8').match(/rm -rf build\/screenshots build\/cards build\/art\/drops\r?\n\s+npx cap sync ios/g);
    expect(without).toHaveLength(steps.length);
    const app = ['App.js', 'screens', 'components'].map((name) => path.join(FRONTEND, 'src', name));
    const files = (at) => (fs.statSync(at).isDirectory() ? fs.readdirSync(at).flatMap((name) => files(path.join(at, name))) : [at]);
    expect(app.flatMap(files).filter((file) => /\.jsx?$/.test(file) && /['"`(]\/(art\/drops|cards)\//.test(fs.readFileSync(file, 'utf8')))).toEqual([]);
  });
});
