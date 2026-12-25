/** Pinned messages, the client half (migration 068). */

const React = require('react');
const { render, screen, fireEvent, cleanup } = require('@testing-library/react');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(SRC, ...p), 'utf8').replace(/\r\n/g, '\n');

const appSrc = read('App.js');
const chatDetailSrc = read('screens', 'ChatDetail.js');
const apiSrc = read('services', 'api.js');
const socketSrc = read('services', 'socket.js');
const PinnedMessageBar = require('../components/chat/sheets/PinnedMessageBar').default;

// The chat screen's socket and push imports reach the network or the Capacitor bridge.
jest.mock('../services/socket', () => ({
  leaveFlock: jest.fn(),
  getSocket: jest.fn(() => ({ connected: true })),
}));
jest.mock('../services/firebase', () => ({
  getNotificationStatus: jest.fn(() => 'granted'),
  requestNotificationPermission: jest.fn(),
}));

const ChatDetail = require('../screens/ChatDetail').default;
const { chatDefaults } = require('./helpers/screenProps.cjs');

const DOOR = { id: 5, sender: 'Maya', senderId: 3, text: 'Door code 4417', time: '9:00 PM' };
const VENMO = { id: 6, sender: 'Maya', senderId: 3, text: 'Venmo @maya', time: '9:01 PM' };

function openChat(pins, over = {}) {
  const flock = { id: 1, name: 'Saturday', creatorId: 9, status: 'planning', members: [], memberCount: 2, messages: [DOOR, VENMO], pins };
  const props = { ...chatDefaults(), billSplit: [], messagePreview: (m) => m.text, getSelectedFlock: () => flock, ...over };
  render(React.createElement(ChatDetail, props));
  return props;
}

describe('the list is the server\'s answer, never assembled here', () => {
  test('both actions return the WHOLE list and it replaces what was held', () => {
    expect(apiSrc).toMatch(/export async function pinFlockMessage/);
    expect(apiSrc).toMatch(/export async function unpinFlockMessage/);
    expect(appSrc).toMatch(/const applyPins = useCallback\(\(flockId, pins\) =>/);
    expect(appSrc).toMatch(/applyPins\(flockId, await apiPinFlockMessage\(flockId, messageId\)\)/);
    expect(appSrc).toMatch(/applyPins\(flockId, await apiUnpinFlockMessage\(flockId, messageId\)\)/);
  });

  test('the live event carries the whole list too, per member', () => {
    // There is no "pin added" event, for the same reason.
    expect(socketSrc).toMatch(/export function onFlockPinsChanged/);
    expect(socketSrc).toMatch(/register\('flock_pins_changed', callback\)/);
    expect(appSrc).toMatch(/const unsubPins = onFlockPinsChanged\(/);
    expect(appSrc).toMatch(/unsubPins\(\);/);
  });

  test('a pin event that changes nothing does not re-render an open thread', () => {
    const listener = appSrc.slice(
      appSrc.indexOf('const unsubPins = onFlockPinsChanged('),
      appSrc.indexOf('return () => { unsubDelivered();')
    );
    expect(listener).toMatch(/return touched \? next : prev;/);
    expect(listener).toMatch(/before\.every\(\(p, i\) => String\(p\.id\) === String\(pins\[i\]\.id\)\)/);
  });

  test('the pins ride with the history read rather than a second round trip', () => {
    expect(appSrc).toMatch(/const pins = Array\.isArray\(data\.pins\) \? data\.pins : \[\];/);
    expect(appSrc).toMatch(/readers: liftReaders\(readers, f\.readers\), pins \};/);
  });
});

describe('the list can change under you', () => {
  test('the active index is CLAMPED, not trusted', () => {
    expect(chatDetailSrc).toMatch(/activeIndex=\{Math\.min\(pinIndex, pinnedForBar\.length - 1\)\}/);
  });

  test('the index lives in the screen, not in the bar', () => {
    openChat([DOOR, VENMO]);
    expect(screen.getByRole('button', { name: 'Go to pinned message 1 of 2: Door code 4417' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next pinned message' }));
    expect(screen.getByRole('button', { name: 'Go to pinned message 2 of 2: Venmo @maya' })).toBeInTheDocument();
  });

  test('the bar is not drawn at all when there is nothing pinned', () => {
    expect(chatDetailSrc).toMatch(/\{pinnedForBar\.length > 0 && \(/);
  });
});

describe('the preview and the jump', () => {
  test('the preview is built here, with the helper the stream uses', () => {
    // A pinned photo or venue card has no text, and messagePreview is what
    // turns that into "Photo" instead of a blank line.
    expect(chatDetailSrc).toMatch(/preview: messagePreview\(\{ text: p\.text, message_type: p\.messageType, hadContent: true \}\)/);
  });

  test('a pin pointing past the loaded page says so instead of doing nothing', () => {
    /* Three pins live for the whole night and the stream pages, so the row is often
       simply not mounted. */
    const jump = chatDetailSrc.slice(
      chatDetailSrc.indexOf('const jumpToMessage = (messageId) => {'),
      chatDetailSrc.indexOf('const nudgeKey =')
    );
    expect(jump).toMatch(/data-message-id="\$\{id\}"/);
    expect(jump).toMatch(/showToast\('That message is further back in the chat\.'\)/);
    // No smooth scroll: nothing in this rebuild slides.
    expect(jump).toMatch(/scrollIntoView\(\{ block: 'center' \}\)/);
    expect(jump).not.toMatch(/behavior: 'smooth'/);
  });
});

describe('the control', () => {
  test('one button, and its label says which way the tap goes', () => {
    const fresh = openChat([], { showReactionPicker: DOOR.id });
    fireEvent.click(screen.getByRole('button', { name: 'Pin message' }));
    expect(fresh.pinMessage).toHaveBeenCalledWith(1, DOOR.id);
    expect(fresh.unpinMessage).not.toHaveBeenCalled();
    cleanup();

    const pinned = openChat([DOOR], { showReactionPicker: DOOR.id });
    fireEvent.click(screen.getByRole('button', { name: 'Unpin message' }));
    expect(pinned.unpinMessage).toHaveBeenCalledWith(1, DOOR.id);
    expect(pinned.pinMessage).not.toHaveBeenCalled();
  });

  test('it is offered only on a message the server has actually stored', () => {
    // A temp id is Date.now(), which is above int4; there is nothing to pin.
    const branch = chatDetailSrc.slice(chatDetailSrc.indexOf('PIN, and only on a row the server'), chatDetailSrc.indexOf('View photo full size'));
    expect(branch).toMatch(/typeof actionsMessage\.id === 'number' && actionsMessage\.id <= 2147483647/);
  });
});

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
