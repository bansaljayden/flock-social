/** A plan started on the website with no account: the page at /start. */
import React from 'react';
import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react';
import StartPlan from '../website/StartPlan';
import { keepPlanPlace, keptPlanPlace, bindPlanPlace } from '../lib/planLink';
import { startedPlansAhead } from '../lib/guestLink';
import { keepPicks, keptPicks } from '../website/keptPicks';

jest.mock('../components/ui/BirdieBird', () => ({
  __esModule: true,
  default: () => null,
  BirdieStill: () => null,
  BirdNote: () => null,
  WARM_BIRD: {},
  BIRDIE: {},
}));

const fs = require('fs');
const path = require('path');

const FRONTEND = path.join(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(FRONTEND, ...p), 'utf8').replace(/\r\n/g, '\n');

// Built, never written out: a link token the length the server mints, and two guest tokens.
const LINK = 'a'.repeat(24);
const uuid = (d) => [d.repeat(8), d.repeat(4), `4${d.repeat(3)}`, `8${d.repeat(3)}`, d.repeat(12)].join('-');
const FIRST = uuid('1');
const SECOND = uuid('2');
const PLACE = `ChIJ${'p'.repeat(23)}`;

const reply = (status, body) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });
const made = (guestToken = FIRST) => ({
  token: LINK,
  url: `https://flockcorp.com/w/${LINK}`,
  guestToken,
  flock: { name: 'Dinner Friday', when: null, chosenVenue: null, status: 'planning' },
  host: 'Sam',
  unclaimed: true,
});

const realLocation = window.location;
let realCrypto;
let minted;
let assign;

// Every POST /api/guest the page sent, as the body it carried.
let sent;
const serve = (answers, venue = null, more = {}) => {
  let n = 0;
  global.fetch = jest.fn((url, opts = {}) => {
    if (String(url).includes('/api/venues/public-name/')) return venue ? reply(200, { name: venue, ...more }) : reply(404, {});
    expect(String(url).endsWith('/api/guest')).toBe(true);
    expect(opts.method).toBe('POST');
    sent.push(JSON.parse(opts.body));
    const answer = answers[Math.min(n, answers.length - 1)];
    n += 1;
    return answer();
  });
};

// The first `times` requests for the kept place's name are lost.
const loseName = (times) => {
  const answer = global.fetch;
  let left = times;
  global.fetch = jest.fn((url, opts) => {
    if (!String(url).includes('/api/venues/public-name/') || left === 0) return answer(url, opts);
    left -= 1;
    return Promise.reject(new TypeError('Failed to fetch'));
  });
};
const nameAsks = () => global.fetch.mock.calls.filter(([url]) => String(url).includes('/api/venues/public-name/')).length;

// Tomorrow at 8 PM on this machine's clock, which is what the two chips below add up to.
const tomorrowAtEight = () => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 20, 0, 0, 0).toISOString();
};

const fill = ({ title = 'Dinner Friday', name = 'Sam', where } = {}) => {
  fireEvent.change(screen.getByLabelText('What is the plan?'), { target: { value: title } });
  fireEvent.click(screen.getByRole('button', { name: 'Tomorrow' }));
  fireEvent.click(screen.getByRole('button', { name: '8 PM' }));
  if (where !== undefined) fireEvent.change(screen.getByLabelText('Where'), { target: { value: where } });
  fireEvent.change(screen.getByLabelText('Your first name'), { target: { value: name } });
};
const send = () => fireEvent.click(screen.getByRole('button', { name: 'Get the link' }));
// Where the tab keeps the identity of a send that has no plan yet.
const HELD = 'flock_start_guest';
const problem = () => screen.getByRole('alert').textContent;
const TRY_AGAIN = 'That did not go through. Try again.';
const LOST = 'That did not go through. Check your connection and try again.';
const lost = () => Promise.reject(new TypeError('Failed to fetch'));
// The page restored from the back/forward cache, as Back from the guest page restores it.
const comeBack = () => {
  const shown = new Event('pageshow');
  shown.persisted = true;
  act(() => { window.dispatchEvent(shown); });
};
const readout = () => screen.getByRole('group', { name: /^When/ }).querySelector('.gi-when-at').textContent;
const readoutOf = (at) => at.toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const keyOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

beforeEach(() => {
  sent = [];
  minted = [FIRST, SECOND];
  realCrypto = Object.getOwnPropertyDescriptor(window, 'crypto');
  Object.defineProperty(window, 'crypto', { configurable: true, value: { randomUUID: jest.fn(() => minted.shift()) } });
  assign = jest.fn();
  delete window.location;
  window.location = { href: 'https://flockcorp.com/start', origin: 'https://flockcorp.com', pathname: '/start', search: '', hash: '', assign };
});

afterEach(() => {
  window.location = realLocation;
  if (realCrypto) Object.defineProperty(window, 'crypto', realCrypto);
  else delete window.crypto;
  localStorage.clear();
  sessionStorage.clear();
  document.head.querySelectorAll('meta[name="robots"]').forEach((m) => m.remove());
});

describe('the page', () => {
  test('four fields in order and one filled button', () => {
    serve([() => reply(201, made())]);
    const { container } = render(React.createElement(StartPlan));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Start a plan');

    const plan = screen.getByLabelText('What is the plan?');
    const when = screen.getByRole('group', { name: /^When/ });
    const where = screen.getByLabelText('Where');
    const name = screen.getByLabelText('Your first name');
    expect(plan.getAttribute('placeholder')).toBe('Dinner Friday');
    expect(where.getAttribute('placeholder')).toBe('Optional');
    const order = [plan, when, where, name].map((el) => [...container.querySelectorAll('input, [role="group"]')].indexOf(el));
    expect(order.every((n) => n >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);

    // The app's own day and hour chips, and its two pickers.
    for (const chip of ['Tonight', 'Tomorrow', 'This Weekend', 'Next Week', '7 PM', '8 PM', '9 PM', '10 PM', '11 PM']) {
      expect(when.contains(screen.getByRole('button', { name: chip }))).toBe(true);
    }
    expect(when.contains(screen.getByLabelText('Pick another day'))).toBe(true);
    expect(when.contains(screen.getByLabelText('Pick another time'))).toBe(true);

    expect([...container.querySelectorAll('button[type="submit"]')].map((b) => b.textContent)).toEqual(['Get the link']);
    expect(container.querySelectorAll('.gi-btn-strong')).toHaveLength(1);
    expect(document.title).toBe('Hangout planner for friends, no account needed | Flock');
    expect(document.head.querySelector('meta[name="robots"]')).toBeNull();
    // Nothing is asked of the server, and no identity is minted, until the button.
    expect(global.fetch).not.toHaveBeenCalled();
    expect(window.crypto.randomUUID).not.toHaveBeenCalled();
    expect(problem()).toBe('');
  });

  test('the day and hour picked read back beside the label, from the app\'s own resolver', () => {
    serve([() => reply(201, made())]);
    render(React.createElement(StartPlan));
    fireEvent.click(screen.getByRole('button', { name: 'Tomorrow' }));
    fireEvent.click(screen.getByRole('button', { name: '8 PM' }));
    const at = new Date(tomorrowAtEight());
    expect(screen.getByRole('group', { name: /^When/ }).querySelector('.gi-when-at').textContent)
      .toBe(at.toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }));
    const src = read('src', 'website', 'StartPlan.js');
    expect(src).toMatch(/^import \{[^}]*\bresolveEventTime\b[^}]*\} from '\.\.\/lib\/planTime';/m);
    expect(src).toContain("import { AnotherTime, ChoiceChip, FLOCK_DAY_CHOICES } from '../components/ui/FormBits';");
    expect(read('src', 'App.js')).toMatch(/^import \{ [\w, ]*\bresolveEventTime\b[\w, ]* \} from '\.\/lib\/planTime';/m);
    expect(read('src', 'App.js')).not.toMatch(/const resolveEventTime = /);
  });

  test('a day from the date picker is the day sent', async () => {
    serve([() => reply(201, made())]);
    render(React.createElement(StartPlan));
    fill();
    const now = new Date();
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 10, 20, 0, 0, 0);
    const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
    fireEvent.change(screen.getByLabelText('Pick another day'), { target: { value: key } });
    expect(screen.getByRole('button', { name: 'Tomorrow' }).getAttribute('aria-pressed')).toBe('false');
    send();
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(sent[0].eventTime).toBe(day.toISOString());
  });
});

