/* What the app says, and remembers, when an SOS request fails. */
import React from 'react';
import { render, screen } from '@testing-library/react';
import { sosFailure } from '../lib/sosFailure';
import { sendEmergencyAlert, userMessage } from '../services/api';
import EmergencySheet from '../components/safety/EmergencySheet';

jest.mock('@capgo/capacitor-social-login', () => ({ SocialLogin: { logout: jest.fn() } }));

const reply = (body, status = 200, type = 'application/json') => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => type },
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  clone() { return this; },
});

let online;
beforeEach(() => {
  localStorage.clear();
  online = jest.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(true);
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });

// The press as App.js handles it: the request, then what a failure means.
const press = async () => {
  try {
    await sendEmergencyAlert({ includeLocation: false, fresh: true });
  } catch (err) {
    return sosFailure(err, userMessage(err, 'Your alert was not sent.'));
  }
  return 'sent';
};

const CANT_TELL = /can.t tell whether your alert went out.*call 911/i;

test('a reply that never came back is never "nobody has been alerted"', async () => {
  const lost = {
    'the connection dropped': () => Promise.reject(new TypeError('Load failed')),
    'the reply was cut short': () => Promise.resolve(reply('{"success":tr')),
    'a gateway answered for the server': () => Promise.resolve(reply('<html>502</html>', 502, 'text/html')),
    'the server had a bare 500': () => Promise.resolve(reply({ error: 'Server error' }, 500)),
  };
  for (const [why, answer] of Object.entries(lost)) {
    global.fetch = jest.fn(answer);
    const { reached, text } = await press();
    expect([why, reached]).toEqual([why, 'maybe']);
    expect(text).toMatch(CANT_TELL);
    expect(text).not.toMatch(/nobody/i);
  }
});

test('signal lost while the request was out says the same, though the phone is offline by then', async () => {
  global.fetch = jest.fn(() => { online.mockReturnValue(false); return Promise.reject(new TypeError('Load failed')); });
  const { reached, text } = await press();
  expect(reached).toBe('maybe');
  expect(text).toMatch(CANT_TELL);
});

test('a request that timed out says the same', async () => {
  jest.useFakeTimers();
  global.fetch = jest.fn((_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  }));
  const said = press();
  await Promise.resolve();
  jest.advanceTimersByTime(60_000);
  expect(await said).toEqual({ reached: 'maybe', text: expect.stringMatching(CANT_TELL) });
});

test('with no signal at all nothing left the phone, and it says nobody was alerted', async () => {
  online.mockReturnValue(false);
  global.fetch = jest.fn();
  const { reached, text } = await press();
  expect(global.fetch).not.toHaveBeenCalled();
  expect(reached).toBeNull();
  expect(text).toMatch(/offline.*Nobody has been alerted\. Call 911/i);
});

test('a wifi sign-in page and a refusal alerted nobody either, and both name 911', async () => {
  const refused = [
    reply('<html>Sign in to the wifi</html>', 200, 'text/html'),
    reply({ error: 'Too many requests, please try again later' }, 429),
    reply({ error: 'Route not found' }, 404),
  ];
  for (const res of refused) {
    global.fetch = jest.fn(() => Promise.resolve(res));
    const { reached, text } = await press();
    expect(reached).toBeNull();
    expect(text).toMatch(/[.!?] Nobody has been alerted\. Call 911/);
  }
});

test("the route's own sentences are shown as they are, with what each one knows", async () => {
  const words = (s) => `${s} If you are in danger, call 911.`;
  const own = [
    [{ error: words('Your alert went out to 2 contacts just now.'), alreadySent: true }, 429, true],
    [{ error: words('Your alert could not be delivered to any contact.'), contactsAlerted: 0 }, 502, false],
    [{ error: words('You have no trusted contacts set up, so there is nobody to alert.') }, 400, null],
    [{ error: words('We cannot tell whether your alert went out.') }, 500, 'maybe'],
  ];
  for (const [body, status, reached] of own) {
    global.fetch = jest.fn(() => Promise.resolve(reply(body, status)));
    expect(await press()).toEqual({ reached, text: body.error });
  }
});

test('the band offers "I\'m OK" without claiming the contacts were alerted', () => {
  const noop = () => {};
  render(<EmergencySheet contactCount={1} onAlertContacts={noop} onShareLocation={noop} onAddContacts={noop}
    onArmedChange={noop} onClose={noop} onStandDown={noop} alertLive contactsAlerted="maybe" />);
  expect(screen.getByText('Your contacts may have been alerted. Flock could not confirm it.')).toBeTruthy();
  expect(screen.getByRole('button', { name: /tell them i'm ok/i }).disabled).toBe(false);
});
