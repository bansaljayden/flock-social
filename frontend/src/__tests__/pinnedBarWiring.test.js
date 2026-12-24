/** Pinned messages, the client half (migration 068). */

const React = require('react');
const { render, screen } = require('@testing-library/react');
const PinnedMessageBar = require('../components/chat/sheets/PinnedMessageBar').default;

describe('the bar itself', () => {
  const pins = [
    { id: 1, preview: 'Venmo @maya' },
    { id: 2, preview: 'Door code 4417' },
  ];

  test('it draws the active pin', () => {
    render(React.createElement(PinnedMessageBar, {
      pins, activeIndex: 0, onActiveIndexChange: () => {}, onJump: () => {}, onUnpin: () => {},
    }));
    expect(screen.getByText(/Venmo @maya/)).toBeInTheDocument();
  });

  test('nothing pinned renders nothing', () => {
    const { container } = render(React.createElement(PinnedMessageBar, { pins: [] }));
    expect(container).toBeEmptyDOMElement();
  });

  test('the position is spoken, not only drawn as dots', () => {
    /* Three 5px dots four pixels apart cannot each carry a 44pt target without the
       targets overlapping, and a screen reader gains nothing from three unlabelled
       positions. */
    render(React.createElement(PinnedMessageBar, {
      pins, activeIndex: 1, onActiveIndexChange: () => {}, onJump: () => {}, onUnpin: () => {},
    }));
    expect(screen.getByLabelText(/2 of 2/)).toBeInTheDocument();
  });
});
