/**
 * With no plan on it, the Nest leads with open places around the person and how busy they are.
 */

const React = require('react');
const { render, cleanup, fireEvent } = require('@testing-library/react');
const { default: NestNearby, nearbyRows, NEARBY_ROWS } = require('../components/nest/NestNearby');

const place = (id, extra = {}) => ({
  place_id: id, name: `Place ${id}`, type: 'Cafe', types: ['cafe'],
  location: { latitude: 40.62, longitude: -75.37 }, opening_hours: { openNow: true }, ...extra,
});
const origin = { lat: 40.61, lng: -75.37 };
const draw = (props) => render(React.createElement(NestNearby, {
  places: [], predictions: {}, origin, loading: false, ListSkeleton: ({ label }) => React.createElement('p', { role: 'status' }, label), onOpen: jest.fn(), onLook: jest.fn(), ...props,
}));

afterEach(cleanup);

test('closed places are left out, and one with a crowd level comes before one without', () => {
  const places = [place('a'), place('b', { opening_hours: { openNow: false } }), place('c'), place('d', { opening_hours: null })];
  const rows = nearbyRows(places, { b: { score: 90 }, c: { score: 50 }, a: { score: null, crowdLocked: true } });
  expect(rows.map((r) => r.place_id)).toEqual(['c', 'a', 'd']);
});

test('hours decide what is open, not what was open when the places were read', () => {
  const daily = (open, close) => [0, 1, 2, 3, 4, 5, 6].map((day) => ({ open: { day, hour: open }, close: { day: close < open ? (day + 1) % 7 : day, hour: close } }));
  const cafe = place('cafe', { utcOffsetMinutes: -300, opening_hours: { openNow: true, periods: daily(7, 15) } });
  const bar = place('bar', { utcOffsetMinutes: -300, opening_hours: { openNow: false, periods: daily(17, 2) } });
  jest.useFakeTimers().setSystemTime(new Date('2026-12-27T03:00:00Z'));
  try {
    expect(nearbyRows([cafe, bar]).map((r) => r.place_id)).toEqual(['bar']);
    jest.setSystemTime(new Date('2026-12-26T15:00:00Z'));
    expect(nearbyRows([cafe, bar]).map((r) => r.place_id)).toEqual(['cafe']);
  } finally {
    jest.useRealTimers();
  }
});

test('it says when it is seen: on opening, and each time the app comes back', () => {
  const onSeen = jest.fn();
  const visible = jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const { unmount } = draw({ places: [place('a')], onSeen });
  expect(onSeen).toHaveBeenCalledTimes(1);
  visible.mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  expect(onSeen).toHaveBeenCalledTimes(1);
  visible.mockReturnValue('visible');
  document.dispatchEvent(new Event('visibilitychange'));
  expect(onSeen).toHaveBeenCalledTimes(2);
  unmount();
  document.dispatchEvent(new Event('visibilitychange'));
  expect(onSeen).toHaveBeenCalledTimes(2);
  visible.mockRestore();
});

test('it shows a few places, and a tap opens the one tapped', () => {
  const onOpen = jest.fn();
  const places = ['a', 'b', 'c', 'd', 'e'].map((id) => place(id));
  const { getAllByRole, getByRole } = draw({ places, predictions: { a: { score: 75 } }, onOpen });
  expect(getAllByRole('button', { name: /^Place/ })).toHaveLength(NEARBY_ROWS);
  const first = getByRole('button', { name: /Place a/ });
  expect(first.textContent).toContain('Busy');
  fireEvent.click(first);
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ place_id: 'a' }));
});

test('a place whose level is withheld shows no level', () => {
  const { getByRole } = draw({ places: [place('a')], predictions: { a: { score: null, crowdLocked: true } } });
  expect(getByRole('button', { name: /Place a/ }).textContent).not.toMatch(/Quiet|Not Busy|Steady|Busy|Packed/);
});

test('with no location it offers one way to look and draws no places', () => {
  const onLook = jest.fn();
  const { getAllByRole } = draw({ origin: null, places: [place('a')], onLook });
  const buttons = getAllByRole('button');
  expect(buttons).toHaveLength(1);
  fireEvent.click(buttons[0]);
  expect(onLook).toHaveBeenCalled();
});

test('while the places load it says so', () => {
  const { getByRole } = draw({ loading: true });
  expect(getByRole('status').textContent).toBe('Finding places near you');
});

test('nothing found draws nothing', () => {
  const { container } = draw({ places: [] });
  expect(container.firstChild).toBeNull();
});
