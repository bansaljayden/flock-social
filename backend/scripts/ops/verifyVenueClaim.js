// Verifies one venue claim by hand, with the statement the moderation console runs. A dry run
// unless --confirm. The owner's address is only ever shown as its domain.
const USAGE = 'usage: node scripts/ops/verifyVenueClaim.js <profile id> --place <place id checked> --domain <owner email domain checked> [--confirm]';

// Why the claim cannot be verified on what the operator checked. Empty when it can.
function claimProblems(claim, ownerDomain, { place, domain }) {
  const problems = [];
  if (claim.verified) problems.push('already verified');
  if (!claim.verification_requested_at) problems.push('no verification request');
  if (claim.google_place_id !== place) problems.push('place differs from the one checked');
  if (ownerDomain !== domain) problems.push('owner address is not on the checked domain');
  if (claim.email_verified !== true) problems.push('owner email not confirmed');
  if (claim.is_banned === true) problems.push('owner banned');
  return problems;
}

// Resolves to the exit code: 0 for a dry run or a verify, 1 for a refusal or a failure, 2 for
// bad arguments.
async function main(args, print = console.log) {
  const profileId = Number(args[0]);
  const option = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
  const place = option('--place');
  const domain = String(option('--domain') || '').trim().toLowerCase();
  const confirm = args.includes('--confirm');
  if (!Number.isInteger(profileId) || profileId < 1 || !place || !domain) {
    print(USAGE);
    return 2;
  }

  // The public address when there is one, set before the pool is built from it.
  if (process.env.DATABASE_PUBLIC_URL) process.env.DATABASE_URL = process.env.DATABASE_PUBLIC_URL;
  const pool = require('../../config/database');
  const { decideVenueClaim, emailDomain } = require('../../services/venueClaimDecision');

  try {
    const found = await pool.query(
      `SELECT vp.id, vp.business_name, vp.location, vp.google_place_id, vp.verified,
              vp.verification_requested_at, u.email, u.email_verified, u.is_banned
         FROM venue_profiles vp JOIN users u ON u.id = vp.user_id
        WHERE vp.id = $1`,
      [profileId]
    );
    if (found.rows.length === 0) {
      print('no such profile');
      return 1;
    }
    const claim = found.rows[0];
    const ownerDomain = emailDomain(claim.email);
    print(`claim ${JSON.stringify({
      id: claim.id,
      venue: claim.business_name,
      location: claim.location,
      place: claim.google_place_id,
      verified: claim.verified,
      requested: claim.verification_requested_at,
      ownerDomain,
      emailConfirmed: claim.email_verified === true,
      banned: claim.is_banned === true,
    })}`);

    const problems = claimProblems(claim, ownerDomain, { place, domain });
    if (problems.length > 0) {
      print(`refused: ${problems.join('; ')}`);
      return 1;
    }
    if (!confirm) {
      print('dry run: would verify. Add --confirm.');
      return 0;
    }

    const row = await decideVenueClaim({
      verified: true,
      profileId,
      moderatorId: null,
      reason: `Operator script. The owner's confirmed address is on the venue's own domain (${domain}).`,
      reviewedPlaceId: place,
    });
    const decided = !!row && row.id != null;
    print(`result ${JSON.stringify(row && {
      id: row.id,
      name: row.business_name,
      verified: row.verified,
      place_changed: row.place_changed,
      place_taken: row.place_taken,
      conflict: row.conflict_user_id,
    })}`);
    const audit = await pool.query(
      `SELECT id, action, moderator_id, content_id, reason, created_at FROM moderation_actions
        WHERE content_type = 'venue_profile' AND content_id = $1 ORDER BY id DESC LIMIT 1`,
      [profileId]
    );
    print(`audit ${JSON.stringify(audit.rows[0] || null)}`);
    const now = await pool.query(
      'SELECT verified, verification_requested_at FROM venue_profiles WHERE id = $1',
      [profileId]
    );
    print(`now ${JSON.stringify(now.rows[0] || null)}`);
    return decided ? 0 : 1;
  } catch (err) {
    print(`failed: ${err.message}`);
    return 1;
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}

module.exports = { main, claimProblems };
