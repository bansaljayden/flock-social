/**
 * TWO QUICK VOTE TAPS LAND IN THE ORDER THEY WERE MADE.
 *
 * updateFlockVotes used to send every tap at once. Tap Kome, then Ramen, and
 * two POSTs were in flight together: whichever answer came back last set the
 * tiles, so the screen could settle on Kome while the server held Ramen, or
 * (when the requests themselves crossed) the server could end on Kome while
 * the screen said Ramen. A first tap that failed after the second was made
 * also rolled the tiles back over a second that had saved, under "Your vote
 * didn't save".
 *
 * Now each plan's vote writes go one at a time, a tap that a newer one has
 * replaced before it was sent is never sent, only the newest tap's answer
 * sets the tiles, and a refusal puts back the last tally the server answered
 * with rather than whatever was on screen at that tap.
 *
 * HOW TO RUN
 *   cd frontend && CI=true npx react-scripts test --watchAll=false voteTapsInOrder
 */

const fs = require('fs');
const path = require('path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');

const OPEN = 'const updateFlockVotes = useCallback((flockId, newVotes) => {';
const CLOSE = '\n  }, [showToast, loadFlockVotes]);';
const BODY = (() => {
  const from = APP.indexOf(OPEN);
  const to = APP.indexOf(CLOSE, from);
  return APP.slice(from + OPEN.length, to);
})();

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

const flush = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };

const KOME = { venue: 'Kome', voters: ['Ava'], guestCount: 0 };
const tapped = (venue) => [{ ...KOME, voters: venue === 'Kome' ? ['Ava', 'You'] : ['Ava'] },
  ...(venue === 'Ramen' ? [{ venue: 'Ramen', voters: ['You'], guestCount: 0 }] : [])];

function rig() {
  const sent = [];
  const state = { flocks: [{ id: 7, votes: [KOME] }] };
  const scope = {
    flocksRef: { current: state.flocks },
    setFlocks: (update) => {
      state.flocks = typeof update === 'function' ? update(state.flocks) : update;
      scope.flocksRef.current = state.flocks;
    },
    hapticTap: () => {},
    hapticRefused: () => {},
    voteForVenue: jest.fn((flockId, venue) => { const d = deferred(); sent.push({ venue, d }); return d.promise; }),
    clearVenueVote: jest.fn(() => { const d = deferred(); sent.push({ venue: null, d }); return d.promise; }),
    normalizeVotes: (raw, _me, previous) => (Array.isArray(raw) ? raw : previous),
    meRef: { current: { id: 1, name: 'Jay' } },
    showToast: jest.fn(),
    userMessage: (_e, fallback) => fallback,
    loadFlockVotes: jest.fn(),
    votesLoadedRef: { current: new Set() },
    voteWritesRef: { current: new Map() },
  };
  const names = Object.keys(scope);
  // eslint-disable-next-line no-new-func
  const run = new Function(...names, 'flockId', 'newVotes', BODY);
  const tap = (venue) => run(...names.map((n) => scope[n]), 7, tapped(venue));
  const tiles = () => state.flocks[0].votes.map((v) => `${v.venue}:${v.voters.join('+')}`);
  return { scope, sent, tap, tiles };
}

const tally = (venue) => ({ votes: tapped(venue) });

