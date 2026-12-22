/** Needs you (lib/nestAsks.js nestRows, components/nest/NestRows.js). */
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { nestAsks, nestRows, NEST_ROWS_CAP } from '../lib/nestAsks';
import { heroAction } from '../lib/nestHero';
import NestRows, { NEST_ROW_LEAVE_MS } from '../components/nest/NestRows';
import Icons from '../components/ui/Icons';

const fs = require('fs');
const path = require('path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');
const HOME = APP.slice(APP.indexOf('const HomeScreen = () => {'), APP.indexOf('const renderConsumerVenueCard = '));

const plan = (id, extra = {}) => ({ id, name: `Plan ${id}`, status: 'voting', venue: 'TBD', ...extra });

describe('nestRows', () => {
  test('invites first, then the asks in their order, then nights to rate', () => {
    // An invite waits on a reply to a named friend, and behind three asks it
    // went fifth, under Show 2 more, at every width (seeded run).
    const asks = nestAsks([plan(1, { iOwe: true }), plan(2, { iBudgetOpen: true })], [plan(3)]);
    const rows = nestRows({
      asks,
      invites: [plan(4, { host: 'Leo' })],
      howWasIt: [plan(5, { status: 'confirmed', askHowItWas: true, venue: 'Juniper Bowl' })],
    });
    expect(rows.map((r) => r.kind)).toEqual(['invite', 'owe', 'budget', 'vote', 'how']);
    expect(rows.map((r) => r.title)).toEqual([
      'Leo invited you to Plan 4',
      'Pay your share for Plan 1',
      'Add your budget for Plan 2',
      'Vote on Plan 3',
      'How was Juniper Bowl?',
    ]);
  });

  test('an invite is inside the three that show, whatever else is open', () => {
    const asks = nestAsks([plan(1, { iBudgetOpen: true })], [plan(2), plan(3), plan(5)]);
    const rows = nestRows({ asks, invites: [plan(4, { host: 'Leo Martin' })] });
    expect(rows.slice(0, NEST_ROWS_CAP).map((r) => r.title)).toContain('Leo invited you to Plan 4');
  });

  test('only the ask the hero\'s button carries is left out', () => {
    // The hero shows one button. Its plan's other asks, and the asks of the
    // other plans that night, are rows like any other.
    const asks = nestAsks([plan(1, { iOwe: true })], [plan(1), plan(2), plan(3)]);
    expect(nestRows({ asks, excludeKeys: ['owe:1'] }).map((r) => r.key)).toEqual(['vote:1', 'vote:2', 'vote:3']);
  });

  test('a hero with a budget and a vote open: the button asks the budget, and the vote is a row', () => {
    // Tonight's plan was voting with a budget open: the hero said Add your
    // budget, and the vote appeared nowhere on the Nest until the budget was in.
    const hero = plan(1, { iBudgetOpen: true });
    const asks = nestAsks([hero], [hero]);
    const action = heroAction(hero, asks);
    expect(action.kind).toBe('budget');
    const rows = nestRows({ asks, excludeKeys: [`${action.kind}:${hero.id}`] });
    expect(rows.map((r) => r.title)).toEqual(['Vote on Plan 1']);
  });

  test('the host is named by first name, the way a friend is', () => {
    expect(nestRows({ invites: [plan(4, { host: 'Leo Martin' })] })[0].title).toBe('Leo invited you to Plan 4');
  });

  test('an Unknown host is not named', () => {
    expect(nestRows({ invites: [plan(4, { host: 'Unknown' })] })[0].title).toBe("You're invited to Plan 4");
    expect(nestRows({ invites: [plan(4, {})] })[0].title).toBe("You're invited to Plan 4");
  });

  test('a vote this session has not read is not a row: only the asks handed in are', () => {
    // A voting plan with neither is not in it, so nothing here can accuse the reader of
    // not voting.
    const unread = plan(9, { status: 'voting', votes: [] });
    expect(nestRows({ asks: nestAsks([unread], []) })).toEqual([]);
  });

  test('a night to rate needs a place to rate', () => {
    expect(nestRows({ howWasIt: [plan(5, { askHowItWas: true, venue: 'TBD' })] })).toEqual([]);
  });

  test('the line carries the time and the place as data, TBD as nothing', () => {
    const [row] = nestRows({ asks: nestAsks([], [plan(3, { eventTime: '2026-11-07T19:00:00Z', venue: 'Juniper Bowl' })]) });
    expect(row.eventTime).toBe('2026-11-07T19:00:00Z');
    expect(row.venue).toBe('Juniper Bowl');
    expect(nestRows({ asks: nestAsks([], [plan(3)]) })[0].venue).toBeNull();
  });
});

