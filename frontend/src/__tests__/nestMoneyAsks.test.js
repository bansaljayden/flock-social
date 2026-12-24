// The card at the top of the Nest knew one thing, a missing vote.

import fs from 'fs';
import path from 'path';
import { justYou, nestAsks, nestRows, NEST_ROWS_CAP, owesOnBill } from '../lib/nestAsks';

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = read('App.js');
const CHAT = read('screens', 'ChatDetail.js');

const plan = (id, over = {}) => ({ id, name: `Plan ${id}`, status: 'confirmed', ...over });

describe('what the Nest asks for, and in what order', () => {
  test('money a friend fronted first, then the budget, then the vote', () => {
    const flocks = [
      plan(1, { iBudgetOpen: true }),
      plan(2, { iOwe: true, status: 'completed' }),
      plan(3, { status: 'voting' }),
    ];
    const asks = nestAsks(flocks, [flocks[2]]);
    expect(asks.map((a) => [a.flock.id, a.kind])).toEqual([[2, 'owe'], [1, 'budget'], [3, 'vote']]);
  });

  test('a finished plan still asks for what is owed on it, because that is when bills are posted', () => {
    expect(nestAsks([plan(4, { iOwe: true, status: 'completed' })]).map((a) => a.kind)).toEqual(['owe']);
    expect(nestAsks([plan(5, { iOwe: true, status: 'cancelled' })]).map((a) => a.kind)).toEqual(['owe']);
  });

  test('a budget is asked for only while it can still take an answer', () => {
    expect(nestAsks([plan(6, { iBudgetOpen: true, budgetLocked: true })])).toEqual([]);
    expect(nestAsks([plan(7, { iBudgetOpen: true, status: 'completed' })])).toEqual([]);
    expect(nestAsks([plan(8, { iBudgetOpen: true, status: 'cancelled' })])).toEqual([]);
    expect(nestAsks([plan(9, { iBudgetOpen: true, status: 'voting' })]).map((a) => a.kind)).toEqual(['budget']);
  });

  test('a flag the server did not send is not a flag', () => {
    // undefined is "an older server said nothing", which must keep the card
    // quiet rather than accuse anybody.
    expect(nestAsks([plan(10), plan(11, { iOwe: undefined, iBudgetOpen: undefined })])).toEqual([]);
    expect(nestAsks([plan(12, { iOwe: false, iBudgetOpen: false })])).toEqual([]);
    expect(nestAsks(null, null)).toEqual([]);
  });

  test('a plan with only the reader on it asks for people, and its vote waits', () => {
    const alone = plan(20, { status: 'voting', memberCount: 1, name: 'Friday night out' });
    const group = plan(21, { status: 'voting', memberCount: 3 });
    const live = [alone, group];
    const asks = nestAsks(live, live, live.filter(justYou));
    expect(asks.map((a) => [a.flock.id, a.kind])).toEqual([[20, 'bring'], [21, 'vote']]);
    expect(nestRows({ asks }).map((r) => r.title)).toEqual(['Invite friends to Friday night out', 'Vote on Plan 21']);
  });

  test('it asks for people whether or not the reader has voted, after money and a budget', () => {
    const alone = plan(22, { status: 'voting', memberCount: 1, iBudgetOpen: true });
    expect(nestAsks([alone], [], [alone]).map((a) => a.kind)).toEqual(['budget', 'bring']);
  });

  test('only the reader on it: still choosing, its time not gone by, a head count of one', () => {
    expect(justYou(plan(23, { status: 'voting', memberCount: 1 }))).toBe(true);
    expect(justYou(plan(24, { status: 'voting', memberCount: '1' }))).toBe(true);
    expect(justYou(plan(25, { status: 'voting', memberCount: 2 }))).toBe(false);
    expect(justYou(plan(26, { status: 'confirmed', memberCount: 1 }))).toBe(false);
    expect(justYou(plan(27, { status: 'voting', memberCount: 1, timePassed: true }))).toBe(false);
    // A head count nobody sent is not a count of one.
    expect(justYou(plan(28, { status: 'voting' }))).toBe(false);
    expect(justYou(null)).toBe(false);
  });

  test('once somebody has been asked, the plan asks for a vote and not for more people', () => {
    const asked = plan(29, { status: 'voting', memberCount: 1, invitesOut: true, name: 'Friday night out' });
    expect(justYou(asked)).toBe(false);
    const asks = nestAsks([asked], [asked], [asked].filter(justYou));
    expect(asks.map((a) => a.kind)).toEqual(['vote']);
    expect(justYou(plan(30, { status: 'voting', memberCount: 1, invitesOut: false }))).toBe(true);
  });
});

