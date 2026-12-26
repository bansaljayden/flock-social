/** "Load earlier messages" asked for before a reconnect, answered after it. */

const fs = require('fs');
const path = require('path');
const { extractDeclaration, liftCallback } = require('./helpers/liftSource.cjs');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');
const HELPERS = ['SERVER_ID_MAX', 'isServerId', 'prependOlder', 'oldestServerId', 'DM_PAGE_SIZE'];
const H = new Function(`${HELPERS.map((n) => extractDeclaration(APP, n)).join('\n')}\nreturn { ${HELPERS.join(', ')} };`)();

const rows = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => ({ id: from + i }));

function setup(name, key) {
  const state = { list: [{ [key]: 7, messages: rows(51, 100) }], atTop: {} };
  let answer;
  const read = () => new Promise((resolve) => { answer = resolve; });
  const scope = {
    ...H,
    useCallback: (fn) => fn,
    setOlderLoading: () => {},
    retractionsRef: { current: { seq: 0, log: [] } },
    retractedSince: () => null,
    dropRetracted: (list) => list,
    getDMs: read,
    getMessages: read,
    mapDmRow: (m) => m,
    mapFlockRow: (m) => m,
    meRef: { current: { id: 1 } },
    showToast: () => {},
    userMessage: (_e, fallback) => fallback,
  };
  const setList = (next) => { state.list = next(state.list); };
  const setTop = (next) => { state.atTop = next(state.atTop); };
  Object.assign(scope, {
    setDirectMessages: setList, setFlocks: setList, setDmAtTop: setTop, setFlockAtTop: setTop,
    directMessagesRef: { get current() { return state.list; } }, flocksRef: { get current() { return state.list; } },
  });
  const load = new Function(...Object.keys(scope), `${liftCallback(APP, name)}\nreturn ${name};`)(...Object.values(scope));
  const answerWith = async (list) => { answer({ messages: list }); await new Promise((r) => setTimeout(r, 0)); };
  return { state, load, answerWith, ids: () => state.list[0].messages.map((m) => m.id) };
}

test.each([['loadOlderFlockMessages', 'id'], ['loadOlderDms', 'userId']])('%s: a page that no longer joins the thread is left out', async (name, key) => {
  const run = setup(name, key);
  run.load(7, 51);
  // The catch-up did not reach what was held, so it replaced the thread.
  run.state.list = [{ [key]: 7, messages: rows(111, 160) }];
  await run.answerWith(rows(10, 50));
  expect(run.ids()).toEqual(rows(111, 160).map((m) => m.id));
  expect(run.state.atTop).toEqual({});

  // Asked again from where the thread now starts, it joins.
  run.load(7, 111);
  await run.answerWith(rows(61, 110));
  expect(run.ids()).toEqual(rows(61, 160).map((m) => m.id));
});

test.each([['loadOlderFlockMessages', 'id'], ['loadOlderDms', 'userId']])('%s: a short page that joins goes on top and marks the start', async (name, key) => {
  const run = setup(name, key);
  run.load(7, 51);
  await run.answerWith(rows(10, 50));
  expect(run.ids()).toEqual(rows(10, 100).map((m) => m.id));
  expect(run.state.atTop).toEqual({ 7: true });
});
