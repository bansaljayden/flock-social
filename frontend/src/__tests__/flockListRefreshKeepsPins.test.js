/**
 * GET /api/flocks answers with list rows, which carry no pins and no read receipt roster:
 * both come from the history read (GET /:id/messages).
 */

const fs = require('fs');
const path = require('path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');

function loadFlocksMerge() {
  const head = 'setFlocks(prev => fresh.map((f) => {';
  const at = APP.indexOf(head);
  expect(at).toBeGreaterThan(-1);
  const end = APP.indexOf('\n        }).concat(', at);
  expect(end).toBeGreaterThan(at);
  const body = APP.slice(at + 'setFlocks(prev => '.length, end + '\n        })'.length);
  return new Function('prev', 'fresh', `return ${body};`);
}

const PINS = [{ id: 41, text: 'meet at the side door' }];
const READERS = [{ userId: 6, name: 'Ana', lastDeliveredMessageId: 41, lastOpenedMessageId: 41 }];

test('the pins and the receipt roster the history read put on a plan survive a list refresh', () => {
  const merge = loadFlocksMerge();
  const held = [{ id: 1, name: 'Saturday', members: [], votes: [], messages: [{ id: 41 }], pins: PINS, readers: READERS }];
  const listRow = { id: 1, name: 'Saturday', members: [], votes: [], messages: [] };
  const [out] = merge(held, [listRow]);
  expect(out.pins).toBe(PINS);
  expect(out.readers).toBe(READERS);
});

test('a reload keeps the members, votes and messages this session already read', () => {
  const held = [{ id: 1, name: 'Saturday', members: [{ id: 6 }], votes: [{ venue: 'Copper Finch' }], messages: [{ id: 41 }] }];
  const [out, added] = loadFlocksMerge()(held, [
    { id: 1, name: 'Sunday', members: [], votes: [], messages: [] },
    { id: 2, name: 'Monday', members: [], votes: [], messages: [] },
  ]);
  expect(out).toMatchObject({ ...held[0], name: 'Sunday' });
  expect(added).toEqual({ id: 2, name: 'Monday', members: [], votes: [], messages: [] });
});

test('a plan this session never read the history of comes through without either', () => {
  const merge = loadFlocksMerge();
  const held = [{ id: 1, name: 'Saturday', members: [], votes: [], messages: [] }];
  const [out] = merge(held, [{ id: 1, name: 'Saturday', members: [], votes: [], messages: [] }]);
  expect(out.pins).toBeUndefined();
  expect(out.readers).toBeUndefined();
});
