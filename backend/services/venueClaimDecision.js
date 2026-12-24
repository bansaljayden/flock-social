// One venue claim, decided: the statement that flips it, the emails that tell the owner and the
// operator, the rule for a claim that verifies itself, and the sweep that looks again.

const pool = require('../config/database');
const emailService = require('./emailService');
const { giveListedNights } = require('./listedNights');
const { venueBillingEnabled, getVenueTier } = require('./venueEntitlements');
const { willCostUpstreamCall, fetchPlaceDetails } = require('./placeDetailsCache');
const { allowPlacesSearch } = require('../utils/placesBudget');
const PUBLIC_MAILBOXES = require('../utils/publicMailboxDomains');

// What the decline email does not say: the admin's `reason`. That field lands
// in moderation_actions and is written for the next moderator, not for the
// person it is about. It can hold an internal note, and a reason for refusing a
// claim is also a description of what a second attempt would need to defeat.
const VERIFY_DECIDED_SUBJECT = (verified, name) => (verified
  ? `${name} is verified on Flock`
  : `About your verification request for ${name}`);

async function roostIsOnFor(ownerUserId) {
  if (!venueBillingEnabled()) return true;
  if (ownerUserId == null) return null;
  try {
    return (await getVenueTier(ownerUserId)) === 'pro';
  } catch (err) {
    console.error('[venue-verification] plan lookup failed, the email leaves Roost out:', err.message);
    return null;
  }
}

async function notifyVerificationDecided(row) {
  const to = row.owner_email;
  if (!to || !emailService.isMailableAddress(to)) {
    console.log(
      `[venue-verification] profile #${row.id} decided (verified=${row.verified}) `
      + 'but the owner has no mailable address on file, so nobody was told.'
    );
    return;
  }

  const esc = emailService.escapeHtml;
  const name = String(row.business_name || 'Your venue').slice(0, 200);
  const owner = String(row.owner_name || '').slice(0, 120);
  const hello = owner ? `Hi ${owner},` : 'Hi,';
  const roost = await roostIsOnFor(row.owner_user_id);

  const body = row.verified
    ? [
      `${name} is now verified.`,
      'The verified badge shows on your listing. Your promotions show on your venue card now, and you can reply to reviews and set your live number.',
      roost === true ? 'Roost, the forecast and advisor for your venue, is on too.' : null,
      roost === false ? 'Roost, the forecast and advisor for your venue, is a paid plan. Your dashboard lists what it includes.' : null,
      'If anything about the listing is wrong, reply to this email and tell us what to change.',
    ].filter(Boolean)
    : [
      `We looked at your verification request for ${name} and we have not verified it.`,
      roost === true
        ? 'Your venue page and your account are unchanged and still yours. What verification adds is the badge, your promotions on your venue card, review replies, your live number and Roost, so those stay off for now.'
        : 'Your venue page and your account are unchanged and still yours. What verification adds is the badge, your promotions on your venue card, review replies and your live number, so those stay off for now.',
      'If you run this venue and think we got this wrong, reply to this email and tell us who you are and how you are connected to it. A person reads these.',
    ];

  const result = await emailService.sendEmail({
    to,
    subject: VERIFY_DECIDED_SUBJECT(row.verified, name),
    html: `<p>${esc(hello)}</p>` + body.map((line) => `<p>${esc(line)}</p>`).join(''),
    text: `${hello}\n\n${body.join('\n\n')}`,
  });

  if (!result.sent) {
    console.error(
      `[venue-verification] profile #${row.id}: the owner was not told (verified=${row.verified}, `
      + `${result.error || result.reason || 'skipped'}). They will find out by noticing, which for a `
      + 'decline means they will probably just request it again.'
    );
  }
}

const VERIFICATION_ALERT_FALLBACK = 'social@flockcorp.com';