describe('the Nest builds the rows', () => {
  test('leaving out only the hero button\'s own ask, and saying the time the short way', () => {
    expect(HOME).toMatch(/const nestOpenRows = nestRows\(\{ asks: nestAskList, invites: pendingFlockInvites, friendRequests: pendingRequests, howWasIt: nestRateList, excludeKeys: heroAsk \? \[`\$\{heroAsk\.kind\}:\$\{heroFlock\.id\}`\] : \[\] \}\)/);
    expect(HOME).toMatch(/when: shortWhen\(r\.eventTime, nestNow\),/);
  });

  test('an invite row lands on that invite, called out, as a push for it does', () => {
    // It named one invite ("Leo invited you to Bowling Night") and the tap
    // showed the Messages list.
    expect(HOME).toContain("onClick: r.kind === 'invite' ? () => { setHighlightedInviteId(r.flockId); setCurrentTab('chat'); }");
    expect(HOME).toContain(": () => openNestAsk(r.flockId, r.kind),");
    const LIST = require('fs').readFileSync(require('path').join(__dirname, '..', 'screens', 'ChatListScreen.js'), 'utf8');
    expect(LIST).toContain('const tapped = highlightedInviteId === f.id;');
  });

  test('one place per open loop: a plan with a row is not a card or a same-night row too', () => {
    // Sam's Birthday was a "Vote on" row and again a Coming up card with an
    // accent chip: six entries for four plans.
    expect(HOME).toContain("const rowPlanIds = new Set(nestOpenRows.filter((r) => r.kind !== 'invite').map((r) => r.flockId));");
    expect(HOME).toContain('const cardFlocks = restFlocks.filter((f) => !rowPlanIds.has(f.id));');
    expect(HOME).toContain('const comingList = comingGroups(cardFlocks, nestNow);');
    expect(HOME).toContain('const nestStillOpen = stillOpen(cardFlocks, nestNow)');
    expect(HOME).toContain('sameNight={heroNight.filter((f) => !rowPlanIds.has(f.id)).map((f) => ({');
    // The rows are built before the cards that read them.
    expect(HOME.indexOf('const nestOpenRows = nestRows(')).toBeLessThan(HOME.indexOf('const cardFlocks'));
  });

  test('a plan beside the hero is a state and opens the plan: its asks are Needs you rows', () => {
    const at0 = HOME.indexOf('sameNight={heroNight.filter((f) => !rowPlanIds.has(f.id)).map((f) => ({');
    const block = HOME.slice(at0, HOME.indexOf('}))}', at0));
    expect(block).toMatch(/chip: planChip\(f, \{ needsVote: f\.status === 'voting' && !f\.timePassed && needsMyVote\(f\), voted: iHaveVoted\(f\) \}\),/);
    expect(block).toMatch(/onClick: \(\) => openPlan\(f\.id\),/);
    expect(block).not.toMatch(/openNestAsk|askKindFor/);
  });
});

