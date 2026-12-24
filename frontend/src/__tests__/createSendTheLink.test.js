/**
 * The made step's Send the link button: how a send ends, and what its answer does once the
 * screen has moved on. Also a plan that finishes being made while its screen is hidden.
 */

const React = require('react');
const fs = require('fs');
const path = require('path');
const { render, screen, fireEvent, act, cleanup } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  createFlock: jest.fn(),
  createFlockInviteLink: jest.fn(),
  sendMessage: jest.fn(),
  userMessage: (err, fallback) => fallback,
}));
jest.mock('../services/haptics', () => ({ hapticSuccess: jest.fn() }));
jest.mock('../components/ui/BirdieBird', () => {
  const Stub = () => null;
  return { __esModule: true, default: Stub, BirdieStill: Stub, BirdNote: Stub, WARM_BIRD: {} };
});

const api = require('../services/api');
const CreateScreen = require('../screens/CreateScreen').default;

const CREATE_SRC = fs.readFileSync(path.join(__dirname, '..', 'screens', 'CreateScreen.js'), 'utf8');

// Every parameter CreateScreen takes, read off its own signature.
const PARAMS = (() => {
  const start = CREATE_SRC.indexOf('export default function CreateScreen({');
  const block = CREATE_SRC.slice(start, CREATE_SRC.indexOf('}) {', start));
  return [...block.matchAll(/^\s+([A-Za-z_]\w*),/gm)].map((m) => m[1]);
})();

const Stub = () => null;
const ANA = { id: 2, name: 'Ana' };
const BEN = { id: 3, name: 'Ben' };
function props() {
  const out = {};
  for (const name of PARAMS) {
    out[name] = /^(set|handle|show|start|persist|send|on[A-Z])/.test(name) ? jest.fn() : undefined;
  }
  return {
    ...out,
    DialogBehavior: Stub,
    ListSkeleton: Stub,
    SearchInputLocal: Stub,
    Toggle: Stub,
    formatEventTime: () => 'Fri 8:00 PM',
    isServerId: () => true,
    resolveEventTime: () => new Date('2026-11-06T20:00:00Z'),
    resolveVenuePhoto: () => null,
    authUser: { id: 1, name: 'Ren' },
    colors: {},
    styles: {},
    emailConfirmLine: null,
    flockBudgetContext: 'dinner',
    flockCashPool: false,
    flockGhostMode: true,
    flockDate: 'today',
    flockTime: '20:00',
    flockFriends: [ANA, BEN],
    flockName: 'Friday',
    flockNameError: '',
    inviteResults: [],
    inviteSearch: '',
    inviteSearchError: '',
    inviteSearching: false,
    isLoading: false,
    nameFromEventRef: { current: '' },
    needsEmailVerification: () => false,
    newlyCreatedFlockRef: { current: null },
    selectedVenueForCreate: null,
    suggestedUsers: [],
    waitingDmIds: new Set(),
  };
}

const FLOCK = { id: 77, name: 'Friday', creator_id: 1, event_time: '2026-11-06T20:00:00Z' };
const LINK = 'https://flock.test/i/abc';
const SHARED = { title: 'Friday', text: "Friday, Fri 8:00 PM. Say if you're in, no app needed.", url: LINK };

// An answer the test gives when it chooses to.
const waiting = () => {
  const held = {};
  held.promise = new Promise((resolve, reject) => { held.resolve = resolve; held.reject = reject; });
  return held;
};

const named = (name) => Object.assign(new Error(name), { name });

// jsdom has neither a share sheet nor a clipboard, so each test gives the browser its own.
const giveBrowser = ({ share, writeText }) => {
  if (share) Object.defineProperty(window.navigator, 'share', { configurable: true, value: share });
  if (writeText) Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText } });
};

afterEach(() => {
  cleanup();
  delete window.navigator.share;
  delete window.navigator.clipboard;
});

const alone = (p) => React.createElement(CreateScreen, p);

// Makes the plan and stops on the made step. `mint` is the answer to the link the create asks
// for, and `draw` is what the screen is drawn inside.
async function madeStep(mint = Promise.resolve({ url: LINK }), draw = alone) {
  api.createFlock.mockResolvedValue({ flock: FLOCK, invited_user_ids: [ANA.id, BEN.id] });
  api.createFlockInviteLink.mockReturnValue(mint);
  const p = props();
  const view = render(draw(p));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Create flock/ })); });
  expect(screen.getByText('Friday is made.')).toBeTruthy();
  return { p, view };
}

const sendButton = () => screen.getByRole('button', { name: /Send the link|Getting the link/ });
const tapSend = () => act(async () => { fireEvent.click(sendButton()); });
// Everything the refused copy's way out touches.
const inviteSheetCalls = (p) => [p.setFlockInviteSelected, p.setFlockInviteSearch, p.setCopiedInviteUrl, p.setShowFlockInviteModal]
  .reduce((n, fn) => n + fn.mock.calls.length, 0);
