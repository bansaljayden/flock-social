/** The card takes counts and refuses to draw when both are zero. */

const React = require('react');
const { render, screen } = require('@testing-library/react');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(SRC, ...p), 'utf8').replace(/\r\n/g, '\n');

const chatDetailSrc = read('screens', 'ChatDetail.js');
const WhoIsHereCard = require('../components/chat/cards/WhoIsHereCard').default;

const derivation = (() => {
  const at = chatDetailSrc.indexOf('const whoIsHere = (() => {');
  expect(at).toBeGreaterThan(-1);
  return chatDetailSrc.slice(at, chatDetailSrc.indexOf('const nudgeKey', at));
})();

describe('the ways this could lie about where people are', () => {
  test('a stale position is not counted', () => {
    expect(chatDetailSrc).toMatch(/const POSITION_FRESH_MS = 10 \* 60 \* 1000;/);
    expect(derivation).toMatch(/nowMs - at > POSITION_FRESH_MS\) continue;/);
    // A position with no timestamp at all is not fresh either.
    expect(derivation).toMatch(/if \(!Number\.isFinite\(at\)/);
  });

  test('the window keeps moving in a quiet chat', () => {
    /* In a chat where nothing arrived, the card outlived its fix until somebody typed. */
    expect(chatDetailSrc).toMatch(/const \[positionClock, setPositionClock\] = React\.useState\(0\);/);
    expect(chatDetailSrc).toMatch(/setInterval\(\(\) => setPositionClock\(Math\.floor\(Date\.now\(\) \/ POSITION_CLOCK_MS\)\), POSITION_CLOCK_MS\)/);
    expect(chatDetailSrc).not.toMatch(/const positionClock = Object\.keys/);
    // And it is still what the row cache is remembered against.
    expect(chatDetailSrc).toMatch(/\n {6}positionClock,\n/);
  });

  test('a position with no usable coordinates is not counted', () => {
    expect(derivation).toMatch(/!Number\.isFinite\(Number\(loc\.lat\)\) \|\| !Number\.isFinite\(Number\(loc\.lng\)\)\) continue;/);
  });

  test('the viewer is not counted', () => {
    // "3 near Kome" meaning two other people and yourself reads as a bigger
    // group than there is, and you already know where you are.
    expect(derivation).toMatch(/if \(String\(uid\) === String\(authUser\?\.id\)\) continue;/);
  });

  test('nobody is "near" a venue the group has not picked', () => {
    // People are still moving toward each other, so "2 on the way" is true and
    // is what the card says. Naming a venue nobody chose would not be.
    expect(derivation).toMatch(/const hasVenue = Number\.isFinite\(Number\(flock\.venueLat\)\)/);
    expect(derivation).toMatch(/const isNear = hasVenue/);
    // `who` is the row's own copy of whoIsHere: the renderer reads the row it is handed,
    // never the screen (see nudgeRowWiring, "the row carries its own card").
    expect(chatDetailSrc).toMatch(/venueName=\{who\.hasVenue \? \(flock\.venue && flock\.venue !== 'TBD' \? flock\.venue : null\) : null\}/);
  });
});

describe('the card itself', () => {
  test('it reads as one sentence and drops a zero clause', () => {
    render(React.createElement(WhoIsHereCard, {
      venueName: 'Kome', nearCount: 5, onTheWayCount: 0, members: [],
    }));
    expect(screen.getByText(/5 near Kome/)).toBeInTheDocument();
    expect(screen.queryByText(/0 on the way/)).not.toBeInTheDocument();
  });

  test('with no venue it says nearby rather than naming one', () => {
    render(React.createElement(WhoIsHereCard, {
      venueName: null, nearCount: 3, onTheWayCount: 2, members: [],
    }));
    expect(screen.getByText(/3 nearby/)).toBeInTheDocument();
  });

  test('nothing to report renders nothing', () => {
    const { container } = render(React.createElement(WhoIsHereCard, {
      venueName: 'Kome', nearCount: 0, onTheWayCount: 0, members: [],
    }));
    expect(container).toBeEmptyDOMElement();
  });
});

describe('on my way', () => {
  /* The card's one line grew a second: a person who said what they are doing is named
     with an ETA. */
  const nearBranch = derivation.slice(derivation.indexOf('if (isNear) {'), derivation.indexOf('} else {'));
  test('a near person is never a traveller', () => {
    /* Somebody inside the radius has arrived whatever their packet still says. */
    expect(nearBranch).toMatch(/nearPeople\.push\(/);
    expect(nearBranch).not.toMatch(/travellers\.push\(/);
    expect(nearBranch).not.toMatch(/loc\.intent/);
  });

  test('the two sheet tiles start the share with an intent, behind the share\'s own gate', () => {
    /* The same call as Share location, with a travel state on it. */
    const handler = (name, call) => new RegExp(
      `${name}=\\{sharingLocationForFlock === flock\\.id \\? undefined : \\(\\) => \\{\\n\\s+if \\(!readyToShare\\(\\)\\) return;\\n\\s+${call}`
    );
    expect(chatDetailSrc).toMatch(handler('onShareLocation', "startSharingLocation\\(flock\\.id\\);"));
    expect(chatDetailSrc).toMatch(handler('onOnMyWay', "startSharingLocation\\(flock\\.id, \\{ intent: 'omw' \\}\\);"));
    expect(chatDetailSrc).toMatch(handler('onNeedRide', "startSharingLocation\\(flock\\.id, \\{ intent: 'need_ride' \\}\\);"));
    const gate = chatDetailSrc.slice(chatDetailSrc.indexOf('const readyToShare = () => {'), chatDetailSrc.indexOf('const pinnedForBar'));
    expect(gate).toMatch(/setPlusOpen\(false\);/);
    expect(gate).toMatch(/if \(otherMembers === 0\) \{\s+showToast\(askedCount\(flock\) > 1 \? "Nobody else has said they're coming yet" : 'No one else in this flock to share with', 'error'\);\s+return false;\s+\}/);
    /* A row's roster starts empty and is filled by a read that can be slow or fail. */
    expect(gate).toMatch(/const otherMembers = roster\.length > 0\s*\? roster\.filter\(m => m\.id !== authUser\?\.id\)\.length\s*: Math\.max\(0, \(Number\(flock\.memberCount\) \|\| 0\) - 1\);/);
  });
});
