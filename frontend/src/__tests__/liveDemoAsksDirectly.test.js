// The backend shows each address three venues' crowd levels a day.
import { fetchDemo } from '../website/LiveDemo';

const BASES = ['https://api.example.test/api/public', '/relay/public'];
const PATH = '/demo/venues?lat=39.95&lng=-75.17';
const DIRECT = BASES[0] + PATH;
const RELAY = BASES[1] + PATH;
const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const refused = (status, error) => ({ ok: false, status, json: async () => ({ error }) });
const blocked = () => Promise.reject(new TypeError('Failed to fetch'));
const asked = () => global.fetch.mock.calls.map(([url]) => url);

describe('where the homepage demo asks', () => {
  const realFetch = global.fetch;
  beforeEach(() => { global.fetch = jest.fn(); });
  afterEach(() => { global.fetch = realFetch; jest.useRealTimers(); });

  test('the API itself, and nothing else when it answers', async () => {
    global.fetch.mockResolvedValue(ok({ venues: [] }));
    await expect(fetchDemo(PATH, undefined, BASES)).resolves.toEqual({ venues: [] });
    expect(asked()).toEqual([DIRECT]);
  });

  test('/relay when the network blocks the API', async () => {
    global.fetch.mockImplementationOnce(blocked).mockResolvedValueOnce(ok({ venues: [1] }));
    await expect(fetchDemo(PATH, undefined, BASES)).resolves.toEqual({ venues: [1] });
    expect(asked()).toEqual([DIRECT, RELAY]);
  });

  test('/relay when the API never answers', async () => {
    jest.useFakeTimers();
    global.fetch
      .mockImplementationOnce((url, { signal }) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      }))
      .mockResolvedValueOnce(ok({ venues: [2] }));
    const answer = fetchDemo(PATH, undefined, BASES);
    jest.advanceTimersByTime(60000);
    await expect(answer).resolves.toEqual({ venues: [2] });
    expect(asked()).toEqual([DIRECT, RELAY]);
  });

  test.each([429, 503, 404, 400, 500])('a %i is the answer: /relay is not a way round it', async (status) => {
    global.fetch.mockResolvedValue(refused(status, 'no'));
    await expect(fetchDemo(PATH, undefined, BASES)).rejects.toThrow();
    expect(asked()).toEqual([DIRECT]);
  });

  test('an answer cut off half way is not an empty one', async () => {
    const cut = { ok: true, status: 200, json: () => Promise.reject(new TypeError('network error')) };
    global.fetch.mockResolvedValueOnce(cut).mockResolvedValueOnce(ok({ venues: [3] }));
    await expect(fetchDemo(PATH, undefined, BASES)).resolves.toEqual({ venues: [3] });
    expect(asked()).toEqual([DIRECT, RELAY]);
    global.fetch.mockResolvedValue(cut);
    await expect(fetchDemo(PATH, undefined, BASES)).rejects.toThrow(/Could not reach the demo/);
  });

  test('a refusal with no readable body is still the refusal', async () => {
    global.fetch.mockResolvedValue({ ok: false, status: 429, json: () => Promise.reject(new SyntaxError('Unexpected token <')) });
    await expect(fetchDemo(PATH, undefined, BASES)).rejects.toThrow(/cannot answer right now/);
    expect(asked()).toEqual([DIRECT]);
  });

  test('a visitor who moved on is not asked for twice', async () => {
    const ctrl = new AbortController();
    global.fetch.mockImplementationOnce(() => { ctrl.abort(); return blocked(); });
    await expect(fetchDemo(PATH, ctrl.signal, BASES)).rejects.toThrow();
    expect(asked()).toEqual([DIRECT]);
  });

  test('both blocked says so once, and with no relay there is no second try', async () => {
    global.fetch.mockImplementation(blocked);
    await expect(fetchDemo(PATH, undefined, BASES)).rejects.toThrow(/Could not reach the demo/);
    expect(asked()).toEqual([DIRECT, RELAY]);
    global.fetch.mockClear();
    await expect(fetchDemo(PATH, undefined, BASES.slice(0, 1))).rejects.toThrow(/Could not reach the demo/);
    expect(asked()).toEqual([DIRECT]);
  });
});
