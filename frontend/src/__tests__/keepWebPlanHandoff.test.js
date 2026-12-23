/**
 * Keeping a plan started on the website: the stash the guest page leaves carries the host's guest
 * token through the sign-up to the join, which is what hands the plan to the new account.
 */

jest.mock('../services/api', () => ({ joinFlockByInviteToken: jest.fn() }));
jest.mock('../services/pushNavigation', () => ({ emitPushNavigation: jest.fn() }));

const fs = require('fs');
const path = require('path');
const { joinFlockByInviteToken } = require('../services/api');
const { emitPushNavigation } = require('../services/pushNavigation');
const handoff = require('../services/inviteHandoff');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');

// Built, never written out.
const TOKEN = 'c'.repeat(24);
const HOST = ['7'.repeat(8), '7'.repeat(4), `4${'7'.repeat(3)}`, `8${'7'.repeat(3)}`, '7'.repeat(12)].join('-');

// What website/GuestInvite.js writes on Keep this plan (stashInvite).
const stash = () => window.localStorage.setItem('flock_pending_invite', JSON.stringify({
  token: TOKEN, at: Date.now(), flockName: 'Dinner Friday', guestToken: HOST, keep: true,
}));

function fail(status, data = {}) {
  const err = new Error(data.error || `HTTP ${status}`);
  err.status = status;
  err.data = data;
  return err;
}

beforeEach(() => {
  window.localStorage.clear();
  joinFlockByInviteToken.mockReset();
  emitPushNavigation.mockReset();
});

test('the join carries the host token, and the plan it hands over is the one opened', async () => {
  stash();
  expect(handoff.pendingInvite()).toEqual({ token: TOKEN, flockName: 'Dinner Friday', guestToken: HOST, keep: true });
  joinFlockByInviteToken.mockResolvedValue({ flockId: 41, flockName: 'Dinner Friday', joined: true, claimed: true });
  const result = await handoff.redeemPendingInvite();
  expect(joinFlockByInviteToken).toHaveBeenCalledTimes(1);
  expect(joinFlockByInviteToken).toHaveBeenCalledWith(TOKEN, HOST);
  expect(result).toEqual({ flockId: 41, flockName: 'Dinner Friday', joined: true });
  expect(handoff.pendingInvite()).toBeNull();
  expect(handoff.openJoinedFlock(result)).toBe(true);
  expect(emitPushNavigation).toHaveBeenCalledWith({ screen: 'flock', flockId: 41, type: 'invite_link' });
});

test('the request puts that token in the body the server reads it from', () => {
  const api = read('services', 'api.js');
  const body = api.slice(api.indexOf('export async function joinFlockByInviteToken(token, guestToken) {'));
  expect(body.slice(0, 600)).toContain('...(guestToken ? { body: JSON.stringify({ guestToken }) } : {}),');
  expect(body.slice(0, 600)).toContain('`/api/guest/${encodeURIComponent(token)}/join`');
});

test('an account whose email is not confirmed yet keeps the stash, host token and all', async () => {
  stash();
  joinFlockByInviteToken.mockRejectedValue(fail(403, { error: 'Confirm your email first', emailVerificationRequired: true }));
  expect(await handoff.redeemPendingInvite()).toEqual({ needsEmailVerification: true, flockName: 'Dinner Friday' });
  expect(handoff.pendingInvite()).toEqual({ token: TOKEN, flockName: 'Dinner Friday', guestToken: HOST, keep: true });
  // Confirmed: the same stash finishes the join.
  joinFlockByInviteToken.mockResolvedValue({ flockId: 41, flockName: 'Dinner Friday', joined: true, claimed: true });
  expect(await handoff.redeemPendingInvite()).toEqual({ flockId: 41, flockName: 'Dinner Friday', joined: true });
  expect(joinFlockByInviteToken).toHaveBeenLastCalledWith(TOKEN, HOST);
});

test('an account that is not the host is told so in the server\'s sentence, once', async () => {
  const said = 'Whoever started this plan has not moved it into the app yet. Answer here with your name for now.';
  handoff.rememberInvite(TOKEN, { flockName: 'Dinner Friday' });
  joinFlockByInviteToken.mockRejectedValue(fail(409, { error: said, code: 'unclaimed' }));
  expect(await handoff.redeemPendingInvite()).toEqual({ refused: true, message: said, flockName: 'Dinner Friday' });
  expect(joinFlockByInviteToken).toHaveBeenCalledWith(TOKEN, undefined);
  expect(handoff.pendingInvite()).toBeNull();
  // The app shows a refusal's sentence and opens the plan of a join that worked.
  const app = read('App.js');
  expect(app).toMatch(/\} else if \(invite && invite\.refused\) \{[\s\S]{0,300}?showToast\(invite\.message, 'error'\);\n\s*\} else if \(invite\) \{\n\s*openJoinedFlock\(invite\);/);
});

test('only the guest page\'s own true marks a stash as a keep', () => {
  const kept = (keep) => {
    window.localStorage.setItem('flock_pending_invite', JSON.stringify({
      token: TOKEN, at: Date.now(), flockName: 'Dinner Friday', guestToken: null, ...(keep === undefined ? {} : { keep }),
    }));
    return handoff.pendingInvite();
  };
  expect(kept(true).keep).toBe(true);
  for (const other of [undefined, false, 'true', 1]) expect(kept(other)).toEqual({ token: TOKEN, flockName: 'Dinner Friday', guestToken: null });
  handoff.rememberInvite(TOKEN, { flockName: 'Dinner Friday' });
  expect(handoff.pendingInvite()).not.toHaveProperty('keep');
});

test('the app\'s confirm sheet asks the starter to confirm to keep the plan, and anybody else to join it', () => {
  const app = read('App.js');
  expect(app).toContain("setVerifyPrompt(invite.flockName && pendingInvite()?.keep ? `keep ${invite.flockName}` : invite.flockName ? `join ${invite.flockName}` : 'join this flock');");
  expect(read('components', 'VerifyEmailSheet.js')).toContain('Open it and you can {verifyPrompt} right away.');
});
