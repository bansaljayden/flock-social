const React = require('react');
const { render, fireEvent, act } = require('@testing-library/react');
const { onVenuePhotoError, VENUE_PHOTO_PLACEHOLDER } = require('../lib/venuePhoto');
const StaticVenueMap = require('../components/map/StaticVenueMap').default;

const shown = (container) => container.querySelector('img') && container.querySelector('img').getAttribute('src');
const connectionReturns = () => act(() => { window.dispatchEvent(new Event('online')); });
const Photo = ({ src }) => <img src={src} alt="" onError={onVenuePhotoError} />;

test('a photo that failed shows the placeholder, and is asked for again when the connection returns', () => {
  const { container } = render(<Photo src="https://api.test/photo?ref=a" />);
  fireEvent.error(container.querySelector('img'));
  expect(shown(container)).toBe(VENUE_PHOTO_PLACEHOLDER);
  connectionReturns();
  expect(shown(container)).toBe('https://api.test/photo?ref=a');
  // Still no luck: the placeholder again, and the next return tries once more.
  fireEvent.error(container.querySelector('img'));
  expect(shown(container)).toBe(VENUE_PHOTO_PLACEHOLDER);
  connectionReturns();
  expect(shown(container)).toBe('https://api.test/photo?ref=a');
});

test('a placeholder that fails itself is left alone', () => {
  const { container } = render(<Photo src="https://api.test/photo?ref=a" />);
  fireEvent.error(container.querySelector('img'));
  fireEvent.error(container.querySelector('img'));
  expect(shown(container)).toBe(VENUE_PHOTO_PLACEHOLDER);
  connectionReturns();
  expect(shown(container)).toBe('https://api.test/photo?ref=a');
});

test('an element that was given another venue meanwhile keeps that photo', () => {
  const { container, rerender } = render(<Photo src="https://api.test/photo?ref=a" />);
  fireEvent.error(container.querySelector('img'));
  rerender(<Photo src="https://api.test/photo?ref=b" />);
  connectionReturns();
  expect(shown(container)).toBe('https://api.test/photo?ref=b');
});

test('the still map comes back the same way', () => {
  process.env.REACT_APP_MAPTILER_KEY = 'test-key';
  const { container, getByText } = render(<StaticVenueMap lat={40.6} lng={-75.4} name="Lucky's" fallback={<p>no map</p>} />);
  const first = shown(container);
  fireEvent.error(container.querySelector('img'));
  expect(getByText('no map')).toBeTruthy();
  connectionReturns();
  expect(shown(container)).toBe(first);
  delete process.env.REACT_APP_MAPTILER_KEY;
});
