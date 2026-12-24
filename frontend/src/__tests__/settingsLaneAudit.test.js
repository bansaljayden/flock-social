const fs = require('fs');
const path = require('path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');

test('Sign out everywhere says which one happened when the server call fails', () => {
  const app = read('App.js');
  const settings = read('screens/ProfileSettings.js');
  expect(app).toMatch(/signed_out_here_only: 'Signed out on this phone only\./);
  expect(settings).toMatch(/try \{ await logoutAll\(\{ account \}\); \} catch \(err\) \{\s*if \(err\?\.sessionEnded\) return;\s*everywhere = false;\s*\}/);
  expect(settings).toContain("sessionEndCopy(everywhere ? 'signed_out_everywhere' : 'signed_out_here_only')");
});

test('the mount run of the pin and order effects does not push this device over the account', () => {
  const app = read('App.js');
  expect(app).toContain("if (!pinsSyncedRef.current) { pinsSyncedRef.current = true; accountListsRef.current.pinnedFlockIds = JSON.stringify(pinnedFlockIds); return; }\n    if (sameAsAccount(accountListsRef.current, 'pinnedFlockIds', pinnedFlockIds)) return;\n    queueSync({ pinnedFlockIds });");
  expect(app).toContain("if (!orderSyncedRef.current) { orderSyncedRef.current = true; accountListsRef.current.flockOrder = JSON.stringify(flockOrder); return; }\n    if (sameAsAccount(accountListsRef.current, 'flockOrder', flockOrder)) return;\n    queueSync({ flockOrder });");
  expect(app).not.toContain("useEffect(() => { localStorage.setItem('flock_pinned', JSON.stringify(pinnedFlockIds)); queueSync({ pinnedFlockIds }); }, [pinnedFlockIds]);");
});

test('the delete sheet mentions the subscription only once there can be one', () => {
  const settings = read('screens/ProfileSettings.js');
  // The rule pinned below, that it only appears once a subscription can exist, is
  // unchanged.
  const at = settings.indexOf('Flock Pro bought on flockcorp.com is cancelled when you delete your account.');
  expect(at).toBeGreaterThan(-1);
  const before = settings.slice(at - 400, at);
  expect(before).toContain('(entitlements?.paywallEnabled || isPro) && (');
});
