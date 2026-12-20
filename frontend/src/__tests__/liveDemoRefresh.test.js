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

  test('a slow one does not put the last search back over a new one', async () => {
    render(<LiveDemo />);
    await settle();
    await answer(area1, area('First Place'));
    expect(screen.getAllByText('First Place').length).toBeGreaterThan(0);

    await act(async () => { jest.advanceTimersByTime(60_000); });
    expect(waiting.some(({ url }) => area1(url) && url.includes('localHour=19'))).toBe(true);

    const box = document.querySelector('form input');
    fireEvent.change(box, { target: { value: 'tacos' } });
    fireEvent.submit(box.closest('form'));
    await settle();
    await answer(area2, area('Second Place'));
    expect(screen.getAllByText('Second Place').length).toBeGreaterThan(0);

    await answer(area1, area('First Place'));
    expect(screen.queryAllByText('First Place')).toEqual([]);
    expect(screen.getAllByText('Second Place').length).toBeGreaterThan(0);
  });
});