function verificationAlertRecipient() {
  const configured = String(process.env.MODERATION_ALERT_EMAIL || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .find((addr) => emailService.isMailableAddress(addr));
  return configured || VERIFICATION_ALERT_FALLBACK;
}

// Who else gets every notice about a venue claim, and nothing else: VENUE_NOTICE_COPY_EMAIL.
function claimNoticeRecipients() {
  const first = verificationAlertRecipient();
  const copy = String(process.env.VENUE_NOTICE_COPY_EMAIL || '').trim();
  const both = emailService.isMailableAddress(copy) && copy.toLowerCase() !== first.toLowerCase();
  return both ? [first, copy] : [first];
}

// The link test templates/noDeviceEmail.js makes: a dot between a letter and a word, an IP
// address, or a scheme.
const READS_LIKE_A_LINK = /[\p{L}\p{N}\p{M}][.\u3002][\p{L}\p{M}]{2,}|\p{Nd}{1,3}(?:[.\u3002]\p{Nd}{1,3}){3}|:\/\//u;
// A host name can be a symbol, which that test does not count as a letter.
const SYMBOL_HOST = /[\p{S}\u3030\u303d][.\u3002][\p{L}\p{M}\p{S}]{2,}|[\p{L}\p{N}\p{M}\p{S}][.\u3002][\p{S}\u3030\u303d]/u;
// Characters that draw nothing, which a browser drops from a host name, and blanks that are not spaces.
const UNSEEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u115f\u1160\u2028\u2029\u2060-\u2069\u2800\u3164\uffa0\p{Cf}]/gu;

