/** The moderation console's list of plans started on the website, and the takedown of one. */

const React = require('react');
const { render, screen, fireEvent, waitFor, within } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  BASE_URL: 'https://api.test',
  getToken: () => 'test-token',
  ensureFreshSession: () => null,
  storedSessionIsThisTabs: () => true,
}));

// The console opens a socket on mount; nothing here listens to it.
jest.mock('../services/socket', () => ({
  connectSocket: () => {},
  onModerationReport: () => () => {},
}));

const ModerationDashboard = require('../website/ModerationDashboard').default;

const REPORTS = '/api/admin/reports';
const ACTIONS = '/api/admin/moderation-actions';
const VENUES = '/api/admin/venues';
const WEB_PLANS = '/api/admin/web-plans';

const SECTION = 'Plans started on the website';
const EMPTY = 'No plans from the website are up.';
const UNREAD = 'The website plans could not be loaded, so this is not a count of anything.';

// Built, so no test carries something shaped like a real link token.
const linkToken = (seed) => seed.repeat(8);
const TOKEN = linkToken('Ab3');

let routes;
let calls;

const respond = (body, { ok = true, status = 200 } = {}) => ({
  ok, status, json: () => Promise.resolve(body),
});

const aPlan = (over = {}) => ({
  id: 7,
  title: 'Bowling night',
  placeName: 'Lucky Strike',
  hostName: 'Dana',
  eventTime: '2026-12-24T23:00:00Z',
  createdAt: '2026-12-22T15:30:00Z',
  guestCount: 3,
  status: 'planning',
  link: `/w/${TOKEN}`,
  ...over,
});

beforeEach(() => {
  calls = [];
  routes = {};
  global.fetch = (url, options) => {
    const p = String(url).replace('https://api.test', '');
    const key = routes[p] ? p : Object.keys(routes).sort((a, b) => b.length - a.length).find((k) => p.startsWith(k));
    calls.push({ path: p, method: (options && options.method) || 'GET', body: options && options.body });
    const handler = key ? routes[key] : null;
    if (!handler) return Promise.resolve(respond({ error: `no stub for ${p}` }, { ok: false, status: 404 }));
    return Promise.resolve(handler(p, options));
  };
  routes[REPORTS] = () => respond({ reports: [], counts: [] });
  routes[ACTIONS] = () => respond({ actions: [] });
  routes[VENUES] = () => respond({ venues: [] });
  window.confirm = () => true;
  window.alert = () => {};
});

const renderConsole = async () => {
  const view = render(React.createElement(ModerationDashboard));
  await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull());
  return view;
};

// The list read and the takedown share a prefix: one handler answers both and keeps the posts.
const serveWebPlans = ({ list, afterTakedown, takedown }) => {
  const posts = [];
  let current = list;
  routes[WEB_PLANS] = (p, options) => {
    if (options && options.method === 'POST') {
      posts.push({ path: p, body: JSON.parse(options.body) });
      const answer = takedown ? takedown() : respond({ message: 'Action applied', action: 'content_hidden', flockId: 7 });
      if (answer.ok && afterTakedown) current = afterTakedown;
      return answer;
    }
    return respond({ plans: current });
  };
  return posts;
};

const cardOf = (title) => screen.getByText(title).parentElement.parentElement;

