/** FRONTEND test (jest via react-scripts). */
const fs = require('fs');
const path = require('path');
const { renderHook, act } = require('@testing-library/react');
const { usePhotoViewer } = require('../components/chat/threadParts');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

test('the photo viewer takes only its own message\'s answer', async () => {
  const later = {};
  const { result } = renderHook(() => usePhotoViewer('image', (id) => new Promise((resolve) => { later[id] = resolve; })));
  act(() => result.current.open({ id: 1, thumb: 'one-small' }));
  expect(result.current.viewer).toEqual({ loading: true, id: 1, thumb: 'one-small' });
  act(() => result.current.open({ id: 2 }));
  await act(async () => { later[1]({ image: 'one' }); });
  expect(result.current.viewer.id).toBe(2);
  await act(async () => { later[2]({ image: 'two' }); });
  expect(result.current.viewer).toEqual({ src: 'two' });
  act(() => result.current.close());
  expect(result.current.viewer).toBeNull();
});

test('a notification tapped for the same chat closes the photo', () => {
  const { result, rerender } = renderHook(({ tapSeq }) => usePhotoViewer('image', jest.fn(), tapSeq), { initialProps: { tapSeq: 0 } });
  act(() => result.current.open({ id: 1, image: 'one' }));
  rerender({ tapSeq: 0 });
  expect(result.current.viewer).toEqual({ src: 'one' });
  rerender({ tapSeq: 1 });
  expect(result.current.viewer).toBeNull();
});

test('event details: only the newest read writes the card, its error or its spinner', () => {
  const src = read('screens/ExploreScreen.js');
  expect(src).toContain('const eventDetailAskRef = React.useRef(0);');
  const start = src.indexOf('const ask = eventDetailAskRef.current + 1;');
  expect(start).toBeGreaterThan(-1);
  const body = src.slice(start, start + 1800);
  expect(body).toContain('const current = () => eventDetailAskRef.current === ask;');
  expect(body).toMatch(/\.then\(data => \{ if \(current\(\)\) setEventDetail\(/);
  expect(body).toMatch(/\.catch\(\(err\) => \{ if \(current\(\)\) setEventDetailError\(/);
  expect(body).toMatch(/\.finally\(\(\) => \{ if \(current\(\)\) setEventDetailLoading\(false\); \}\);/);
});
