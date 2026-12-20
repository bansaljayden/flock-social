import { act, fireEvent, render, screen } from '@testing-library/react';
import LiveDemo from '../website/LiveDemo';

// No map here: the demo falls back to its list of venues.
jest.mock('maplibre-gl', () => { throw new Error('no WebGL'); });

const area = (name) => ({
  venues: [{ place_id: `id-${name}`, name, lat: 39.95, lng: -75.17, score: 40, label: 'Steady', is_open: true }],
  card: { place_id: `id-${name}`, name, score: 40, label: 'Steady', is_open: true, hourly: [], age_ms: 0 },
});
const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

describe('the hourly refresh of the demo', () => {
  const realFetch = global.fetch;
  let waiting;
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(2026, 5, 5, 18, 59, 30));
    waiting = [];
    global.fetch = jest.fn((url) => new Promise((resolve) => { waiting.push({ url: String(url), resolve }); }));
  });
  afterEach(() => { global.fetch = realFetch; jest.useRealTimers(); });

  const answer = async (match, body) => {
    const i = waiting.findIndex(({ url }) => match(url));
    expect(i).toBeGreaterThan(-1);
    waiting.splice(i, 1)[0].resolve(ok(body));
    await settle();
  };
  const area1 = (url) => url.includes('/demo/venues?') && !url.includes('q=');
  const area2 = (url) => url.includes('/demo/venues?') && url.includes('q=tacos');
  const search = async (words) => {
    const box = document.querySelector('form input');
    fireEvent.change(box, { target: { value: words } });
    fireEvent.submit(box.closest('form'));
    await settle();
  };
  const minute = () => act(async () => { jest.advanceTimersByTime(60_000); });

  test('a slow one does not put the last search back over a new one', async () => {
    render(<LiveDemo />);
    await settle();
    await answer(area1, area('First Place'));
    expect(screen.getAllByText('First Place').length).toBeGreaterThan(0);

    await minute();
    expect(waiting.some(({ url }) => area1(url) && url.includes('localHour=19'))).toBe(true);

    await search('tacos');
    await answer(area2, area('Second Place'));
    expect(screen.getAllByText('Second Place').length).toBeGreaterThan(0);

    await answer(area1, area('First Place'));
    expect(screen.queryAllByText('First Place')).toEqual([]);
    expect(screen.getAllByText('Second Place').length).toBeGreaterThan(0);
  });

  test('a search made while the location is being found is run again near the visitor', async () => {
    let lands;
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true, value: { getCurrentPosition: (ok) => { lands = ok; } },
    });
    try {
      render(<LiveDemo />);
      await settle();
      await answer(area1, area('First Place'));
      fireEvent.click(screen.getByRole('button', { name: /my location/i }));
      await search('tacos');
      await answer(area2, area('Second Place'));
      act(() => lands({ coords: { latitude: 41.5, longitude: -75 } }));
      await settle();
      await answer((url) => area2(url) && url.includes('lat=41.50'), area('Near Place'));
      expect(screen.getAllByText('Near Place').length).toBeGreaterThan(0);
    } finally {
      delete navigator.geolocation;
    }
  });

  test('a search dropped for a tap on a venue leaves the venues on screen theirs', async () => {
    render(<LiveDemo />);
    await settle();
    await answer(area1, area('First Place'));
    await minute();
    await search('tacos');
    fireEvent.click(screen.getByRole('button', { name: /First Place/ }));
    await settle();

    // The refresh is for the venues still on screen, so it is drawn.
    await answer(area1, { venues: [...area('First Place').venues, ...area('Later Place').venues] });
    expect(screen.getAllByText('Later Place').length).toBeGreaterThan(0);

    waiting.length = 0;
    jest.setSystemTime(new Date(2026, 5, 5, 20, 5));
    await minute();
    expect(waiting.some(({ url }) => area1(url))).toBe(true);
    expect(waiting.some(({ url }) => area2(url))).toBe(false);
  });

  test('an answer that comes after the hour it was for is asked for again', async () => {
    render(<LiveDemo />);
    await settle();
    await answer(area1, area('First Place'));
    await minute();
    expect(waiting.some(({ url }) => area1(url) && url.includes('localHour=19'))).toBe(true);
    jest.setSystemTime(new Date(2026, 5, 5, 20, 0, 5));
    await answer(area1, area('First Place'));
    await minute();
    expect(waiting.some(({ url }) => area1(url) && url.includes('localHour=20'))).toBe(true);
  });
});