describe('the section lists what the server returns', () => {
  test('a plan shows its title, place, host, times, guest count and the link to its page', async () => {
    serveWebPlans({ list: [aPlan()] });
    await renderConsole();

    expect(screen.getByRole('heading', { name: SECTION })).toBeInTheDocument();
    const card = cardOf('Bowling night');
    expect(card.textContent).toContain('Lucky Strike');
    expect(card.textContent).toContain('host: Dana');
    expect(card.textContent).toContain('3 answers');
    expect(card.textContent).toContain(`for ${new Date('2026-12-24T23:00:00Z').toLocaleString('en-US')}`);
    expect(card.textContent).toContain(`made ${new Date('2026-12-22T15:30:00Z').toLocaleString('en-US')}`);

    const link = within(card).getByRole('link', { name: 'Open its page' });
    expect(link.getAttribute('href')).toBe(`/w/${TOKEN}`);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');

    const button = within(card).getByRole('button', { name: 'Take down' });
    expect(button.className).toContain('hit44');
    expect(calls.filter((c) => c.path === WEB_PLANS && c.method === 'GET')).toHaveLength(1);
  });

  test('missing fields read as words, and one answer is not "1 answers"', async () => {
    serveWebPlans({ list: [aPlan({ title: 'Quiet one', placeName: null, hostName: null, eventTime: null, guestCount: 1, link: null })] });
    await renderConsole();

    const card = cardOf('Quiet one');
    expect(card.textContent).toContain('No place chosen');
    expect(card.textContent).toContain('host: no name given');
    expect(card.textContent).toContain('1 answer');
    expect(card.textContent).not.toContain('1 answers');
    expect(card.textContent).toContain('no time set');
    expect(card.textContent).toContain('Its link no longer works.');
    expect(card.textContent).not.toMatch(/undefined|\bnull\b|Invalid Date/);
    expect(within(card).queryByRole('link')).toBeNull();
  });

  test('text from the server is shown as characters, and only a plan path becomes a link', async () => {
    const markup = '<img src=x onerror="window.__hit = 1"><b>bold</b>';
    serveWebPlans({
      list: [
        aPlan({ id: 1, title: markup, placeName: '<script>window.__hit = 2</script>', hostName: '<i>Dana</i>' }),
        aPlan({ id: 2, title: 'Odd link', link: 'javascript:window.__hit = 3' }),
        aPlan({ id: 3, title: 'Other site', link: `//elsewhere.test/w/${TOKEN}` }),
      ],
    });
    const { container } = await renderConsole();

    const card = cardOf(markup);
    expect(card.textContent).toContain('<script>window.__hit = 2</script>');
    expect(card.textContent).toContain('host: <i>Dana</i>');
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('i')).toBeNull();
    expect(screen.queryByText('bold')).toBeNull();
    expect(window.__hit).toBeUndefined();

    expect(within(cardOf('Odd link')).queryByRole('link')).toBeNull();
    expect(within(cardOf('Other site')).queryByRole('link')).toBeNull();
    expect(screen.getAllByRole('link', { name: 'Open its page' })).toHaveLength(1);
  });

  test('a plan the server has already taken down is not listed', async () => {
    serveWebPlans({ list: [aPlan({ id: 4, title: 'Gone already', status: 'cancelled', link: null }), aPlan()] });
    await renderConsole();

    expect(screen.queryByText('Gone already')).toBeNull();
    expect(screen.getByText('Bowling night')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Take down' })).toHaveLength(1);
  });
});

describe('an empty list and an unread list are told apart', () => {
  test('an empty list shows the empty sentence and no error', async () => {
    serveWebPlans({ list: [] });
    await renderConsole();

    expect(screen.getByRole('heading', { name: SECTION })).toBeInTheDocument();
    expect(screen.getByText(EMPTY)).toBeInTheDocument();
    expect(screen.queryByText(UNREAD)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Take down' })).toBeNull();
  });

  test('a failed load shows the error and never the empty sentence', async () => {
    routes[WEB_PLANS] = () => respond({ error: 'Failed to load web plans' }, { ok: false, status: 500 });
    await renderConsole();

    expect(screen.getByRole('alert').textContent).toBe('Failed to load web plans');
    expect(screen.getByText(UNREAD)).toBeInTheDocument();
    expect(screen.queryByText(EMPTY)).toBeNull();
    // The other queues loaded, and say so.
    expect(screen.getByText('Queue is clear.')).toBeInTheDocument();
    expect(screen.getByText('No venue claims are waiting.')).toBeInTheDocument();
  });

  test('a reply with no list in it is a failed load too', async () => {
    routes[WEB_PLANS] = () => respond({});
    await renderConsole();

    expect(screen.getByRole('alert').textContent).toBe('The website plans came back in a shape this console does not understand. Reload the page.');
    expect(screen.getByText(UNREAD)).toBeInTheDocument();
    expect(screen.queryByText(EMPTY)).toBeNull();
  });

  test('Refresh reads the list again', async () => {
    serveWebPlans({ list: [] });
    await renderConsole();
    expect(screen.getByText(EMPTY)).toBeInTheDocument();

    serveWebPlans({ list: [aPlan()] });
    fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));

    expect(await screen.findByText('Bowling night')).toBeInTheDocument();
    expect(screen.queryByText(EMPTY)).toBeNull();
  });
});

