// After a password reset succeeds the page sends the person to sign in.
const fs = require('fs');
const path = require('path');

test('the reset page exits to the app, not the marketing site', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'components', 'auth', 'PasswordReset.js'), 'utf8');
  expect(src).toMatch(/const goHome = \(arg\) => \{/);
  expect(src.match(/window\.location\.assign\([^)]*\)/g)).toEqual(["window.location.assign(venue ? '/app?venue=true' : '/app')", "window.location.assign('/app')"]);
  expect(src).not.toMatch(/window\.location\.assign\('\/'\)/);
  // A successful reset also has to survive the navigation.
  expect(src).toMatch(/if \(arg && arg\.updated\) \{/);
  expect(src).toMatch(/if \(isLoggedIn\(\)\) clearLocalSession\(\{ keepInviteHandoff: true \}\);/);
  expect(src).toMatch(/sessionStorage\.setItem\(RESET_DONE_KEY, '1'\);/);
  const login = fs.readFileSync(path.join(__dirname, '..', 'components', 'auth', 'LoginScreen.js'), 'utf8');
  expect(login).toMatch(/sessionStorage\.getItem\(RESET_DONE_KEY\) === '1'/);
  expect(login).toMatch(/sessionStorage\.removeItem\(RESET_DONE_KEY\)/);
  expect(login).toMatch(/setNotice\('Password updated\. Sign in with the new one\.'\)/);
});
