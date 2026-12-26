/** A join or a leave in the open chat reads again what only the server counts. */
const fs = require('fs');
const path = require('path');
const { spacedReads } = require('../lib/readUntilQuiet');
const { mergeBudgetUpdate } = require('../lib/budgetStatus');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');

function listen(over = {}) {
  const head = '  useEffect(() => {\n    const isOpen = (flockId) => catchUpTargetRef';
  const at = APP.indexOf(head);
  expect(at).toBeGreaterThan(-1);
  const src = APP.slice(at, APP.indexOf('\n  }, []);', at) + '\n  }, []);'.length);
  const live = {};
  const on = (name) => (fn) => { live[name] = fn; return () => { delete live[name]; }; };
  let stop;
  const env = {
    useEffect: (run) => { stop = run(); },
    catchUpTargetRef: { current: { screen: 'chatDetail', flockId: 5 } },
    refreshFlockRosterRef: { current: jest.fn() },
    spacedReads,
    ROSTER_REREAD_GAP_MS: 5000,
    onFlockInviteResponded: on('answered'),
    onFlockMemberLeft: on('left'),
    onGuestRsvp: on('guest'),
    flocksRef: { current: [{ id: 5, budgetEnabled: false }] },
    getBudgetStatus: jest.fn(),
    setBudgetStatus: jest.fn(),
    mergeBudgetUpdate,
    ...over,
  };
  new Function(...Object.keys(env), src)(...Object.values(env));
  return { live, env, stop: () => stop() };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test('a join and a leave in the open chat read the roster the bill divides by', () => {
  const { live, env } = listen();
  live.answered({ flockId: 5, userId: 8, action: 'accepted' });
  expect(env.refreshFlockRosterRef.current).toHaveBeenCalledWith(5);
  // Several at once are one read now and one after the gap.
  live.left({ flockId: 5, userId: 8 });
  live.left({ flockId: 5, userId: 7 });
  expect(env.refreshFlockRosterRef.current).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(5000);
  expect(env.refreshFlockRosterRef.current).toHaveBeenCalledTimes(2);
});

test('a no, another plan and a closed chat read nothing', () => {
  const { live, env, stop } = listen();
  live.answered({ flockId: 5, userId: 8, action: 'declined' });
  live.left({ flockId: 6, userId: 8 });
  env.catchUpTargetRef.current = { screen: 'main', flockId: 5 };
  live.left({ flockId: 5, userId: 8 });
  expect(env.refreshFlockRosterRef.current).not.toHaveBeenCalled();
  stop();
  expect(live).toEqual({});
});

describe('an open budget', () => {
  // This person has tapped Change, so the form is open over an answer the server still holds.
  const held = { flockId: 5, budgetEnabled: true, budgetLocked: false, ceiling: null, submissionCount: 2, totalMembers: 2, memberCount: 2, isReady: false, userSubmitted: false, userAmount: 40 };
  const served = { ...held, flockId: undefined, totalMembers: 3, memberCount: 3, userSubmitted: true };

  test.each(['answered', 'left', 'guest'])('is counted again (%s), and an answer being changed keeps its form', async (event) => {
    let status = held;
    const { live, env } = listen({
      flocksRef: { current: [{ id: 5, budgetEnabled: true }] },
      getBudgetStatus: jest.fn(() => Promise.resolve(served)),
      setBudgetStatus: (next) => { status = next(status); },
    });
    live[event]({ flockId: 5, userId: 8, action: 'accepted' });
    await Promise.resolve();
    await Promise.resolve();
    expect(env.getBudgetStatus).toHaveBeenCalledWith(5);
    expect(status).toMatchObject({ totalMembers: 3, memberCount: 3, userSubmitted: false, flockId: 5 });
  });

  test('is not read when it is off or settled', () => {
    for (const plan of [{ id: 5, budgetEnabled: false }, { id: 5, budgetEnabled: true, budgetLocked: true }]) {
      const { live, env } = listen({ flocksRef: { current: [plan] } });
      live.guest({ flockId: 5 });
      expect(env.getBudgetStatus).not.toHaveBeenCalled();
    }
  });
});
