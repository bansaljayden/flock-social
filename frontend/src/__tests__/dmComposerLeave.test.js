/**
 * An AST walk, not a regex, because a comment naming setCurrentScreen is a comment and a
 * call is a call.
 */

const fs = require('fs');
const path = require('path');
const parser = require('@babel/parser');
const traverse = require('@babel/traverse').default;

const SCREEN_SOURCE = fs.readFileSync(
  path.join(__dirname, '..', 'screens', 'DmDetail.js'), 'utf8',
);

const SCREEN_AST = parser.parse(SCREEN_SOURCE, {
  sourceType: 'module',
  plugins: ['jsx', 'classProperties', 'optionalChaining', 'nullishCoalescingOperator', 'objectRestSpread', 'dynamicImport'],
});

const NAVIGATION_CALLS = new Set(['setCurrentScreen', 'setCurrentTab']);
const CLEAR_CALL = 'leaveDmScreen';

const { navigatingFunctions, clearingFunctions } = (() => {
  const navigating = new Map();
  const clearing = new Set();
  traverse(SCREEN_AST, {
    CallExpression(p) {
      const callee = p.node.callee;
      if (callee.type !== 'Identifier') return;
      const fn = p.getFunctionParent();
      if (!fn) return;
      if (NAVIGATION_CALLS.has(callee.name)) {
        const rec = navigating.get(fn.node) || { line: p.node.loc.start.line, calls: [] };
        rec.calls.push(callee.name);
        navigating.set(fn.node, rec);
      } else if (callee.name === CLEAR_CALL) {
        clearing.add(fn.node);
      }
    },
  });
  return { navigatingFunctions: navigating, clearingFunctions: clearing };
})();

const clearCallsMade = (() => {
  let found = null;
  traverse(SCREEN_AST, {
    VariableDeclarator(p) {
      if (p.node.id.type !== 'Identifier' || p.node.id.name !== CLEAR_CALL) return;
      const calls = [];
      p.traverse({
        CallExpression(c) {
          if (c.node.callee.type === 'Identifier') {
            calls.push({ name: c.node.callee.name, args: c.node.arguments });
          }
        },
      });
      found = calls;
    },
  });
  if (!found) throw new Error(CLEAR_CALL + ' is gone from DmDetail.js, and it is what every exit calls');
  return found;
})();

describe('no exit from the DM thread can skip the clear', () => {
  test('the walk found the exits it is meant to be checking', () => {
    // Vacuity guard: a scan that matches nothing passes every assertion under it in
    // silence.
    expect(navigatingFunctions.size).toBeGreaterThanOrEqual(6);
    expect(clearingFunctions.size).toBeGreaterThanOrEqual(6);
  });

  test('every handler that navigates also clears', () => {
    const leaking = [...navigatingFunctions.entries()]
      .filter(([fnNode]) => !clearingFunctions.has(fnNode))
      .map(([, rec]) => 'DmDetail.js:' + rec.line + ' calls ' + rec.calls.join(' and ') + ' without ' + CLEAR_CALL + '()');
    expect(leaking).toEqual([]);
  });

  test('and the thing they all call really does clear the shared composer', () => {
    const setInput = clearCallsMade.find((c) => c.name === 'setChatInput');
    expect(setInput).toBeTruthy();
    expect(setInput.args).toHaveLength(1);
    expect(setInput.args[0].type).toBe('StringLiteral');
    // Anything but the empty string leaves chatInputHasText armed, which is
    // the half of the defect that sends the draft to the wrong person.
    expect(setInput.args[0].value).toBe('');
    expect(clearCallsMade.map((c) => c.name)).toEqual(
      expect.arrayContaining(['setChatInput', 'setDmReplyingTo', 'setDmChatSearch']),
    );
  });

  test('a photo picked and then abandoned does not ride into the next thread', () => {
    /* The same defect as the draft, one state over, and worse. */
    expect(clearCallsMade.map((c) => c.name)).toEqual(
      expect.arrayContaining(['setShowDmImagePreview', 'setDmPendingImage']),
    );
  });

  test('leaving also ends a live location share, whatever door was used', () => {
    expect(clearCallsMade.map((c) => c.name)).toEqual(
      expect.arrayContaining(['dmStopSharingLocation', 'setDmSharingLocation']),
    );
  });
});

describe('the DM header stopped claiming online unconditionally', () => {
  test('the three-state connection read exists and feeds the header', () => {
    expect(SCREEN_SOURCE).toMatch(/const readConnection = \(\) => \{/);
    expect(SCREEN_SOURCE).toMatch(/\{connectionState !== 'online' && <div/);
    expect(SCREEN_SOURCE).toMatch(/connectionState === 'offline' \? 'You are offline' : 'reconnecting\.\.\.'/);
    // And the word is gone altogether: under the other person's name it read
    // as them being here, which this phone does not know.
    const bare = SCREEN_SOURCE.match(/>online</g) || [];
    expect(bare.length).toBe(0);
  });
});

describe('the DM cash pool theater is gone', () => {
  test('no pool UI, no Pay button that moves no money', () => {
    // Component state with no backend: the progress bar and Paid status lived on one
    // phone and died on reload, and "Pay $20" posted "I paid" as fact while moving
    // nothing.
    expect(SCREEN_SOURCE).not.toMatch(/dmCashPool/);
    expect(SCREEN_SOURCE).not.toMatch(/Split the bill/);
    expect(SCREEN_SOURCE).not.toMatch(/to the pool!/);
  });
});