test('a day outside the ones a plan can be on is said, not dropped, until a day that works is picked', () => {
  serve([() => reply(201, made())]);
  render(React.createElement(StartPlan));
  const now = new Date();
  const keyOn = (n) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + n);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const pick = (n) => fireEvent.change(screen.getByLabelText('Pick another day'), { target: { value: keyOn(n) } });
  const before = document.querySelector('.gi-when-at').textContent;
  pick(-1);
  expect(screen.getByText('That day has passed.').getAttribute('aria-live')).toBe('polite');
  expect(document.querySelector('.gi-when-at').textContent).toBe(before);
  pick(5);
  expect(screen.queryByText('That day has passed.')).toBeNull();
  pick(200);
  expect(screen.getByText(/^Pick a day by \w{3}, \w{3} \d{1,2}\.$/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Tomorrow' }));
  expect(screen.queryByText(/^Pick a day by/)).toBeNull();
});

test('what the footer leads to opens beside the form', () => {
  render(React.createElement(StartPlan));
  for (const name of ['Privacy', 'Terms']) expect(screen.getByRole('link', { name })).toHaveAttribute('target', '_blank');
});

describe('a good submit', () => {
  test('posts the plan, keeps the identity under the guest key, and opens the guest page', async () => {
    serve([() => reply(201, made())]);
    render(React.createElement(StartPlan));
    fill({ title: '  Dinner Friday ', name: ' Sam ' });
    send();
    await waitFor(() => expect(assign).toHaveBeenCalledWith(`/w/${LINK}`));
    expect(sent).toEqual([{ name: 'Sam', title: 'Dinner Friday', eventTime: tomorrowAtEight(), guestToken: FIRST }]);
    // host: the guest page knows this browser started the plan before the server says so.
    expect(JSON.parse(localStorage.getItem(`flock_guest_${LINK}`))).toEqual({
      guestToken: FIRST, name: 'Sam', status: 'in', host: true, plan: { title: 'Dinner Friday', when: tomorrowAtEight() },
    });
    expect(window.crypto.randomUUID).toHaveBeenCalledTimes(1);
    // /w/, never /i/: the iPhone app claims /i/ and cannot answer a plan no account has kept.
    expect(assign.mock.calls.map(([to]) => to)).toEqual([`/w/${LINK}`]);
  });

  test('hands the guest page the place too, so it asks the server who this is once', async () => {
    const plan = { name: 'Dinner Friday', when: tomorrowAtEight(), chosenVenue: 'Kome', status: 'planning' };
    serve([() => reply(201, { ...made(), flock: plan })]);
    const { unmount } = render(React.createElement(StartPlan));
    fill({ where: 'Kome' });
    send();
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    unmount();
    const asked = [];
    const people = [{ name: 'Sam', rsvp: 'in', kind: 'guest' }];
    global.fetch = jest.fn((url) => {
      if (!String(url).endsWith('/me')) return reply(200, { ...made(), flock: plan, people, going: 1, venues: [{ venue_name: 'Kome', votes: 1 }], budget: null, reconfirm: null });
      asked.push(url);
      return new Promise((done) => { setTimeout(() => done(reply(200, { name: 'Sam', status: 'in', isHost: true, vote: 'Kome' })), 20); });
    });
    window.location.pathname = `/w/${LINK}`;
    render(React.createElement(require('../website/GuestInvite').default));
    await screen.findByRole('heading', { level: 1, name: 'Dinner Friday' });
    await waitFor(() => expect(asked.length).toBeGreaterThan(0));
    await act(async () => { await new Promise((done) => { setTimeout(done, 50); }); });
    expect(asked).toHaveLength(1);
  });

  test('is then over the heading here, and what was picked on the lists for it is let go', async () => {
    keepPicks('eve', [{ n: 'A pub', t: 'Easton, PA', at: '20:00' }]);
    serve([() => reply(201, made())]);
    const { unmount } = render(React.createElement(StartPlan));
    expect(screen.queryByRole('link', { name: /^Your plan/ })).toBeNull();
    fill();
    send();
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(keptPicks('eve')).toEqual([]);
    unmount();
    render(React.createElement(StartPlan));
    expect(screen.getByRole('link', { name: 'Your plan: Dinner Friday' }).getAttribute('href')).toBe(`/w/${LINK}`);
  });

  test('of the plans started here the next two are named, until the morning after', () => {
    const mark = (token, value) => localStorage.setItem(`flock_guest_${token}`, typeof value === 'string' ? value : JSON.stringify(value));
    const at = (hours) => new Date(Date.now() + hours * 3600000).toISOString();
    const hosted = (title, hours) => ({ guestToken: FIRST, host: true, plan: { title, when: at(hours) } });
    mark('third', hosted('Bowling', 200));
    mark('first', hosted('Dinner', 2));
    mark('second', hosted('Trivia', 30));
    mark('lastnight', hosted('Cinema', -9));
    mark('lastweek', hosted('Skating', -170));
    mark('friends', { ...hosted('Not mine', 1), host: undefined });
    mark('claimed', { host: true });
    mark('broken', '{');
    localStorage.setItem('flock_other', '1');
    expect(startedPlansAhead().map(({ token, title }) => [token, title])).toEqual([['lastnight', 'Cinema'], ['first', 'Dinner']]);
  });

  test('coming back to the page with Back, the button answers with the same plan', async () => {
    serve([() => reply(201, made()), () => reply(201, made(SECOND))]);
    render(React.createElement(StartPlan));
    fill();
    send();
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: 'Getting the link' })).toBeTruthy();
    comeBack();
    send();
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(2));
    expect(assign.mock.calls.map(([to]) => to)).toEqual([`/w/${LINK}`, `/w/${LINK}`]);
    // The plan is already made, so nothing more is asked of the server.
    expect(sent.map((b) => b.guestToken)).toEqual([FIRST]);
  });

  test('coming back after calling the plan off, the button starts another', async () => {
    const other = 'b'.repeat(24);
    serve([() => reply(201, made()), () => reply(201, { ...made(SECOND), token: other })]);
    render(React.createElement(StartPlan));
    fill();
    send();
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    // The guest page takes `plan` off the mark once the plan is closed.
    const { plan, ...closed } = JSON.parse(localStorage.getItem(`flock_guest_${LINK}`));
    expect(plan.title).toBe('Dinner Friday');
    localStorage.setItem(`flock_guest_${LINK}`, JSON.stringify(closed));
    comeBack();
    send();
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(2));
    expect(assign.mock.calls.map(([to]) => to)).toEqual([`/w/${LINK}`, `/w/${other}`]);
    expect(sent.map((b) => b.guestToken)).toEqual([FIRST, SECOND]);
  });

  test('a place typed in goes as its name alone', async () => {
    serve([() => reply(201, made())]);
    render(React.createElement(StartPlan));
    fill({ where: ' The Bookstore ' });
    send();
    await waitFor(() => expect(assign).toHaveBeenCalledWith(`/w/${LINK}`));
    expect(sent[0].venue).toEqual({ name: 'The Bookstore' });
  });

  test('a place kept on a venue\'s page fills the box and goes with its id, then is forgotten', async () => {
    keepPlanPlace(PLACE);
    serve([() => reply(201, made())], 'Copper Finch');
    render(React.createElement(StartPlan));
    await waitFor(() => expect(screen.getByLabelText('Where').value).toBe('Copper Finch'));
    expect(String(global.fetch.mock.calls[0][0]).endsWith(`/api/venues/public-name/${PLACE}`)).toBe(true);
    fill();
    send();
    await waitFor(() => expect(assign).toHaveBeenCalledWith(`/w/${LINK}`));
    expect(sent).toEqual([{
      name: 'Sam', title: 'Dinner Friday', eventTime: tomorrowAtEight(), guestToken: FIRST,
      venue: { placeId: PLACE, name: 'Copper Finch' },
    }]);
    expect(keptPlanPlace()).toBeNull();
  });

  describe('from a cafe\'s page', () => {
    afterEach(() => jest.useRealTimers());
    const openAt = async (h, min = 0) => {
      jest.useFakeTimers('modern');
      jest.setSystemTime(new Date(2026, 11, 23, h, min));
      keepPlanPlace(PLACE);
      serve([() => reply(201, made())], 'Corner Roasters', { daytime: true });
      render(React.createElement(StartPlan));
    };
    const pressed = (name) => screen.getByRole('button', { name }).getAttribute('aria-pressed');

    test('a games place gets the afternoon and early evening, and the day reads Today', async () => {
      jest.useFakeTimers('modern');
      jest.setSystemTime(new Date(2026, 11, 23, 12, 0));
      keepPlanPlace(PLACE);
      serve([() => reply(201, made())], 'Lane Nine Axe Throwing', { afternoon: true });
      render(React.createElement(StartPlan));
      await waitFor(() => expect(pressed('6 PM')).toBe('true'));
      expect(pressed('Today')).toBe('true');
      for (const hour of ['1 PM', '3 PM', '5 PM', '7 PM']) expect(pressed(hour)).toBe('false');
      for (const gone of ['Tonight', '9 AM', '9 PM', '11 PM']) expect(screen.queryByRole('button', { name: gone })).toBeNull();
      expect(screen.getByLabelText('What is the plan?').getAttribute('placeholder')).toBe('Birthday Saturday');
    });

    test('the hours are a cafe\'s and the day reads Today', async () => {
      await openAt(8);
      await waitFor(() => expect(pressed('11 AM')).toBe('true'));
      expect(pressed('Today')).toBe('true');
      for (const hour of ['9 AM', '10 AM', '1 PM', '3 PM']) expect(pressed(hour)).toBe('false');
      for (const gone of ['Tonight', '7 PM', '9 PM', '11 PM']) expect(screen.queryByRole('button', { name: gone })).toBeNull();
      expect(screen.getByLabelText('What is the plan?').getAttribute('placeholder')).toBe('Coffee Saturday');
    });

    test('an hour already gone gives way to the next one, and an evening to tomorrow', async () => {
      await openAt(11, 30);
      await waitFor(() => expect(pressed('1 PM')).toBe('true'));
      expect(pressed('Today')).toBe('true');
      cleanup();
      jest.useRealTimers();
      await openAt(18);
      await waitFor(() => expect(pressed('11 AM')).toBe('true'));
      expect(pressed('Tomorrow')).toBe('true');
    });

    test('a time picked before the venue answered stays picked', async () => {
      await openAt(8);
      fireEvent.click(screen.getByRole('button', { name: 'Tomorrow' }));
      fireEvent.click(screen.getByRole('button', { name: '8 PM' }));
      await waitFor(() => expect(screen.getByRole('button', { name: '9 AM' })).toBeTruthy());
      expect(pressed('8 PM')).toBe('true');
      expect(pressed('Tomorrow')).toBe('true');
    });
  });

  test('typing another place over the kept one sends no id and leaves the kept place alone', async () => {
    keepPlanPlace(PLACE);
    serve([() => reply(201, made())], 'Copper Finch');
    render(React.createElement(StartPlan));
    await waitFor(() => expect(screen.getByLabelText('Where').value).toBe('Copper Finch'));
    fill({ where: 'My place' });
    send();
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(sent[0].venue).toEqual({ name: 'My place' });
    expect(keptPlanPlace()).toBe(PLACE);
  });

  test('the kept place typed in other capitals goes with its id, in the words it was typed in', async () => {
    keepPlanPlace(PLACE);
    serve([() => reply(201, made())], 'Copper Finch');
    render(React.createElement(StartPlan));
    await waitFor(() => expect(screen.getByLabelText('Where').value).toBe('Copper Finch'));
    fill({ where: 'copper  FINCH' });
    send();
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(sent[0].venue).toEqual({ placeId: PLACE, name: 'copper  FINCH' });
    expect(keptPlanPlace()).toBeNull();
  });

  describe('when the kept place\'s name does not load at first', () => {
    beforeEach(() => jest.useFakeTimers('modern'));
    afterEach(() => jest.useRealTimers());
    const openLosing = async (times, name = 'Copper Finch', more = {}, answers = [() => reply(201, made())]) => {
      keepPlanPlace(PLACE);
      serve(answers, name, more);
      loseName(times);
      const page = render(React.createElement(StartPlan));
      await act(async () => {});
      return page;
    };
    const wait = (ms) => act(async () => { jest.advanceTimersByTime(ms); });
    const where = () => screen.getByLabelText('Where').value;

    test('the second request gives what was typed meanwhile its id, and leaves the words alone', async () => {
      await openLosing(1);
      fill({ where: 'copper finch' });
      expect(nameAsks()).toBe(1);
      await wait(2000);
      expect(nameAsks()).toBe(2);
      expect(where()).toBe('copper finch');
      send();
      await act(async () => {});
      expect(sent[0].venue).toEqual({ placeId: PLACE, name: 'copper finch' });
    });

    test('the third fills an empty box, and there is no fourth', async () => {
      await openLosing(2);
      await wait(2000);
      expect(where()).toBe('');
      await wait(4000);
      expect([where(), nameAsks()]).toEqual(['Copper Finch', 3]);
      cleanup();
      await openLosing(9);
      for (let i = 0; i < 10; i += 1) await wait(6000);
      expect([where(), nameAsks()]).toEqual(['', 3]);
    });

    test('a place typed meanwhile that is somewhere else keeps its words, its hours and no id', async () => {
      await openLosing(1, 'Juniper Beans', { daytime: true });
      fireEvent.change(screen.getByLabelText('Where'), { target: { value: 'Kome' } });
      const hours = readout();
      await wait(2000);
      expect(nameAsks()).toBe(2);
      expect([where(), readout()]).toEqual(['Kome', hours]);
      expect(screen.queryByRole('button', { name: '9 AM' })).toBeNull();
      fill();
      send();
      await act(async () => {});
      expect(sent[0].venue).toEqual({ name: 'Kome' });
    });

    test('a plan sent before the name came is the same plan when it is sent again', async () => {
      await openLosing(1, 'Copper Finch', {}, [lost, () => reply(201, made())]);
      fill({ where: 'Copper Finch' });
      send();
      await act(async () => {});
      expect(problem()).toBe(LOST);
      await wait(2000);
      send();
      await act(async () => {});
      expect(sent).toHaveLength(2);
      expect(sent[1]).toEqual(sent[0]);
    });

    test('nothing is asked once the page is left', async () => {
      const page = await openLosing(1);
      page.unmount();
      await wait(60000);
      expect(nameAsks()).toBe(1);
    });
  });

  test('a kept place with no name on Flock, or one an account already took, fills nothing', async () => {
    keepPlanPlace(PLACE);
    serve([() => reply(201, made())]);
    const first = render(React.createElement(StartPlan));
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1));
    fill();
    send();
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(sent[0]).not.toHaveProperty('venue');
    expect(keptPlanPlace()).toBe(PLACE);
    first.unmount();

    bindPlanPlace(7);
    serve([() => reply(201, made())], 'Copper Finch');
    render(React.createElement(StartPlan));
    await Promise.resolve();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Where').value).toBe('');
  });
});