const nothingHappened = (p) => {
  expect(inviteSheetCalls(p)).toBe(0);
  expect(p.showToast).not.toHaveBeenCalled();
  expect(p.setCurrentScreen).not.toHaveBeenCalled();
};

test('the harness reads the whole signature', () => {
  expect(PARAMS.length).toBeGreaterThan(40);
  expect(PARAMS).toEqual(expect.arrayContaining(['setCopiedInviteUrl', 'setShowFlockInviteModal', 'setCurrentScreen', 'showToast']));
});

describe('a send that is answered while the made step is up', () => {
  test('the share sheet takes the link, and the chat opens', async () => {
    const share = jest.fn(() => Promise.resolve());
    giveBrowser({ share });
    const { p } = await madeStep();
    await tapSend();
    expect(share.mock.calls).toEqual([[SHARED]]);
    expect(p.setCurrentScreen.mock.calls).toEqual([['chatDetail']]);
    expect(p.showToast).not.toHaveBeenCalled();
    expect(inviteSheetCalls(p)).toBe(0);
  });

  test('backing out of the share sheet opens the chat, with nothing said', async () => {
    const writeText = jest.fn(() => Promise.resolve());
    giveBrowser({ share: jest.fn(() => Promise.reject(named('AbortError'))), writeText });
    const { p } = await madeStep();
    await tapSend();
    expect(p.setCurrentScreen.mock.calls).toEqual([['chatDetail']]);
    expect(writeText).not.toHaveBeenCalled();
    expect(p.showToast).not.toHaveBeenCalled();
    expect(inviteSheetCalls(p)).toBe(0);
  });

  test('with no share sheet the link is copied, the toast says so, and the chat opens', async () => {
    const writeText = jest.fn(() => Promise.resolve());
    giveBrowser({ writeText });
    const { p } = await madeStep();
    await tapSend();
    expect(writeText.mock.calls).toEqual([[LINK]]);
    expect(p.showToast.mock.calls).toEqual([['Invite link copied']]);
    expect(p.setCurrentScreen.mock.calls).toEqual([['chatDetail']]);
    expect(inviteSheetCalls(p)).toBe(0);
  });

  test('a share sheet that fails goes on to the copy', async () => {
    const writeText = jest.fn(() => Promise.resolve());
    giveBrowser({ share: jest.fn(() => Promise.reject(named('NotAllowedError'))), writeText });
    const { p } = await madeStep();
    await tapSend();
    expect(writeText.mock.calls).toEqual([[LINK]]);
    expect(p.showToast.mock.calls).toEqual([['Invite link copied']]);
    expect(p.setCurrentScreen.mock.calls).toEqual([['chatDetail']]);
  });

  test('a copy the browser refuses opens the chat on its invite sheet, with the link to copy', async () => {
    giveBrowser({ writeText: jest.fn(() => Promise.reject(named('NotAllowedError'))) });
    const { p } = await madeStep();
    await tapSend();
    expect(p.setFlockInviteSelected.mock.calls).toEqual([[[]]]);
    expect(p.setFlockInviteSearch.mock.calls).toEqual([['']]);
    expect(p.setCopiedInviteUrl.mock.calls).toEqual([[LINK]]);
    expect(p.setShowFlockInviteModal.mock.calls).toEqual([[true]]);
    expect(p.showToast.mock.calls).toEqual([["Couldn't copy the link. It's here to copy.", 'error']]);
    expect(p.setCurrentScreen.mock.calls).toEqual([['chatDetail']]);
  });

  test('a browser with no clipboard at all ends the same way as a refused copy', async () => {
    const { p } = await madeStep();
    await tapSend();
    expect(p.setCopiedInviteUrl.mock.calls).toEqual([[LINK]]);
    expect(p.setShowFlockInviteModal.mock.calls).toEqual([[true]]);
    expect(p.setCurrentScreen.mock.calls).toEqual([['chatDetail']]);
  });
});