describe('the words on each row', () => {
  const titles = (asks) => nestRows({ asks }).map((r) => r.title);

  test('each ask is its own row, in nestAsks order, verb first', () => {
    const owe = plan(1, { iOwe: true, name: 'Trivia Night' });
    const budget = plan(2, { iBudgetOpen: true, name: 'Sam\'s Birthday' });
    const vote = plan(3, { status: 'voting', name: 'Sunday Brunch' });
    expect(titles(nestAsks([owe, budget], [vote]))).toEqual([
      'Pay your share for Trivia Night',
      'Add your budget for Sam\'s Birthday',
      'Vote on Sunday Brunch',
    ]);
  });

  test('no row counts the others, and none says money in figures or with a dash', () => {
    const rows = nestRows({ asks: nestAsks([plan(1, { iOwe: true }), plan(2, { iBudgetOpen: true })], [plan(3), plan(4), plan(5)]) });
    expect(rows).toHaveLength(5);
    for (const r of rows) {
      expect(r.title).not.toMatch(/\d+ (more|other)|waiting on you/);
      expect(r.title).not.toContain(String.fromCharCode(0x2014));
      expect(r.title).not.toMatch(/\$/);
    }
    // Three show; the rest wait behind Show N more (components/nest/NestRows).
    expect(NEST_ROWS_CAP).toBe(3);
  });

  test('an ask the hero card already carries is not asked twice', () => {
    const asks = nestAsks([plan(1, { iBudgetOpen: true }), plan(2, { iOwe: true })], []);
    expect(nestRows({ asks, excludeKeys: ['budget:1'] }).map((r) => r.flockId)).toEqual([2]);
  });
});

describe('whether a bill just sent leaves the reader owing', () => {
  const bill = (over = {}) => ({
    hasPayer: true,
    quarantined: false,
    paidBy: { id: 9, name: 'Ava' },
    shares: [{ userId: 9, settled: true }, { userId: 2, settled: false }],
    ...over,
  });

  test('a share owed to somebody else is owed', () => {
    expect(owesOnBill(bill(), 2)).toBe(true);
    expect(owesOnBill(bill(), '2')).toBe(true);
  });

  test('the payer, a settled share, no share, a payerless shell and a quarantined bill owe nothing', () => {
    expect(owesOnBill(bill(), 9)).toBe(false);
    expect(owesOnBill(bill({ shares: [{ userId: 2, settled: true }] }), 2)).toBe(false);
    expect(owesOnBill(bill(), 5)).toBe(false);
    expect(owesOnBill(bill({ hasPayer: false, paidBy: null }), 2)).toBe(false);
    expect(owesOnBill(bill({ quarantined: true }), 2)).toBe(false);
    expect(owesOnBill(null, 2)).toBe(false);
    expect(owesOnBill(bill(), null)).toBe(false);
  });
});

describe('the flags follow what the reader does between two list reads', () => {
  test('marking a share paid clears "you owe", and taking it back restores it', () => {
    expect(CHAT).toMatch(/const settled = await settleShare\(selectedFlockId\);[\s\S]{0,900}iOwe: false/);
    expect(CHAT).toMatch(/const unsettled = await unsettleShare\(selectedFlockId\);[\s\S]{0,900}iOwe: true/);
  });

  test('the socket keeps every plan honest, including the ones nobody has open', () => {
    expect(APP).toMatch(/if \(data\.bill\) setMyOwe\(data\.flockId, owesOnBill\(data\.bill, meRef\.current\?\.id\)\);/);
    expect(APP).toMatch(/const unsubSettled = onShareSettled\(\(data\) => \{\s+if \(isMe\(data\.userId\)\) setMyOwe\(data\.flockId, false\);/);
    expect(APP).toMatch(/const unsubUnsettled = onShareUnsettled\(\(data\) => \{[\s\S]{0,300}if \(isMe\(data\.userId\)\) setMyOwe\(data\.flockId, true\);/);
    // A reset deletes every answer, this reader's included.
    expect(APP).toMatch(/if \(data\.reset\) setFlocks\(prev => prev\.map\(f => f\.id === data\.flockId \? \{ \.\.\.f, budgetCeiling: null, budgetLocked: false, iBudgetOpen: true \} : f\)\);/);
  });
});