describe('a send that does not make a plan', () => {
  const typed = () => [
    screen.getByLabelText('What is the plan?').value,
    screen.getByLabelText('Where').value,
    screen.getByLabelText('Your first name').value,
    screen.getByRole('button', { name: 'Tomorrow' }).getAttribute('aria-pressed'),
    screen.getByRole('button', { name: '8 PM' }).getAttribute('aria-pressed'),
  ];
  const KEPT = ['Dinner Friday', 'Kome', 'Sam', 'true', 'true'];

  test('a 400 shows the server\'s sentence, keeps what was typed, and the retry is the same identity', async () => {
    const said = 'A plan name cannot have a link, a handle or a phone number in it';
    serve([() => reply(400, { error: said }), () => reply(201, made())]);
    render(React.createElement(StartPlan));
    fill({ where: 'Kome' });
    send();
    await waitFor(() => expect(problem()).toBe(said));
    expect(typed()).toEqual(KEPT);
    expect(assign).not.toHaveBeenCalled();
    expect(localStorage.getItem(`flock_guest_${LINK}`)).toBeNull();

    send();
    await waitFor(() => expect(assign).toHaveBeenCalledWith(`/w/${LINK}`));
    expect(sent.map((b) => b.guestToken)).toEqual([FIRST, FIRST]);
    expect(window.crypto.randomUUID).toHaveBeenCalledTimes(1);
  });

  test('a 429 shows the server\'s sentence as it came', async () => {
    const said = '5 plans have been started from this connection in the last hour. You can start another in 12 minutes.';
    serve([() => reply(429, { error: said, retryAfterSeconds: 720, resetsAt: '2026-12-22T20:00:00.000Z' }), () => reply(201, made())]);
    render(React.createElement(StartPlan));
    fill({ where: 'Kome' });
    send();
    await waitFor(() => expect(problem()).toBe(said));
    expect(typed()).toEqual(KEPT);
    send();
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(sent.map((b) => b.guestToken)).toEqual([FIRST, FIRST]);
  });

  test('a send that never got an answer keeps everything and offers the button again', async () => {
    serve([() => Promise.reject(new TypeError('Failed to fetch')), () => reply(200, made())]);
    render(React.createElement(StartPlan));
    fill({ where: 'Kome' });
    send();
    expect(screen.getByRole('button', { name: 'Getting the link' }).getAttribute('aria-disabled')).toBe('true');
    await waitFor(() => expect(problem()).toBe('That did not go through. Check your connection and try again.'));
    expect(typed()).toEqual(KEPT);
    expect(screen.getByRole('button', { name: 'Get the link' }).getAttribute('aria-disabled')).toBe('false');

    // The first one may have been saved, so the second is the same person and the same plan.
    send();
    await waitFor(() => expect(assign).toHaveBeenCalledWith(`/w/${LINK}`));
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[1].guestToken).toBe(FIRST);
    expect(JSON.parse(localStorage.getItem(`flock_guest_${LINK}`)).guestToken).toBe(FIRST);
  });

  test('a 409 says to try again, never to reload, and the next send starts from a new identity', async () => {
    const said = 'That did not go through. Reload the page and start again.';
    serve([() => reply(409, { error: said }), () => reply(201, made(SECOND))]);
    render(React.createElement(StartPlan));
    fill({ where: 'Kome' });
    send();
    await waitFor(() => expect(problem()).toBe(TRY_AGAIN));
    expect(document.body.textContent).not.toMatch(/reload/i);
    expect(typed()).toEqual(KEPT);
    send();
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(sent.map((b) => b.guestToken)).toEqual([FIRST, SECOND]);
    expect(JSON.parse(localStorage.getItem(`flock_guest_${LINK}`)).guestToken).toBe(SECOND);
  });

  test('a 404 says this is not open yet and offers the sign-up', async () => {
    serve([() => reply(404, { error: 'Not found' })]);
    render(React.createElement(StartPlan));
    fill();
    send();
    expect((await screen.findByRole('status')).textContent).toBe('Starting a plan without an account is not open yet.');
    expect(screen.queryByRole('button', { name: 'Get the link' })).toBeNull();
    expect(screen.queryByLabelText('What is the plan?')).toBeNull();
    expect(document.body.textContent).not.toMatch(/Not found/);
    fireEvent.click(screen.getByRole('button', { name: 'Create your account' }));
    expect(assign).toHaveBeenLastCalledWith('/signup');
    expect(localStorage.getItem(`flock_guest_${LINK}`)).toBeNull();
  });

  test('a plan with no name, or nobody\'s name on it, is not sent', () => {
    serve([() => reply(201, made())]);
    render(React.createElement(StartPlan));
    send();
    expect(problem()).toBe('Give the plan a name first.');
    expect(screen.getByLabelText('What is the plan?').getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(screen.getByLabelText('What is the plan?'), { target: { value: 'Dinner Friday' } });
    // The line goes as soon as what it asked for is being typed.
    expect(problem()).toBe('');
    send();
    expect(problem()).toBe('Put your first name in so they know who is asking.');
    expect(screen.getByLabelText('Your first name').getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(screen.getByLabelText('Your first name'), { target: { value: 'S' } });
    expect(problem()).toBe('');
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

describe('a reload while the reply is lost', () => {
  test('sends the same identity again, so the server answers with the first plan', async () => {
    serve([() => Promise.reject(new TypeError('Failed to fetch')), () => reply(200, made())]);
    const before = render(React.createElement(StartPlan));
    fill();
    send();
    await waitFor(() => expect(problem()).toBe('That did not go through. Check your connection and try again.'));
    expect(sessionStorage.getItem(HELD)).toBe(FIRST);

    // The reload: a new page, with nothing of the old one but the tab's storage, which has the form.
    before.unmount();
    render(React.createElement(StartPlan));
    expect(screen.getByLabelText('What is the plan?').value).toBe('Dinner Friday');
    send();
    await waitFor(() => expect(assign).toHaveBeenCalledWith(`/w/${LINK}`));
    expect(sent.map((b) => b.guestToken)).toEqual([FIRST, FIRST]);
    expect(window.crypto.randomUUID).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem(`flock_guest_${LINK}`)).guestToken).toBe(FIRST);
  });

  test('the identity is kept from the send itself, before any answer', () => {
    serve([() => new Promise(() => {})]);
    render(React.createElement(StartPlan));
    expect(sessionStorage.getItem(HELD)).toBeNull();
    fill();
    send();
    expect(sessionStorage.getItem(HELD)).toBe(FIRST);
    expect(localStorage.getItem(HELD)).toBeNull();
  });

  test('once the plan\'s link is stored the tab forgets it, so the next plan from the tab is a new one', async () => {
    serve([() => reply(201, made()), () => reply(201, made(SECOND))]);
    const before = render(React.createElement(StartPlan));
    fill();
    send();
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(localStorage.getItem(`flock_guest_${LINK}`)).not.toBeNull();
    expect(sessionStorage.getItem(HELD)).toBeNull();

    before.unmount();
    render(React.createElement(StartPlan));
    fill({ title: 'Bowling Sunday' });
    send();
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(2));
    expect(sent.map((b) => b.guestToken)).toEqual([FIRST, SECOND]);
  });

  test('an identity the server refused is forgotten too, and a kept value that is not one is not sent', async () => {
    serve([() => reply(409, { error: 'That did not go through. Reload the page and start again.' }), () => reply(201, made(SECOND))]);
    const before = render(React.createElement(StartPlan));
    fill();
    send();
    await waitFor(() => expect(problem()).toBe(TRY_AGAIN));
    expect(sessionStorage.getItem(HELD)).toBeNull();

    before.unmount();
    sessionStorage.setItem(HELD, 'not an identity');
    render(React.createElement(StartPlan));
    fill();
    send();
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(sent.map((b) => b.guestToken)).toEqual([FIRST, SECOND]);
  });
});

describe('the identity belongs to one plan', () => {
  const change = {
    'the plan\'s name': () => fireEvent.change(screen.getByLabelText('What is the plan?'), { target: { value: 'Bowling Sunday' } }),
    'the day': () => fireEvent.click(screen.getByRole('button', { name: 'Next Week' })),
    'the time': () => fireEvent.click(screen.getByRole('button', { name: '9 PM' })),
    'the place': () => fireEvent.change(screen.getByLabelText('Where'), { target: { value: 'Kome' } }),
    'the first name': () => fireEvent.change(screen.getByLabelText('Your first name'), { target: { value: 'Riley' } }),
  };

  test.each(Object.keys(change))('after a send with no answer, a change to %s sends the plan as a new identity', async (field) => {
    serve([lost, () => reply(201, made(SECOND))]);
    render(React.createElement(StartPlan));
    fill();
    send();
    await waitFor(() => expect(problem()).toBe(LOST));
    expect(sessionStorage.getItem(HELD)).toBe(FIRST);
    change[field]();
    expect(sessionStorage.getItem(HELD)).toBeNull();
    send();
    await waitFor(() => expect(assign).toHaveBeenCalledWith(`/w/${LINK}`));
    expect(sent.map((b) => b.guestToken)).toEqual([FIRST, SECOND]);
    expect({ ...sent[1], guestToken: FIRST }).not.toEqual(sent[0]);
    expect(JSON.parse(localStorage.getItem(`flock_guest_${LINK}`)).guestToken).toBe(SECOND);
  });

  test('Back from the guest page with the plan edited starts another plan, not the first one again', async () => {
    serve([() => reply(201, made()), () => reply(201, made(SECOND))]);
    render(React.createElement(StartPlan));
    fill();
    send();
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(sessionStorage.getItem(HELD)).toBeNull();
    comeBack();
    fireEvent.change(screen.getByLabelText('What is the plan?'), { target: { value: 'Dinner Saturday' } });
    fireEvent.click(screen.getByRole('button', { name: '9 PM' }));
    send();
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(2));
    expect(sent.map((b) => b.guestToken)).toEqual([FIRST, SECOND]);
    expect(sent[1].title).toBe('Dinner Saturday');
    expect(sent[1].eventTime).not.toBe(sent[0].eventTime);
  });

  test('a reload after a lost reply, with another plan typed in, goes out as a new identity', async () => {
    serve([lost, () => reply(201, made(SECOND))]);
    const before = render(React.createElement(StartPlan));
    fill();
    send();
    await waitFor(() => expect(problem()).toBe(LOST));
    before.unmount();
    render(React.createElement(StartPlan));
    fill({ title: 'Bowling Sunday' });
    send();
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(sent.map((b) => b.guestToken)).toEqual([FIRST, SECOND]);
  });

  test('an identity kept with no plan beside it is not sent', async () => {
    sessionStorage.setItem(HELD, uuid('7'));
    serve([() => reply(201, made())]);
    render(React.createElement(StartPlan));
    fill();
    send();
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(sent.map((b) => b.guestToken)).toEqual([FIRST]);
  });
});

describe('the time sent is the time shown', () => {
  beforeEach(() => { jest.useFakeTimers('modern'); });
  afterEach(() => { jest.useRealTimers(); });

  test('tomorrow picked as a date stays that date when the send comes after midnight', async () => {
    jest.setSystemTime(new Date(2026, 11, 22, 23, 59, 30));
    serve([() => reply(201, made())]);
    render(React.createElement(StartPlan));
    fill();
    const picked = new Date(2026, 11, 23, 20, 0, 0, 0);
    fireEvent.change(screen.getByLabelText('Pick another day'), { target: { value: keyOf(picked) } });
    expect(screen.getByRole('button', { name: 'Tomorrow' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByLabelText('Pick another day').value).toBe(keyOf(picked));
    expect(readout()).toBe(readoutOf(picked));

    jest.setSystemTime(new Date(2026, 11, 23, 0, 0, 20));
    send();
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(sent[0].eventTime).toBe(picked.toISOString());
    expect(readout()).toBe(readoutOf(picked));
  });

  test('an hour that went by since the readout was drawn is redrawn at the tap, and that is what goes', async () => {
    jest.setSystemTime(new Date(2026, 11, 22, 20, 59, 40));
    serve([() => reply(201, made())]);
    render(React.createElement(StartPlan));
    fireEvent.change(screen.getByLabelText('What is the plan?'), { target: { value: 'Drinks' } });
    fireEvent.change(screen.getByLabelText('Your first name'), { target: { value: 'Sam' } });
    expect(readout()).toBe(readoutOf(new Date(2026, 11, 22, 21, 0)));

    // Past nine, and before the page's own half-minute read.
    jest.setSystemTime(new Date(2026, 11, 22, 21, 0, 10));
    expect(readout()).toBe(readoutOf(new Date(2026, 11, 22, 21, 0)));
    send();
    await waitFor(() => expect(assign).toHaveBeenCalled());
    const ten = new Date(2026, 11, 22, 22, 0, 0, 0);
    expect(sent[0].eventTime).toBe(ten.toISOString());
    expect(readout()).toBe(readoutOf(ten));
    expect(screen.getByRole('button', { name: '10 PM' }).getAttribute('aria-pressed')).toBe('true');
  });

  test('Tomorrow tapped before midnight and sent after it goes as the day the readout then shows', async () => {
    jest.setSystemTime(new Date(2026, 11, 22, 23, 59, 30));
    serve([() => reply(400, { error: 'Not that one' })]);
    render(React.createElement(StartPlan));
    fill();
    jest.setSystemTime(new Date(2026, 11, 23, 0, 0, 20));
    send();
    await waitFor(() => expect(problem()).toBe('Not that one'));
    const shown = new Date(2026, 11, 24, 20, 0, 0, 0);
    expect(sent[0].eventTime).toBe(shown.toISOString());
    expect(readout()).toBe(readoutOf(shown));
  });
});

describe('the keyboard', () => {
  test('Enter in the plan or the place box goes on to the next box and sends nothing', () => {
    serve([() => reply(201, made())]);
    render(React.createElement(StartPlan));
    fill({ where: 'Kome' });
    const plan = screen.getByLabelText('What is the plan?');
    const where = screen.getByLabelText('Where');
    const name = screen.getByLabelText('Your first name');
    plan.focus();
    // false: the key's own action, which would send the form, was stopped.
    expect(fireEvent.keyDown(plan, { key: 'Enter' })).toBe(false);
    expect(document.activeElement).toBe(where);
    expect(fireEvent.keyDown(where, { key: 'Enter' })).toBe(false);
    expect(document.activeElement).toBe(name);
    expect(global.fetch).not.toHaveBeenCalled();
    // Any other key is the box's own.
    expect(fireEvent.keyDown(plan, { key: 'a' })).toBe(true);
    expect(document.activeElement).toBe(name);
  });

  test('Enter in the first name, the last box, is left to send the form', async () => {
    serve([() => reply(201, made())]);
    const { container } = render(React.createElement(StartPlan));
    fill();
    const name = screen.getByLabelText('Your first name');
    expect(fireEvent.keyDown(name, { key: 'Enter' })).toBe(true);
    expect(name.getAttribute('enterkeyhint')).toBe('go');
    fireEvent.submit(container.querySelector('form'));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(`/w/${LINK}`));
    expect(sent).toHaveLength(1);
  });
});

describe('several places for the vote', () => {
  const add = () => screen.queryByRole('button', { name: 'Add another place' });
  const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

  test('the button is there from the start, and stops at four in all', () => {
    serve([() => reply(201, made())]);
    render(React.createElement(StartPlan));
    for (const label of ['Place 2', 'Place 3', 'Place 4']) {
      expect(screen.queryByLabelText(label)).toBeNull();
      expect(add().getAttribute('type')).toBe('button');
      fireEvent.click(add());
      const box = screen.getByLabelText(label);
      expect(document.activeElement).toBe(box);
      expect(box.className).toBe(screen.getByLabelText('Where').className);
      expect(box.getAttribute('maxlength')).toBe(screen.getByLabelText('Where').getAttribute('maxlength'));
    }
    expect(add()).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('a box can be taken off: the rest keep their words, and the focus stays in the form', () => {
    serve([() => reply(201, made())]);
    render(React.createElement(StartPlan));
    type('Where', 'Kome');
    for (const [label, value] of [['Place 2', 'Bolete'], ['Place 3', 'Tulum'], ['Place 4', 'The Bookstore']]) {
      fireEvent.click(add());
      type(label, value);
    }
    fireEvent.click(screen.getByRole('button', { name: 'Remove place 2' }));
    expect(screen.getByLabelText('Place 2').value).toBe('Tulum');
    expect(screen.getByLabelText('Place 3').value).toBe('The Bookstore');
    expect(screen.queryByLabelText('Place 4')).toBeNull();
    expect(document.activeElement).toBe(add());
  });

  test('the first box left empty: the places in the others are the ones sent, in order', async () => {
    serve([() => reply(201, made())]);
    render(React.createElement(StartPlan));
    fill();
    for (const [label, value] of [['Place 2', 'Bolete'], ['Place 3', 'Tulum']]) {
      fireEvent.click(add());
      type(label, value);
    }
    send();
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ venue: { name: 'Bolete' }, otherPlaces: [{ name: 'Tulum' }] });
  });

  test('Enter goes through the place boxes to the first name', () => {
    serve([() => reply(201, made())]);
    render(React.createElement(StartPlan));
    type('Where', 'Kome');
    fireEvent.click(add());
    fireEvent.click(add());
    const order = ['Where', 'Place 2', 'Place 3', 'Your first name'].map((l) => screen.getByLabelText(l));
    order[0].focus();
    for (let i = 0; i < 3; i += 1) {
      expect(fireEvent.keyDown(order[i], { key: 'Enter' })).toBe(false);
      expect(document.activeElement).toBe(order[i + 1]);
    }
    fireEvent.click(screen.getByRole('button', { name: 'Remove place 2' }));
    order[0].focus();
    fireEvent.keyDown(order[0], { key: 'Enter' });
    expect(document.activeElement).toBe(order[2]);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('the places go in the order typed, with the empty boxes left out', async () => {
    serve([() => reply(201, made())]);
    render(React.createElement(StartPlan));
    fill({ where: 'Kome' });
    fireEvent.click(add());
    fireEvent.click(add());
    fireEvent.click(add());
    type('Place 2', ' Bolete ');
    type('Place 4', 'Tulum');
    send();
    await waitFor(() => expect(assign).toHaveBeenCalledWith(`/w/${LINK}`));
    expect(sent).toEqual([{
      name: 'Sam', title: 'Dinner Friday', eventTime: tomorrowAtEight(), guestToken: FIRST,
      venue: { name: 'Kome' }, otherPlaces: [{ name: 'Bolete' }, { name: 'Tulum' }],
    }]);
  });

  test('one place sends what it always sent: added boxes left empty, or the same place typed again', async () => {
    serve([() => reply(400, { error: 'No.' })]);
    render(React.createElement(StartPlan));
    fill({ where: 'Kome' });
    fireEvent.click(add());
    send();
    await waitFor(() => expect(problem()).toBe('No.'));
    type('Place 2', ' kOME  ');
    send();
    await waitFor(() => expect(sent).toHaveLength(2));
    await waitFor(() => expect(problem()).toBe('No.'));
    for (const body of sent) {
      expect(body.venue).toEqual({ name: 'Kome' });
      expect(Object.keys(body).sort()).toEqual(['eventTime', 'guestToken', 'name', 'title', 'venue']);
    }
    // The same plan, so the same identity.
    expect(sent[1].guestToken).toBe(sent[0].guestToken);
  });

  test('the place from a venue\'s page keeps its id in whichever box it is, and is forgotten once sent', async () => {
    keepPlanPlace(PLACE);
    serve([() => reply(201, made())], 'Copper Finch');
    render(React.createElement(StartPlan));
    await waitFor(() => expect(screen.getByLabelText('Where').value).toBe('Copper Finch'));
    fireEvent.click(add());
    type('Place 2', 'Copper Finch');
    fill({ where: 'Kome' });
    send();
    await waitFor(() => expect(assign).toHaveBeenCalledWith(`/w/${LINK}`));
    expect(sent[0].venue).toEqual({ name: 'Kome' });
    expect(sent[0].otherPlaces).toEqual([{ placeId: PLACE, name: 'Copper Finch' }]);
    expect(keptPlanPlace()).toBeNull();
  });

  test('a place added after a lost reply is another plan, under another identity', async () => {
    serve([lost, () => reply(201, made(SECOND))]);
    render(React.createElement(StartPlan));
    fill({ where: 'Kome' });
    send();
    await waitFor(() => expect(problem()).toBe(LOST));
    fireEvent.click(add());
    type('Place 2', 'Bolete');
    send();
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(sent.map((b) => b.guestToken)).toEqual([FIRST, SECOND]);
  });
});

describe('a browser that will not keep the host\'s mark', () => {
  const realClipboard = Object.getOwnPropertyDescriptor(window.navigator, 'clipboard');
  const realSet = Storage.prototype.setItem;
  let setItem;
  const blockStorage = (how) => {
    setItem = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function set(key, value) {
      if (!String(key).startsWith('flock_guest_')) return realSet.call(this, key, value);
      if (how === 'throws') throw new Error('The operation is insecure.');
      return undefined;
    });
  };
  const panel = () => screen.queryByRole('region', { name: 'Send this link to your group' });

  afterEach(() => {
    if (setItem) setItem.mockRestore();
    setItem = null;
    if (realClipboard) Object.defineProperty(window.navigator, 'clipboard', realClipboard); else delete window.navigator.clipboard;
  });

  test.each(['throws', 'drops the write'])('storage that %s: the page stays and gives the link itself', async (how) => {
    blockStorage(how);
    const writeText = jest.fn(() => Promise.resolve());
    Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText } });
    serve([() => reply(201, made())]);
    render(React.createElement(StartPlan));
    fill();
    send();
    await waitFor(() => expect(panel()).not.toBeNull());
    expect(assign).not.toHaveBeenCalled();
    expect(localStorage.getItem(`flock_guest_${LINK}`)).toBeNull();
    expect(panel().querySelector('.gi-host-link').textContent).toBe(`flockcorp.com/w/${LINK}`);
    expect([...panel().querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Copy link', 'Copy your own link']);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Copy link' }));
    // The form is done with: the plan is made.
    expect(screen.queryByRole('button', { name: 'Get the link' })).toBeNull();
    expect(screen.queryByLabelText('What is the plan?')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    await waitFor(() => expect(panel().querySelector('[role="status"]').textContent).toBe('Link copied. Paste it in your group chat.'));
    expect(writeText).toHaveBeenCalledWith(`https://flockcorp.com/w/${LINK}`);

    // The way back to changing it, since nothing here remembers who made it.
    fireEvent.click(screen.getByRole('button', { name: 'Copy your own link' }));
    await waitFor(() => expect(panel().querySelector('[role="status"]').textContent)
      .toBe('Copied. Keep this one for yourself: it changes the plan from any phone.'));
    expect(writeText).toHaveBeenLastCalledWith(`https://flockcorp.com/w/${LINK}#host=${FIRST}`);
  });

  test('a copy the browser refuses says how to take the link by hand', async () => {
    blockStorage('throws');
    Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.reject(new Error('denied')) } });
    serve([() => reply(201, made())]);
    render(React.createElement(StartPlan));
    fill();
    send();
    await waitFor(() => expect(panel()).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    await waitFor(() => expect(panel().querySelector('[role="alert"]').textContent).toBe('That did not copy. Select the link above and copy it.'));
  });

  test('a browser that keeps it goes to the guest page and is shown no such panel', async () => {
    serve([() => reply(201, made())]);
    render(React.createElement(StartPlan));
    fill();
    send();
    await waitFor(() => expect(assign).toHaveBeenCalledWith(`/w/${LINK}`));
    expect(panel()).toBeNull();
  });
});