// What an owner typed, for the operator's email: one line, with the dots and the scheme of
// anything a mail program would turn into a link put in brackets.
function ownerWords(value, max) {
  const flat = Array.from(String(value == null ? '' : value).normalize('NFKC')
    .replace(UNSEEN, ' ')
    .replace(/\s+/g, ' ')
    .trim()).slice(0, max).join('');
  if (!READS_LIKE_A_LINK.test(flat) && !SYMBOL_HOST.test(flat)) return flat;
  return flat.replace(/:\/\//g, '[:]//').replace(/([\p{L}\p{N}\p{M}\p{S}\u3030\u303d])[.\u3002](?=[\p{L}\p{N}\p{M}\p{S}\u3030\u303d])/gu, '$1[.]');
}

// The owner's address for the operator's email. A name before the @ that holds a path or a
// query can be read as a link to a host of the owner's choosing, so its dots go in brackets.
function ownerAddress(email) {
  const whole = String(email == null ? '' : email).replace(UNSEEN, '');
  const at = whole.lastIndexOf('@');
  if (at < 1 || !/[/?#\\]/.test(whole.slice(0, at))) return whole;
  return `${whole.slice(0, at).replace(/\./g, '[.]')}${whole.slice(at)}`;
}

// The operator's email about one claim: a sentence, the claim's facts, the board, the next step.
// `name` is the business name through ownerWords, which the subject and lead carry too.
// Resolves to the first send that went out, else to the first one's failure.
async function sendClaimNotice(profile, name, { subject, lead, board, link, next }) {
  const esc = emailService.escapeHtml;
  const facts = [
    ['Business', ownerWords(name, 200)],
    ['Address on file', ownerWords(profile.location, 300) || 'not given'],
    ['Google place id', profile.google_place_id],
    ['Owner account', ownerAddress(profile.owner_email)],
    ['Profile id', String(profile.id)],
  ];
  const results = await Promise.all(claimNoticeRecipients().map((to) => emailService.sendEmail({
    to,
    subject,
    html: `<p>${esc(lead)}</p>`
      + `<ul>${facts.map(([k, v]) => `<li><strong>${esc(k)}:</strong> ${esc(String(v))}</li>`).join('')}</ul>`
      + `<p><a href="${esc(board)}">${esc(link)}</a></p>`
      + `<p>${esc(next)}</p>`,
    text: `${lead}\n\n`
      + `${facts.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\n${next}`,
  })));
  return results.find((r) => r.sent) || results[0];
}

// The owner (alias u) is not banned and proved the address: confirmed, on an account made since
// confirmation began, by a provider sign-in or a link sent to it (services/noDeviceEmail.js).
const OWNER_PROVED_SQL = `u.is_banned IS NOT TRUE
        AND u.email_verified = true
        AND u.verified_email IS NOT NULL
        AND lower(btrim(u.verified_email)) = lower(btrim(u.email))
        AND u.created_at >= TIMESTAMPTZ '2026-08-15 00:00:00+00'
        AND (u.oauth_provider IS NOT NULL
             OR EXISTS (SELECT 1 FROM email_verifications ev
                         WHERE ev.user_id = u.id
                           AND ev.used_at IS NOT NULL
                           AND lower(btrim(ev.email)) = lower(btrim(u.email))))`;

// A person's no stands: true unless the claim (`profileId`, an SQL expression) was last
// declined or un-verified by hand.
const noPersonsNoSql = (profileId) => `'venue_unverified' IS DISTINCT FROM (
              SELECT ma.action FROM moderation_actions ma
               WHERE ma.content_type = 'venue_profile' AND ma.content_id = ${profileId}
                 AND ma.action IN ('venue_verified', 'venue_unverified')
               ORDER BY ma.id DESC LIMIT 1)`;

// A claim verifying itself is granted only if, in the granting statement, it still waits, its
// owner still proved the address the listing matched ($6), and no person has said no.
const SELF_GRANT_SQL = `
           AND verified = false AND verification_requested_at IS NOT NULL
           AND EXISTS (SELECT 1 FROM users u
                        WHERE u.id = venue_profiles.user_id
                          AND lower(btrim(u.email)) = lower(btrim($6::text))
                          AND ${OWNER_PROVED_SQL})
           AND ${noPersonsNoSql('venue_profiles.id')}`;

// Resolves to the statement's row (its id is null when the statement refused), or to null when
// there is no such claim. moderatorId is null when no person decided. provedEmail, the owner's
// address the listing matched, is given only for a claim verifying itself.
async function decideVenueClaim({ verified, profileId, moderatorId, reason, reviewedPlaceId, provedEmail }) {
  const selfGrant = provedEmail !== undefined;
  // The `audit` CTE records the decision inside the UPDATE's own statement, so the flip and its
  // record land together or not at all (the venueTierGate tests hold the admin route to one
  // statement). It reads FROM upd, so a refused conflict writes no row.
  const result = await pool.query(
      `WITH target AS (
         SELECT id, user_id, google_place_id FROM venue_profiles WHERE id = $2
       ),
       blocked AS (
         SELECT other.user_id
         FROM venue_profiles other
         JOIN target t ON other.google_place_id = t.google_place_id
         WHERE $1::boolean = true
           AND t.google_place_id IS NOT NULL
           AND other.verified = true
           AND other.id <> t.id
         LIMIT 1
       ),
       upd AS (
         -- The pending request clears in both directions: declining is a decision too, and a
         -- decided claim must not stay at the front of the queue.
         UPDATE venue_profiles SET verified = $1, verification_requested_at = NULL, updated_at = NOW()
         WHERE id = $2 AND NOT EXISTS (SELECT 1 FROM blocked)
           -- The place the admin checked (reviewedPlaceId above), read against the row being
           -- written, so a switch that commits while this waits still stops the grant.
           AND ($1::boolean = false OR google_place_id IS NOT DISTINCT FROM $5::varchar)${selfGrant ? SELF_GRANT_SQL : ''}
         RETURNING id, business_name, verified, location
       ),
       audit AS (
         INSERT INTO moderation_actions (moderator_id, target_user_id, action, content_type, content_id, reason)
         SELECT $3, t.user_id,
                CASE WHEN $1::boolean THEN 'venue_verified' ELSE 'venue_unverified' END,
                'venue_profile', t.id, $4
         FROM upd u JOIN target t ON t.id = u.id
       ),
       -- A Stripe plan this decision starts serving is recorded as delivered here, with the grant.
       -- Otherwise it reads as never delivered, and a late or resent checkout refunds it
       -- (services/venueBilling.js fulfillVenueCheckout). Never over a refusal: whichever lands
       -- first stands.
       served AS (
         UPDATE venue_stripe_subscriptions vss SET served_at = NOW()
           FROM upd u
           JOIN target t ON t.id = u.id
           JOIN venue_subscriptions vs ON vs.user_id = t.user_id
          WHERE $1::boolean = true
            AND vss.stripe_subscription_id = vs.stripe_subscription_id
            AND vss.user_id = t.user_id
            AND vss.served_at IS NULL
            AND vss.refused_at IS NULL
            AND vs.source = 'stripe'
            AND vs.tier IN ('premium', 'pro')
            AND vs.status IN ('active', 'trialing', 'past_due')
            AND (vs.expires_at IS NULL OR vs.expires_at > NOW())
            AND (vs.google_place_id IS NULL OR vs.google_place_id = $5::varchar)
         RETURNING vss.stripe_subscription_id
       )
       SELECT u.id, u.business_name, u.verified, u.location,
              t.google_place_id,
              -- The owner, so the decision can be told to the person it is about. In this
              -- statement, because the route is one query on purpose (venueTierGate tests).
              ou.email AS owner_email,
              ou.name AS owner_name,
              -- And whose plan the notice describes (roostIsOnFor above).
              t.user_id AS owner_user_id,
              (SELECT user_id FROM blocked) AS conflict_user_id,
              -- Why a refusal was a refusal. place_changed: the claim names another listing than
              -- the one checked. place_taken: another account holds the place. Neither: the row
              -- moved while this waited, which is a changed claim too.
              ($1::boolean AND t.google_place_id IS DISTINCT FROM $5::varchar) AS place_changed,
              EXISTS (SELECT 1 FROM blocked) AS place_taken,
              -- Every Stripe customer a Roost plan of the owner is on record with, so taking the
              -- claim away can stop its billing (services/venueBilling.js
              -- stopRoostForRevokedClaim).
              ARRAY(SELECT c.customer_id FROM (
                      SELECT vp2.stripe_customer_id AS customer_id FROM venue_profiles vp2 WHERE vp2.id = t.id
                      UNION ALL
                      SELECT vs.stripe_customer_id FROM venue_subscriptions vs WHERE vs.user_id = t.user_id
                      UNION ALL
                      SELECT vss.stripe_customer_id FROM venue_stripe_subscriptions vss WHERE vss.user_id = t.user_id
                    ) c WHERE c.customer_id IS NOT NULL) AS roost_customers
       FROM target t
       LEFT JOIN upd u ON true
       LEFT JOIN users ou ON ou.id = t.user_id`,
    [verified, profileId, moderatorId ?? null, reason || null, reviewedPlaceId ?? null, ...(selfGrant ? [provedEmail] : [])]
  );
  const row = result.rows[0] || null;
  if (verified && row && row.id) await giveListedNights(row.owner_user_id, row.google_place_id);
  return row;
}

const SHARED_SITE_HOSTS = [
  'facebook.com', 'fb.com', 'instagram.com', 'x.com', 'twitter.com', 'tiktok.com', 'yelp.com',
  'tripadvisor.com', 'google.com', 'business.site', 'linktr.ee', 'wix.com', 'wixsite.com',
  'squarespace.com', 'square.site', 'squareup.com', 'weebly.com', 'godaddysites.com', 'wordpress.com',
  'blogspot.com', 'toasttab.com', 'clover.com', 'doordash.com', 'ubereats.com', 'grubhub.com',
  'opentable.com', 'resy.com', 'untappd.com', 'eventbrite.com', 'shopify.com', 'myshopify.com',
  'carrd.co', 'github.io', 'netlify.app', 'vercel.app', 'webflow.io',
];
// An address or a site on one of these says nothing about who runs a venue.
const SHARED_DOMAINS = new Set([...PUBLIC_MAILBOXES, ...SHARED_SITE_HOSTS]);
const INSTITUTION_ENDINGS = ['.edu', '.gov', '.mil'];
const DOMAIN_SHAPE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

// The text after the last "@" of an address, lowercased. Empty when there is no address in it.
function emailDomain(email) {
  if (typeof email !== 'string') return '';
  const at = email.lastIndexOf('@');
  return at < 1 ? '' : email.slice(at + 1).trim().toLowerCase();
}

function isSharedDomain(domain) {
  if (INSTITUTION_ENDINGS.some((ending) => domain.endsWith(ending))) return true;
  const labels = domain.split('.');
  return labels.some((_, i) => SHARED_DOMAINS.has(labels.slice(i).join('.')));
}

// The address's domain when a venue could own it, else null.
function ownableDomain(email) {
  const domain = emailDomain(email);
  return DOMAIN_SHAPE.test(domain) && !isSharedDomain(domain) ? domain : null;
}

// The domain an owner's address shares with the listing's website, or null. Only the site's
// front page counts: a listing that links one page of a larger site proves nothing about it.
function ownDomainMatch(email, websiteUri) {
  try {
    const domain = ownableDomain(email);
    if (!domain || typeof websiteUri !== 'string') return null;
    const url = new URL(websiteUri);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.pathname !== '/' && url.pathname !== '') return null;
    return url.hostname.toLowerCase().replace(/^www\./, '') === domain ? domain : null;
  } catch {
    return null;
  }
}

// On unless VENUE_AUTO_VERIFY says off, false or 0.
function autoVerifyEnabled() {
  const flag = String(process.env.VENUE_AUTO_VERIFY || '').trim().toLowerCase();
  return flag !== 'off' && flag !== 'false' && flag !== '0';
}

const LISTING_WAIT_MS = 4000;

// The listing's website as Google has it. Null when it has none, Google is slow, or the
// caller's lookups are spent.
async function listingWebsite(placeId, userId) {
  if (willCostUpstreamCall(placeId) && !allowPlacesSearch(userId)) return null;
  let timer;
  const waited = new Promise((resolve) => { timer = setTimeout(resolve, LISTING_WAIT_MS); });
  const out = await Promise.race([fetchPlaceDetails(placeId).catch(() => null), waited]);
  clearTimeout(timer);
  return out && out.ok && out.place ? out.place.websiteUri : null;
}

// True when the claim still waits, its owner proved the address, and no person has said no to
// it. The grant holds the same conditions again (SELF_GRANT_SQL).
async function mayVerifyItself(profileId) {
  const { rows } = await pool.query(
    `SELECT 1
       FROM venue_profiles p
       JOIN users u ON u.id = p.user_id
      WHERE p.id = $1
        AND p.verified = false
        AND p.verification_requested_at IS NOT NULL
        AND ${OWNER_PROVED_SQL}
        AND ${noPersonsNoSql('p.id')}`,
    [profileId]
  );
  return rows.length > 0;
}

// One claim's check, for a request and for the sweep. lookedUp: it got as far as reading the
// listing. refused: the domain that matched when the statement then said no. Never rejects.
async function checkClaim(claim, userId) {
  const out = { lookedUp: false, verified: null, refused: null };
  try {
    if (!autoVerifyEnabled() || !claim.google_place_id) return out;
    if (claim.owner_email_verified !== true || claim.owner_banned === true) return out;
    if (!ownableDomain(claim.owner_email)) return out;
    if (!(await mayVerifyItself(claim.id))) return out;
    out.lookedUp = true;
    const domain = ownDomainMatch(claim.owner_email, await listingWebsite(claim.google_place_id, userId));
    if (!domain) return out;
    const row = await decideVenueClaim({
      verified: true,
      profileId: claim.id,
      moderatorId: null,
      reason: `Automatic: the owner's confirmed address is on the listing's own website (${domain}).`,
      reviewedPlaceId: claim.google_place_id,
      provedEmail: claim.owner_email,
    });
    if (!row || row.id == null) out.refused = domain;
    else out.verified = { row, domain };
  } catch (err) {
    console.error(
      `[venue-verification] profile #${claim?.id}: the automatic check failed (${err?.message}). `
      + 'The claim waits for a person.'
    );
  }
  return out;
}

/**
 * Verifies a requested claim when the owner's confirmed address is on the listing's own website.
 * `claim` is the venue_profiles row with owner_email, owner_email_verified and owner_banned.
 * Resolves to { row, domain } when it verified and to null when the claim stays for a person.
 * Never rejects.
 */
async function autoVerifyClaim(claim, userId) {
  const out = await checkClaim(claim, userId);
  if (out.refused) {
    console.log(
      `[venue-verification] profile #${claim.id}: the address is on the listing's website (${out.refused}) `
      + `but the place was taken or changed, the claim was decided or removed, or the owner's address `
      + 'or standing changed while the listing was read, so this check verified nothing.'
    );
  }
  return out.verified;
}

// The operator's copy, so a person still sees every claim that verified itself. `domain` is the
// listing's website, and there is none for a venue that came in by its own link.
async function tellOperatorVerifiedItself(claim, domain) {
  const name = ownerWords(claim.business_name, 200) || 'A venue';
  const why = domain
    ? `the owner's confirmed address is on the listing's own website (${domain})`
    : "the owner opened the link we mailed to the address on the venue's own website";
  console.log(
    `[venue-verification] profile #${claim.id} (${name}) was verified automatically. `
    + `Place ${claim.google_place_id}, owner ${emailService.maskAddress(claim.owner_email)}, ${domain ? `listing website ${domain}` : 'by its own link'}. `
    + `Undo: PUT /api/admin/venues/${claim.id}/verify with the body {"verified": false}.`
  );

  const board = `${emailService.baseWebUrl()}/admin/moderation`;
  const next = `Flock sends this by itself. Nothing is needed from you. The decision is in the audit log on ${board}.`;

  const result = await sendClaimNotice(claim, name, {
    subject: `Venue verified automatically: ${name}`,
    lead: `${name} was verified automatically on Flock, because ${why}.`,
    board,
    link: 'Open the audit log',
    next,
  });
  if (!result.sent) {
    console.error(
      `[venue-verification] profile #${claim.id}: the operator email did not go out `
      + `(${result.error || result.reason || 'skipped'}). The log line above and the audit log are `
      + 'the only record that this claim verified itself.'
    );
  }
}

// Closes the request's email for the operator.
async function tellOperatorApproved(claim) {
  const name = ownerWords(claim.business_name, 200) || 'A venue';
  const board = `${emailService.baseWebUrl()}/admin/moderation`;
  await sendClaimNotice(claim, name, {
    subject: `Venue approved: ${name}`,
    lead: `${name} was checked by a person and is verified on Flock.`,
    board,
    link: 'Open the audit log',
    next: `Flock sends this by itself. Nothing is needed from you. The decision is in the audit log on ${board}.`,
  });
}

// Tells both people a claim that verified itself concerns: the owner, in the email a person's
// decision sends, and the operator. `auto` is what autoVerifyClaim resolved to. Never rejects.
async function notifyVerifiedAutomatically(claim, auto) {
  await Promise.all([
    notifyVerificationDecided(auto.row).catch((err) => {
      console.error(`[venue-verification] profile #${claim.id}: telling the owner failed (${err?.message}).`);
    }),
    tellOperatorVerifiedItself(claim, auto.domain).catch((err) => {
      console.error('[venue-verification] operator notification failed:', err?.message);
    }),
  ]);
}

/**
 * Verifies the claim of an owner who came in by the link mailed to the address on the venue's own
 * website (services/venueInvites.js). That address is the claim's owner_email, and the statement
 * holds it to the same conditions as any claim verifying itself. Never rejects.
 */
async function verifyInvitedClaim(claim) {
  if (!autoVerifyEnabled()) return false;
  try {
    const row = await decideVenueClaim({
      verified: true,
      profileId: claim.id,
      moderatorId: null,
      reason: "Automatic: the owner came in by the link mailed to the address on the venue's own website.",
      reviewedPlaceId: claim.google_place_id,
      provedEmail: claim.owner_email,
    });
    if (!row || row.id == null) return false;
    notifyVerifiedAutomatically(claim, { row });
    return true;
  } catch (err) {
    console.error(`[venue-verification] profile #${claim.id}: the invited claim was not verified (${err?.message}). It waits for a person.`);
    return false;
  }
}

// A log line always, and an email when RESEND_API_KEY is set.
async function notifyVerificationRequested(profile, lead = 'asked to be verified on Flock.') {
  const name = ownerWords(profile.business_name, 200) || 'A venue';
  console.log(
    `[venue-verification] profile #${profile.id} (${name}) requested verification. `
    + `Place ${profile.google_place_id}, owner ${emailService.maskAddress(profile.owner_email)}. `
    + 'Queue: GET /api/admin/venues/unverified. Decide: PUT /api/admin/venues/'
    + `${profile.id}/verify with googlePlaceId ${profile.google_place_id}.`
  );

  // The page with the Verify button, so the decision is one tap from a phone.
  const board = `${emailService.baseWebUrl()}/admin/moderation`;
  const next = `Flock sends this by itself when it cannot check a venue on its own. The venue waits until a person has checked that this account runs the listing, on ${board}.`;

  const result = await sendClaimNotice(profile, name, {
    subject: `Venue verification requested: ${name}`,
    lead: `${name} ${lead}`,
    board,
    link: 'Open the venue claims',
    next,
  });
  if (!result.sent) {
    console.error(
      `[venue-verification] profile #${profile.id}: the operator email did not go out `
      + `(${result.error || result.reason || 'skipped'}). The log line above is the only `
      + 'record that this claim is waiting.'
    );
  }
}

// Claims whose owner finished set-up and never asked: an owner confirmed and not banned, a listing
// nobody else holds, no person's no on record, and nothing changed for a quarter of an hour, so an
// owner still in the middle of it is left alone. The write is what makes each one asked once.
const ASK_FOR_THEM_SQL = `UPDATE venue_profiles p
   SET verification_requested_at = NOW()
  FROM users u
 WHERE u.id = p.user_id
   AND p.verified = false AND p.verification_requested_at IS NULL
   AND p.id IN (
     SELECT q.id
       FROM venue_profiles q
       JOIN users o ON o.id = q.user_id
      WHERE q.verified = false AND q.verification_requested_at IS NULL AND q.google_place_id IS NOT NULL
        AND COALESCE(q.updated_at, q.created_at) < NOW() - INTERVAL '15 minutes'
        AND o.email_verified = true AND o.is_banned IS NOT TRUE
        AND NOT EXISTS (SELECT 1 FROM venue_profiles held
                         WHERE held.google_place_id = q.google_place_id AND held.verified = true)
        AND ${noPersonsNoSql('q.id')}
      ORDER BY q.id ASC
      LIMIT $1)
RETURNING p.id, p.user_id, p.google_place_id, p.business_name, p.location,
          u.email AS owner_email, u.email_verified AS owner_email_verified, u.is_banned AS owner_banned`;

// Asks for the owners who never pressed the button. Each claim then goes the way a pressed one
// does: verified at once when it can be, else the operator's email. Resolves to { asked, verified }.
// Never rejects.
async function requestForgottenClaims({ limit = 10 } = {}) {
  const tally = { asked: 0, verified: 0 };
  try {
    const { rows } = await pool.query(ASK_FOR_THEM_SQL, [limit]);
    for (const claim of rows) {
      tally.asked += 1;
      const auto = await autoVerifyClaim(claim, claim.user_id);
      if (auto) {
        tally.verified += 1;
        await notifyVerifiedAutomatically(claim, auto);
      } else {
        await notifyVerificationRequested(claim, 'finished venue set-up on Flock and is waiting to be verified.');
      }
    }
  } catch (err) {
    console.error(`[venue-verification] asking for claims nobody asked about failed (${err?.message}).`);
  }
  return tally;
}

// Claims a person checked and approved by naming them in the deployment's settings:
// VENUE_APPROVED_CLAIMS, comma separated, each "profile id:place id:owner's address".
function approvedClaims() {
  return String(process.env.VENUE_APPROVED_CLAIMS || '').split(',').map((entry) => {
    const [id, place, email] = entry.trim().split(':');
    return /^[1-9]\d{0,8}$/.test(id) && place && emailService.isMailableAddress(email)
      ? { profileId: Number(id), place, email: email.trim() } : null;
  }).filter(Boolean);
}

// Grants each named claim once, through the statement a claim verifying itself goes through: it
// must still wait, name that place, belong to that confirmed address, and have no person's no on
// it. So an entry left in the settings does nothing later. Resolves to how many it verified.
// Never rejects.
async function grantApprovedClaims() {
  let verified = 0;
  for (const { profileId, place, email } of approvedClaims()) {
    try {
      const row = await decideVenueClaim({
        verified: true,
        profileId,
        moderatorId: null,
        reason: 'Approved by the operator in the deployment settings.',
        reviewedPlaceId: place,
        provedEmail: email,
      });
      if (!row || row.id == null) continue;
      verified += 1;
      console.log(`[venue-verification] profile #${profileId} was verified: the operator approved it.`);
      await Promise.all([notifyVerificationDecided(row), tellOperatorApproved(row)]);
    } catch (err) {
      console.error(`[venue-verification] profile #${profileId}: the approved claim was not verified (${err?.message}).`);
    }
  }
  return verified;
}

const CLAIM_SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000;
// Boot staggers its sweeps; this one starts five seconds after the money watch's 120 s.
const CLAIM_SWEEP_KICKOFF_MS = 125 * 1000;
// The most waiting claims one run reads from the table.
const SWEEP_READ_ROWS = 200;

// The columns POST /request-verification hands the check, and the owner's id for the lookup budget.
const WAITING_CLAIMS_SQL = `SELECT p.id, p.user_id, p.google_place_id, p.business_name, p.location,
       u.email AS owner_email, u.email_verified AS owner_email_verified, u.is_banned AS owner_banned
  FROM venue_profiles p
  JOIN users u ON u.id = p.user_id
 WHERE p.verified = false AND p.verification_requested_at IS NOT NULL AND p.id > $2
 ORDER BY p.id ASC
 LIMIT $1`;

let sweeping = false;
// The profile id the last run stopped at, 0 to start from the first waiting claim.
let sweepCursor = 0;

// Looks again at the claims still waiting: one requested before this check existed, or whose
// listing could not be read when the owner asked. A run reads at most `limit` listings and goes
// on, in profile order, from where the last run stopped; past the last claim it starts over.
// Resolves to { checked, verified }, checked being listings read. Never rejects.
async function sweepPendingClaims({ limit = 10, readRows = SWEEP_READ_ROWS } = {}) {
  const tally = { checked: 0, verified: 0 };
  if (!autoVerifyEnabled() || sweeping) return tally;
  sweeping = true;
  try {
    const { rows } = await pool.query(WAITING_CLAIMS_SQL, [readRows, sweepCursor]);
    let inspected = 0;
    for (const claim of rows) {
      if (!(tally.checked < limit)) break;
      sweepCursor = claim.id;
      inspected += 1;
      const out = await checkClaim(claim, claim.user_id);
      if (out.lookedUp) tally.checked += 1;
      if (out.verified) {
        tally.verified += 1;
        await notifyVerifiedAutomatically(claim, out.verified);
      }
    }
    // Every row seen, and fewer rows than asked for: that was the last waiting claim.
    if (inspected === rows.length && rows.length < readRows) sweepCursor = 0;
  } catch (err) {
    console.error(`[venue-verification] the sweep of waiting claims failed (${err?.message}).`);
  } finally {
    sweeping = false;
  }
  return tally;
}

module.exports = {
  decideVenueClaim,
  notifyVerificationDecided,
  sendClaimNotice,
  ownerWords,
  ownDomainMatch,
  emailDomain,
  autoVerifyClaim,
  notifyVerifiedAutomatically,
  notifyVerificationRequested,
  verifyInvitedClaim,
  requestForgottenClaims,
  grantApprovedClaims,
  sweepPendingClaims,
  CLAIM_SWEEP_INTERVAL_MS,
  CLAIM_SWEEP_KICKOFF_MS,
};

// Tests only: the next run starts from the first waiting claim.
module.exports.__test = {
  reset() { sweepCursor = 0; },
  READS_LIKE_A_LINK,
};