describe('vote taps on one plan', () => {
  test('the lift found the function', () => {
    expect(BODY.length).toBeGreaterThan(500);
    expect(BODY).toContain('voteWritesRef');
  });

  test('a second tap is not sent until the first has answered', async () => {
    const { sent, tap } = rig();
    tap('Kome');
    await flush();
    tap('Ramen');
    await flush();
    expect(sent.map((s) => s.venue)).toEqual(['Kome']);
    sent[0].d.resolve(tally('Kome'));
    await flush();
    expect(sent.map((s) => s.venue)).toEqual(['Kome', 'Ramen']);
  });

  test('only the newest tap\'s answer sets the tiles', async () => {
    const { sent, tap, tiles } = rig();
    tap('Kome');
    await flush();
    tap('Ramen');
    await flush();
    // The first answer comes back while Ramen is on screen: it is history.
    sent[0].d.resolve(tally('Kome'));
    await flush();
    expect(tiles()).toEqual(['Kome:Ava', 'Ramen:You']);
    sent[1].d.resolve(tally('Ramen'));
    await flush();
    expect(tiles()).toEqual(['Kome:Ava', 'Ramen:You']);
  });

  test('a tap replaced before it was sent is never sent', async () => {
    const { sent, tap, tiles } = rig();
    tap('Kome');
    await flush();
    tap('Ramen');
    tap('Kome');
    await flush();
    sent[0].d.resolve(tally('Kome'));
    await flush();
    // Ramen was replaced while it waited; the newest pick, Kome, goes.
    expect(sent.map((s) => s.venue)).toEqual(['Kome', 'Kome']);
    sent[1].d.resolve(tally('Kome'));
    await flush();
    expect(tiles()).toEqual(['Kome:Ava+You']);
  });

  test('a first tap that fails after a second was made says nothing and moves nothing', async () => {
    const { scope, sent, tap, tiles } = rig();
    tap('Kome');
    await flush();
    tap('Ramen');
    await flush();
    sent[0].d.reject(new Error('offline'));
    await flush();
    expect(scope.showToast).not.toHaveBeenCalled();
    expect(tiles()).toEqual(['Kome:Ava', 'Ramen:You']);
    // And the second still goes, and lands.
    expect(sent.map((s) => s.venue)).toEqual(['Kome', 'Ramen']);
    sent[1].d.resolve(tally('Ramen'));
    await flush();
    expect(tiles()).toEqual(['Kome:Ava', 'Ramen:You']);
    expect(scope.showToast).not.toHaveBeenCalled();
  });

  test('a refused newest tap goes back to what the server last said, not to the tap before it', async () => {
    const { scope, sent, tap, tiles } = rig();
    tap('Kome');
    await flush();
    tap('Ramen');
    await flush();
    sent[0].d.reject(new Error('offline'));
    await flush();
    sent[1].d.reject(new Error('offline'));
    await flush();
    // Neither saved: the tiles are the ones from before the first tap, not
    // the unsaved Kome the second tap was made over.
    expect(tiles()).toEqual(['Kome:Ava']);
    expect(scope.showToast).toHaveBeenCalledTimes(1);
    expect(scope.showToast.mock.calls[0][0]).toMatch(/^Your vote didn't save\./);
  });

  test('and when the first did save, a refused second goes back to the first', async () => {
    const { sent, tap, tiles } = rig();
    tap('Kome');
    await flush();
    tap('Ramen');
    await flush();
    sent[0].d.resolve(tally('Kome'));
    await flush();
    sent[1].d.reject(new Error('offline'));
    await flush();
    expect(tiles()).toEqual(['Kome:Ava+You']);
  });

  test('a single tap still behaves as it did', async () => {
    const { scope, sent, tap, tiles } = rig();
    tap('Ramen');
    await flush();
    expect(sent.map((s) => s.venue)).toEqual(['Ramen']);
    sent[0].d.resolve({ votes: [{ venue: 'Ramen', voters: ['You', 'Bo'], guestCount: 0 }] });
    await flush();
    expect(tiles()).toEqual(['Ramen:You+Bo']);
    expect(scope.votesLoadedRef.current.has(7)).toBe(true);
    // A later tap, after everything settled, starts fresh.
    tap('Kome');
    await flush();
    expect(sent.map((s) => s.venue)).toEqual(['Ramen', 'Kome']);
    sent[1].d.reject(new Error('offline'));
    await flush();
    expect(tiles()).toEqual(['Ramen:You+Bo']);
  });
});
