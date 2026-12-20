/** A red message has no timer. The next tap ends it, once it has been up long enough to read. */
import React from 'react';
import fs from 'fs';
import path from 'path';
import { render, screen, act, fireEvent } from '@testing-library/react';
import useLeaveOnNextTap, { READ_MS } from '../hooks/useLeaveOnNextTap';

function Banner({ first = null, onSave }) {
  const [toast, setToast] = React.useState(first);
  const close = React.useCallback(() => setToast(null), []);
  useLeaveOnNextTap(toast && toast.type === 'error' ? toast : null, close);
  return (
    <div>
      <button onClick={() => onSave && onSave(setToast)}>Save</button>
      <button>Elsewhere</button>
      {toast && <p>{toast.message}</p>}
    </div>
  );
}

const error = (message = "That didn't save. Try again.") => ({ message, type: 'error' });
const wait = (ms) => act(() => { jest.advanceTimersByTime(ms); });
const tap = (name) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

test('it waits for as long as nobody taps', () => {
  render(<Banner first={error()} />);
  wait(60000);
  expect(screen.getByText(/didn't save/)).toBeTruthy();
});

test('a second try that works is not left beside it', () => {
  render(<Banner first={error()} onSave={() => {}} />);
  wait(READ_MS);
  tap('Save');
  expect(screen.queryByText(/didn't save/)).toBeNull();
});

test('a quick tap ends it only after there was time to read it', () => {
  render(<Banner first={error()} />);
  wait(400);
  tap('Elsewhere');
  expect(screen.getByText(/didn't save/)).toBeTruthy();
  wait(READ_MS - 401);
  expect(screen.getByText(/didn't save/)).toBeTruthy();
  wait(1);
  expect(screen.queryByText(/didn't save/)).toBeNull();
});

test('a tap that fails again shows the new message, with its own time to be read', () => {
  render(<Banner first={error('First')} onSave={(show) => show(error('Second'))} />);
  wait(READ_MS);
  tap('Save');
  expect(screen.queryByText('First')).toBeNull();
  expect(screen.getByText('Second')).toBeTruthy();
  wait(60000);
  expect(screen.getByText('Second')).toBeTruthy();
});

test('the tap that brought it up does not count, and one waiting to end the old one spares the new one', () => {
  render(<Banner first={error('First')} onSave={(show) => show(error('Second'))} />);
  wait(1000);
  tap('Elsewhere');
  wait(500);
  tap('Save');
  wait(READ_MS * 4);
  expect(screen.getByText('Second')).toBeTruthy();
});

test('a message that leaves by itself is left to its own timer', () => {
  render(<Banner first={{ message: 'Saved', type: 'success' }} />);
  wait(READ_MS);
  tap('Elsewhere');
  wait(READ_MS);
  expect(screen.getByText('Saved')).toBeTruthy();
});

test('nothing is left listening once it is gone', () => {
  const removed = jest.spyOn(document, 'removeEventListener');
  const { unmount } = render(<Banner first={error()} />);
  unmount();
  expect(removed.mock.calls.some(([type, , capture]) => type === 'click' && capture === true)).toBe(true);
  removed.mockRestore();
});

test("the app's own banner uses it for errors", () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8');
  const region = app.slice(app.indexOf('const ToastRegion = '), app.indexOf('const Toast = () => toast && ('));
  expect(region).toMatch(/useLeaveOnNextTap\(toast && toast\.type === 'error' \? toast : null, closeToast\);/);
});
