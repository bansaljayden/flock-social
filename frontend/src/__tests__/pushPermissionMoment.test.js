/** iOS gives an app one notification prompt per install and a denial is permanent. */

const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(SRC, ...p), 'utf8');

const ASK = read('components', 'ui', 'NotifyAsk.js');
const FRIENDS = read('screens', 'AddFriends.js');
// And a direct message thread, once this person has sent a message in it: somebody who
// accepted a request never sent one, so Add Friends never asks them.
const DM = read('screens', 'DmDetail.js');
const APP = read('App.js') + read('screens', 'ChatDetail.js') + read('screens', 'ProfileSettings.js') + FRIENDS + DM + ASK;

describe('startup registers, and never asks', () => {
  it('the boot effect in App.js does not ask either', () => {
    const boot = APP.slice(
      APP.indexOf('const me = getCurrentUser();'),
      APP.indexOf("if (err?.status === 401 || err?.status === 403) {")
    );
    expect(boot).toMatch(/syncPushRegistration\(\)/);
    expect(boot).not.toMatch(/requestNotificationPermission\(/);
  });
});

describe('the ask lives where its reason is on screen', () => {
  it('every caller of the prompting function is something the user tapped', () => {
    // If this count moves, the new caller has to be a tap on a surface that has already
    // said why.
    expect(APP.match(/requestNotificationPermission\(\)/g)).toHaveLength(1);
    expect(ASK).toMatch(/turnOnNotifications = [^\n]*\n\s*requestNotificationPermission\(\)/);
    expect(ASK).toMatch(/onClick=\{onContinue\}/);
    const callers = APP.match(/turnOnNotifications\('/g) || [];
    expect(callers.length).toBe(4);
    APP.split('\n').forEach((line, i) => {
      if (!line.includes("turnOnNotifications('")) return;
      const context = APP.split('\n').slice(Math.max(0, i - 6), i + 1).join('\n');
      expect(context).toMatch(/(onClick|onContinue)=\{/);
    });
  });

  it('it is not offered to a device that has already answered', () => {
    const start = APP.indexOf("{((flock.memberCount || 1) > 1 || (isCreator && !planClosed)) && notifStatus !== 'granted'");
    expect(start).toBeGreaterThan(-1);
    const guard = APP.slice(start, APP.indexOf('<NotifyAsk'));
    expect(guard).toMatch(/notifStatus !== 'denied'/);
    expect(guard).toMatch(/!notifAskDismissed/);
    // Inside the iOS shell there is no window.Notification, so the synchronous initial
    // value of notifStatus is 'default' for every native user whatever the OS thinks.
    expect(APP).toMatch(/readNotificationPermission\(\)\s*\n\s*\.then/);
  });
});
