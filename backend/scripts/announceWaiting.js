#!/usr/bin/env node
'use strict';
// ---------------------------------------------------------------------------
// THE FRIEND REQUESTS THAT WERE ALREADY WAITING.
//
// services/noDeviceEmail.js mails a friend request or a plan invite at the
// moment its push finds no device. That does nothing for the ones sent before
// it existed, which reached nobody and are still sitting unanswered. This
// walks the waiting friend requests once and hands each to the same function,
// so every rule there (an address its owner proved, still waiting, no device,
// no block, the do-not-mail list, one a day per person) decides here too, and
// so does the push path's own visibility gate.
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
// PLAN INVITES ARE COUNTED AND LEFT ALONE. Who invited somebody is not stored,
// only that they were invited. The live path knows, because the push names its
// sender; an old row does not, and guessing the host is wrong whenever a
// member invited somebody and then left the plan: the email would name the
// wrong person, and a block against the real inviter would not be seen. An
// email naming the wrong person is worse than none.
//
// ONLY A REQUEST THAT IS KNOWN TO HAVE RUNG NOBODY. A pending row does not say
// whether it was ever announced: a person who was declined and asked again is
// put back to pending on purpose WITHOUT a notification (routes/friends.js,
// reRequestDeclined), and mailing that one would be the nag the live path
// refuses to send. The push ledger is the evidence. A request is announced
// here only when the ledger holds a friend-request push to that person that
// ended "no device" at the time the request was made. The ledger keeps thirty
// days, so an older request cannot be shown either way and is left alone.
// The ledger names who was rung, not who asked, so two requests to one person
// in the same minutes share the evidence; the run mails a person once, for
// the newest request that passes every rule.
//
// SAFE TO RUN AGAIN. Anybody with an email in the ledger (thirty days of it)
// is skipped, so a run that was interrupted, or run a second time next week,
// does not mail the same person about the same request. A person gets at most
// one email from a run, and one sender causes at most three: this process has
// its own copy of the sender allowance, so it keeps its share small.
// ---------------------------------------------------------------------------
const pool = require('../config/database');
const pushHelper = require('../services/pushHelper');
const noDeviceEmail = require('../services/noDeviceEmail');

const SEND = process.argv.includes('--send');
const PAUSE_MS = 700;
const PER_SENDER = 3;

// friendships.created_at is a naive UTC column and moves when a request is
// revived. A push held for the night is written to the ledger when it is
// released, hence the hours after; a revive is refused inside a day of the
// request it follows, so its row cannot borrow the first request's push.
const REQUESTS_SQL = `SELECT f.addressee_id AS user_id, f.requester_id AS from_id,
         EXISTS (SELECT 1 FROM push_sends p
                  WHERE p.user_id = f.addressee_id
                    AND p.push_type = 'friend_request'
                    AND p.outcome = 'no-device'
                    AND p.created_at >= (f.created_at AT TIME ZONE 'UTC') - INTERVAL '1 minute'
                    AND p.created_at <= (f.created_at AT TIME ZONE 'UTC') + INTERVAL '12 hours') AS rang_nobody
    FROM friendships f
   WHERE f.status = 'pending'
     AND NOT EXISTS (SELECT 1 FROM device_tokens d WHERE d.user_id = f.addressee_id)
   ORDER BY f.created_at DESC, f.id DESC`;

const INVITES_SQL = `SELECT COUNT(*)::int AS n
    FROM flock_members m
   WHERE m.status = 'invited'
     AND NOT EXISTS (SELECT 1 FROM device_tokens d WHERE d.user_id = m.user_id)`;

const EMAILED_BEFORE_SQL = `SELECT 1 FROM push_sends
   WHERE user_id = $1::int AND outcome = 'emailed'
   LIMIT 1`;

function bump(tally, key) {
  tally[key] = (tally[key] || 0) + 1;
}

async function main() {
  const requests = (await pool.query(REQUESTS_SQL)).rows;
  const invites = (await pool.query(INVITES_SQL)).rows[0].n;

  console.log(`friend requests waiting on an account with no device: ${requests.length}`);
  console.log(`plan invites waiting on an account with no device: ${invites} (left alone: who sent them is not recorded)`);

  if (SEND && !noDeviceEmail.enabled()) {
    console.log('NO_DEVICE_EMAIL_ENABLED is not true in this environment, so nothing was sent.');
    return;
  }

  const tally = {};
  const done = new Set();
  const perSender = new Map();
  for (const r of requests) {
    const data = { type: 'friend_request', fromUserId: String(r.from_id) };
    if (!r.rang_nobody) { bump(tally, 'no record that it rang nobody'); continue; }
    if (done.has(r.user_id)) { bump(tally, 'person already covered by this run'); continue; }
    if ((await pool.query(EMAILED_BEFORE_SQL, [r.user_id])).rows.length > 0) { bump(tally, 'emailed in the last thirty days'); continue; }
    if ((perSender.get(r.from_id) || 0) >= PER_SENDER) { bump(tally, 'sender already caused three'); continue; }
    if (!(await pushHelper.canNotify(r.user_id, data))) { bump(tally, 'refused by the push gate'); continue; }

    if (!SEND) {
      const verdict = await noDeviceEmail.wouldEmail(r.user_id, data);
      if (verdict === 'would_mail') {
        done.add(r.user_id);
        perSender.set(r.from_id, (perSender.get(r.from_id) || 0) + 1);
      }
      bump(tally, verdict);
      continue;
    }

    const out = await noDeviceEmail.emailInsteadOfPush(r.user_id, data);
    bump(tally, out.sent ? 'sent' : out.skipped);
    // 'unknown' is a message that may have been delivered: the provider did
    // not answer. It is counted as one, for the person and for the sender.
    if (out.sent || out.skipped === 'unknown') {
      done.add(r.user_id);
      perSender.set(r.from_id, (perSender.get(r.from_id) || 0) + 1);
      await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
    }
  }

  console.log(SEND ? 'friend requests, sent:' : 'friend requests, counts only (nothing written, nothing sent):');
  for (const key of Object.keys(tally).sort()) console.log(`  ${key}: ${tally[key]}`);
}

main()
  .catch((err) => { console.error('announceWaiting failed:', err && err.message); process.exitCode = 1; })
  .finally(() => pool.end().catch(() => {}));
