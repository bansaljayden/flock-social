/**
 * Four things a brand-new account met between signing up and its first
 * friend or plan (a read-only trace of that path, 2026-12-10).
 */
import fs from 'fs';
import path from 'path';

const SRC = path.join(__dirname, '..');
const APP = fs.readFileSync(path.join(SRC, 'App.js'), 'utf8');
const CREATE = fs.readFileSync(path.join(SRC, 'screens', 'CreateScreen.js'), 'utf8');

const between = (text, start, end) => {
  const a = text.indexOf(start);
  const b = text.indexOf(end, a + start.length);
  if (a < 0 || b < 0) throw new Error(`markers not found: ${start} .. ${end}`);
  return text.slice(a, b);
};

describe('Create: the people search finds names', () => {
  test('an empty result no longer sends people to search by email', () => {
    // GET /api/users/search matches `name ILIKE` and nothing else.
    expect(CREATE).not.toMatch(/try the email they signed up with/);
    expect(CREATE).toContain('Search by the name they signed up with. Not on Flock yet? Make the flock and send them its link.');
  });

  test('a result row does not draw an address the route never sends', () => {
    expect(CREATE).not.toMatch(/\{user\.email\}/);
  });
});

describe('Nest: a kept invite asks for confirmation once per launch', () => {
  test('the sheet is raised behind a once-per-launch ref', () => {
    const block = between(APP, 'if (invite && invite.needsEmailVerification) {', '} else if (invite && invite.refused) {');
    expect(block).toMatch(/if \(!inviteVerifyAskedRef\.current\) \{\s*inviteVerifyAskedRef\.current = true;\s*setVerifyPrompt\(/);
  });

  test('the ref is declared before the list read that reads it', () => {
    const decl = APP.indexOf('const inviteVerifyAskedRef = useRef(false);');
    const load = APP.indexOf('const loadFlocks = useCallback(() => {');
    expect(decl).toBeGreaterThan(-1);
    expect(load).toBeGreaterThan(decl);
  });
});

describe('Nest: a failed first read still offers Start a flock', () => {
  test('the header button shows while the read has failed', () => {
    expect(APP).toContain('{(flocksLoading || Boolean(flocksError) || liveFlocks.length > 0) && (');
  });
});

describe('Message from a search row: an unconfirmed address gets the sheet', () => {
  test("the DM's automatic friend request hands a verification refusal to the sheet", () => {
    const fn = between(APP, 'const startNewDmWithUser = useCallback((user) => {', '}, [directMessages, deletedDmUserIds, showToast, needsEmailVerification]);');
    const check = fn.indexOf("if (needsEmailVerification(err, 'add friends')) return;");
    const toast = fn.indexOf("Your message is here, but the friend request didn't send.");
    expect(check).toBeGreaterThan(-1);
    expect(toast).toBeGreaterThan(check);
  });
});
