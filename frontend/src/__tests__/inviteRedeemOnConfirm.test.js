/**
 * A FLOCK INVITE KEPT THROUGH AN UNCONFIRMED SIGN-UP IS REDEEMED WHEN THE
 * ADDRESS IS CONFIRMED.
 *
 * Somebody opens a texted invite, taps Join, signs up with an email and a
 * password and chooses to confirm later. The join is refused for the
 * unconfirmed address, the invite stays stored, and the sheet says to open the
 * link in the mail. A yes from "I've confirmed" used to take the sheet down and
 * nothing else: the join waited for a reload or a dropped socket, and the
 * person sat on an empty home screen.
 *
 * The effect lives in FlockAppInner, which is too large to mount here, so this
 * reads its source, as the other App.js tests do.
 */
const fs = require('fs');
const path = require('path');

const app = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');

describe('a kept flock invite and a confirmed address', () => {
  const start = app.indexOf('const inviteWasUnconfirmedRef = useRef(emailUnconfirmed);');
  const effect = app.slice(start, app.indexOf('}, [emailUnconfirmed, authUser?.email_verified, loadFlocks]);', start));

  test('the effect exists, after the read it calls', () => {
    expect(start).toBeGreaterThan(app.indexOf('const loadFlocks = useCallback(() => {'));
    expect(effect.length).toBeGreaterThan(0);
  });

  test('it acts only on the change from unconfirmed to confirmed, for a signed-in account', () => {
    expect(effect).toContain('const was = inviteWasUnconfirmedRef.current;');
    expect(effect).toContain('inviteWasUnconfirmedRef.current = emailUnconfirmed;');
    // Signing out also ends "unconfirmed", and must not redeem anything.
    expect(effect).toContain('if (!was || authUser?.email_verified !== true) return;');
  });

  test('it runs the same read the boot runs, and only when an invite is stored', () => {
    expect(effect).toContain('if (pendingInvite()) loadFlocks();');
    expect(app).toMatch(/import \{[^}]*\bpendingInvite\b[^}]*\} from '\.\/services\/inviteHandoff';/);
  });

  test('the read it runs is the one that redeems, then opens the plan', () => {
    const body = app.slice(app.indexOf('const loadFlocks = useCallback(() => {'), start);
    expect(body).toContain('return redeemPendingInvite()');
    expect(body).toContain('openJoinedFlock(invite);');
  });
});
