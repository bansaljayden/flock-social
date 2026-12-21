/** A venue card's photo in a chat that failed to load is asked for again when the connection returns. */
const React = require('react');
const { render, fireEvent, act } = require('@testing-library/react');
const VenueCardRow = require('../components/chat/cards/VenueCardRow').default;

const venue = { name: 'Kome', addr: '17 W Broad St', place_id: 'p1', photo_url: 'https://photos.example/kome.jpg' };
const card = (v) => React.createElement(VenueCardRow, { venue: v, surface: 'flock', onAction: () => {}, onOpen: () => {} });

test('a photo that failed comes back with the connection', () => {
  const { container } = render(card(venue));
  const img = () => container.querySelector('.chat-venue-thumb img');
  expect(img().getAttribute('src')).toBe(venue.photo_url);
  fireEvent.error(img());
  expect(img()).toBeNull();
  act(() => { window.dispatchEvent(new Event('online')); });
  expect(img().getAttribute('src')).toBe(venue.photo_url);
});

test('a new photo for the card is tried even after the old one failed', () => {
  const { container, rerender } = render(card(venue));
  fireEvent.error(container.querySelector('.chat-venue-thumb img'));
  rerender(card({ ...venue, photo_url: 'https://photos.example/kome-2.jpg' }));
  expect(container.querySelector('.chat-venue-thumb img').getAttribute('src')).toBe('https://photos.example/kome-2.jpg');
});

test('the card listens for the connection from the start, so a quick reconnect is not missed', () => {
  const spy = jest.spyOn(window, 'addEventListener');
  try {
    render(card(venue));
    expect(spy.mock.calls.some(([type]) => type === 'online')).toBe(true);
  } finally {
    spy.mockRestore();
  }
});

test('a photo still loading when the connection comes back gets a fresh image, and the old one failing late changes nothing', () => {
  const { container } = render(card(venue));
  const first = container.querySelector('.chat-venue-thumb img');
  act(() => { window.dispatchEvent(new Event('online')); });
  const second = container.querySelector('.chat-venue-thumb img');
  expect(second).not.toBe(first);
  expect(second.getAttribute('src')).toBe(venue.photo_url);
  fireEvent.error(first);
  expect(container.querySelector('.chat-venue-thumb img')).toBe(second);
  expect(second.getAttribute('src')).toBe(venue.photo_url);
});

test('a photo already on screen is left alone when the connection comes back', () => {
  const { container } = render(card(venue));
  const img = container.querySelector('.chat-venue-thumb img');
  fireEvent.load(img);
  act(() => { window.dispatchEvent(new Event('online')); });
  expect(container.querySelector('.chat-venue-thumb img')).toBe(img);
});