describe('a link that fills the form in', () => {
  afterEach(() => jest.useRealTimers());
  const at = (y, m, d, h = 12, min = 0) => { jest.useFakeTimers('modern'); jest.setSystemTime(new Date(y, m, d, h, min)); };
  const open = (search) => {
    serve([() => reply(201, made())]);
    window.location.search = search;
    render(React.createElement(StartPlan));
  };
  const EVE = "?plan=New%20Year%27s%20Eve&on=2026-12-31";
  const title = () => screen.getByLabelText('What is the plan?').value;
  const pressed = (name) => screen.getByRole('button', { name }).getAttribute('aria-pressed');

  test('the plan and its day are there, and go as they stand', async () => {
    at(2026, 11, 26);
    open(EVE);
    expect(title()).toBe("New Year's Eve");
    expect(pressed("New Year's Eve")).toBe('true');
    expect(pressed('Tonight')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: '10 PM' }));
    fireEvent.change(screen.getByLabelText('Your first name'), { target: { value: 'Sam' } });
    send();
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ title: "New Year's Eve", eventTime: new Date(2026, 11, 31, 22, 0).toISOString() });
  });

  test('on the day itself it is tonight', () => {
    at(2026, 11, 31);
    open(EVE);
    expect(title()).toBe("New Year's Eve");
    expect(pressed('Tonight')).toBe('true');
    expect(screen.queryByRole('button', { name: "New Year's Eve" })).toBeNull();
  });

  test('on the day itself an hour that has gone gives way to the next one, never to tomorrow', () => {
    at(2026, 11, 31, 20);
    open(`${EVE}&at=19:30&where=The+Copper+Finch`);
    expect(pressed('Tonight')).toBe('true');
    expect(readout()).toBe(readoutOf(new Date(2026, 11, 31, 21, 0)));
  });

  test('and once every hour of it has gone, to the midnight that ends it', () => {
    for (const search of [`${EVE}&at=21:00`, EVE]) {
      jest.useFakeTimers('modern');
      jest.setSystemTime(new Date(2026, 11, 31, 23, 40));
      open(search);
      expect([pressed('Tonight'), pressed('Midnight')]).toEqual(['true', 'true']);
      // The midnight that ends Thursday, not one a day on.
      expect(readout()).toBe('Thu, Dec 31, Midnight');
      cleanup();
      jest.useRealTimers();
    }
  });

  test('an early hour just gone gives way to the next hour, not to the evening', () => {
    at(2026, 11, 31, 17, 5);
    open(`${EVE}&at=17:00&where=Franklin+Square`);
    expect(readout()).toBe(readoutOf(new Date(2026, 11, 31, 18, 0)));
  });

  test('and never to an hour after the thing has fallen', () => {
    // [the clock, the hour it starts from, when it falls, what the form says]
    for (const [now, from, by, said] of [
      [[17, 5], '15:00', '17:35', [17, 35]],
      [[16, 40], '15:00', '17:35', [17, 0]],
      [[17, 40], '15:00', '17:35', [18, 0]],
      [[14, 0], '15:00', '17:35', [15, 0]],
      [[11, 5], '11:00', '11:45', [11, 45]],
    ]) {
      at(2026, 11, 31, ...now);
      open(`${EVE}&at=${from}&by=${by}&where=SteelStacks`);
      expect([now, readout()]).toEqual([now, readoutOf(new Date(2026, 11, 31, ...said))]);
      cleanup();
    }
  });

  test('the hours it names stay in the row whatever is picked: when it starts, and when the thing falls', () => {
    const row = () => [...document.querySelectorAll('.gi-chips-hours button')].map((chip) => chip.textContent);
    const evening = ['7 PM', '8 PM', '9 PM', '10 PM', '11 PM'];
    at(2026, 11, 26);
    open(`${EVE}&at=17:00&by=18:00&where=Haddonfield`);
    expect(row()).toEqual(['5 PM', '6 PM', ...evening]);
    expect(pressed('5 PM')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: '9 PM' }));
    expect(row()).toEqual(['5 PM', '6 PM', ...evening]);
    fireEvent.click(screen.getByRole('button', { name: '6 PM' }));
    expect([pressed('6 PM'), pressed('9 PM')]).toEqual(['true', 'false']);
    expect(readout()).toBe(readoutOf(new Date(2026, 11, 31, 18, 0)));
    cleanup();
    // One at a quarter to: the moment is in the row as it is.
    open(`${EVE}&at=15:00&by=17:35&where=SteelStacks`);
    fireEvent.click(screen.getByRole('button', { name: '8 PM' }));
    expect(row()).toEqual(['3 PM', '5:35 PM', ...evening]);
    cleanup();
    // A form no link filled in has the evening alone, and an hour of the evening is there once.
    open('');
    expect(row()).toEqual(evening);
    cleanup();
    open(`${EVE}&at=23:00`);
    expect(row()).toEqual(evening);
  });

  test('an hour that goes by while the form is open leaves the plan on December 31', async () => {
    at(2026, 11, 31, 22, 55);
    open(`${EVE}&at=23:00&where=Dillsburg`);
    expect(readout()).toBe(readoutOf(new Date(2026, 11, 31, 23, 0)));
    fireEvent.change(screen.getByLabelText('Your first name'), { target: { value: 'Sam' } });
    jest.setSystemTime(new Date(2026, 11, 31, 23, 1));
    send();
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].eventTime).toBe(new Date(2027, 0, 1, 0, 0).toISOString());
    expect(readout()).toBe('Thu, Dec 31, Midnight');
  });

  test('a time typed digit by digit does not leave tonight behind', () => {
    at(2026, 9, 14, 15);
    open('');
    const time = screen.getByLabelText('Pick another time');
    fireEvent.change(time, { target: { value: '13:00' } });
    expect(pressed('Tomorrow')).toBe('true');
    fireEvent.change(time, { target: { value: '22:30' } });
    expect(pressed('Tonight')).toBe('true');
    expect(readout()).toBe(readoutOf(new Date(2026, 9, 14, 22, 30)));
  });

  test('a date typed by hand stays in the field until its year is whole', () => {
    at(2026, 11, 26);
    open('');
    const day = screen.getByLabelText('Pick another day');
    for (const partial of ['0002-12-30', '0020-12-30', '0202-12-30']) {
      fireEvent.change(day, { target: { value: partial } });
      expect(day.value).toBe(partial);
      expect(screen.queryByText('That day has passed.')).toBeNull();
    }
    fireEvent.change(day, { target: { value: '2026-12-30' } });
    expect(readout()).toContain('Dec 30');
  });

  test('several places go in as the ones a vote is between', async () => {
    at(2026, 11, 26);
    open(`${EVE}&at=20:30&where=Kome&where=+&where=Bolete&where=${'y'.repeat(90)}&where=Tulum&where=The+Bookstore`);
    expect(['Where', 'Place 2', 'Place 3', 'Place 4'].map((label) => screen.getByLabelText(label).value)).toEqual(['Kome', 'Bolete', 'y'.repeat(80), 'Tulum']);
    expect(screen.queryByRole('button', { name: 'Add another place' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remove place 3' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add another place' }));
    fireEvent.change(screen.getByLabelText('Place 4'), { target: { value: 'The Bookstore' } });
    expect(screen.getByLabelText('Place 3').value).toBe('Tulum');
    fireEvent.change(screen.getByLabelText('Your first name'), { target: { value: 'Sam' } });
    send();
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      title: "New Year's Eve", eventTime: new Date(2026, 11, 31, 20, 30).toISOString(),
      venue: { name: 'Kome' }, otherPlaces: [{ name: 'Bolete' }, { name: 'Tulum' }, { name: 'The Bookstore' }],
    });
  });

  test("with no place yet, New Year's Eve and New Year's Day lead to what is on then and any other day to things to do", () => {
    at(2026, 11, 26);
    open(EVE);
    const link = () => { const a = screen.queryByRole('link', { name: / near you$/ }); return a && [a.getAttribute('href'), a.textContent]; };
    expect(link()).toEqual(['/new-years-eve', "New Year's Eve near you"]);
    fireEvent.click(screen.getByRole('button', { name: 'Tomorrow' }));
    expect(link()).toEqual(['/things-to-do', 'Things to do near you']);
    fireEvent.change(screen.getByLabelText('Pick another day'), { target: { value: '2027-01-01' } });
    expect(link()).toEqual(['/new-years-day', "New Year's Day near you"]);
    fireEvent.change(screen.getByLabelText('Where'), { target: { value: 'Kome' } });
    expect(link()).toBeNull();
  });

  test.each([
    ['a day gone by', '?plan=Old&on=2026-12-25'],
    ['a day past the last one a plan can be on', '?plan=Far&on=2027-06-01'],
    ['no such day', '?plan=Odd&on=2027-02-30'],
    ['not a day', '?plan=Odd&on=someday'],
    ['a broken address', '?plan=%E0%A4%A&on=2026-12-25'],
  ])('%s fills in nothing', (_, search) => {
    at(2026, 11, 26);
    open(search);
    expect(title()).toBe('');
    expect(pressed('Tonight')).toBe('true');
  });

  test('just after midnight, 12:30 AM of last night is still ahead', async () => {
    at(2026, 11, 26, 0, 10);
    open('?plan=DJ+set&on=2026-12-25&at=00:30&where=The+Copper+Finch');
    expect(title()).toBe('DJ set');
    fireEvent.change(screen.getByLabelText('Your first name'), { target: { value: 'Sam' } });
    send();
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].eventTime).toBe(new Date(2026, 11, 26, 0, 30).toISOString());
  });

  test('one that has started by then fills in nothing', () => {
    at(2026, 11, 26, 0, 40);
    open('?plan=DJ+set&on=2026-12-25&at=00:30');
    expect(title()).toBe('');
  });

  test("the winter list's link for something before dawn goes for its own morning", async () => {
    at(2026, 11, 29);
    const { LISTS, winterHref } = require('../website/winterList');
    const knob = LISTS.flatMap(({ parts }) => parts).flatMap(({ places }) => places).find(({ n }) => n === "Groundhog Day at Gobbler's Knob");
    open(`?${winterHref([knob]).split('#')[1]}`);
    expect(title()).toBe("Groundhog Day at Gobbler's Knob");
    fireEvent.change(screen.getByLabelText('Your first name'), { target: { value: 'Sam' } });
    send();
    await waitFor(() => expect(sent).toHaveLength(1));
    // 3 AM Eastern on February 2.
    expect(sent[0].eventTime).toBe('2027-02-02T08:00:00.000Z');
  });

  // Dec 26, 2026 is a Saturday.
  test.each([
    ['tue', 12, 29],
    ['Tuesday', 12, 29],
    ['fri', 1, 1],
  ])('%s is the next one, at the night\'s own hour and place', async (on, month, date) => {
    at(2026, 11, 26);
    open(`?plan=Quiz+night&on=${on}&at=19:30&where=The+Copper+Finch`);
    expect(title()).toBe('Quiz night');
    expect(screen.getByLabelText('Where').value).toBe('The Copper Finch');
    expect(pressed('7:30 PM')).toBe('true');
    fireEvent.change(screen.getByLabelText('Your first name'), { target: { value: 'Sam' } });
    send();
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      title: 'Quiz night',
      venue: { name: 'The Copper Finch' },
      eventTime: new Date(month === 12 ? 2026 : 2027, month - 1, date, 19, 30).toISOString(),
    });
  });

  test('on its own day a weekly night is tonight until it has started, then next week', () => {
    at(2026, 11, 29, 18);
    open('?plan=Quiz&on=tue&at=19:00');
    expect(pressed('Tonight')).toBe('true');
    expect(pressed('7 PM')).toBe('true');
    cleanup();
    jest.useRealTimers();
    at(2026, 11, 29, 21);
    open('?plan=Quiz&on=tue&at=19:00');
    expect(pressed('Tonight')).toBe('false');
    expect(screen.getByRole('group', { name: /^When/ }).querySelector('.gi-when-at').textContent).toMatch(/^Tue, Jan 5.*7:00/);
  });

  test.each([
    ['no such time', '?plan=Quiz&on=tue&at=25:99'],
    ['no time', '?plan=Quiz&on=tue'],
  ])('%s leaves the hour as the form has it', (_, search) => {
    at(2026, 11, 26);
    open(search);
    expect(title()).toBe('Quiz');
    expect(pressed('9 PM')).toBe('true');
  });

  test('from a venue\'s page, a day with no hour starts on that kind of place\'s usual one, and an hour in the link stays', async () => {
    const from = async (search) => {
      at(2026, 11, 26, 9);
      keepPlanPlace(PLACE);
      serve([() => reply(201, made())], 'Juniper Beans', { daytime: true });
      window.location.search = search;
      render(React.createElement(StartPlan));
      await waitFor(() => expect(screen.getByRole('button', { name: '9 AM' })).toBeTruthy());
      expect(title()).toBe('Latte art');
      expect(screen.getByRole('group', { name: /^When/ }).querySelector('.gi-when-at').textContent).toMatch(/^Tue, Dec 29/);
    };
    await from('?plan=Latte+art&on=2026-12-29');
    expect(pressed('11 AM')).toBe('true');
    cleanup();
    jest.useRealTimers();
    await from('?plan=Latte+art&on=2026-12-29&at=16:30');
    expect(pressed('4:30 PM')).toBe('true');
  });

  describe('a night off one of the lists, on a browser in another time zone', () => {
    const { clockThere } = require('../website/tonightNow');
    const HOUR = 60 * 60 * 1000;
    // The clocks where the places are read this many hours ahead of the browser's own.
    const ahead = (hours) => jest.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts').mockImplementation((moment) => {
      const d = new Date(moment.getTime() + hours * HOUR);
      return Object.entries({ year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hour: d.getHours(), minute: d.getMinutes(), second: d.getSeconds() })
        .map(([type, value]) => ({ type, value: String(value) }));
    });
    const openThere = async (hash) => {
      window.location.hash = hash;
      open('');
      fireEvent.change(screen.getByLabelText('Your first name'), { target: { value: 'Sam' } });
      send();
      await waitFor(() => expect(sent).toHaveLength(1));
      const there = clockThere(new Date(sent[0].eventTime));
      return [there.getDate(), there.getHours(), there.getMinutes()];
    };
    afterEach(() => jest.restoreAllMocks());

    test('is at the hour it is there, and the form says which clock that is', async () => {
      ahead(1);
      at(2026, 11, 26);
      expect(await openThere('#plan=Laser+tag&on=sun&at=18:00&zone=ET&where=Kome')).toEqual([27, 18, 0]);
      expect(sent[0].eventTime).toBe(new Date(2026, 11, 27, 17, 0).toISOString());
      expect(readout()).toBe(`${readoutOf(new Date(2026, 11, 27, 18, 0))} ET`);
    });

    test('is tonight while it is still that night there', async () => {
      ahead(-5);
      // Two in the morning of the 31st here is nine in the evening of the 30th there.
      at(2026, 11, 31, 2);
      expect(await openThere('#plan=Trivia&on=wed&at=21:30&zone=ET&where=Kome')).toEqual([30, 21, 30]);
      expect(pressed('Tonight')).toBe('true');
    });

    test('a link of any other kind keeps the clock of the browser', async () => {
      ahead(1);
      at(2026, 11, 26);
      await openThere('#plan=Laser+tag&on=sun&at=18:00&where=Kome');
      expect(sent[0].eventTime).toBe(new Date(2026, 11, 27, 18, 0).toISOString());
      expect(readout()).toBe(readoutOf(new Date(2026, 11, 27, 18, 0)));
    });

    test('and with one clock in both places nothing says so', async () => {
      ahead(0);
      at(2026, 11, 26);
      await openThere('#plan=Laser+tag&on=sun&at=18:00&zone=ET&where=Kome');
      expect(sent[0].eventTime).toBe(new Date(2026, 11, 27, 18, 0).toISOString());
      expect(readout()).toBe(readoutOf(new Date(2026, 11, 27, 18, 0)));
    });
  });

  test.each([
    ['day', '11 AM', 'Coffee Saturday'],
    ['afternoon', '6 PM', 'Birthday Saturday'],
    ['constructor', '9 PM', 'Dinner Friday'],
  ])('a link to places open by %s starts at %s', (hours, first, hint) => {
    at(2026, 11, 26, 8);
    open(`?where=Kome&open=${hours}`);
    expect(pressed(first)).toBe('true');
    expect(screen.getByLabelText('What is the plan?').getAttribute('placeholder')).toBe(hint);
  });

  test('what a public list filled in comes after a #, and reads the same', () => {
    at(2026, 11, 26);
    window.location.hash = '#plan=Trivia+night&on=tue&at=19:30&where=The+Copper+Finch&where=Juniper+Bowl';
    open('');
    expect(title()).toBe('Trivia night');
    expect(screen.getByLabelText('Where').value).toBe('The Copper Finch');
    expect(screen.getByLabelText('Place 2').value).toBe('Juniper Bowl');
    expect(pressed('7:30 PM')).toBe('true');
    expect(screen.getByRole('group', { name: /^When/ }).querySelector('.gi-when-at').textContent).toMatch(/^Tue, Dec 29/);
  });

  test('a site that adds its own ? to the link takes nothing away from it', () => {
    at(2026, 11, 26);
    window.location.hash = '#plan=Trivia&on=tue&where=The+Copper+Finch';
    open('?fbclid=abc');
    expect(title()).toBe('Trivia');
    expect(screen.getByLabelText('Where').value).toBe('The Copper Finch');
  });

  test('two letters are not a day, and a place is cut to what its box holds', () => {
    at(2026, 11, 26);
    open('?plan=Quiz&on=tu');
    expect(title()).toBe('');
    cleanup();
    open(`?where=${'y'.repeat(120)}`);
    expect(screen.getByLabelText('Where').value).toBe('y'.repeat(80));
  });

  test('a plan alone fills its box, cut to what a plan\'s name holds', () => {
    at(2026, 11, 26);
    open(`?plan=${'x'.repeat(90)}`);
    expect(title()).toBe('x'.repeat(60));
    expect(pressed('Tonight')).toBe('true');
  });

  test("New Year's Eve is a day to tap from the 20th to the 30th, beside another day that stays unpicked", () => {
    for (const [d, there] of [[19, false], [20, true], [30, true], [31, false]]) {
      at(2026, 11, d);
      open('');
      expect([d, Boolean(screen.queryByRole('button', { name: "New Year's Eve" }))]).toEqual([d, there]);
      cleanup();
      jest.useRealTimers();
    }
    at(2026, 11, 24);
    open('');
    fireEvent.click(screen.getByRole('button', { name: "New Year's Eve" }));
    expect(pressed("New Year's Eve")).toBe('true');
    expect(title()).toBe('');
    expect(screen.getByLabelText('Pick another day').value).toBe('');
    expect(screen.getByText('Another day')).toBeTruthy();
    expect(screen.getByRole('group', { name: /^When/ }).querySelector('.gi-when-at').textContent).toMatch(/Dec 31/);
  });

  test('flockcorp.com/nye is that link', () => {
    const { pagesAnswer } = require('../../scripts/build-cloudflare.js');
    for (const typed of ['/nye', '/nye/', '/NYE', '/Nye']) {
      const got = pagesAnswer(typed, { files: new Set(['/index.html', '/start.html']), redirects: read('cloudflare', '_redirects') });
      expect([typed, got]).toEqual([typed, { status: 307, location: `/start${EVE}` }]);
    }
  });
});

