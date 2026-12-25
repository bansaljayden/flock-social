/** The thing this file guards hardest is not the card. */

const React = require('react');
const { render, screen } = require('@testing-library/react');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(SRC, ...p), 'utf8').replace(/\r\n/g, '\n');

const chatDetailSrc = read('screens', 'ChatDetail.js');
const PollCard = require('../components/chat/cards/PollCard').default;

// The chat screen's socket and push imports reach the network or the Capacitor bridge.
jest.mock('../services/socket', () => ({
  leaveFlock: jest.fn(),
  getSocket: jest.fn(() => ({ connected: true })),
}));
jest.mock('../services/firebase', () => ({
  getNotificationStatus: jest.fn(() => 'granted'),
  requestNotificationPermission: jest.fn(),
}));
// A colour jsdom keeps, so a run can be asked whose colour it wears.
jest.mock('../components/chat/runColours', () => ({
  ...jest.requireActual('../components/chat/runColours'),
  runColourFor: (senderId) => `rgb(0, 0, ${senderId})`,
}));

const ChatDetail = require('../screens/ChatDetail').default;
const { chatDefaults } = require('./helpers/screenProps.cjs');

const openChat = (flock) => render(React.createElement(ChatDetail, {
  ...chatDefaults(),
  billSplit: [],
  voteTotal: (v) => (v.voters || []).length + (v.guestCount || 0),
  getSelectedFlock: () => ({ id: 1, name: 'Saturday', creatorId: 9, status: 'voting', members: [], memberCount: 5, messages: [], ...flock }),
}));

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

describe('every sender gets their own colour', () => {
  test('it answers for YOUR runs too, or it takes your own colour away', () => {
    const { container } = openChat({
      messages: [
        { id: 1, sender: 'Maya', senderId: 3, text: 'which bar', time: '9:00 PM' },
        { id: 2, sender: 'You', senderId: 9, text: 'Kome', time: '9:01 PM' },
      ],
    });
    const nameColour = (senderId) => container.querySelector(`[data-run-sender="${senderId}"]`).firstChild.style.color;
    expect(nameColour(3)).toBe('rgb(0, 0, 3)');
    expect(nameColour(9)).not.toBe('rgb(0, 0, 9)');
  });
});

describe('the numbers', () => {
  test('the footer count is voters plus guests, not a vote total', () => {
    openChat({
      votes: [
        { venue: 'Kome', place_id: 'p1', voters: ['Ava', 'Bo'], guestCount: 1 },
        { venue: 'The Bayou', place_id: 'p2', voters: ['Ava'], guestCount: 0 },
      ],
    });
    expect(screen.getByText('3 of 5 voted')).toBeInTheDocument();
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
