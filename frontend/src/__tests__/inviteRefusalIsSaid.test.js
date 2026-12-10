/**
 * AN INVITE LINK THAT CANNOT BE REDEEMED SAYS SO, ONCE.
 *
 * A stranger opens a texted invite, taps Join, makes an account, and the
 * join is refused for good: the link was turned off, the plan is over or
 * full, or one of its members has a block with them. The stash was cleared
 * and redeemPendingInvite answered the same bare null it answers when there
 * was nothing to redeem, so the person who had just made an account to get
 * into that plan landed on an empty home screen with nothing said, which
 * reads as the app having lost their join.
 *
 * Now the refusal comes back with the server's own sentence for it ("This
 * plan is over. Ask them to start a new one.", "This invite link is no
 * longer active", and so on) and the app shows it once. The stash is still
 * cleared, so it is never said twice. A dropped connection still says
 * nothing and keeps the stash for the next boot.
 *
 * HOW TO RUN
 *   cd frontend && CI=true npx react-scripts test --watchAll=false inviteRefusalIsSaid
 */

jest.mock('../services/api', () => ({ joinFlockByInviteToken: jest.fn() }));
jest.mock('../services/pushNavigation', () => ({ emitPushNavigation: jest.fn() }));

const fs = require('fs');
const path = require('path');
const { joinFlockByInviteToken } = require('../services/api');
const handoff = require('../services/inviteHandoff');

const TOKEN = 'a'.repeat(32);

function fail(status, data = {}) {
  const err = new Error(data.error || `HTTP ${status}`);
  err.status = status;
  err.data = data;
  return err;
}

beforeEach(() => {
  window.localStorage.clear();
  joinFlockByInviteToken.mockReset();
});

describe('redeemPendingInvite', () => {
  test('a link that was turned off comes back with the server\'s sentence, and the stash is gone', async () => {
    handoff.rememberInvite(TOKEN, { flockName: 'Friday' });
    joinFlockByInviteToken.mockRejectedValue(fail(404, { error: 'This invite link is no longer active' }));
    const result = await handoff.redeemPendingInvite();
    expect(result).toEqual({ refused: true, message: 'This invite link is no longer active', flockName: 'Friday' });
    expect(handoff.pendingInvite()).toBeNull();
  });

  test('every refusal that will not change is said, in the server\'s words', async () => {
    const cases = [
      [409, 'This plan is over. Ask them to start a new one.'],
      [409, 'This plan is full. Ask them to add you in the app.'],
      [403, 'You cannot join this plan.'],
      [400, 'Invalid link'],
    ];
    for (const [status, error] of cases) {
      handoff.rememberInvite(TOKEN);
      joinFlockByInviteToken.mockRejectedValue(fail(status, { error }));
      const result = await handoff.redeemPendingInvite();
      expect(result.refused).toBe(true);
      expect(result.message).toBe(error);
      expect(handoff.pendingInvite()).toBeNull();
    }
  });

  test('a refusal with no sentence of its own still says the join did not happen', async () => {
    handoff.rememberInvite(TOKEN);
    joinFlockByInviteToken.mockRejectedValue(fail(429));
    const result = await handoff.redeemPendingInvite();
    expect(result.refused).toBe(true);
    expect(result.message).toBe("That invite link didn't work. Ask them to send it again.");
  });

  test('a refused result carries no flockId, so nothing navigates on it', async () => {
    handoff.rememberInvite(TOKEN);
    joinFlockByInviteToken.mockRejectedValue(fail(404, { error: 'This invite link is no longer active' }));
    const result = await handoff.redeemPendingInvite();
    expect(result.flockId).toBeUndefined();
    expect(handoff.openJoinedFlock(result)).toBe(false);
  });

  test('a dropped connection still says nothing and keeps the stash', async () => {
    handoff.rememberInvite(TOKEN);
    const err = new Error('offline');
    err.isNetworkError = true;
    joinFlockByInviteToken.mockRejectedValue(err);
    expect(await handoff.redeemPendingInvite()).toBeNull();
    expect(handoff.pendingInvite()).not.toBeNull();
  });

  test('a server failure says nothing and keeps the stash for the next boot', async () => {
    handoff.rememberInvite(TOKEN);
    joinFlockByInviteToken.mockRejectedValue(fail(500, { error: 'Could not join this flock' }));
    expect(await handoff.redeemPendingInvite()).toBeNull();
    expect(handoff.pendingInvite()).not.toBeNull();
  });

  test('the unverified refusal is unchanged', async () => {
    handoff.rememberInvite(TOKEN, { flockName: 'Friday' });
    joinFlockByInviteToken.mockRejectedValue(fail(403, { emailVerificationRequired: true, error: 'Confirm your email' }));
    expect(await handoff.redeemPendingInvite()).toEqual({ needsEmailVerification: true, flockName: 'Friday' });
    expect(handoff.pendingInvite()).not.toBeNull();
  });
});

describe('App.js says it', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');
  const from = app.indexOf('const loadFlocks = useCallback(');
  const end = app.indexOf('\n  }, [showToast]);', from);
  const body = app.slice(from, end);

  test('loadFlocks names showToast as its one dependency', () => {
    // A stable callback (its own deps are []), so loadFlocks keeps one identity.
    expect(from).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(from);
    expect(body).not.toContain('\n  }, []);');
  });

  test('the boot path shows the refusal as an error toast, and opens nothing for it', () => {
    const refused = body.indexOf('} else if (invite && invite.refused) {');
    const toast = body.indexOf("showToast(invite.message, 'error');", refused);
    const open = body.indexOf('} else if (invite) {', refused);
    expect(refused).toBeGreaterThan(body.indexOf('invite.needsEmailVerification'));
    expect(toast).toBeGreaterThan(refused);
    expect(open).toBeGreaterThan(toast);
    expect(body.slice(refused, open)).not.toContain('openJoinedFlock');
  });

  test('a refused redeem keeps the primed list, since it changed nothing', () => {
    expect(body).toContain("(((!invite || invite.refused) && primed) || getFlocks())");
  });
});
