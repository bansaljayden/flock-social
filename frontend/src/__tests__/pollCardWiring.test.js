/** The thing this file guards hardest is not the card. */

const React = require('react');
const { render, screen } = require('@testing-library/react');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(SRC, ...p), 'utf8').replace(/\r\n/g, '\n');

const chatDetailSrc = read('screens', 'ChatDetail.js');
const PollCard = require('../components/chat/cards/PollCard').default;

describe('one implementation, two surfaces', () => {
  test('each vote action is declared exactly once', () => {
    /* The hoist is the whole point. */
    for (const fn of ['handleQuickVote', 'handleUnvote', 'handleConfirmVenue']) {
      const declarations = chatDetailSrc.match(new RegExp(`const ${fn} = `, 'g')) || [];
      expect([fn, declarations.length]).toEqual([fn, 1]);
    }
  });

  test('they are declared above renderCard, where both callers can reach them', () => {
    const hoisted = chatDetailSrc.indexOf('const flockVotesAll = flock.votes || [];');
    const renderCard = chatDetailSrc.indexOf('const renderCard = (m) => {');
    const sheet = chatDetailSrc.indexOf('{showVotePanel && (() => {');
    expect(hoisted).toBeGreaterThan(-1);
    expect(hoisted).toBeLessThan(renderCard);
    expect(renderCard).toBeLessThan(sheet);
  });

  test('the card locks the plan through the sheet\'s confirm, not its own write', () => {
    // handleConfirmVenue writes the venue and the status in ONE put, so members get one
    // push and a plan cannot end up confirmed at a venue the server refused.
    expect(chatDetailSrc).toMatch(/onLock=\{\(o\) => handleConfirmVenue\(/);
    const pollBranch = chatDetailSrc.slice(
      chatDetailSrc.indexOf('if (m.id === POLL_ROW_ID)'),
      chatDetailSrc.indexOf('if (m.id === BILL_ROW_ID)')
    );
    expect(pollBranch).not.toMatch(/updateFlockVenue\(/);
    expect(pollBranch).not.toMatch(/setFlockStatus\(/);
  });

  test('the sheet reads the hoisted vote list rather than its own', () => {
    expect(chatDetailSrc).toMatch(/const flockVotes = flockVotesAll;/);
  });
});

describe('the card reaches the stream', () => {
  test('a synthetic poll row is spliced in, and only when there is a vote', () => {
    expect(chatDetailSrc).toMatch(/const POLL_ROW_ID = 'poll-card';/);
    expect(chatDetailSrc).toMatch(/const pollForCard = pollVoteRows\.length > 0;/);
    expect(chatDetailSrc).toMatch(/if \(pollForCard\) \{/);
  });

  test('both synthetic rows are placed by ONE shared rule', () => {
    // The bill had this logic inline; a second private copy is how the two
    // would come to disagree about where a card belongs in the scrollback.
    const helpers = chatDetailSrc.match(/const spliceByTime = /g) || [];
    expect(helpers).toHaveLength(1);
    expect(chatDetailSrc).toMatch(/spliceByTime\(streamRows, \{ id: POLL_ROW_ID/);
    expect(chatDetailSrc).toMatch(/spliceByTime\(streamRows, \{ id: BILL_ROW_ID/);
  });

  test('neither synthetic row is drawn while a search is open', () => {
    // A search shows what matches. A card that ignored the query would be the
    // one thing on screen that is not a result.
    expect(chatDetailSrc).toMatch(/if \(!searchActive\) \{/);
  });

  test('the synthetic rows pass the server-authored gate', () => {
    /* The system branch must therefore gate on the KIND, or it swallows every local card
       in the stream and returns null for it. */
    expect(chatDetailSrc).toMatch(/if \(m\.message_type === 'system' && m\.system_kind\) \{/);
    // Each row also carries its card's data, which is the render-time rule
    // nudgeRowWiring pins; the gate is what this test is about.
    for (const id of ['POLL_ROW_ID', 'BILL_ROW_ID']) {
      expect(chatDetailSrc).toMatch(new RegExp(`\\{ id: ${id}, message_type: 'system', `));
    }
  });
});

describe('every sender gets their own colour', () => {
  test('the flock stream is handed a colourFor, not left on the fallback', () => {
    /* Found by looking at a screenshot, not by a test, which is why there is one now. */
    /* The expression is unchanged; it now lives behind a stable wrapper so MessageRow's
       React.memo can reject a re-render. */
    expect(chatDetailSrc).toMatch(/colourFor=\{stableColourFor\}/);
    expect(chatDetailSrc).toMatch(/const stableColourFor = useStableFn\(\(run\) => \(run\.isMine \? OWN_RUN_COLOUR : runColourFor\(run\.senderId\)\)\)/);
    expect(chatDetailSrc).toMatch(/^  runColourFor,$/m);
  });

  test('it answers for YOUR runs too, or it takes your own colour away', () => {
    // MessageList consults colourFor FIRST and returns whatever it says, so one that
    // returned nothing for your runs would override ownColour rather than defer to it.
    expect(chatDetailSrc).toMatch(/run\.isMine \? OWN_RUN_COLOUR/);
    // Hoisted, so the own colour is not written twice and cannot drift.
    expect(chatDetailSrc).toMatch(/const OWN_RUN_COLOUR = 'var\(--chat-accent\)';/);
    expect(chatDetailSrc).toMatch(/ownColour=\{OWN_RUN_COLOUR\}/);
  });
});

describe('the numbers', () => {
  test('the footer count is voters plus guests, not a vote total', () => {
    /* This is the same arithmetic the sheet does. */
    const branch = chatDetailSrc.slice(
      chatDetailSrc.indexOf('if (m.id === POLL_ROW_ID)'),
      chatDetailSrc.indexOf('if (m.id === BILL_ROW_ID)')
    );
    expect(branch).toMatch(/new Set\(pollRows\.flatMap\(\(v\) => v\.voters \|\| \[\]\)\)/);
    expect(branch).toMatch(/reduce\(\(sum, v\) => sum \+ \(v\.guestCount \|\| 0\), 0\)/);
    expect(branch).toMatch(/votedCount=\{voterNames\.size \+ guestVotes\}/);
  });

  test('a rating is passed only when the row really carries one', () => {
    const branch = chatDetailSrc.slice(
      chatDetailSrc.indexOf('if (m.id === POLL_ROW_ID)'),
      chatDetailSrc.indexOf('if (m.id === BILL_ROW_ID)')
    );
    // The card draws a star for a numeric rating and nothing otherwise, so a
    // guess here would put a figure on screen the server never sent.
    expect(branch).toMatch(/typeof v\.rating === 'number'/);
  });
});

describe('the card itself, rendered', () => {
  const options = [
    { id: 'p1', name: 'Kome', voteCount: 3, voted: true },
    { id: 'p2', name: 'The Bayou', voteCount: 1, voted: false },
  ];

  test('it shows the options and the footer tally', () => {
    render(React.createElement(PollCard, {
      title: 'Where are we going?', options, votedCount: 4, memberCount: 6,
    }));
    expect(screen.getByText('Kome')).toBeInTheDocument();
    expect(screen.getByText('The Bayou')).toBeInTheDocument();
    expect(screen.getByText('4 of 6 voted')).toBeInTheDocument();
  });

  test('a tally the parent has not loaded prints nothing, never "0 of 0"', () => {
    render(React.createElement(PollCard, { title: 'Where are we going?', options }));
    expect(screen.queryByText(/of .* voted/)).not.toBeInTheDocument();
  });

  test('a locked plan keeps the counts as the record', () => {
    render(React.createElement(PollCard, {
      title: 'Where are we going?', options, votedCount: 4, memberCount: 6, lockedName: 'Kome',
    }));
    // The venue is named as locked and the rows are still there to read.
    expect(screen.getByText('The Bayou')).toBeInTheDocument();
  });
});

describe('a place locked in closes the vote in chat', () => {
  const CHAT = require('fs').readFileSync(require('path').join(__dirname, '../screens/ChatDetail.js'), 'utf8').replace(/\r\n/g, '\n');

  test('the poll, the venue cards, the Vote entry and the vote panel rows all read the same flag', () => {
    expect(CHAT).toContain("const voteClosed = planClosed || flock.status === 'confirmed' || flock.status === 'locked';");
    expect(CHAT).toContain('closed: voteClosed };');
    expect(CHAT).toContain('poll: { rows: pollVoteRows, lockedName: pollLockedName, closed: voteClosed } }');
    expect(CHAT).toContain('onOpenVote={voteClosed ? undefined : () =>');
    expect(CHAT).toContain('className="hit44" disabled={voteClosed} onClick={(e) => { confirmClick(e); isMyVote ? handleUnvote()');
    // The bill keeps its own rule: a locked plan still settles up.
    expect(CHAT).toContain('bill: billForCard, closed: planClosed');
  });
});

describe('the chat poll lists the place the plan was made with', () => {
  const CHAT = require('fs').readFileSync(require('path').join(__dirname, '../screens/ChatDetail.js'), 'utf8').replace(/\r\n/g, '\n');

  test('as an option with no votes until someone picks it, the way the vote panel shows it', () => {
    // Each surface hands the helper the plan's place id, so the row it lists carries it.
    expect(CHAT).toContain('const pollVoteRows = withPlansPlace(flock.votes, flock.venue, flock.venueId);');
    // The vote sheet takes its rows from the same helper, and lists the place with no votes at all.
    expect(CHAT).toContain('const votesWithAssigned = withPlansPlace(flockVotes, flock.venue, flock.venueId, { alone: true });');
    expect(CHAT).not.toContain("type: 'Assigned'");
    // The plan page lists the same rows.
    const PLAN_PAGE = require('fs').readFileSync(require('path').join(__dirname, '../screens/FlockDetail.js'), 'utf8');
    expect(PLAN_PAGE).toContain('const voteRows = withPlansPlace(flock.votes, flock.venue, flock.venueId);');
    // The row carries the id, so the tap does not look it up.
    expect(PLAN_PAGE).not.toContain('flock.venueId : null');
  });
});
