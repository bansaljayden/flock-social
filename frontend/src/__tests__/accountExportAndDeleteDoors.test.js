// Export and deletion as a person does them, traced 2026-09-04. Source
// contracts.
const fs = require('fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const app = read('App.js');
const profile = read('screens/ProfileSettings.js');
const signup = read('components/auth/SignupScreen.js');
const dataExport = read('services/dataExport.js');
const users = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'backend', 'routes', 'users.js'), 'utf8');
const auth = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'backend', 'routes', 'auth.js'), 'utf8');

test('an uploaded profile photo no longer breaks the export', () => {
  expect(users).toMatch(/\? \{ profile_image_url: null, profile_photo_omitted: true \}/);
  expect(users).toMatch(/and your profile photo, are not included in this file/);
  expect(users).toMatch(/EXPORT_OMISSIONS_NOTE,\s*\],/);
  expect(profile).toMatch(/Photos in messages and your profile photo are not included; they stay visible in the app\./);
});

test('an Apple or Google account is not asked for a password it does not have', () => {
  expect(auth).toMatch(/user\.sign_in_method = provider \|\| 'password';/);
  // The "You sign in with Apple. If it has been more than five minutes..."
  // line went with the dialogs' fine print (2026-11-28); the server's reauth
  // answer still raises the confirm-it's-you panel when it is needed. What
  // stays is the gate: the password box, in both dialogs, only for an account
  // that signs in with a password (or an older payload that does not say).
  expect(profile).not.toMatch(/If it has been more than five minutes since you signed in/);
  expect((profile.match(/!\(authUser\?\.sign_in_method && authUser\.sign_in_method !== 'password'\)/g) || []).length).toBe(2);
  expect((profile.match(/authUser\.sign_in_method !== 'password'/g) || []).length).toBe(2);
});

test('a lockout is not a wrong password, and a cancelled share is not a saved file', () => {
  // The server's own sentence for the lockout when api.js marks it as written
  // for people (userMessage), this line otherwise.
  expect(app).toMatch(/if \(err\?\.status === 429\) \{[\s\S]{0,300}setExportError\(userMessage\(err, 'Too many tries\. Wait a few minutes and try again\.'\)\);/);
  expect(dataExport).toMatch(/if \(err && err\.name === 'AbortError'\) return 'cancelled';/);
  expect(app).toMatch(/if \(how === 'cancelled'\) \{[\s\S]{0,400}setExportError\('Nothing was saved\. Tap Get my data to open the share sheet again\.'\);/);
});

test('a deletion that committed while the reply was lost is treated as done, and an Apple failure tells the truth', () => {
  expect(profile).toMatch(/if \(err\?\.isNetworkError \|\| err\?\.isTimeout\) \{[\s\S]{0,700}gone = probe\?\.status === 401;[\s\S]{0,300}onLogout\(sessionEndCopy\('account_deleted'\)\);/);
  expect(users).toMatch(/let appleRevoked = false;/);
  expect(users).toMatch(/Your Apple sign-in was disconnected, but the account could not be deleted just now\. Sign in with Apple again, then try once more\./);
});

test('a deletion refused over billing keeps its sentence on the web and carries a code for the App Store build', () => {
  // The web still shows the server's words, plan names included.
  expect(users).toMatch(/error: "We couldn't cancel your Flock Pro web subscription just now\. Try again in a minute\.", code: 'SUBSCRIPTION_NOT_CANCELLED' \}/);
  expect(users).toMatch(/error: "We couldn't cancel your Roost subscription just now\. Try again in a minute\.", code: 'SUBSCRIPTION_NOT_CANCELLED' \}/);
  expect(users).toMatch(/error: 'Your Flock Pro web subscription was cancelled, but the account could not be deleted just now\. Please try again in a minute\.', code: 'SUBSCRIPTION_CANCELLED_ACCOUNT_KEPT' \}/);
  // Pro cancelled and Roost not: the account is kept, and both are said.
  expect(users).toMatch(/error: 'Your Flock Pro web subscription was cancelled, but your Roost subscription could not be cancelled just now, so your account was not deleted\. Try again in a minute\.', code: 'SUBSCRIPTION_PARTLY_CANCELLED' \}/);
  expect(profile).toMatch(/\} else \{\s*setDeleteError\(err\.message \|\| 'Could not delete account\. Try again\.'\);/);
  // Only a build that does not sell on the web (off, and iap, the App Store
  // one) swaps the wording, and only for a code it knows.
  expect(profile).toMatch(/else if \(\(process\.env\.REACT_APP_PURCHASES === 'off' \|\| process\.env\.REACT_APP_PURCHASES === 'iap'\) && DELETE_BILLING_NEUTRAL\[err\?\.code\]\)/);
});

test('a refused address is told why, and not offered another try', () => {
  // The do-not-mail list, and only that. `refused` also covers a Resend 429,
  // which is not a reason to tell anybody their address bounced.
  expect(auth).toMatch(/mailRefused = sendResult\.suppressed === true;/);
  // The resend route reads the same two, and answers with both. It names
  // them first since it also words a message from them (the 200 that used to
  // say "Sent" beside verificationSent false).
  expect(auth).toMatch(/const sent = sendResult\.sent === true;\s*(?:\/\/[^\n]*\s*)*const mailRefused = sendResult\.suppressed === true;/);
  expect(auth).toMatch(/verificationSent: sent,\s*mailRefused,\s*\}\);/);
  expect(auth).not.toMatch(/mailRefused(?: =|:) sendResult\.refused/);
  expect(signup).toMatch(/We cannot mail this address: mail to it bounced or was reported as spam before\. Email social@flockcorp\.com from it and we will clear that\./);
  expect(signup).toMatch(/disabled=\{resendCooldown > 0 \|\| mailRefused\}/);
});
