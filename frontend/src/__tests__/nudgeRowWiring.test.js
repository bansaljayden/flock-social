/** The nudge, and the four gates that stop it being a banner. */

const React = require('react');
const { render, screen, fireEvent } = require('@testing-library/react');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(SRC, ...p), 'utf8').replace(/\r\n/g, '\n');

const chatDetailSrc = read('screens', 'ChatDetail.js');
const NudgeRow = require('../components/chat/cards/NudgeRow').default;

/** The whole nudge condition, as written. */
const condition = (() => {
  const at = chatDetailSrc.indexOf('const nudgeForCard = (');
  expect(at).toBeGreaterThan(-1);
  return chatDetailSrc.slice(at, chatDetailSrc.indexOf('const sourceRowById', at));
})();

describe('the gates', () => {
  test('a place set when the plan was made counts as picked', () => {
    expect(condition).toMatch(/pollVoteRows\.length === 0[\s\S]{0,120}&& !flock\.venue\n/);
  });

  test('it stops once the plan is settled, one way or the other', () => {
    for (const status of ['confirmed', 'completed', 'cancelled']) {
      expect(condition).toMatch(new RegExp(`flock\\.status !== '${status}'`));
    }
  });

  test('it does not come back once sent away', () => {
    expect(condition).toMatch(/&& !nudgeIsDismissed\(nudgeKey\)/);
  });
});

describe('dismissal', () => {
  test('it is remembered across reloads, not just for the session', () => {
    expect(chatDetailSrc).toMatch(/localStorage\.setItem\(`flock_nudge_\$\{key\}`, '1'\)/);
    expect(chatDetailSrc).toMatch(/localStorage\.getItem\(`flock_nudge_\$\{key\}`\) === '1'/);
  });

  test('storage that throws reads as NOT dismissed', () => {
    /* localStorage can throw outright in a private window or with site data blocked. */
    const reader = chatDetailSrc.slice(
      chatDetailSrc.indexOf('const nudgeIsDismissed = React.useCallback'),
      chatDetailSrc.indexOf('}, [nudgeDismissed]);')
    );
    /* The safe direction is unchanged and that is what this asserts. */
    expect(reader).toMatch(/catch \(err\) \{\s*\n\s*stored = false;/);
    const afterStateCheck = reader.slice(reader.indexOf('const cache = nudgeStorageRef.current;'));
    expect(afterStateCheck).not.toMatch(/return true|= true/);
  });

  test('the key is scoped to the flock, so one dismissal is not all of them', () => {
    expect(chatDetailSrc).toMatch(/const nudgeKey = `\$\{flock\.id\}:no_venue`;/);
  });

  test('ACTING does not dismiss', () => {
    /* The nudge's condition is that nobody has picked a place. */
    const branch = chatDetailSrc.slice(
      chatDetailSrc.indexOf('if (m.id === NUDGE_ROW_ID)'),
      chatDetailSrc.indexOf('if (m.id === POLL_ROW_ID)')
    );
    expect(branch).toMatch(/onAction=\{\(\) => setShowVotePanel\(true\)\}/);
    expect(branch).toMatch(/onDismiss=\{\(\) => dismissNudge\(nudge\.key\)\}/);
    // The tell: onAction must not call dismissNudge.
    const onAction = branch.slice(branch.indexOf('onAction='), branch.indexOf('onDismiss='));
    expect(onAction).not.toMatch(/dismissNudge/);
  });
});

describe('the row carries its own card', () => {
  test('the renderer reads the row and never the screen, because the ref it is called through is one commit behind', () => {
    /* renderCard reaches MessageRow via useStableFn, whose ref is refreshed in a layout
       effect: after the render in which the nudge row first appears. */
    const branch = chatDetailSrc.slice(
      chatDetailSrc.indexOf('if (m.id === NUDGE_ROW_ID)'),
      chatDetailSrc.indexOf('if (m.id === POLL_ROW_ID)')
    );
    expect(branch).toMatch(/const nudge = m\.nudge;\s*\n\s*if \(!nudge\) return null;/);
    expect(branch).toMatch(/text=\{nudge\.text\}/);
    expect(branch).not.toMatch(/nudgeForCard/);
  });
});

describe('the row itself', () => {
  test('it draws the sentence and one action', () => {
    render(React.createElement(NudgeRow, {
      text: 'Nobody has picked a place yet.',
      actionLabel: 'Open the vote',
      onAction: () => {},
      onDismiss: () => {},
    }));
    expect(screen.getByText('Nobody has picked a place yet.')).toBeInTheDocument();
    expect(screen.getByText('Open the vote')).toBeInTheDocument();
  });

  test('the action fires', () => {
    const onAction = jest.fn();
    render(React.createElement(NudgeRow, {
      text: 'Nobody has picked a place yet.',
      actionLabel: 'Open the vote',
      onAction,
      onDismiss: () => {},
    }));
    fireEvent.click(screen.getByText('Open the vote'));
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  test('no text, no nudge', () => {
    // A bird and a chip with nothing between them is a control that has not
    // said what it is for.
    const { container } = render(React.createElement(NudgeRow, {
      text: '   ', actionLabel: 'Open the vote', onAction: () => {}, onDismiss: () => {},
    }));
    expect(container).toBeEmptyDOMElement();
  });

  test('with no onDismiss it offers NEITHER way out, rather than one that lies', () => {
    const { container } = render(React.createElement(NudgeRow, {
      text: 'Nobody has picked a place yet.', actionLabel: 'Open the vote', onAction: () => {},
    }));
    expect(container).not.toBeEmptyDOMElement();
    expect(screen.queryByLabelText(/dismiss/i)).not.toBeInTheDocument();
  });
});
