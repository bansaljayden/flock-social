/**
 * When an answer fails for a reason that passes (the network, a 5xx, the route's own
 * "lots of people chatting rn" 429), Birdie says "hmm gimme a sec, hit me again".
 */

const fs = require('fs');
const path = require('path');

const app = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');

const withoutFailedTry = (() => {
  const m = app.match(/const withoutFailedTry = \(messages, text\) => \{[\s\S]*?\n\};/);
  if (!m) throw new Error('withoutFailedTry not found');
  // eslint-disable-next-line no-new-func
  return new Function(`${m[0]}\nreturn withoutFailedTry;`)();
})();

describe('withoutFailedTry', () => {
  const asked = { role: 'user', text: 'where is quiet right now' };
  const failed = { role: 'assistant', error: true, text: 'hmm gimme a sec, hit me again', retryOf: 'where is quiet right now' };
  const before = [{ role: 'user', text: 'hi' }, { role: 'assistant', text: 'hey!' }];

  test('the same question sent again replaces the try that failed', () => {
    expect(withoutFailedTry([...before, asked, failed], 'where is quiet right now')).toEqual(before);
  });

  test('a different question keeps the thread as it is', () => {
    const thread = [...before, asked, failed];
    expect(withoutFailedTry(thread, 'what about tacos')).toBe(thread);
  });

  test('a failure Birdie did not offer a retry for is left in place', () => {
    // "this thread got long for me" and the chirp limit carry no retryOf.
    const thread = [...before, asked, { role: 'assistant', error: true, text: "this thread got long for me." }];
    expect(withoutFailedTry(thread, 'where is quiet right now')).toBe(thread);
  });

  test('only when the failed try is the last thing in the thread', () => {
    const thread = [...before, asked, failed, { role: 'user', text: 'x' }, { role: 'assistant', text: 'y' }];
    expect(withoutFailedTry(thread, 'where is quiet right now')).toBe(thread);
  });

  test('and only when the question above it is that same question', () => {
    const thread = [...before, { role: 'user', text: 'something else' }, failed];
    expect(withoutFailedTry(thread, 'where is quiet right now')).toBe(thread);
  });

  test('an empty or odd thread is handed back', () => {
    expect(withoutFailedTry([], 'a')).toEqual([]);
    expect(withoutFailedTry(null, 'a')).toEqual([]);
  });
});

describe('sendAiMessage', () => {
  const from = app.indexOf('const sendAiMessage = useCallback(async () => {');
  const body = app.slice(from, app.indexOf('\n  }, [aiMessages]);', from));

  test('a resend starts from the thread without the failed try', () => {
    expect(body).toContain('const newMessages = [...withoutFailedTry(aiMessages, userMessage), userEntry];');
  });

  test('a failure that passes puts the question back in an empty box and marks the bubble', () => {
    const tail = body.slice(body.indexOf('const serverSaid = birdieRefusalText(err);'));
    expect(tail).toMatch(/const mayRetry = !serverSaid \|\| err\?\.status === 429;/);
    expect(tail).toMatch(/if \(mayRetry\) failed\.retryOf = userMessage;/);
    // Only over an empty box: the person may already be typing the next thing.
    expect(tail).toMatch(/if \(mayRetry && !aiInputValueRef\.current\) \{\s*aiInputValueRef\.current = userMessage;\s*aiInputHasTextRef\.current = true;\s*setAiInputHasText\(true\);\s*if \(aiInputRef\.current\) aiInputRef\.current\.value = userMessage;\s*\}/);
  });

  test('the bubble Birdie shows is unchanged', () => {
    expect(body).toContain("const failed = { role: 'assistant', error: true, text: serverSaid || 'hmm gimme a sec, hit me again' };");
  });
});
