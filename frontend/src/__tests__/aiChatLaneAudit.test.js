const fs = require('fs');
const path = require('path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');

test('the Birdie box unlocks at the reset time it prints', () => {
  const app = read('App.js');
  expect(app).toContain("&& (!aiResetsAt || Date.now() < Date.parse(aiResetsAt));");
  // The timer reads the meter and arms its next wake; it never clears the
  // reset time itself (birdieWindowAndDemoLock.test.js runs aiResetWaitMs).
  expect(app).toContain('const t = setTimeout(() => { refreshEntitlements(); setAiResetChecks((n) => n + 1); }, aiResetWaitMs(aiResetsAt, Date.now()));');
  expect(app).toContain('}, [aiResetsAt, aiResetChecks, refreshEntitlements]);');
  expect(app).not.toContain('setTimeout(() => { setAiResetsAt(null);');
});

test('a dropped reply reads in Birdie voice, not as a form submission', () => {
  const api = read('services/api.js');
  expect(api).toContain("if (err && err.isBadReply) err.message = 'lost that one. ask again';");
});

test('Roost renders a 4xx sentence as a quiet answer and keeps the error row for 5xx', () => {
  const chat = read('components/VenueAdvisorChat.js');
  expect(chat).toContain(": [400, 403, 429].includes(Number(err?.status)) && typeof err?.message === 'string' && err.message.trim().length > 12");
  expect(chat).toContain("? (said ? { ...turn, status: 'done', answer: { mode: 'refusal', text: said } } : { ...turn, status: 'error' })");
});