describe('NestRows', () => {
  const rows = (n) => Array.from({ length: n }, (_, i) => ({
    key: `vote:${i}`, kind: 'vote', flockId: i, title: `Vote on Plan ${i}`, when: 'Sat 7:00 PM', venue: 'Juniper Bowl', onClick: jest.fn(),
  }));

  afterEach(() => { delete window.matchMedia; jest.useRealTimers(); });

  test('nothing needs the reader: nothing is drawn, not even the heading', () => {
    const { container } = render(<NestRows rows={[]} />);
    expect(container.innerHTML).toBe('');
  });

  test('three rows show and the rest wait behind Show N more, which opens in place', () => {
    const list = rows(5);
    render(<NestRows rows={list} />);
    expect(screen.getByRole('heading', { name: 'Needs you' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Vote on Plan/ })).toHaveLength(3);
    const more = screen.getByRole('button', { name: 'Show 2 more' });
    fireEvent.click(more);
    expect(screen.getAllByRole('button', { name: /^Vote on Plan/ })).toHaveLength(5);
    expect(screen.queryByRole('button', { name: /Show \d+ more/ })).toBeNull();
  });

  test('Show N more hands focus to the first row it revealed, never to the top of the page', () => {
    // The button unmounts itself on the tap, and focus fell to <body>; its
    // aria-expanded could only ever say false.
    render(<NestRows rows={rows(5)} />);
    const more = screen.getByRole('button', { name: 'Show 2 more' });
    expect(more).not.toHaveAttribute('aria-expanded');
    more.focus();
    fireEvent.click(more);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Vote on Plan 3/ }));
  });

  test('the keyboard ring is drawn inside each row, where the boxes that clip around it cannot cut it away', () => {
    const css = fs.readFileSync(path.join(__dirname, '..', 'index.css'), 'utf8').replace(/\r\n/g, '\n');
    expect(css).toMatch(/\n:focus-visible \{\n  outline: 2px solid var\(--focus-ring\);\n  outline-offset: 2px;/);
    expect(css).toMatch(/\n\.nest-row-btn:focus-visible \{\n  outline-offset: -3px;\n  border-radius: 10px;\n\}/);
    render(<NestRows rows={rows(5)} />);
    const buttons = [...screen.getAllByRole('button', { name: /^Vote on Plan/ }), screen.getByRole('button', { name: 'Show 2 more' })];
    expect(buttons).toHaveLength(4);
    for (const b of buttons) {
      expect(b).toHaveClass('nest-row-btn');
      // Why it has to be inside: a box between the button and the page clips.
      let clips = 0;
      for (let n = b.parentElement; n; n = n.parentElement) if (n.style && n.style.overflow === 'hidden') clips += 1;
      expect(clips).toBeGreaterThan(0);
    }
  });

  test('an open vote wears the vote sheet\'s mark, and money rows the nest egg', () => {
    const { container } = render(<NestRows rows={rows(1)} />);
    const rowPaths = [...container.querySelectorAll('[data-nest-row="vote"] svg path')].map((p) => p.getAttribute('d'));
    const vote = render(<span data-vote="">{Icons.vote('var(--text-secondary)', 18)}</span>).container;
    const votePaths = [...vote.querySelectorAll('[data-vote] svg path')].map((p) => p.getAttribute('d'));
    expect(votePaths.length).toBeGreaterThan(0);
    for (const d of votePaths) expect(rowPaths).toContain(d);
    const SRC = require('fs').readFileSync(require('path').join(__dirname, '..', 'components', 'nest', 'NestRows.js'), 'utf8');
    expect(SRC).toContain("const ICON = { owe: 'nestEgg', budget: 'nestEgg', vote: 'vote',");
    // Every ask a row can carry has a glyph: a kind without one would throw on draw.
    const { NEST_ROW_TITLE } = require('../lib/nestAsks');
    const glyphs = SRC.match(/const ICON = \{([^}]+)\}/)[1];
    Object.keys(NEST_ROW_TITLE).forEach((kind) => expect(glyphs).toMatch(new RegExp(`\\b${kind}: '`)));
  });

  test('one tap closes the loop: the row calls its own target', () => {
    const list = rows(1);
    render(<NestRows rows={list} />);
    fireEvent.click(screen.getByRole('button', { name: /Vote on Plan 0/ }));
    expect(list[0].onClick).toHaveBeenCalledTimes(1);
  });

  test('the time and the place sit on one line, each unbroken, and the dot goes with the place', () => {
    // At 320 the line broke after the dot: "Tomorrow at 7:00 PM ·" over
    // "Juniper Bowl".
    const { container } = render(<NestRows rows={rows(1)} />);
    const spans = [...container.querySelectorAll('span')].filter((s) => s.style.whiteSpace === 'nowrap');
    expect(spans.map((s) => s.textContent)).toEqual(['Sat 7:00 PM', '· Juniper Bowl']);
  });

  test('a closed loop folds away over 220 ms, then goes', () => {
    jest.useFakeTimers();
    window.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {} });
    const list = rows(2);
    const { rerender, container } = render(<NestRows rows={list} />);
    rerender(<NestRows rows={[list[1]]} />);
    const leaving = container.querySelector('[data-nest-row][aria-hidden="true"]');
    expect(leaving).not.toBeNull();
    expect(leaving.style.gridTemplateRows).toBe('0fr');
    expect(leaving.style.opacity).toBe('0');
    expect(leaving.querySelector('button').disabled).toBe(true);
    act(() => { jest.advanceTimersByTime(NEST_ROW_LEAVE_MS + 40); });
    expect(container.querySelector('[data-nest-row][aria-hidden="true"]')).toBeNull();
    expect(screen.getAllByRole('button', { name: /^Vote on Plan/ })).toHaveLength(1);
  });

  test('under Reduce Motion it goes at once', () => {
    window.matchMedia = () => ({ matches: true, addListener() {}, removeListener() {} });
    const list = rows(2);
    const { rerender, container } = render(<NestRows rows={list} />);
    rerender(<NestRows rows={[list[1]]} />);
    expect(container.querySelector('[data-nest-row][aria-hidden="true"]')).toBeNull();
  });

  test('the last loop closing takes the heading with it', () => {
    jest.useFakeTimers();
    window.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {} });
    const { rerender, container } = render(<NestRows rows={rows(1)} />);
    rerender(<NestRows rows={[]} />);
    act(() => { jest.advanceTimersByTime(NEST_ROW_LEAVE_MS + 40); });
    expect(container.innerHTML).toBe('');
  });
});

