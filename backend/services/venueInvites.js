// A venue's own link, flockcorp.com/claim#<token>, mailed to the address the venue gives out. The
// file keeps each link's venue under a hash of its token, sealed with a key only the token gives,
// so neither the file nor this server can read a venue nobody has opened.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const pool = require('../config/database');
const { verifyInvitedClaim, notifyVerificationRequested } = require('./venueClaimDecision');

const FILE = path.join(__dirname, '..', 'data', 'venueInvites.json');
// Letters and figures that are not mistaken for one another, and none a mail program leaves off the
// end of a link.
const LETTERS = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const TOKEN_LENGTH = 22;
const TOKEN_SHAPE = new RegExp(`^[${LETTERS}]{${TOKEN_LENGTH}}$`);

let sealedInvites = null;

function invites() {
  if (!sealedInvites) {
    try {
      sealedInvites = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') console.error('[venue-invite] the invites could not be read:', err.message);
      sealedInvites = {};
    }
  }
  return sealedInvites;
}

const derive = (token, use) => crypto.createHash('sha256').update(`flock venue invite ${use} ${token}`).digest();
const idOf = (token) => derive(token, 'id').toString('hex').slice(0, 32);

/**
 * Makes one link. `invite` is { email, placeId, name, category, town, published, until }: published
 * is whether the venue's own website prints the address, until the day (YYYY-MM-DD) it stops
 * working. Returns { token, id, sealed }, and the file's entry is id: sealed.
 */
function sealInvite(invite) {
  let token = '';
  while (token.length < TOKEN_LENGTH) token += LETTERS[crypto.randomInt(LETTERS.length)];
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', derive(token, 'key'), iv);
  const words = Buffer.concat([cipher.update(JSON.stringify(invite), 'utf8'), cipher.final()]);
  return { token, id: idOf(token), sealed: Buffer.concat([iv, cipher.getAuthTag(), words]).toString('base64') };
}

/** The invite a token opens, or null for one that is unknown, cut short or over. */
function readInvite(token, now = Date.now()) {
  if (typeof token !== 'string' || !TOKEN_SHAPE.test(token)) return null;
  const sealed = invites()[idOf(token)];
  if (typeof sealed !== 'string') return null;
  try {
    const raw = Buffer.from(sealed, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', derive(token, 'key'), raw.subarray(0, 12), { authTagLength: 16 });
    decipher.setAuthTag(raw.subarray(12, 28));
    const invite = JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8'));
    return Date.parse(invite.until) > now ? invite : null;
  } catch (err) {
    console.error('[venue-invite] an invite did not open:', err.message);
    return null;
  }
}

/** The account that holds the place, or null. */
async function placeHolder(placeId) {
  const { rows } = await pool.query(
    'SELECT user_id FROM venue_profiles WHERE google_place_id = $1 AND verified = true LIMIT 1',
    [placeId]
  );
  return rows.length ? rows[0].user_id : null;
}

/**
 * The venue of an account that came in by its link and has its address confirmed: the profile the
 * set-up would have made, the owner's role, and the claim decided. An address the venue's own
 * website prints verifies at once; any other waits for a person. An account that set this venue up
 * by hand keeps that profile, and one that runs another venue is left as it is. Resolves to
 * { verified, opened }: opened is whether this venue is the account's.
 */
async function openInvitedVenue(user, invite) {
  const { rows } = await pool.query(
    `WITH claim AS (
       INSERT INTO venue_profiles (user_id, business_name, category, location, google_place_id, verification_requested_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (user_id) DO UPDATE
         SET verification_requested_at = COALESCE(venue_profiles.verification_requested_at, NOW())
       WHERE venue_profiles.google_place_id = EXCLUDED.google_place_id AND venue_profiles.verified IS NOT TRUE
       RETURNING id, user_id, business_name, location, google_place_id, verification_requested_at = NOW() AS asked_now
     ),
     owner AS (
       UPDATE users SET role = 'venue_owner'
        WHERE id IN (SELECT user_id FROM claim) AND role NOT IN ('admin', 'venue_owner')
     )
     SELECT * FROM claim`,
    [user.id, invite.name, invite.category, invite.town, invite.placeId]
  );
  if (rows.length === 0) {
    const theirs = await placeHolder(invite.placeId) === user.id;
    return { verified: theirs, opened: theirs };
  }
  const { asked_now: askedNow, ...profile } = rows[0];
  const claim = { ...profile, owner_email: user.email };
  const verified = invite.published === true && await verifyInvitedClaim(claim);
  if (!verified && askedNow) {
    notifyVerificationRequested(claim, 'was set up from the link we mailed it and is waiting to be verified.')
      .catch((err) => console.error('[venue-invite] operator notification failed:', err?.message));
  }
  return { verified, opened: true };
}

module.exports = { sealInvite, readInvite, placeHolder, openInvitedVenue };
module.exports.__test = { FILE, use: (entries) => { sealedInvites = entries; } };
