/** The thing this file guards hardest is not the card. */

const React = require('react');
const { render, screen } = require('@testing-library/react');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(SRC, ...p), 'utf8').replace(/\r\n/g, '\n');

const chatDetailSrc = read('screens', 'ChatDetail.js');
const PollCard = require('../components/chat/cards/PollCard').default;

describe('the card reaches the stream', () => {
  test('neither synthetic row is drawn while a search is open', () => {
    // A search shows what matches. A card that ignored the query would be the
    // one thing on screen that is not a result.
    expect(chatDetailSrc).toMatch(/if \(!searchActive\) \{/);
  });

  test('the vote and the bill are rows of the room, not of a person', () => {
    for (const id of ['POLL_ROW_ID', 'BILL_ROW_ID']) {
      expect(chatDetailSrc).toMatch(new RegExp(`\\{ id: ${id}, message_type: 'system', `));
    }
  });
});

describe('the numbers', () => {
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
