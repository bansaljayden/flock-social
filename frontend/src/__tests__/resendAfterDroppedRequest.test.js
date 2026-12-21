/** Send the link again: the minute's wait starts on the tap, and a request that never left the phone gives it back. */

const fs = require('fs');
const path = require('path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');
const at = APP.indexOf('const resendVerification = useCallback(async () => {');
const body = APP.slice(at, APP.indexOf('  }, [verifyCooldown, verifyRefused, patchSessionUser, showToast]);', at));

test('the wait starts before the request, so a double tap cannot send two', () => {
  expect(at).toBeGreaterThan(-1);
  expect(body.indexOf('setVerifyCooldown(60);')).toBeLessThan(body.indexOf('await resendVerificationEmail()'));
});

test('a connection that failed before the server answered lifts the wait; a timeout or a lost reply keeps it', () => {
  const caught = body.slice(body.indexOf('} catch (e) {'));
  expect(caught).toMatch(/if \(e\?\.isNetworkError && !e\.isTimeout && !e\.isBadReply\) setVerifyCooldown\(0\);/);
});

test.each([
  ['components/auth/SignupScreen.js'],
  ['components/auth/VenueLoginScreen.js'],
])('%s gives the wait back the same way', (file) => {
  const src = fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
  const start = src.indexOf('const handleResend = async () => {');
  expect(start).toBeGreaterThan(-1);
  const handler = src.slice(start, src.indexOf('\n  };\n', start));
  expect(handler.indexOf('setResendCooldown(60);')).toBeLessThan(handler.indexOf('await resendVerificationEmail()'));
  expect(handler.slice(handler.indexOf('} catch (err) {'))).toMatch(/if \(err\?\.isNetworkError && !err\.isTimeout && !err\.isBadReply\) setResendCooldown\(0\);/);
});
