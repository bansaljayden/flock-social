#!/usr/bin/env node
'use strict';
// ---------------------------------------------------------------------------
// THE REQUESTS AND INVITES THAT WERE ALREADY WAITING.
//
// services/noDeviceEmail.js mails a friend request or a plan invite at the
// moment its push finds no device. That does nothing for the ones sent before
// it existed, which reached nobody and are still sitting unanswered. This
// walks those once and hands each to the same function, so every rule there
// (confirmed address, still waiting, one a day per person, the do-not-mail
// list, the sender's allowance) decides here too, and so does the push
// path's own visibility gate (a block, a ban, a plan that is over).
//
//   node scripts/announceWaiting.js           counts only. Reads; writes and
//                                             sends nothing.
//   node scripts/announceWaiting.js --send    sends. Needs
//                                             NO_DEVICE_EMAIL_ENABLED=true,
//                                             RESEND_API_KEY and JWT_SECRET in
//                                             the environment it runs in.
//
// It prints counts and reasons, never a name or an address.
//
// WHO "INVITED" SOMEBODY is not stored, only that they were invited. So an
// old invite is announced only when the plan's host is the one person in it,
// which makes the host the only person who could have sent it. The rest are
// counted and left alone: an email naming the wrong person is worse than none.
// ---------------------------------------------------------------------------
const pool = require('../config/database');
const emailService = require('../services/emailService');
const suppression = require('../services/emailSuppression');
const pushHelper = require('../services/pushHelper');
const noDeviceEmail = require('../services/noDeviceEmail');

const SEND = process.argv.includes('--send');
const PAUSE_MS = 700;

const REQUESTS_SQL = `SELECT f.addressee_id AS user_id, f.requester_id AS from_id
    FROM friendships f
   WHERE f.status = 'pending'
     AND NOT EXISTS (SELECT 1 FROM device_tokens d WHERE d.user_id = f.addressee_id)
   ORDER BY f.created_at DESC, f.id DESC`;

const INVITES_SQL = `SELECT m.user_id, m.flock_id, fl.creator_id AS from_id,
         (SELECT COUNT(*)::int FROM flock_members a
           WHERE a.flock_id = fl.id AND a.status = 'accepted' AND a.user_id <> fl.creator_id) AS others_in
    FROM flock_members m
    JOIN flocks fl ON fl.id = m.flock_id
   WHERE m.status = 'invited'
     AND NOT EXISTS (SELECT 1 FROM device_tokens d WHERE d.user_id = m.user_id)
   ORDER BY m.joined_at DESC, m.id DESC`;

function bump(tally, key) {
  tally[key] = (tally[key] || 0) + 1;
}

// What emailInsteadOfPush would decide, without claiming anything.
async function wouldMail(item) {
  const { FRIEND_REQUEST_SQL, FLOCK_INVITE_SQL } = noDeviceEmail.__test;
  const found = item.data.type === 'flock_invite'
    ? await pool.query(FLOCK_INVITE_SQL, [item.userId, item.data.fromUserId, item.data.flockId])
    : await pool.query(FRIEND_REQUEST_SQL, [item.userId, item.data.fromUserId]);
  const row = found.rows[0];
  if (!row) return 'not_waiting';
  if (!emailService.isMailableAddress(row.to_email)) return 'unmailable';
  const allowed = await suppression.checkSendAllowed(row.to_email, suppression.ACTIVITY_CATEGORY);
  if (allowed.blocked) return 'suppressed';
  return 'would_mail';
}

async function main() {
  const requests = (await pool.query(REQUESTS_SQL)).rows;
  const invites = (await pool.query(INVITES_SQL)).rows;
  const items = [];
  for (const r of requests) {
    items.push({ userId: r.user_id, data: { type: 'friend_request', fromUserId: String(r.from_id) } });
  }
  let ambiguous = 0;
  for (const i of invites) {
    if (i.others_in > 0) { ambiguous += 1; continue; }
    items.push({ userId: i.user_id, data: { type: 'flock_invite', flockId: String(i.flock_id), fromUserId: String(i.from_id) } });
  }

  console.log(`friend requests waiting on an account with no device: ${requests.length}`);
  console.log(`plan invites waiting on an account with no device: ${invites.length} (${ambiguous} left alone: more than one person could have sent them)`);
  console.log(`people those belong to: ${new Set([...requests, ...invites].map((x) => x.user_id)).size}`);

  const tally = {};
  const done = new Set();
  for (const item of items) {
    const kind = item.data.type;
    if (done.has(item.userId)) { bump(tally, `${kind}: person already covered`); continue; }
    if (!(await pushHelper.canNotify(item.userId, item.data))) { bump(tally, `${kind}: refused by the push gate`); continue; }
    if (!SEND) {
      const verdict = await wouldMail(item);
      if (verdict === 'would_mail') done.add(item.userId);
      bump(tally, `${kind}: ${verdict}`);
      continue;
    }
    const out = await noDeviceEmail.emailInsteadOfPush(item.userId, item.data);
    if (out.sent) done.add(item.userId);
    bump(tally, `${kind}: ${out.sent ? 'sent' : out.skipped}`);
    if (out.sent) await new Promise((r) => setTimeout(r, PAUSE_MS));
  }

  console.log(SEND ? 'sent:' : 'counts only (nothing written, nothing sent):');
  for (const key of Object.keys(tally).sort()) console.log(`  ${key}: ${tally[key]}`);
  if (SEND && !noDeviceEmail.enabled()) console.log('NO_DEVICE_EMAIL_ENABLED is not true in this environment, so nothing was sent.');
}

main()
  .catch((err) => { console.error('announceWaiting failed:', err && err.message); process.exitCode = 1; })
  .finally(() => pool.end().catch(() => {}));