describe('an answer that comes after the made step was left', () => {
  // The tap, then Not now, then the screen going as App.js takes it down for any other screen.
  async function tapThenLeave(view, p) {
    await tapSend();
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(p.setCurrentScreen.mock.calls).toEqual([['chatDetail']]);
    view.unmount();
    p.setCurrentScreen.mockClear();
  }

  test('a refused copy opens no invite sheet, says nothing and goes nowhere', async () => {
    const copy = waiting();
    giveBrowser({ writeText: jest.fn(() => copy.promise) });
    const { p, view } = await madeStep();
    await tapThenLeave(view, p);
    await act(async () => { copy.reject(named('NotAllowedError')); });
    nothingHappened(p);
  });

  test('a copy that went through is not announced over another screen', async () => {
    const copy = waiting();
    giveBrowser({ writeText: jest.fn(() => copy.promise) });
    const { p, view } = await madeStep();
    await tapThenLeave(view, p);
    await act(async () => { copy.resolve(); });
    nothingHappened(p);
  });

  test('a share sheet that closes later does not pull the person back to the chat', async () => {
    for (const end of [(sheet) => sheet.resolve(), (sheet) => sheet.reject(named('AbortError'))]) {
      const sheet = waiting();
      giveBrowser({ share: jest.fn(() => sheet.promise) });
      const { p, view } = await madeStep();
      await tapThenLeave(view, p);
      await act(async () => { end(sheet); });
      nothingHappened(p);
    }
  });

  test('a share sheet that fails later does not go on to the copy', async () => {
    const sheet = waiting();
    const writeText = jest.fn(() => Promise.reject(named('NotAllowedError')));
    giveBrowser({ share: jest.fn(() => sheet.promise), writeText });
    const { p, view } = await madeStep();
    await tapThenLeave(view, p);
    await act(async () => { sheet.reject(named('NotAllowedError')); });
    expect(writeText).not.toHaveBeenCalled();
    nothingHappened(p);
  });

  test('a link that finishes being made later is not announced, and neither is one that failed', async () => {
    for (const end of [(mint) => mint.resolve({ url: LINK }), (mint) => mint.reject(new Error('down'))]) {
      const mint = waiting();
      // Both outcomes are handled by the screen; this keeps the bare promise from being reported.
      mint.promise.catch(() => {});
      const { p, view } = await madeStep(mint.promise);
      await tapThenLeave(view, p);
      await act(async () => { end(mint); });
      nothingHappened(p);
    }
  });
});

// App.js draws this screen and several others inside a loading boundary at one place in the
// tree. While the next screen's code is on its way, the boundary keeps this one mounted and
// hidden rather than taking it down.
const inBoundary = (Next) => (p, on = 'create') => React.createElement(
  React.Suspense,
  { fallback: React.createElement('p', null, 'Loading') },
  on === 'create' ? React.createElement(CreateScreen, p) : React.createElement(Next),
);

describe('a link the connection dropped', () => {
  const dropped = () => Object.assign(new Error('offline'), { isNetworkError: true });
  beforeEach(() => { jest.useFakeTimers(); api.createFlockInviteLink.mockReset(); });
  afterEach(() => { jest.useRealTimers(); });
  const make = async (...answers) => {
    api.createFlock.mockResolvedValue({ flock: FLOCK, invited_user_ids: [ANA.id, BEN.id] });
    for (const answer of answers) api.createFlockInviteLink.mockImplementationOnce(answer);
    const p = props();
    render(alone(p));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Create flock/ })); });
    return p;
  };
  const wait = (ms) => act(async () => { jest.advanceTimersByTime(ms); });

  test('is asked for again, so the first tap shares it', async () => {
    const share = jest.fn(() => Promise.resolve());
    giveBrowser({ share });
    const p = await make(() => Promise.reject(dropped()), () => Promise.resolve({ url: LINK }));
    await wait(1500);
    expect(api.createFlockInviteLink.mock.calls).toEqual([[FLOCK.id], [FLOCK.id]]);
    await tapSend();
    expect(share.mock.calls).toEqual([[SHARED]]);
    expect(p.showToast).not.toHaveBeenCalled();
  });

  test('is asked for three times at most, and an answer that is a no is not asked again', async () => {
    await make(() => Promise.reject(dropped()), () => Promise.reject(dropped()), () => Promise.reject(dropped()));
    await wait(1500); await wait(5000); await wait(60000);
    expect(api.createFlockInviteLink).toHaveBeenCalledTimes(3);
    cleanup();
    api.createFlockInviteLink.mockReset();
    await make(() => Promise.reject(new Error('refused')));
    await wait(60000);
    expect(api.createFlockInviteLink).toHaveBeenCalledTimes(1);
  });
});

describe('a plan that finishes being made while its screen is hidden', () => {
  test('does not take the place of the plan on show, and says where it went', async () => {
    const create = waiting();
    api.createFlock.mockReturnValue(create.promise);
    api.createFlockInviteLink.mockResolvedValue({ url: LINK });
    const draw = inBoundary(React.lazy(() => new Promise(() => {})));
    const p = props();
    const view = render(draw(p));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Create flock/ })); });
    await act(async () => { view.rerender(draw(p, 'next')); });
    expect(screen.getByText('Loading')).toBeTruthy();
    await act(async () => { create.resolve({ flock: FLOCK, invited_user_ids: [ANA.id, BEN.id] }); });
    expect(p.setSelectedFlockId).not.toHaveBeenCalled();
    expect(p.showToast.mock.calls).toEqual([['Friday is in your plans.']]);
  });

  test('made on the screen in view, it is the plan on show', async () => {
    const { p } = await madeStep();
    expect(p.setSelectedFlockId.mock.calls).toEqual([[FLOCK.id]]);
    expect(p.showToast).not.toHaveBeenCalled();
  });
});

