/** The nudge, and the four gates that stop it being a banner. */

const React = require('react');
const { render, screen, fireEvent } = require('@testing-library/react');
const NudgeRow = require('../components/chat/cards/NudgeRow').default;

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
