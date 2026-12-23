/** A plan started on the website with no account: the page at /start. */
import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import StartPlan from '../website/StartPlan';
import { keepPlanPlace, keptPlanPlace, bindPlanPlace } from '../lib/planLink';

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
const serve = (answers, venue = null) => {
  let n = 0;
  global.fetch = jest.fn((url, opts = {}) => {
    if (String(url).includes('/api/venues/public-name/')) return venue ? reply(200, { name: venue }) : reply(404, {});
    expect(String(url).endsWith('/api/guest')).toBe(true);
    expect(opts.method).toBe('POST');
    sent.push(JSON.parse(opts.body));
    const answer = answers[Math.min(n, answers.length - 1)];
    n += 1;
    return answer();
  });
};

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
    expect(document.title).toBe('Start a plan | Flock');
    expect(document.head.querySelector('meta[name="robots"]').getAttribute('content')).toBe('noindex');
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
    expect(src).toContain("import { hourChoicesWith, resolveEventTime, timeOfChoice } from '../lib/planTime';");
    expect(src).toContain("import { AnotherTime, ChoiceChip, FLOCK_DAY_CHOICES, FLOCK_HOUR_CHOICES } from '../components/ui/FormBits';");
    expect(read('src', 'App.js')).toContain("import { resolveEventTime } from './lib/planTime';");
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

describe('a good submit', () => {
  test('posts the plan, keeps the identity under the guest key, and opens the guest page', async () => {
    serve([() => reply(201, made())]);
    render(React.createElement(StartPlan));
    fill({ title: '  Dinner Friday ', name: ' Sam ' });
    send();
    await waitFor(() => expect(assign).toHaveBeenCalledWith(`/w/${LINK}`));
    expect(sent).toEqual([{ name: 'Sam', title: 'Dinner Friday', eventTime: tomorrowAtEight(), guestToken: FIRST }]);
    // host: the guest page knows this browser started the plan before the server says so.
    expect(JSON.parse(localStorage.getItem(`flock_guest_${LINK}`))).toEqual({ guestToken: FIRST, name: 'Sam', status: 'in', host: true });
    expect(window.crypto.randomUUID).toHaveBeenCalledTimes(1);
    // /w/, never /i/: the iPhone app claims /i/ and cannot answer a plan no account has kept.
    expect(assign.mock.calls.map(([to]) => to)).toEqual([`/w/${LINK}`]);
  });

  test('coming back to the page with Back, the button answers with the same plan', async () => {
    serve([() => reply(201, made()), () => reply(200, made())]);
    render(React.createElement(StartPlan));
    fill();
    send();
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: 'Getting the link' })).toBeTruthy();
    const shown = new Event('pageshow');
    shown.persisted = true;
    act(() => { window.dispatchEvent(shown); });
    send();
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(2));
    expect(sent.map((b) => b.guestToken)).toEqual([FIRST, FIRST]);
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

  test('a 409 shows its sentence, and the next send starts from a new identity', async () => {
    const said = 'That did not go through. Reload the page and start again.';
    serve([() => reply(409, { error: said }), () => reply(201, made(SECOND))]);
    render(React.createElement(StartPlan));
    fill({ where: 'Kome' });
    send();
    await waitFor(() => expect(problem()).toBe(said));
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
    send();
    expect(problem()).toBe('Put your first name in so they know who is asking.');
    expect(screen.getByLabelText('Your first name').getAttribute('aria-invalid')).toBe('true');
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

    // The reload: a new page, with nothing of the old one but the tab's storage.
    before.unmount();
    render(React.createElement(StartPlan));
    expect(screen.getByLabelText('What is the plan?').value).toBe('');
    fill();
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
    fill({ title: 'Brunch Sunday' });
    send();
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(2));
    expect(sent.map((b) => b.guestToken)).toEqual([FIRST, SECOND]);
  });

  test('an identity the server refused is forgotten too, and a kept value that is not one is not sent', async () => {
    serve([() => reply(409, { error: 'That did not go through. Reload the page and start again.' }), () => reply(201, made(SECOND))]);
    const before = render(React.createElement(StartPlan));
    fill();
    send();
    await waitFor(() => expect(problem()).toMatch(/Reload the page/));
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

describe('where the page lives', () => {
  test('/start is a page of the website, never of the iPhone app', () => {
    expect(read('src', 'index.js')).toMatch(/id: 'start-plan',\n\s*test: \(p\) => p === '\/start' && !isNativeShell,\n\s*load: \(\) => import\('\.\/website\/StartPlan'\),/);
  });

  test('the host writes it as a file, with the headers of a page that is not indexed', () => {
    expect(require('../../scripts/build-cloudflare.js').APP_ROUTES).toContain('/start');
    expect(read('cloudflare', '_headers')).toMatch(/\n\/start\n {2}X-Robots-Tag: noindex\n {2}Cache-Control: public, max-age=0, must-revalidate\n/);
    const rules = read('cloudflare', '_redirects').split('\n').filter((l) => l.trim() && !l.trim().startsWith('#'));
    expect(rules.filter((l) => l.startsWith('/start'))).toEqual([]);
  });

  test('nothing links to it yet', () => {
    expect(read('src', 'website', 'LandingPage.js')).toContain('<a className="lp-btn lp-btn-cream lp-btn-lg" href="/signup">Start a plan</a>');
    expect(read('src', 'website', 'PlanLink.js')).toContain("onClick={() => go('/signup')}>Start a plan here</button>");
    const linked = /["'`]\/start["'`/?#]/;
    for (const file of ['LandingPage.js', 'PlanLink.js', 'SiteNav.js', 'SiteFooter.js', 'GuestInvite.js', 'FriendLink.js']) {
      expect([file, linked.test(read('src', 'website', file))]).toEqual([file, false]);
    }
    expect(read('public', 'sitemap.xml')).not.toMatch(/\/start</);
    expect(read('public', 'llms.txt')).not.toMatch(/flockcorp\.com\/start\b/);
  });
});