describe('a made step kept hidden while the next screen loads', () => {
  async function tapThenHide(writeText) {
    giveBrowser({ writeText });
    const draw = inBoundary(React.lazy(() => new Promise(() => {})));
    const { p, view } = await madeStep(undefined, draw);
    await tapSend();
    await act(async () => { view.rerender(draw(p, 'next')); });
    expect(screen.getByText('Loading')).toBeTruthy();
    // Still in the page, and out of reach.
    expect(screen.getByText('Friday is made.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Send the link|Getting the link/ })).toBeNull();
    return { p, view, draw };
  }

  test('an answer that comes while it is hidden does nothing', async () => {
    const copy = waiting();
    const { p } = await tapThenHide(jest.fn(() => copy.promise));
    await act(async () => { copy.reject(named('NotAllowedError')); });
    nothingHappened(p);
  });

  test('back on the screen the button takes a tap again, and the old answer still does nothing', async () => {
    const first = waiting();
    const second = waiting();
    const writeText = jest.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { p, view, draw } = await tapThenHide(writeText);
    await act(async () => { view.rerender(draw(p, 'create')); });
    expect(sendButton().disabled).toBe(false);
    await tapSend();
    expect(writeText).toHaveBeenCalledTimes(2);
    await act(async () => { first.reject(named('NotAllowedError')); });
    nothingHappened(p);
    await act(async () => { second.resolve(); });
    expect(p.showToast.mock.calls).toEqual([['Invite link copied']]);
    expect(p.setCurrentScreen.mock.calls).toEqual([['chatDetail']]);
  });
});

describe('one send at a time', () => {
  // Two taps in one batch: the second lands before the button has been redrawn as disabled.
  const tapTwice = () => act(async () => {
    const button = sendButton();
    fireEvent.click(button);
    fireEvent.click(button);
  });

  test('while a send waits the button is disabled, and a tap on it starts nothing', async () => {
    const sheet = waiting();
    const share = jest.fn(() => sheet.promise);
    giveBrowser({ share });
    await madeStep();
    await tapSend();
    expect(sendButton().disabled).toBe(true);
    await tapSend();
    expect(share).toHaveBeenCalledTimes(1);
  });

  test('two taps before the button redraws open one share sheet', async () => {
    const sheet = waiting();
    const share = jest.fn(() => sheet.promise);
    giveBrowser({ share });
    const { p } = await madeStep();
    await tapTwice();
    expect(share).toHaveBeenCalledTimes(1);
    await act(async () => { sheet.resolve(); });
    expect(p.setCurrentScreen.mock.calls).toEqual([['chatDetail']]);
  });

  test('two taps before the button redraws copy once and say so once', async () => {
    const writeText = jest.fn(() => Promise.resolve());
    giveBrowser({ writeText });
    const { p } = await madeStep();
    await tapTwice();
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(p.showToast.mock.calls).toEqual([['Invite link copied']]);
    expect(p.setCurrentScreen.mock.calls).toEqual([['chatDetail']]);
  });

  test('two taps while the link is still being made ask for it once and say it is ready once', async () => {
    // The link the create asked for failed, so the tap asks again.
    const { p } = await madeStep(Promise.reject(new Error('down')));
    const again = waiting();
    api.createFlockInviteLink.mockClear();
    api.createFlockInviteLink.mockReturnValue(again.promise);
    await tapTwice();
    expect(api.createFlockInviteLink).toHaveBeenCalledTimes(1);
    await act(async () => { again.resolve({ url: LINK }); });
    expect(p.showToast.mock.calls).toEqual([['Link ready. Tap Send the link again.']]);
  });

  test('a tap is taken again once the last send has ended on this screen', async () => {
    const share = jest.fn(() => Promise.resolve());
    giveBrowser({ share });
    const { p } = await madeStep(Promise.reject(new Error('down')));
    // The first try at the link fails, the second makes it, the third tap sends it.
    api.createFlockInviteLink.mockReturnValue(Promise.reject(new Error('still down')));
    await tapSend();
    expect(p.showToast.mock.calls).toEqual([["Couldn't make an invite link. Try again.", 'error']]);
    api.createFlockInviteLink.mockReturnValue(Promise.resolve({ url: LINK }));
    await tapSend();
    expect(p.showToast).toHaveBeenLastCalledWith('Link ready. Tap Send the link again.');
    expect(share).not.toHaveBeenCalled();
    await tapSend();
    expect(share.mock.calls).toEqual([[SHARED]]);
    expect(p.setCurrentScreen.mock.calls).toEqual([['chatDetail']]);
  });
});
