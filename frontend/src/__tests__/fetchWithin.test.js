import { fetchWithin } from '../lib/fetchWithin';

const realFetch = global.fetch;

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); global.fetch = realFetch; });

test('a request nothing answers is given up after its time', async () => {
  global.fetch = jest.fn((url, opts) => new Promise((_, reject) => {
    opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  }));
  const asked = fetchWithin('https://x.test/me', 8000, { cache: 'no-store' });
  const ended = expect(asked).rejects.toMatchObject({ name: 'AbortError' });
  const sent = global.fetch.mock.calls[0][1];
  expect(sent.cache).toBe('no-store');
  jest.advanceTimersByTime(7900);
  expect(sent.signal.aborted).toBe(false);
  jest.advanceTimersByTime(200);
  expect(sent.signal.aborted).toBe(true);
  await ended;
});

test('an answer comes back as it is and leaves no timer behind', async () => {
  const res = { ok: false, status: 401 };
  global.fetch = jest.fn(() => Promise.resolve(res));
  await expect(fetchWithin('https://x.test/me', 8000)).resolves.toBe(res);
  expect(jest.getTimerCount()).toBe(0);
});