describe('a friend request on the Nest', () => {
  test('one row says who is waiting, after the asks and before the nights to rate', () => {
    const rows = nestRows({
      asks: nestAsks([plan(1, { iOwe: true })]),
      friendRequests: [{ id: 9, name: 'Diego Ruiz' }],
      howWasIt: [plan(5, { status: 'confirmed', askHowItWas: true, venue: 'Juniper Bowl' })],
    });
    expect(rows.map((r) => r.kind)).toEqual(['owe', 'friends', 'how']);
    expect(rows[1].title).toBe('Diego wants to be friends');
  });

  test('several requests are one row that names the first', () => {
    expect(nestRows({ friendRequests: [{ id: 1, name: 'Diego' }, { id: 2, name: 'Sam Lee' }] })[0].title).toBe('Diego and Sam want to be friends');
    expect(nestRows({ friendRequests: [{ id: 1, name: 'Diego' }, { id: 2, name: 'Sam' }, { id: 3, name: 'Ana' }] })[0].title).toBe('Diego and 2 others want to be friends');
    expect(nestRows({ friendRequests: [{ id: 1 }] })[0].title).toBe('Someone wants to be friends');
    expect(nestRows({ friendRequests: [] })).toEqual([]);
  });

  test('the row opens Add friends on Requests, and the requests are read on signing in', () => {
    expect(HOME).toMatch(/friendRequests: pendingRequests/);
    // The Nest's own Add friends opener, which lands on Requests while one is waiting.
    expect(HOME).toMatch(/: r\.kind === 'friends' \? openAddFriendsFromNest\n/);
    expect(APP).toMatch(/if \(requestsTabBadge > 0\) setAddFriendsTab\('requests'\);/);
    expect(APP).toMatch(/useEffect\(\(\) => \{\n\s+if \(authUser\?\.id\) refreshFriendRequests\(\);\n\s+\}, \[authUser\?\.id, refreshFriendRequests\]\);/);
  });

  test('the row draws with its own icon and opens on a tap', () => {
    const onClick = jest.fn();
    render(<NestRows rows={[{ key: 'friends:requests', kind: 'friends', flockId: 'requests', title: 'Diego wants to be friends', onClick }]} />);
    fireEvent.click(screen.getByRole('button', { name: /Diego wants to be friends/ }));
    expect(onClick).toHaveBeenCalled();
    expect(typeof Icons.userPlus).toBe('function');
  });
});