describe("the day and hour the plan's name says", () => {
  // Tuesday, December 22, at noon.
  beforeEach(() => { jest.useFakeTimers('modern'); jest.setSystemTime(new Date(2026, 11, 22, 12, 0)); });
  afterEach(() => jest.useRealTimers());
  const open = (hash = '', ...venue) => {
    serve([() => reply(201, made())], ...venue);
    window.location.hash = hash;
    return render(React.createElement(StartPlan));
  };
  const name = (value) => fireEvent.change(screen.getByLabelText('What is the plan?'), { target: { value } });
  const tap = (label) => fireEvent.click(screen.getByRole('button', { name: label }));
  const on = (d, h, min = 0) => readoutOf(new Date(2026, 11, d, h, min));

  test('fill in the form, and go with the plan', async () => {
    open();
    name('Dinner Friday at 7');
    expect(readout()).toBe(on(25, 19));
    expect(screen.getByRole('button', { name: '7 PM' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.change(screen.getByLabelText('Your first name'), { target: { value: 'Sam' } });
    send();
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(sent[0]).toMatchObject({ title: 'Dinner Friday at 7', eventTime: new Date(2026, 11, 25, 19, 0).toISOString() });
  });

  test('follow the name as it changes, and are tonight again when it says neither', () => {
    open();
    name('Drinks Friday');
    expect(readout()).toBe(on(25, 21));
    name('Drinks Saturday 7:30pm');
    expect(readout()).toBe(on(26, 19, 30));
    name('Drinks');
    expect(readout()).toBe(on(22, 21));
  });

  test('never move a day or an hour that was picked', () => {
    open();
    tap('Tomorrow');
    name('Dinner Friday at 7');
    expect(readout()).toBe(on(23, 19));
    tap('9 PM');
    name('Dinner Friday at 8');
    expect(readout()).toBe(on(23, 21));
  });

  test("nor a link's", () => {
    open('#plan=Quiz&on=wed&at=19:00');
    name('Quiz Friday 9pm');
    expect(readout()).toBe(on(23, 19));
  });

  test('a daytime plan is offered the hours of the day', () => {
    open();
    name('Brunch Sunday');
    expect(readout()).toBe(on(27, 11));
    expect(screen.queryByRole('button', { name: '7 PM' })).toBeNull();
    tap('10 AM');
    expect(readout()).toBe(on(27, 10));
  });

  test('a dinner is offered the hours of a dinner, tonight as much as any day', async () => {
    const first = open();
    name('Dinner Friday');
    expect(readout()).toBe(on(25, 19));
    tap('5 PM');
    expect(readout()).toBe(on(25, 17));
    expect(screen.getByRole('button', { name: 'Tonight' })).toBeTruthy();
    first.unmount();
    sessionStorage.clear();
    keepPlanPlace(PLACE);
    open('', 'Olive Table', { dinner: true });
    name('Birthday Friday');
    await waitFor(() => expect(readout()).toBe(on(25, 19)));
  });

  test('are there again with a form the phone dropped', () => {
    const first = open();
    name('Dinner Friday');
    first.unmount();
    open();
    expect(readout()).toBe(on(25, 19));
  });

  test("the day stays when a venue's own hours come after it", async () => {
    keepPlanPlace(PLACE);
    open('', 'Juniper Beans', { daytime: true });
    name('Catch up Friday');
    expect(readout()).toBe(on(25, 21));
    await act(async () => {});
    expect(readout()).toBe(on(25, 11));
  });
});

describe('a form the phone dropped, or left for one of the lists', () => {
  afterEach(() => jest.useRealTimers());
  const at = (d, h = 12) => { jest.useFakeTimers('modern'); jest.setSystemTime(new Date(2026, 11, d, h, 0)); };
  const open = (hash = '') => {
    serve([() => reply(201, made())]);
    window.location.hash = hash;
    return render(React.createElement(StartPlan));
  };
  const box = (label) => screen.getByLabelText(label);
  const type = (label, value) => fireEvent.change(box(label), { target: { value } });
  const pressed = (name) => screen.getByRole('button', { name }).getAttribute('aria-pressed');
  const DRAFT = 'flock_start_draft';

  test('opens as it was left, and is forgotten once the plan is made', async () => {
    const first = open();
    fill({ title: 'Maya turns 17', where: 'Kome' });
    fireEvent.click(screen.getByRole('button', { name: 'Add another place' }));
    type('Place 2', 'Bolete');
    first.unmount();
    const second = open();
    expect(['What is the plan?', 'Where', 'Place 2', 'Your first name'].map((label) => box(label).value)).toEqual(['Maya turns 17', 'Kome', 'Bolete', 'Sam']);
    expect([pressed('Tomorrow'), pressed('8 PM')]).toEqual(['true', 'true']);
    send();
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(sent[0]).toMatchObject({ title: 'Maya turns 17', name: 'Sam', eventTime: tomorrowAtEight(), venue: { name: 'Kome' }, otherPlaces: [{ name: 'Bolete' }] });
    expect(sessionStorage.getItem(DRAFT)).toBeNull();
    second.unmount();
    open();
    expect(box('What is the plan?').value).toBe('');
    expect(box('Your first name').value).toBe('');
  });

  test('nothing is kept of a form nobody has touched', () => {
    open('#plan=Skating&where=Coralville+Rink');
    expect(sessionStorage.getItem(DRAFT)).toBeNull();
  });

  test('places picked on a list go in, and the plan keeps the name and the time it was given', () => {
    at(26);
    const first = open();
    fill({ title: 'Maya turns 17' });
    first.unmount();
    open('#plan=Skating&where=Rink+One&where=Rink+Two');
    expect(['What is the plan?', 'Where', 'Place 2', 'Your first name'].map((label) => box(label).value)).toEqual(['Maya turns 17', 'Rink One', 'Rink Two', 'Sam']);
    expect([pressed('Tomorrow'), pressed('8 PM')]).toEqual(['true', 'true']);
  });

  test("a list's own day and hour win over the ones picked before", () => {
    at(26);
    const first = open();
    fill();
    first.unmount();
    open("#plan=New+Year's+Eve&on=2026-12-31&at=20:30&where=Kome");
    expect(readout()).toBe(readoutOf(new Date(2026, 11, 31, 20, 30)));
    expect(box('What is the plan?').value).toBe('Dinner Friday');
  });

  test('what one link filled in does not stay for the next link', () => {
    const first = open('#plan=Skating&where=Rink+One');
    type('Your first name', 'Sam');
    first.unmount();
    open('#plan=Bowling&where=Lanes');
    expect(['What is the plan?', 'Where', 'Your first name'].map((label) => box(label).value)).toEqual(['Bowling', 'Lanes', 'Sam']);
  });

  test('the same link again is the form as it was changed', () => {
    const first = open('#plan=Skating&where=Rink+One&where=Rink+Two');
    type('What is the plan?', 'Skate night');
    fireEvent.click(screen.getByRole('button', { name: 'Remove place 2' }));
    type('Where', '');
    first.unmount();
    open('#plan=Skating&where=Rink+One&where=Rink+Two');
    expect(['What is the plan?', 'Where'].map((label) => box(label).value)).toEqual(['Skate night', '']);
    expect(screen.queryByLabelText('Place 2')).toBeNull();
  });

  test("a venue's page opened since brings its venue, and a place typed over that one stays", async () => {
    const visit = async (placeId, name) => {
      if (placeId) keepPlanPlace(placeId);
      serve([() => reply(201, made())], name);
      const page = render(React.createElement(StartPlan));
      await act(async () => {});
      return page;
    };
    const first = open();
    fill({ title: 'Maya turns 17', where: 'Kome' });
    first.unmount();
    const second = await visit(PLACE, 'Juniper Beans');
    expect(['What is the plan?', 'Where', 'Your first name'].map((label) => box(label).value)).toEqual(['Maya turns 17', 'Juniper Beans', 'Sam']);
    expect([pressed('Tomorrow'), pressed('8 PM')]).toEqual(['true', 'true']);
    type('Where', 'Bolete');
    second.unmount();
    const third = await visit(null, 'Juniper Beans');
    expect(box('Where').value).toBe('Bolete');
    third.unmount();
    await visit(`ChIJ${'q'.repeat(23)}`, 'Marlowe Books');
    expect(box('Where').value).toBe('Marlowe Books');
  });

  describe("the same venue's page opened again", () => {
    const visit = async (name = 'Juniper Beans') => {
      keepPlanPlace(PLACE);
      serve([() => reply(201, made())], name);
      const page = render(React.createElement(StartPlan));
      await act(async () => {});
      return page;
    };
    const places = () => ['Where', 'Place 2'].map((label) => screen.queryByLabelText(label)).map((el) => el && el.value);

    test('keeps the place added beside it, and still sends its id', async () => {
      const first = await visit();
      fireEvent.click(screen.getByRole('button', { name: 'Add another place' }));
      type('Place 2', 'Bolete');
      first.unmount();
      const second = await visit();
      expect(places()).toEqual(['Juniper Beans', 'Bolete']);
      second.unmount();
      await visit();
      expect(places()).toEqual(['Juniper Beans', 'Bolete']);
      fill();
      send();
      await waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]).toMatchObject({ venue: { placeId: PLACE, name: 'Juniper Beans' }, otherPlaces: [{ name: 'Bolete' }] });
    });

    test('brings the venue back once its name was typed over in every box', async () => {
      const first = await visit();
      fireEvent.click(screen.getByRole('button', { name: 'Add another place' }));
      type('Place 2', 'Tulum');
      type('Where', 'Bolete');
      first.unmount();
      await visit();
      expect(places()).toEqual(['Juniper Beans', null]);
    });

    test("does not take a draft that names no venue for that venue's own", async () => {
      sessionStorage.setItem(DRAFT, JSON.stringify({ from: '', places: ['Bolete'] }));
      await visit();
      expect(places()).toEqual(['Juniper Beans', null]);
    });
  });

  test("a cafe's page opened earlier leaves the hours of a plan for somewhere else alone", async () => {
    const visit = async (hash) => {
      at(24);
      keepPlanPlace(PLACE);
      serve([() => reply(201, made())], 'Juniper Beans', { daytime: true });
      window.location.hash = hash;
      render(React.createElement(StartPlan));
      await act(async () => {});
    };
    await visit('#plan=Bowling&where=B+Social');
    expect([pressed('Tonight'), pressed('9 PM')]).toEqual(['true', 'true']);
    cleanup();
    await visit('#where=juniper++beans');
    expect([pressed('Today'), pressed('1 PM')]).toEqual(['true', 'true']);
  });

  test('a day later the words are there and the day is a new one', () => {
    at(26, 18);
    const first = open();
    fill({ title: 'Dinner' });
    first.unmount();
    jest.useRealTimers();
    at(27, 10);
    open();
    expect(box('What is the plan?').value).toBe('Dinner');
    expect([pressed('Tonight'), pressed('Tomorrow')]).toEqual(['true', 'false']);
  });

  test('a date and an hour picked by hand are there the next day, until that day has passed', () => {
    const kept = (day) => sessionStorage.setItem(DRAFT, JSON.stringify({ from: '', on: '2026-12-26', title: 'Dinner', day, hour: '8 PM' }));
    const said = () => document.querySelector('.gi-when-at').textContent;
    at(27, 10);
    kept('2026-12-29');
    const ahead = open();
    expect(said()).toMatch(/ 29, 8:00 PM/);
    ahead.unmount();
    kept('2026-12-26');
    open();
    expect(said()).not.toMatch(/ 26, /);
  });

  test.each(['not json', '[]', '"x"', '{"title":7,"places":[null,3],"day":"soon","hour":"noon","on":true}'])('%s kept there opens the empty form', (kept) => {
    sessionStorage.setItem(DRAFT, kept);
    open();
    expect(['What is the plan?', 'Where', 'Your first name'].map((label) => box(label).value)).toEqual(['', '', '']);
  });
});

describe('where the page lives', () => {
  test('/start is a page of the website, never of the iPhone app', () => {
    expect(read('src', 'index.js')).toMatch(/id: 'start-plan',\n\s*test: \(p\) => p === '\/start' && !isNativeShell,\n\s*load: \(\) => import\(\/\* webpackChunkName: "startplan" \*\/ '\.\/website\/StartPlan'\),/);
  });

  test('the host writes it as a file, with the headers of a page search may list', () => {
    expect(require('../../scripts/build-cloudflare.js').APP_ROUTES).toContain('/start');
    expect(read('cloudflare', '_headers')).toMatch(/\n\/start\n {2}Link: <https:\/\/www\.flockcorp\.com\/start>; rel="canonical"\n {2}Cache-Control: public, max-age=0, must-revalidate\n/);
    const rules = read('cloudflare', '_redirects').split('\n').filter((l) => l.trim() && !l.trim().startsWith('#'));
    expect(rules.filter((l) => l.startsWith('/start'))).toEqual([]);
  });

  test("the landing page's Start a plan and a venue's Start a plan here lead to it, a guest's page does too, and search is sent to it", () => {
    expect(read('src', 'website', 'LandingPage.js')).toContain('<a className="lp-btn lp-btn-cream lp-btn-lg" href="/start">Start a plan, no account needed</a>');
    expect(read('src', 'website', 'PlanLink.js')).toContain("onClick={() => go('/start')}>Start a plan here</button>");
    const linked = /["'`]\/start["'`/?#]/g;
    for (const [file, times] of [['LandingPage.js', 2], ['PlanLink.js', 3], ['SiteNav.js', 0], ['SiteFooter.js', 0], ['GuestInvite.js', 2], ['FriendLink.js', 0]]) {
      expect([file, (read('src', 'website', file).match(linked) || []).length]).toEqual([file, times]);
    }
    expect(read('public', 'sitemap.xml')).toContain('<loc>https://www.flockcorp.com/start</loc>');
    expect(read('public', 'llms.txt')).toContain('(https://www.flockcorp.com/start)');
  });

  test('the line beside the name is one, on the form, the invite and while either loads', () => {
    const { line } = require('../website/startPlanHead.json');
    expect(read('src', 'index.js')).toContain(`<span className="gil-line">${line}</span>`);
    for (const page of ['StartPlan.js', 'GuestInvite.js', 'NightsPage.js']) expect([page, read('src', 'website', page).includes("from './startPlanHead.json';")]).toEqual([page, true]);
  });

  test('its file carries its own title and link preview, and no other route does', () => {
    const { withHead } = require('../../scripts/build-cloudflare.js');
    const head = require('../website/startPlanHead.json');
    const shell = read('public', 'index.html');
    const html = withHead(shell, '/start');
    expect(html).toContain(`<title>${head.title}</title>`);
    for (const key of ['name="description"', 'property="og:description"', 'name="twitter:description"']) {
      expect(html).toContain(`<meta ${key} content="${head.description}"`);
    }
    for (const key of ['property="og:title"', 'name="twitter:title"']) {
      expect(html).toContain(`<meta ${key} content="${head.title}"`);
    }
    expect(withHead(shell, '/pro')).toContain(`<title>${require('../website/proHead.json').title}</title>`);
    expect(withHead(shell, '/app')).toBe(shell);
    expect(head.title.length).toBeLessThanOrEqual(60);
    expect(head.description.length).toBeLessThanOrEqual(155);
  });
});
