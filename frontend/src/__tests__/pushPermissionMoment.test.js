/** iOS gives an app one notification prompt per install and a denial is permanent. */

const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(SRC, ...p), 'utf8');

const FIREBASE = read('services', 'firebase.js');
const FRIENDS = read('screens', 'AddFriends.js');
// And a direct message thread, once this person has sent a message in it: somebody who
// accepted a request never sent one, so Add Friends never asks them.
const DM = read('screens', 'DmDetail.js');
const APP = read('App.js') + read('screens', 'ChatDetail.js') + read('screens', 'ProfileSettings.js') + FRIENDS + DM;

describe('startup registers, and never asks', () => {
  it('the session watcher calls the non-prompting path', () => {
    const watcher = FIREBASE.slice(
      FIREBASE.indexOf('async function syncPushForSession'),
      FIREBASE.indexOf('function rearmIfUnresolved')
    );
    expect(watcher).toMatch(/await syncPushRegistration\(\)/);
    expect(watcher).not.toMatch(/requestNotificationPermission\(/);
  });

  it('the registration path checks permission rather than requesting it', () => {
    const sync = FIREBASE.slice(
      FIREBASE.indexOf('async function syncNativeRegistration'),
      FIREBASE.indexOf('async function completeWebRegistration')
    );
    // On a device that has never been asked the first answers 'prompt' and the second is
    // the thing being avoided.
    expect(sync).toMatch(/FirebaseMessaging\.checkPermissions\(\)/);
    expect(sync).not.toMatch(/requestPermissions/);

    const web = FIREBASE.slice(
      FIREBASE.indexOf('export async function syncPushRegistration'),
      FIREBASE.indexOf('export async function readNotificationPermission')
    );
    expect(web).toMatch(/getNotificationStatus\(\) !== 'granted'/);
    expect(web).not.toMatch(/Notification\.requestPermission/);
  });

  it('the boot effect in App.js does not ask either', () => {
    const boot = APP.slice(
      APP.indexOf('Promise.all([getCurrentUser(), pullSettings()])'),
      APP.indexOf('// Only an actual auth rejection ends the session')
    );
    expect(boot).toMatch(/syncPushRegistration\(\)/);
    expect(boot).not.toMatch(/requestNotificationPermission\(/);
  });
});

describe('the ask lives where its reason is on screen', () => {
  it('every caller of the prompting function is something the user tapped', () => {
    // If this count moves, the new caller has to be a tap on a surface that has already
    // said why.
    const callers = APP.match(/requestNotificationPermission\(\)/g) || [];
    expect(callers.length).toBe(4);
    APP.split('\n').forEach((line, i) => {
      if (!line.includes('requestNotificationPermission()')) return;
      const context = APP.split('\n').slice(Math.max(0, i - 6), i + 1).join('\n');
      expect(context).toMatch(/onClick=\{/);
    });
  });

  it('the flock-chat row says what the notification would be about', () => {
    const row = APP.slice(
      APP.indexOf('Know when they answer'),
      APP.indexOf('{/* Live location sharing banner */}')
    );
    expect(row).toMatch(/Flock can tell you when someone replies here, or this plan changes\./);
    // Named because they are what the backend sends to EVERY member.
    expect(row).not.toMatch(/RSVP/);
    expect(row).toMatch(/isCreator && \(flock\.memberCount \|\| 1\) <= 1\s*\n\s*\? "Flock can tell you when someone says they're in\."/);
    // A dismiss that is not remembered is not a dismiss, and a row that comes
    // back on the next screen is nagging for a permission.
    expect(row).toMatch(/dismissNotifAsk/);
    expect(APP).toMatch(/localStorage\.setItem\('flock_notif_ask_dismissed', 'true'\)/);
  });

  it('the Add Friends row is the same ask, under the same conditions', () => {
    const start = FRIENDS.indexOf("{outgoingRequests.length > 0 && notifStatus !== 'granted'");
    expect(start).toBeGreaterThan(-1);
    const title = FRIENDS.indexOf('Know when they answer</p>');
    const guard = FRIENDS.slice(start, title);
    expect(guard).toMatch(/notifStatus !== 'denied'/);
    expect(guard).toMatch(/notifStatus !== 'unsupported'/);
    expect(guard).toMatch(/!notifAskDismissed/);
    const row = FRIENDS.slice(title, FRIENDS.indexOf('{/* CONTENT. One scroller'));
    // What the server sends the asker: friend_accepted (routes/friends.js).
    expect(row).toMatch(/Flock can tell you when a friend accepts your request\./);
    // One flag for both rows, so the question is put once on a device.
    expect(row).toMatch(/dismissNotifAsk\(\);\s*\n\s*requestNotificationPermission\(\)/);
  });

  it('the direct message row is the same ask, under the same conditions', () => {
    const start = DM.indexOf('{dmSentOne && !dmBlocked[String(selectedDmId)] && !dmNotConnected[selectedDmId]');
    expect(start).toBeGreaterThan(-1);
    const title = DM.indexOf('Know when they answer</p>');
    const guard = DM.slice(start, title);
    expect(guard).toMatch(/notifStatus !== 'granted'/);
    expect(guard).toMatch(/notifStatus !== 'denied'/);
    expect(guard).toMatch(/notifStatus !== 'unsupported'/);
    expect(guard).toMatch(/!notifAskDismissed/);
    const row = DM.slice(title, DM.indexOf('{/* Location sharing indicator */}'));
    expect(row).toMatch(/Flock can tell you when they reply here\./);
    expect(row).toMatch(/dismissNotifAsk\(\);\s*\n\s*requestNotificationPermission\(\)/);
  });

  it('it is not offered to a device that has already answered', () => {
    const start = APP.indexOf("{((flock.memberCount || 1) > 1 || (isCreator && !planClosed)) && notifStatus !== 'granted'");
    expect(start).toBeGreaterThan(-1);
    const guard = APP.slice(start, APP.indexOf('Know when they answer'));
    expect(guard).toMatch(/notifStatus !== 'denied'/);
    expect(guard).toMatch(/!notifAskDismissed/);
    // Inside the iOS shell there is no window.Notification, so the synchronous initial
    // value of notifStatus is 'default' for every native user whatever the OS thinks.
    expect(APP).toMatch(/readNotificationPermission\(\)\s*\n\s*\.then/);
  });
});