describe('Take down', () => {
  test('asks first, and posts to the plan only after the answer is yes', async () => {
    const posts = serveWebPlans({ list: [aPlan()] });
    await renderConsole();

    const asked = [];
    window.confirm = (question) => { asked.push(question); return false; };
    fireEvent.click(screen.getByRole('button', { name: 'Take down' }));

    expect(asked).toEqual(['Take down Bowling night? Its link will stop working.']);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(posts).toHaveLength(0);
    expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
    expect(screen.getByText('Bowling night')).toBeInTheDocument();

    window.confirm = (question) => { asked.push(question); return true; };
    fireEvent.click(screen.getByRole('button', { name: 'Take down' }));

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(asked).toHaveLength(2);
    expect(posts[0]).toEqual({ path: '/api/admin/web-plans/7/takedown', body: {} });
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.path)).toEqual(['/api/admin/web-plans/7/takedown']);
  });

  test('the typed reason rides in the body, trimmed', async () => {
    const posts = serveWebPlans({ list: [aPlan()] });
    await renderConsole();

    fireEvent.change(screen.getByLabelText('Reason for taking down Bowling night'), { target: { value: '  address of a private home  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take down' }));

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].body).toEqual({ reason: 'address of a private home' });
  });

  test('the row leaves after success and stays gone when the list is read again', async () => {
    const other = aPlan({ id: 8, title: 'Trivia', link: `/w/${linkToken('Cd4')}` });
    const posts = serveWebPlans({
      list: [aPlan(), other],
      // What the server sends for a plan it took down.
      afterTakedown: [aPlan({ status: 'cancelled', link: null }), other],
    });
    routes[ACTIONS] = () => respond({
      actions: posts.length === 0 ? [] : [
        { id: 31, action: 'content_hidden', content_type: 'web_plan', content_id: 7, moderator_name: 'Jay', created_at: '2026-12-22T16:00:00Z' },
      ],
    });
    await renderConsole();

    fireEvent.click(within(cardOf('Bowling night')).getByRole('button', { name: 'Take down' }));

    await waitFor(() => expect(screen.queryByText('Bowling night')).toBeNull());
    expect(screen.getByRole('status').textContent).toBe('Plan taken down. Its link no longer works.');
    expect(screen.getByText('Trivia')).toBeInTheDocument();
    // The list was read again, and the plan the server still sends stays off the screen.
    await waitFor(() => expect(calls.filter((c) => c.path === WEB_PLANS && c.method === 'GET')).toHaveLength(2));
    await waitFor(() => expect(within(cardOf('Trivia')).getByRole('button', { name: 'Take down' }).disabled).toBe(false));
    expect(screen.queryByText('Bowling night')).toBeNull();
    // The takedown's audit row is on the screen, named in words.
    expect(await screen.findByText(/Website plan #7/)).toBeInTheDocument();
    expect(screen.queryByText(/web_plan/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('the row leaves even when the read after the takedown fails', async () => {
    let down = false;
    routes[WEB_PLANS] = (p, options) => {
      if (options && options.method === 'POST') { down = true; return respond({ message: 'Action applied' }); }
      return down ? respond({ error: 'Failed to load web plans' }, { ok: false, status: 500 }) : respond({ plans: [aPlan()] });
    };
    await renderConsole();

    fireEvent.click(screen.getByRole('button', { name: 'Take down' }));

    await waitFor(() => expect(screen.queryByText('Bowling night')).toBeNull());
    expect(await screen.findByText(UNREAD)).toBeInTheDocument();
    expect(screen.queryByText(EMPTY)).toBeNull();
  });

  test("a failed takedown shows the server's sentence and keeps the row", async () => {
    const refusal = 'An account has kept that plan, so it is a plan in the app now. Act on a report about it instead.';
    const posts = serveWebPlans({
      list: [aPlan()],
      takedown: () => respond({ error: refusal }, { ok: false, status: 409 }),
    });
    await renderConsole();

    fireEvent.change(screen.getByLabelText('Reason for taking down Bowling night'), { target: { value: 'spam' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take down' }));

    const card = cardOf('Bowling night');
    expect((await within(card).findByRole('alert')).textContent).toBe(refusal);
    expect(posts).toHaveLength(1);
    expect(screen.getByText('Bowling night')).toBeInTheDocument();
    expect(screen.queryByRole('status')).toBeNull();
    // Still actionable, with the typed reason kept for the next try.
    expect(within(card).getByRole('button', { name: 'Take down' }).disabled).toBe(false);
    expect(screen.getByLabelText('Reason for taking down Bowling night').value).toBe('spam');
  });
});
