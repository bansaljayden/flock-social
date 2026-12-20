/** The app printed that sentence. */
const fs = require('fs');
const path = require('path');

const api = require('../services/api');

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (h) => (h.toLowerCase() === 'content-type' ? 'application/json' : null) },
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  };
}
const respondWith = (status, body) => {
  global.fetch = jest.fn(() => Promise.resolve(jsonResponse(status, body)));
};

let warn;
beforeEach(() => { warn = jest.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { warn.mockRestore(); });

test('a 404 becomes the neutral sentence, and the caller\'s own words show', async () => {
  respondWith(404, { error: 'User not found' });
  const err = await api.sendFriendRequest(41).then(() => null, (e) => e);
  expect(err).toBeTruthy();
  expect(err.status).toBe(404);
  expect(err.message).toBe(api.FRIEND_REQUEST_REFUSED);
  expect(err.message).not.toMatch(/not found/i);
  expect(api.userMessage(err, "That friend request didn't send.")).toBe("That friend request didn't send.");
});

test('the sentence names no reason, so it gives none of the four away', () => {
  expect(api.FRIEND_REQUEST_REFUSED).toBe("That friend request didn't send. Try again later.");
  expect(api.FRIEND_REQUEST_REFUSED).not.toMatch(/block|ban|exist|not found|limit|too many/i);
});

test('other refusals keep the server\'s words', async () => {
  respondWith(403, { error: 'You can no longer connect with this user.' });
  const err = await api.sendFriendRequest(41).then(() => null, (e) => e);
  expect(err.status).toBe(403);
  expect(err.message).toBe('You can no longer connect with this user.');
  expect(api.userMessage(err, 'fallback')).toBe('You can no longer connect with this user.');
});

test('a sent request still answers as before', async () => {
  respondWith(200, { message: 'Friend request sent', status: 'pending' });
  await expect(api.sendFriendRequest(41)).resolves.toEqual({ message: 'Friend request sent', status: 'pending' });
});

test('the three callers read the error the way this relies on', () => {
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  const app = read('App.js');
  // Add, from search: its own fallback.
  expect(app).toMatch(/showToast\(userMessage\(err, "That friend request didn't send\."\), 'error'\);/);
  // A first message to a stranger, which carries the request: its own fallback.
  expect(app).toMatch(/await sendFriendRequest\(userId, \{ message: payload\.text, client_id: payload\.client_id \}\);[\s\S]{0,2600}showToast\(userMessage\(err, "That message didn't send\. Tap it to retry\."\), 'error'\);/);
  // The not-connected strip in a DM reads err.message, which is the sentence.
  expect(read('screens', 'DmDetail.js')).toMatch(/await sendFriendRequest\(selectedDmId\);[\s\S]{0,200}showToast\(err\?\.message \|\| "That request didn't send\. Try again\.", 'error'\);/);
});
