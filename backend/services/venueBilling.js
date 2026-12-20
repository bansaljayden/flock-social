'use strict';
// Roost billing through Stripe. A plan belongs to one venue listing, named in the
// subscription's metadata.

const pool = require('../config/database');
const billing = require('./proBilling');
const { venueBillingEnabled, getVenueEntitlement } = require('./venueEntitlements');
const roostNotice = require('./roostNotice');
const { longDate } = require('../templates/roostNoticeEmail');

const KIND = 'venue';
// 'pro' is Roost's stored name. There are two plans, a free venue account and
// Roost (VENUE-PRICING.md section 4), and every Roost surface is gated at
// 'pro', so this grant opens all of them.
const ROOST_TIER = 'pro';
// VENUE-PRICING.md: 14-day self-serve trial, card required.
const TRIAL_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
// Stripe refuses a Checkout trial_end less than 48 hours out.
const STRIPE_MIN_TRIAL_MS = 48 * 60 * 60 * 1000 + 10 * 60 * 1000;
// A paid-up subscription stays open for three days past its period end, so a renewal
// webhook that arrives late does not lock a paying venue out at midnight.
const GRACE_MS = 3 * 24 * 60 * 60 * 1000;
// Stripe statuses that keep the tier. Same set as GRANT_LIVE_STATUSES in
// venueEntitlements.js, which is what the resolver applies.
const KEEP_STATUSES = new Set(['active', 'trialing', 'past_due']);
// A subscription already running, so a second checkout would bill twice. NOT
// 'incomplete', for the reason proBilling.js gives.
const LIVE_STATUSES = new Set(['active', 'trialing', 'past_due', 'unpaid']);
// Statuses after which Stripe will never bill the subscription again, so
// there is nothing left to cancel.
const ENDED_STATUSES = new Set(['canceled', 'incomplete_expired']);

// Any status outside GRANT_LIVE_STATUSES revokes in the resolver, so these need nothing
// there.
function endingStatus(cause) {
  if (cause === 'refund') return 'refunded';
  if (cause === 'dispute') return 'disputed';
  if (cause === 'refused') return 'refused';
  return 'ended';
}

function plain(raw) {
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

// Read by name, in the literal form, so the environment inventory test can see
// what this file depends on.
function roostPrices() {
  const plans = {};
  const monthly = plain(process.env.STRIPE_PRICE_ROOST_MONTHLY);
  const yearly = plain(process.env.STRIPE_PRICE_ROOST_YEARLY);
  if (monthly) plans.monthly = monthly;
  if (yearly) plans.yearly = yearly;
  return plans;
}

function legacyRoostPrices() {
  const raw = plain(process.env.STRIPE_PRICE_ROOST_LEGACY);
  return raw ? raw.split(',').map((id) => id.trim()).filter(Boolean) : [];
}

// Every price a Roost subscription may legitimately be on.
function recognisedPrices() {
  const set = new Set(Object.values(roostPrices()));
  const founding = plain(process.env.STRIPE_PRICE_ROOST_FOUNDING);
  if (founding) set.add(founding);
  for (const id of legacyRoostPrices()) set.add(id);
  return set;
}

function checkoutState() {
  const missing = [];
  if (!venueBillingEnabled()) missing.push('VENUE_BILLING_ENABLED');
  if (!billing.stripeConfigured()) missing.push('STRIPE_SECRET_KEY');
  if (!roostPrices().monthly) missing.push('STRIPE_PRICE_ROOST_MONTHLY');
  if (!billing.stripeWebhookConfigured()) missing.push('STRIPE_WEBHOOK_SECRET');
  return { ready: missing.length === 0, missing };
}

const stripe = () => billing.stripeClient();

function refusal(status, message, code) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}

function venueUserIdFrom(metadata) {
  const raw = metadata && typeof metadata.flock_venue_user_id === 'string' ? metadata.flock_venue_user_id.trim() : '';
  if (!/^[0-9]+$/.test(raw)) return null;
  const n = Number(raw);
  return n >= 1 && n <= 2147483647 ? n : null;
}

// The listing a subscription is bought for (ONE VENUE PER PLAN above).
const MAX_PLACE_ID = 255;
function venuePlaceIdFrom(metadata) {
  const raw = metadata && typeof metadata.flock_venue_place_id === 'string' ? metadata.flock_venue_place_id.trim() : '';
  return raw && raw.length <= MAX_PLACE_ID ? raw : null;
}

function isVenueObject(obj) {
  return !!(obj && obj.metadata && obj.metadata.kind === KIND);
}


const PROFILE_SQL = 'SELECT id, verified, business_name, stripe_customer_id, google_place_id FROM venue_profiles WHERE user_id = $1';

async function venueProfileFor(userId) {
  const r = await pool.query(PROFILE_SQL, [userId]);
  const rows = r && Array.isArray(r.rows) ? r.rows : [];
  return rows[0] || null;
}

// ONE TRIAL PER VENUE (Terms 9.6: "14 days free, once per venue"). The trial
// used to be decided by asking the CURRENT Stripe customer whether it had
// ever held a subscription, which is a question about a customer, not a
// venue: another account claiming the same venue, or this account on a new
// customer, started a second 14 days. The record of every Roost subscription
// the writer has seen (venue_stripe_subscriptions, migration 119) answers it
// for the venue and for the account, and so does a grant row that has ever
// named a subscription. Stripe's own answer for the customer is still asked
// as well, for a subscription made a moment ago whose first event has not
// arrived yet.
const TRIAL_USED_SQL = `SELECT (EXISTS (SELECT 1 FROM venue_stripe_subscriptions WHERE user_id = $1::int OR google_place_id = $2::varchar)
     OR EXISTS (SELECT 1 FROM venue_subscriptions WHERE user_id = $1::int AND stripe_subscription_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM roost_trial_listings WHERE google_place_id = $2::varchar)) AS used`;

async function venueTrialUsed(userId, placeId) {
  const r = await pool.query(TRIAL_USED_SQL, [userId, placeId || null]);
  const row = r && Array.isArray(r.rows) ? r.rows[0] : null;
  return !!(row && row.used === true);
}

async function venueCustomerIdFor(userId) {
  const r = await pool.query('SELECT stripe_customer_id FROM venue_profiles WHERE user_id = $1', [userId]);
  const rows = r && Array.isArray(r.rows) ? r.rows : [];
  return rows[0] ? rows[0].stripe_customer_id || null : null;
}

// The one on the venue profile is the customer checkout made.
const CUSTOMERS_SQL = `SELECT stripe_customer_id FROM venue_profiles WHERE user_id = $1 AND stripe_customer_id IS NOT NULL
  UNION ALL
  SELECT stripe_customer_id FROM venue_subscriptions WHERE user_id = $1 AND stripe_customer_id IS NOT NULL
  UNION ALL
  SELECT stripe_customer_id FROM venue_stripe_subscriptions WHERE user_id = $1 AND stripe_customer_id IS NOT NULL`;

async function venueCustomerIdsFor(userId) {
  const r = await pool.query(CUSTOMERS_SQL, [userId]);
  const rows = r && Array.isArray(r.rows) ? r.rows : [];
  const ids = [];
  for (const row of rows) {
    const id = row && typeof row.stripe_customer_id === 'string' ? row.stripe_customer_id : null;
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

// A shared customer is never deleted or opened in the portal for one of them, and only
// this account's own subscriptions on it are touched.
const SHARED_CUSTOMERS_SQL = `SELECT c.id FROM unnest($2::text[]) AS c(id)
  WHERE EXISTS (SELECT 1 FROM venue_profiles WHERE stripe_customer_id = c.id AND user_id IS DISTINCT FROM $1::int)
     OR EXISTS (SELECT 1 FROM venue_subscriptions WHERE stripe_customer_id = c.id AND user_id <> $1::int)
     OR EXISTS (SELECT 1 FROM venue_stripe_subscriptions WHERE stripe_customer_id = c.id AND user_id <> $1::int)
     OR EXISTS (SELECT 1 FROM users WHERE stripe_customer_id = c.id AND id <> $1::int)`;

async function customersOnRecordElsewhere(userId, customerIds) {
  if (!customerIds.length) return new Set();
  const r = await pool.query(SHARED_CUSTOMERS_SQL, [userId, customerIds]);
  return new Set((r && Array.isArray(r.rows) ? r.rows : []).map((row) => row.id));
}

// A subscription that is another account's: a Roost plan naming another venue
// account, or a Flock Pro plan naming another person.
function namesAnotherAccount(s, userId) {
  const meta = (s && s.metadata) || {};
  if (meta.app_user_id && String(meta.app_user_id) !== String(userId)) return true;
  const owner = venueUserIdFrom(meta);
  return owner !== null && owner !== userId;
}

// Whether Stripe may still bill this subscription: the statuses that block a
// second checkout (LIVE_STATUSES), and the ones a venue manages in the portal.
const stillBilling = (sub) => !!(sub && LIVE_STATUSES.has(sub.status));

// The dates a plans card names, from the subscription itself: when a trial is
// charged, when the current period ends (the renewal), and when a plan set to
// end ends, as ISO strings. A plan set to end at its period end can say so
// with cancel_at_period_end alone, so that is its end date. None of them is
// the grant's expires_at, which carries the grace a late webhook is allowed.
const isoFromUnix = (s) => (Number.isFinite(s) && s > 0 ? new Date(s * 1000).toISOString() : null);
function subscriptionDates(sub) {
  if (!sub) return null;
  const item = sub.items && Array.isArray(sub.items.data) ? sub.items.data[0] : null;
  const periodEnd = (item && item.current_period_end) || sub.current_period_end || null;
  return {
    status: typeof sub.status === 'string' ? sub.status : null,
    trialEnd: sub.status === 'trialing' ? isoFromUnix(sub.trial_end) : null,
    currentPeriodEnd: isoFromUnix(periodEnd),
    cancelAt: isoFromUnix(sub.cancel_at || (sub.cancel_at_period_end ? periodEnd : null)),
  };
}

// Read to the end, a hundred at a time.
const MAX_LIST_PAGES = 10;
async function listAll(list, params, requestOptions) {
  const out = [];
  let after = null;
  for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
    const res = await list({ ...params, limit: 100, ...(after ? { starting_after: after } : {}) }, requestOptions);
    const data = res && Array.isArray(res.data) ? res.data : [];
    out.push(...data);
    if (!res || !res.has_more || data.length === 0) return out;
    after = data[data.length - 1].id;
  }
  throw new Error(`a Stripe list for ${params.customer || 'a customer'} ran past ${MAX_LIST_PAGES} pages`);
}

// Every subscription on a customer, in any status, and every checkout of one
// still open.
const subscriptionsOn = (customerId, requestOptions) =>
  listAll((p, o) => stripe().subscriptions.list(p, o), { customer: customerId, status: 'all' }, requestOptions);
const openSessionsOn = (customerId) =>
  listAll((p, o) => stripe().checkout.sessions.list(p, o), { customer: customerId, status: 'open' });

// Answers how many it expired.
async function expireOwnSessions(customerId, userId) {
  let open;
  try {
    open = await openSessionsOn(customerId);
  } catch (err) {
    if (missingAtStripe(err)) return 0;
    throw err;
  }
  let expired = 0;
  for (const s of open) {
    if (!isVenueObject(s) || venueUserIdFrom(s.metadata) !== userId) continue;
    try {
      await stripe().checkout.sessions.expire(s.id);
      expired += 1;
    } catch (err) {
      const again = await stripe().checkout.sessions.retrieve(s.id).catch(() => null);
      if (!again || again.status === 'open') throw err;
    }
  }
  return expired;
}

// A customer Stripe has deleted (a failed account deletion keeps its id on file) holds
// nothing and is passed over.
const createdAt = (s) => Number(s && s.created) || 0;
async function latestVenueSubscription(userId, customerIds, requestOptions, { skip = null } = {}) {
  let newest = null;
  let newestBilling = null;
  for (const customerId of customerIds) {
    let data;
    try {
      data = await subscriptionsOn(customerId, requestOptions);
    } catch (err) {
      if (missingAtStripe(err)) continue;
      throw err;
    }
    for (const s of data) {
      if (!isVenueObject(s) || venueUserIdFrom(s.metadata) !== userId) continue;
      if (skip && skip(s)) continue;
      const entry = { subscription: s, customerId };
      if (!newest || createdAt(s) > createdAt(newest.subscription)) newest = entry;
      if (stillBilling(s) && (!newestBilling || createdAt(s) > createdAt(newestBilling.subscription))) newestBilling = entry;
    }
  }
  return newestBilling || newest;
}

// Account deletion. Deleting the customer cancels its Roost subscription at
// once. THROWS if Stripe would not do it, so routes/users.js can refuse the
// deletion instead of leaving a card being billed for a venue that is gone.
async function closeVenueCustomer(userId) {
  const customerIds = await venueCustomerIdsFor(userId);
  if (customerIds.length === 0) return false;
  if (!billing.stripeConfigured()) {
    throw refusal(503, `Roost Stripe customers ${customerIds.join(', ')} were not cancelled; Stripe is not configured`, 'STRIPE_NOT_CONFIGURED');
  }
  const cancelled = [];
  // A customer Stripe has deleted (a failed deletion keeps its id on file)
  // holds nothing.
  const heldBy = (customerId) => subscriptionsOn(customerId).catch((err) => {
    if (missingAtStripe(err)) return [];
    throw err;
  });
  try {
    const elsewhere = await customersOnRecordElsewhere(userId, customerIds);
    for (const customerId of customerIds) {
      let held = await heldBy(customerId);
      if (elsewhere.has(customerId) || held.some((s) => namesAnotherAccount(s, userId))) {
        await expireOwnSessions(customerId, userId);
        held = await heldBy(customerId);
        for (const s of held) {
          if (!isVenueObject(s) || venueUserIdFrom(s.metadata) !== userId) continue;
          if (await cancelNow(s, `flock-account-deleted-cancel-${s.id}`)) cancelled.push(s.id);
        }
        console.error(`[venue-billing] venue user ${userId}'s Roost customer ${customerId} is shared with another account, so it was kept and only this account's subscriptions and open checkouts on it were ended.`);
        continue;
      }
      const closed = await billing.closeCustomer(customerId);
      if (!closed) {
        throw refusal(503, `Roost Stripe customer ${customerId} was not cancelled; Stripe is not configured`, 'STRIPE_NOT_CONFIGURED');
      }
      for (const s of held) if (stillBilling(s)) cancelled.push(s.id);
    }
  } catch (err) {
    if (err && typeof err === 'object') err.cancelledBefore = cancelled;
    throw err;
  }
  return { cancelled };
}

const missingAtStripe = (err) => !!err && (err.code === 'resource_missing' || err.statusCode === 404);

// The venue's Stripe customer, created once.
async function ensureVenueCustomer(user, profile) {
  if (profile.stripe_customer_id) {
    const onFile = profile.stripe_customer_id;
    const existing = await stripe().customers.retrieve(onFile).catch((err) => {
      if (missingAtStripe(err)) return { id: onFile, deleted: true };
      throw err;
    });
    if (!existing || existing.deleted !== true) return onFile;
    const replacement = await stripe().customers.create({
      email: user.email || undefined,
      name: profile.business_name || user.name || undefined,
      metadata: { kind: KIND, flock_venue_user_id: String(user.id) },
    }, { idempotencyKey: `flock-venue-customer-${user.id}-replaces-${onFile}` });
    const swapped = await pool.query(
      `UPDATE venue_profiles SET stripe_customer_id = $1
        WHERE user_id = $2 AND stripe_customer_id = $3
        RETURNING stripe_customer_id`,
      [replacement.id, user.id, onFile]
    );
    if (swapped.rows[0]) return swapped.rows[0].stripe_customer_id;
    return venueCustomerIdFor(user.id);
  }
  const customer = await stripe().customers.create({
    email: user.email || undefined,
    name: profile.business_name || user.name || undefined,
    metadata: { kind: KIND, flock_venue_user_id: String(user.id) },
  }, { idempotencyKey: `flock-venue-customer-${user.id}-${Math.floor(Date.now() / 3600e3)}` });
  const r = await pool.query(
    `UPDATE venue_profiles SET stripe_customer_id = $1
      WHERE user_id = $2 AND stripe_customer_id IS NULL
      RETURNING stripe_customer_id`,
    [customer.id, user.id]
  );
  if (r.rows[0]) return r.rows[0].stripe_customer_id;
  return venueCustomerIdFor(user.id);
}

// A subscription that makes a second checkout a second bill, on ANY customer a Roost plan
// of this account is on record with.
function blocksCheckout(s, userId, checkoutCustomer) {
  if (!s || !LIVE_STATUSES.has(s.status)) return false;
  if (s.metadata && s.metadata.app_user_id) return false;
  const owner = venueUserIdFrom(s.metadata);
  return owner === userId || (owner === null && checkoutCustomer);
}

// A PLAN LEFT WITH THE LISTING ITS CLAIM MOVED AWAY FROM. ROOST_LISTING_MSG
// (routes/venueProfile.js) tells an owner to end the plan before moving the
// claim; once it is set to end the claim can move, and the rest of its period
// stays with the old listing. Stripe still calls that plan active until its
// period ends, and it blocked checkout (ALREADY_SUBSCRIBED) and was the plan
// the status route offered to manage, so the new listing could not buy Roost
// until the old plan ran out, up to a year on the yearly plan, and the one
// button on the card led to Stripe's Renew, which bills for a listing the
// claim has left. A plan bound to another listing than the one the claim
// names now, and ending inside its current period or past collecting
// (endsThisPeriod), bills nothing more for this claim, so neither checkout
// nor the status route counts it. The binding is the listing in its
// metadata, else the one on record (venue_stripe_subscriptions); a plan bound
// to nothing binds to whatever the claim names, as in the resolver, and
// always counts.
const BINDINGS_SQL = 'SELECT stripe_subscription_id, google_place_id FROM venue_stripe_subscriptions WHERE user_id = $1::int';

async function planBindings(userId) {
  const r = await pool.query(BINDINGS_SQL, [userId]);
  const rows = r && Array.isArray(r.rows) ? r.rows : [];
  return new Map(rows.filter((row) => row.google_place_id).map((row) => [row.stripe_subscription_id, row.google_place_id]));
}

// A plan ends this period when it is set to end at its period end, or its
// cancel date is no later than that end, or it is past collecting (unpaid,
// which Stripe no longer tries to charge). A plan with no period end to
// compare is taken as renewing. routes/venueProfile.js applies the same rule
// to the listing guard.
function endsThisPeriod(s) {
  if (!s) return false;
  if (s.status === 'unpaid' || s.cancel_at_period_end) return true;
  const item = s.items && Array.isArray(s.items.data) ? s.items.data[0] : null;
  const periodEnd = (item && item.current_period_end) || s.current_period_end || null;
  return Number.isFinite(s.cancel_at) && s.cancel_at > 0 && Number.isFinite(periodEnd) && s.cancel_at <= periodEnd;
}

function leftBehind(s, placeId, bindings) {
  if (!endsThisPeriod(s)) return false;
  const bound = venuePlaceIdFrom(s.metadata) || (bindings && bindings.get(s.id)) || null;
  return !!bound && bound !== (placeId || null);
}

// For the status route: which of the account's plans were left with a listing
// its claim no longer names.
async function plansLeftBehind(userId, placeId) {
  const bindings = await planBindings(userId);
  return (s) => leftBehind(s, placeId, bindings);
}

async function blockingSubscription(userId, checkoutCustomerId, placeId) {
  const customers = [...new Set([checkoutCustomerId, ...(await venueCustomerIdsFor(userId))].filter(Boolean))];
  const bindings = await planBindings(userId);
  for (const customerId of customers) {
    let data;
    try {
      data = await subscriptionsOn(customerId);
    } catch (err) {
      if (missingAtStripe(err)) continue;
      throw err;
    }
    const found = data.find((s) => blocksCheckout(s, userId, customerId === checkoutCustomerId) && !leftBehind(s, placeId, bindings));
    if (found) return found;
  }
  return null;
}

// One trial per venue. A customer who has ever held a Roost subscription, in
// any state, has had theirs.
async function hasEverSubscribed(customerId) {
  const list = await stripe().subscriptions.list({ customer: customerId, status: 'all', limit: 1 });
  return list.data.length > 0;
}

// Only the newest checkout can ever be paid; see proBilling.expireOpenSessions for why a
// session that will not expire blocks a second one.
async function expireOpenSessions(customerId, userId) {
  for (const s of await openSessionsOn(customerId)) {
    if (namesAnotherAccount(s, userId)) continue;
    try {
      await stripe().checkout.sessions.expire(s.id);
    } catch (err) {
      const again = await stripe().checkout.sessions.retrieve(s.id).catch(() => null);
      if (!again || again.status === 'open') {
        throw refusal(409, 'A Roost checkout is already open. Finish it, or wait a minute and try again.', 'CHECKOUT_IN_PROGRESS');
      }
    }
  }
}

// A Pro checkout by the same person is on a different Stripe customer and cannot
// double-bill a Roost one, so the two products do not wait on each other.
const venueCheckoutKey = (userId) => `venue:${userId}`;

function createVenueCheckout(user, plan) {
  return billing.withCheckoutLock(venueCheckoutKey(user && user.id), () => buildVenueCheckout(user, plan));
}

async function buildVenueCheckout(user, plan) {
  const priceId = roostPrices()[plan];
  if (!priceId) throw refusal(400, 'That plan is not offered.');
  const profile = await venueProfileFor(user.id);
  if (!profile) throw refusal(404, 'There is no venue on this account.', 'NO_VENUE');
  if (profile.verified !== true) {
    throw refusal(409, 'Your venue has to be verified before Roost can be bought. Settings has the request.', 'VENUE_NOT_VERIFIED');
  }
  // A plan is bought for a listing (ONE VENUE PER PLAN), and a claim the
  // admin verified with no listing has none to bind it to. Roost's forecast
  // needs one anyway (routes/venueDashboard.js /intelligence).
  if (!profile.google_place_id) {
    throw refusal(409, 'Roost is bought for your Google listing, and none is linked to this venue yet. Write to social@flockcorp.com to link one.', 'NO_LISTING');
  }
  // A venue already holding a live paid grant from us (a founding comp, a hand-sold plan)
  // must not be walked into a second, paid one on top.
  const ent = await getVenueEntitlement(user.id);
  if (ent.paidTier !== 'free') {
    if (ent.source === 'stripe') throw refusal(409, 'You already have Roost. Manage it from billing.', 'ALREADY_SUBSCRIBED');
    throw refusal(409, 'Your plan is already covered. Write to us if you want to switch to paying for it.', 'PLAN_ALREADY_GRANTED');
  }
  // If the notice has not gone out yet it is sent now, so the window has an end, and the
  // first charge is never before that date.
  let noticeFloor = 0;
  if (ent.inNoticeWindow) {
    const named = ent.noticeUntil ? Date.parse(ent.noticeUntil) : NaN;
    if (Number.isFinite(named)) {
      noticeFloor = named;
    } else {
      const sent = await roostNotice.sendNoticeForCheckout(user.id).catch((err) => {
        console.error(`[venue-billing] notice for venue user ${user.id} could not be sent at checkout:`, err && err.message);
        return null;
      });
      if (!sent) {
        throw refusal(409, 'Before Roost can be bought, we email you a notice that names the date of your first charge, and that email could not be sent just now. Check the email address on your account, then try again.', 'NOTICE_NOT_SENT');
      }
      noticeFloor = sent.getTime();
    }
  }
  const customerId = await ensureVenueCustomer(user, profile);
  await expireOpenSessions(customerId, user.id);
  if (await blockingSubscription(user.id, customerId, profile.google_place_id)) {
    throw refusal(409, 'You already have Roost. Manage it from billing.', 'ALREADY_SUBSCRIBED');
  }
  const trial = !(await venueTrialUsed(user.id, profile.google_place_id)) && !(await hasEverSubscribed(customerId));
  const trialEndMs = noticeFloor
    ? Math.max(noticeFloor, trial ? Date.now() + TRIAL_DAYS * DAY_MS : 0, Date.now() + STRIPE_MIN_TRIAL_MS)
    : 0;
  const price = await billing.describePrice(priceId);
  const every = price.interval === 'year' ? 'year' : 'month';
  const tax = billing.taxEnabled();
  const web = billing.webBase();
  const meta = {
    kind: KIND,
    flock_venue_user_id: String(user.id),
    flock_venue_place_id: profile.google_place_id,
    flock_venue_profile_id: String(profile.id),
    plan,
  };
  // Nothing on the venue side reads it: the webhook and the confirm route both take the
  // account from flock_venue_user_id in the metadata.
  const session = await stripe().checkout.sessions.create({
    mode: 'subscription',
    customer: customerId,
    line_items: [{ price: priceId, quantity: 1 }],
    metadata: meta,
    // Session metadata does not reach the subscription, and the webhook reads
    // the subscription, so it is written on both.
    subscription_data: {
      metadata: meta,
      ...(trialEndMs ? {
        trial_end: Math.ceil(trialEndMs / 1000),
        trial_settings: { end_behavior: { missing_payment_method: 'cancel' } },
      } : trial ? {
        trial_period_days: TRIAL_DAYS,
        trial_settings: { end_behavior: { missing_payment_method: 'cancel' } },
      } : {}),
    },
    // Card required even for the trial (VENUE-PRICING.md).
    payment_method_collection: 'always',
    automatic_tax: { enabled: tax },
    ...(tax ? { customer_update: { address: 'auto', name: 'auto' }, billing_address_collection: 'required' } : {}),
    allow_promotion_codes: false,
    consent_collection: { terms_of_service: 'required' },
    custom_text: {
      terms_of_service_acceptance: {
        message: `I agree that Roost ${trialEndMs ? `is free until ${longDate(trialEndMs)}, then ` : trial ? `is free for ${TRIAL_DAYS} days, then ` : ''}renews at ${billing.formatAmount(price)}${tax ? ' plus tax' : ''} every ${every} until I cancel, and to the [Terms](${web}/terms).`,
      },
    },
    success_url: `${web}/app?venue_billing=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${web}/app?venue_billing=cancelled`,
  });
  return session.url;
}

// Stripe's portal is customer-wide: it lists every subscription, invoice and card on the
// customer, and lets whoever opens it cancel any of them.
async function customerShared(userId, customerId) {
  if ((await customersOnRecordElsewhere(userId, [customerId])).has(customerId)) return true;
  let held;
  try {
    held = await subscriptionsOn(customerId);
  } catch (err) {
    if (missingAtStripe(err)) return false;
    throw err;
  }
  return held.some((s) => namesAnotherAccount(s, userId));
}

async function createVenuePortal(userId) {
  const customerIds = await venueCustomerIdsFor(userId);
  if (customerIds.length === 0) throw refusal(404, 'There is no Roost subscription on this account.', 'NO_WEB_SUBSCRIPTION');
  const latest = customerIds.length > 1 ? await latestVenueSubscription(userId, customerIds) : null;
  const customerId = latest ? latest.customerId : customerIds[0];
  if (await customerShared(userId, customerId)) {
    throw refusal(409, 'Billing for your Roost plan is shared with another venue, so we handle it by email. Write to social@flockcorp.com.', 'SHARED_BILLING');
  }
  const session = await stripe().billingPortal.sessions.create({
    customer: customerId,
    return_url: `${billing.webBase()}/app?venue_billing=manage`,
  });
  return session.url;
}


function toDate(unixSeconds) {
  return Number.isFinite(unixSeconds) && unixSeconds > 0 ? new Date(unixSeconds * 1000) : null;
}

// The earliest of the dates given that has already passed, or null.
function earliestPast(dates, now) {
  let found = null;
  for (const d of dates) {
    if (!(d instanceof Date) || Number.isNaN(d.getTime()) || d.getTime() > now) continue;
    if (!found || d.getTime() < found.getTime()) found = d;
  }
  return found;
}

// What one Stripe subscription means for the grant.
function grantFromSubscription(sub, now = Date.now(), { unknownPriceIsRoost = false, endedBy = null, endedAt = null } = {}) {
  const item = sub && sub.items && Array.isArray(sub.items.data) ? sub.items.data[0] : null;
  const priceId = item && item.price ? item.price.id : null;
  const priceOk = !!priceId && (unknownPriceIsRoost || recognisedPrices().has(priceId));
  // current_period_end moved onto the item in recent API versions; the
  // subscription-level field is the older home.
  const periodEnd = toDate(item && item.current_period_end) || toDate(sub.current_period_end);
  const live = KEEP_STATUSES.has(sub.status) && priceOk && !endedBy;
  let expiresAt;
  if (live) {
    // Never NULL for a Stripe grant: NULL means "no end date" to the
    // resolver, and a subscription always has one.
    expiresAt = new Date((periodEnd ? periodEnd.getTime() : now) + GRACE_MS);
  } else {
    const endedByUs = endedBy && endedAt ? new Date(endedAt) : null;
    expiresAt = earliestPast([toDate(sub.ended_at), endedByUs, periodEnd], now) || new Date(now);
  }
  return {
    live,
    priceOk,
    priceId,
    status: endedBy ? endingStatus(endedBy) : typeof sub.status === 'string' ? sub.status.slice(0, 32) : 'unknown',
    grantTier: priceOk ? ROOST_TIER : 'free',
    cachedTier: live ? ROOST_TIER : 'free',
    expiresAt,
    periodEnd,
    cancelAt: toDate(sub.cancel_at),
    trialEnd: toDate(sub.trial_end),
  };
}

//            And never over a live paid grant WE wrote (source 'comp' or
//            'admin', from POST /api/admin/venues/:userId/tier) unless the
//            subscription is live and paid through at least that grant's end.
//            A comp laid over a paying venue keeps the Stripe columns it
//            found, so the row still names the old subscription, and "the
//            same subscription overwrites its own row" let that
//            subscription's events undo the comp: the cancel_at_period_end
//            update cut six months down to the
//            Stripe period plus grace, and the deleted event wrote 'canceled'
//            and the cache 'free'. Checkout already refuses a venue holding a
//            live grant (buildVenueCheckout), so the only subscription that can
//            reach such a row is one that was running before the grant. It
//            takes the row back once it is paid through at least the grant's
//            end. At least, not strictly past: a grant the admin route lifted
//            to the Stripe end meets any event from that same period with the
//            same date, and that subscription already covers everything the
//            grant does. Two things keep a venue that kept paying out of a
//            gap between the two. The admin route never ends a grant it
//            writes over a live Stripe grant before that Stripe grant ends,
//            so the subscription renews while ours is still running. And
//            each renewal carries the end of a full period, so the last one
//            before our grant ends carries a date past it. A later admin edit
//            that shortens a grant already written over a subscription is not
//            covered: the row no longer says whether that subscription is
//            still live, because its events were not written. Nor does a
//            subscription ever take the row from a live grant WE wrote for a
//            different listing, whatever its dates: a plan for venue A is not
//            a reason to end a comp given to venue B. The one exception is a
//            live subscription for the listing the claim names now over a
//            grant of ours for another listing, which serves the claim
//            nothing (the resolver's grantForAnotherListing). Checkout lets
//            that listing buy, since the grant is not its own, and keeping
//            the old grant on the row billed the new listing every period
//            and served it nothing until the old grant ran out.
//            And a subscription bound to another listing than the one the
//            claim names never takes the row from a different, live Stripe
//            plan that serves the claim (bound to the claim's listing, or to
//            none). After the move ROOST_LISTING_MSG describes, the old plan
//            runs out its period while the new listing has a plan of its own,
//            and any live event of the old one (an update, a resent checkout,
//            the old success link) wrote the row back to the old listing: the
//            new plan, paid for, served nothing until its own next event, up
//            to a year away, and the listing guard (routes/venueProfile.js),
//            which reads this row, saw the old plan's cancel date and let the
//            claim move again while the new plan renewed.
const SYNC_SQL = `WITH old AS (
    SELECT user_id, tier, verified, google_place_id FROM venue_profiles WHERE user_id = $1::int
  ),
  granted AS (
    INSERT INTO venue_subscriptions
      (user_id, tier, source, status, granted_reason, granted_at, granted_by, expires_at,
       stripe_customer_id, stripe_subscription_id, stripe_price_id, current_period_end, cancel_at, trial_end,
       google_place_id, updated_at)
    SELECT $1::int, $2::text, 'stripe', $3::text, 'paid', NOW(), NULL, $4::timestamptz,
           $5::text, $6::text, $7::text, $8::timestamptz, $9::timestamptz, $10::timestamptz,
           $13::varchar, NOW()
      FROM old
    ON CONFLICT (user_id) DO UPDATE SET
      tier = EXCLUDED.tier,
      source = 'stripe',
      status = EXCLUDED.status,
      granted_reason = 'paid',
      granted_at = CASE WHEN venue_subscriptions.stripe_subscription_id IS DISTINCT FROM EXCLUDED.stripe_subscription_id
                        THEN NOW() ELSE venue_subscriptions.granted_at END,
      granted_by = NULL,
      -- An ended plan keeps the day it ended (grantFromSubscription): a dead
      -- event of the same subscription over a row already ended never moves
      -- that day later.
      expires_at = CASE WHEN NOT $11::boolean
                         AND venue_subscriptions.source = 'stripe'
                         AND venue_subscriptions.stripe_subscription_id = EXCLUDED.stripe_subscription_id
                         AND venue_subscriptions.status NOT IN ('active', 'trialing', 'past_due')
                         AND venue_subscriptions.expires_at < EXCLUDED.expires_at
                        THEN venue_subscriptions.expires_at ELSE EXCLUDED.expires_at END,
      stripe_customer_id = EXCLUDED.stripe_customer_id,
      stripe_subscription_id = EXCLUDED.stripe_subscription_id,
      stripe_price_id = EXCLUDED.stripe_price_id,
      current_period_end = EXCLUDED.current_period_end,
      cancel_at = EXCLUDED.cancel_at,
      trial_end = EXCLUDED.trial_end,
      google_place_id = EXCLUDED.google_place_id,
      updated_at = NOW()
    WHERE (venue_subscriptions.stripe_subscription_id IS NULL
       OR venue_subscriptions.stripe_subscription_id = EXCLUDED.stripe_subscription_id
       OR $11::boolean
       OR venue_subscriptions.status NOT IN ('active', 'trialing', 'past_due'))
      AND NOT (venue_subscriptions.source IS DISTINCT FROM 'stripe'
       AND venue_subscriptions.tier IN ('premium', 'pro')
       AND venue_subscriptions.status IN ('active', 'trialing', 'past_due')
       AND (venue_subscriptions.expires_at IS NULL OR venue_subscriptions.expires_at > NOW())
       AND NOT ($11::boolean AND venue_subscriptions.expires_at IS NOT NULL
                AND EXCLUDED.expires_at >= venue_subscriptions.expires_at
                AND venue_subscriptions.google_place_id IS NOT DISTINCT FROM EXCLUDED.google_place_id)
       AND NOT ($11::boolean
                AND venue_subscriptions.google_place_id IS NOT NULL
                AND venue_subscriptions.google_place_id IS DISTINCT FROM (SELECT google_place_id FROM old)
                AND EXCLUDED.google_place_id IS NOT DISTINCT FROM (SELECT google_place_id FROM old)))
      AND NOT (EXCLUDED.google_place_id IS NOT NULL
       AND EXCLUDED.google_place_id IS DISTINCT FROM (SELECT google_place_id FROM old)
       AND venue_subscriptions.source = 'stripe'
       AND venue_subscriptions.stripe_subscription_id IS DISTINCT FROM EXCLUDED.stripe_subscription_id
       AND venue_subscriptions.status IN ('active', 'trialing', 'past_due')
       AND venue_subscriptions.expires_at > NOW()
       AND (venue_subscriptions.google_place_id IS NULL
            OR venue_subscriptions.google_place_id IS NOT DISTINCT FROM (SELECT google_place_id FROM old)))
    RETURNING user_id
  ),
  upd AS (
    UPDATE venue_profiles SET tier = $12::text, updated_at = NOW()
      FROM old
     WHERE venue_profiles.user_id = old.user_id
       AND EXISTS (SELECT 1 FROM granted)
       AND old.tier IS DISTINCT FROM $12::text
       AND ($12::text = 'free' OR old.verified = true)
       AND ($12::text = 'free' OR $13::varchar IS NULL OR old.google_place_id IS NOT DISTINCT FROM $13::varchar)
    RETURNING venue_profiles.id, venue_profiles.tier, old.tier AS old_tier
  ),
  audit AS (
    INSERT INTO moderation_actions (moderator_id, target_user_id, action, content_type, content_id, reason)
    SELECT NULL, $1::int, 'tier_changed', 'venue_profile', u.id,
           'tier ' || COALESCE(u.old_tier, 'free') || ' -> ' || u.tier || ': Stripe subscription '
             || $6::text || ' ' || $3::text || COALESCE(' (until ' || to_char($4::timestamptz, 'YYYY-MM-DD') || ')', '')
      FROM upd u
  )
  SELECT (SELECT COUNT(*) FROM old)::int AS profiles,
         (SELECT COUNT(*) FROM granted)::int AS written,
         (SELECT old.verified FROM old) AS verified,
         (SELECT old.google_place_id FROM old) AS place_id`;

// Every roost subscription on record, and the listing it is bound to
// (venue_stripe_subscriptions, migration 119).
const RECORD_SUBSCRIPTION_SQL = `INSERT INTO venue_stripe_subscriptions (stripe_subscription_id, user_id, stripe_customer_id, google_place_id)
  SELECT $1::text, u.id, $3::text, COALESCE($4::varchar, vp.google_place_id)
    FROM users u
    LEFT JOIN venue_profiles vp ON vp.user_id = u.id
   WHERE u.id = $2::int
  ON CONFLICT (stripe_subscription_id) DO UPDATE SET
    user_id = EXCLUDED.user_id,
    stripe_customer_id = COALESCE(EXCLUDED.stripe_customer_id, venue_stripe_subscriptions.stripe_customer_id),
    google_place_id = COALESCE($4::varchar, venue_stripe_subscriptions.google_place_id, EXCLUDED.google_place_id)
  RETURNING google_place_id, refused_at`;

// Never over a refusal (migration 123): the two are decided on this one row,
// each only while the other is unset, so whichever lands first stands. The
// admin's verify writes the same mark when it is the step that starts serving
// a plan (routes/admin.js).
const MARK_SERVED_SQL = 'UPDATE venue_stripe_subscriptions SET served_at = NOW() WHERE stripe_subscription_id = $1::text AND served_at IS NULL AND refused_at IS NULL';

const PROFILE_FOR_UPDATE_SQL = `${PROFILE_SQL} FOR UPDATE`;
const REFUSE_SQL = `INSERT INTO venue_stripe_subscriptions (stripe_subscription_id, user_id, stripe_customer_id, google_place_id, refused_at)
  SELECT $1::text, u.id, $3::text, COALESCE($4::varchar, vp.google_place_id), NOW()
    FROM users u
    LEFT JOIN venue_profiles vp ON vp.user_id = u.id
   WHERE u.id = $2::int
  ON CONFLICT (stripe_subscription_id) DO UPDATE SET refused_at = COALESCE(venue_stripe_subscriptions.refused_at, NOW())
   WHERE venue_stripe_subscriptions.served_at IS NULL
  RETURNING refused_at`;

// What a refusal still owes (migration 123).
const RECORD_REFUSAL_SQL = `INSERT INTO roost_refused_purchases (stripe_subscription_id, stripe_checkout_session_id, stripe_invoice_id, reason)
  VALUES ($1::text, $2::text, $3::text, $4::varchar)
  ON CONFLICT (stripe_subscription_id) DO NOTHING`;
const REFUSAL_SQL = 'SELECT stripe_subscription_id, stripe_checkout_session_id, stripe_invoice_id, reason, created_at, finished_at, stripe_payment_intent_id, stripe_refund_id, refund_attempt, refund_attempt_amount, refund_attempt_key, refund_attempt_outcome FROM roost_refused_purchases WHERE stripe_subscription_id = $1::text';
// The refusal read with its row locked, for one settlement pass (settlementPass): held
// from before the refunds are read until the decision is committed.
const REFUSAL_FOR_UPDATE_SQL = `${REFUSAL_SQL} FOR UPDATE`;
const REFUSALS_FOR_REFUND_SQL = 'SELECT stripe_subscription_id, stripe_checkout_session_id, stripe_invoice_id, reason, created_at, finished_at, stripe_payment_intent_id, stripe_refund_id, refund_attempt, refund_attempt_amount, refund_attempt_key, refund_attempt_outcome FROM roost_refused_purchases WHERE stripe_refund_id = $1::text OR stripe_payment_intent_id = $2::text';
// The payment a refusal waits on, recorded before any refund of it is asked
// for, so an event about any refund of that payment finds the refusal.
const RECORD_PAYMENT_SQL = 'UPDATE roost_refused_purchases SET stripe_payment_intent_id = $2::text WHERE stripe_subscription_id = $1::text AND stripe_payment_intent_id IS DISTINCT FROM $2::text';
// Its number, amount and idempotency key, in one committed statement.
const RESERVE_ATTEMPT_SQL = `UPDATE roost_refused_purchases
     SET refund_attempt = $3::int, refund_attempt_amount = $4::int, refund_attempt_key = $5::text, refund_attempt_outcome = NULL
   WHERE stripe_subscription_id = $1::text
     AND finished_at IS NULL
     AND refund_attempt = $2::int
     AND (refund_attempt = 0 OR refund_attempt_outcome IS NOT NULL)
  RETURNING refund_attempt`;
// What a reserved attempt came to ('refund', with the refund, or 'nothing'),
// written once.
const RECORD_OUTCOME_SQL = 'UPDATE roost_refused_purchases SET refund_attempt_outcome = $3::varchar, stripe_refund_id = COALESCE($4::text, stripe_refund_id) WHERE stripe_subscription_id = $1::text AND refund_attempt = $2::int AND refund_attempt_outcome IS NULL';
// Finished, once: the money is back, or the purchase took none.
const FINISH_REFUSAL_SQL = 'UPDATE roost_refused_purchases SET finished_at = NOW() WHERE stripe_subscription_id = $1::text AND finished_at IS NULL';
// Open again: a refund that had succeeded failed, and the money is short.
const REOPEN_REFUSAL_SQL = 'UPDATE roost_refused_purchases SET finished_at = NULL WHERE stripe_subscription_id = $1::text AND finished_at IS NOT NULL';

// The listing's trial is used, whoever's account bought the plan (migration 121,
// TRIAL_USED_SQL).
const RECORD_TRIAL_LISTING_SQL = 'INSERT INTO roost_trial_listings (google_place_id) VALUES ($1::varchar) ON CONFLICT (google_place_id) DO NOTHING';

const FILL_CUSTOMER_SQL = `UPDATE venue_profiles SET stripe_customer_id = $2::text
   WHERE user_id = $1::int
     AND stripe_customer_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM venue_profiles other
                      WHERE other.stripe_customer_id = $2::text AND other.user_id <> $1::int)`;

// Re-reading alone did not order them. Sync A could read the subscription while
// it was active, Stripe could cancel it, sync B could read the cancellation and
// revoke Roost, and then A committed its older active read, which SYNC_SQL
// accepts because it is the same subscription. Roost was back until the old
// period end plus the grace, and no later event was coming to correct it. The
// Pro path closed the same hole the same way (routes/revenuecat.js
// syncPremiumFromRevenueCat): the Stripe read happens inside a transaction that
// holds a per-venue advisory lock, and the write is on that transaction, so a
// second sync for the venue waits for the first to commit and then reads Stripe
// itself.
const SYNC_LOCK_NAMESPACE = 81437;
const LOCKED_READ = { timeout: 5000, maxNetworkRetries: 0 };

// Read on the locked transaction, with the subscription it is about.
const ENDED_SQL = 'SELECT cause, created_at FROM stripe_subscription_endings WHERE stripe_subscription_id = $1::text ORDER BY id LIMIT 1';

// Re-reads the subscription from Stripe and writes what it says.
async function syncVenueSubscription(subscriptionId, { refuse = null } = {}) {
  // Whose venue this is, and nothing else: see READ, LOCK, READ AGAIN.
  const first = await stripe().subscriptions.retrieve(subscriptionId);
  if (!isVenueObject(first)) return { ignored: 'not_venue' };
  const userId = venueUserIdFrom(first.metadata);
  if (!userId) return { ignored: 'no_account' };

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1::int, $2::int)', [SYNC_LOCK_NAMESPACE, userId]);
    const sub = await stripe().subscriptions.retrieve(subscriptionId, {}, LOCKED_READ);
    const owner = isVenueObject(sub) ? venueUserIdFrom(sub.metadata) : null;
    if (owner !== userId) {
      throw new Error(`Roost subscription ${subscriptionId} named venue user ${userId} and then ${owner ? `venue user ${owner}` : 'no venue account'} on the read under the lock. Nothing was written; Stripe's retry reads it again.`);
    }
    // The row is taken here, before anything is written, so they queue on it instead.
    const claimed = await client.query(PROFILE_FOR_UPDATE_SQL, [userId]);
    const profile = claimed && Array.isArray(claimed.rows) ? claimed.rows[0] || null : null;
    const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer && sub.customer.id;
    // The listing this subscription pays for (ONE VENUE PER PLAN).
    const metaPlace = venuePlaceIdFrom(sub.metadata);
    const decided = refuse ? await decideRefusal(client, refuse, sub, userId, customerId, metaPlace, profile) : null;
    const ended = await client.query(ENDED_SQL, [sub.id]);
    const endingRow = ended && Array.isArray(ended.rows) && ended.rows[0] ? ended.rows[0] : null;
    const recorded = await client.query(RECORD_SUBSCRIPTION_SQL, [sub.id, userId, customerId || null, metaPlace]);
    const recordRow = recorded && Array.isArray(recorded.rows) ? recorded.rows[0] : null;
    const boundPlace = recordRow ? recordRow.google_place_id : metaPlace;
    const refusedAt = (decided && decided.refusedAt) || (recordRow && recordRow.refused_at) || null;
    const endedBy = endingRow ? endingRow.cause : refusedAt ? 'refused' : null;
    const endedAt = endingRow ? endingRow.created_at : refusedAt;
    let g = grantFromSubscription(sub, Date.now(), { endedBy, endedAt });
    if (!g.priceOk && KEEP_STATUSES.has(sub.status) && !endedBy) {
      console.error(`[venue-billing] subscription ${sub.id} is ${g.status} on price ${g.priceId}, which is not a configured Roost price. Stripe is billing it, so Roost is kept through the period being billed. If the price is real, set it in STRIPE_PRICE_ROOST_* (a price no longer sold goes in STRIPE_PRICE_ROOST_LEGACY).`);
      g = grantFromSubscription(sub, Date.now(), { unknownPriceIsRoost: true });
    }
    // The refusal decided just now is cancelled straight after this commits
    // (finishRefusal), so only a later event finding it still billing says so.
    if (endedBy && KEEP_STATUSES.has(sub.status) && !(decided && decided.decision === 'refused')) {
      console.error(`[venue-billing] subscription ${sub.id} is ${sub.status} at Stripe, but we ended it (${endedBy}), so the grant stays revoked. Cancel it in Stripe if it is still billing.`);
    }
    if (!g.priceOk) {
      console.error(`[venue-billing] subscription ${sub.id} is ${g.status} on price ${g.priceId}, which is not a configured Roost price. It is not live, so the grant is revoked as for any ended subscription.`);
    }
    if (boundPlace) await client.query(RECORD_TRIAL_LISTING_SQL, [boundPlace]);
    if (customerId) await client.query(FILL_CUSTOMER_SQL, [userId, customerId]);
    const r = await client.query(SYNC_SQL, [
      userId, g.grantTier, g.status, g.expiresAt, customerId || null, sub.id, g.priceId,
      g.periodEnd, g.cancelAt, g.trialEnd, g.live, g.cachedTier, boundPlace || null,
    ]);
    const row = r.rows[0] || {};
    // Bound to no listing binds nothing (the resolver's rule too).
    const otherListing = !!boundPlace && boundPlace !== (row.place_id || null);
    const served = row.written > 0 && !!row.profiles && g.live && row.verified === true && !otherListing;
    if (served) await client.query(MARK_SERVED_SQL, [sub.id]);
    await client.query('COMMIT');
    const asked = decided ? { decision: decided.decision, refusal: decided.refusal || null } : {};
    if (!row.profiles) return { ignored: 'no_venue_profile', ...asked };
    if (g.live && otherListing) {
      console.error(`[venue-billing] venue user ${userId} holds a live Roost subscription (${sub.id}) bought for listing ${boundPlace || 'none'}, but the claim names ${row.place_id || 'no listing'}, so it is not served there. To move the plan, set flock_venue_place_id on the subscription in Stripe to the listing the claim names; otherwise cancel it.`);
    }
    // Nothing is taken from the venue, but somebody is paying for what we gave away, so
    // it is said out loud.
    if (g.live && !(row.written > 0) && !otherListing) {
      console.error(`[venue-billing] venue user ${userId} holds a Roost grant from us (a comp or a hand-sold plan) that runs past Stripe subscription ${sub.id} (${g.status}), so the grant was kept and the subscription was not written over it. Stripe has billed a venue we already cover: refund or cancel it in Stripe, or end the grant.`);
    }
    if (g.live && row.verified !== true) {
      console.error(`[venue-billing] venue user ${userId} holds a live Roost subscription (${sub.id}) but the profile is not verified, so no tier is served. Verify the claim or refund it.`);
    }
    return { userId, tier: served ? g.cachedTier : 'free', status: g.status, written: row.written > 0, ...asked };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function decideRefusal(client, { session, userId: buyer, placeId, why }, sub, userId, customerId, metaPlace, profile) {
  if (buyer !== userId) return { decision: 'moved' };
  if (!profile) return { decision: 'gone' };
  if (claimIsGood(profile, placeId)) return { decision: 'good' };
  const marked = await client.query(REFUSE_SQL, [sub.id, userId, customerId || null, metaPlace]);
  const mark = marked && Array.isArray(marked.rows) ? marked.rows[0] : null;
  if (!mark) return { decision: 'delivered' };
  const refusal = await recordRefusal(client, session, sub.id, why);
  return { decision: 'refused', refusal, refusedAt: mark.refused_at };
}

// The invoice a refused purchase paid, or null when it took nothing (a trial).
function refundableInvoice(session) {
  return session && session.payment_status !== 'no_payment_required' ? idOf(session.invoice) : null;
}

async function refusalOnRecord(subscriptionId, db = pool) {
  const r = await db.query(REFUSAL_SQL, [subscriptionId]);
  const rows = r && Array.isArray(r.rows) ? r.rows : [];
  return rows[0] || null;
}

// Records what a refusal owes, once per subscription: a second handling of
// the same checkout finds the first record and finishes that one.
async function recordRefusal(db, session, subscriptionId, why) {
  const sessionId = session && typeof session.id === 'string' ? session.id : null;
  await db.query(RECORD_REFUSAL_SQL, [subscriptionId, sessionId, refundableInvoice(session), why.reason]);
  const refusal = await refusalOnRecord(subscriptionId, db);
  if (!refusal) throw new Error(`the refusal of Roost subscription ${subscriptionId} was written and then not found`);
  return refusal;
}


// Cancels a subscription now, unless Stripe has already ended it.
async function cancelNow(sub, idempotencyKey) {
  if (!sub || ENDED_STATUSES.has(sub.status)) return false;
  try {
    await stripe().subscriptions.cancel(sub.id, {}, { idempotencyKey });
    return true;
  } catch (err) {
    const again = await stripe().subscriptions.retrieve(sub.id).catch(() => null);
    if (again && ENDED_STATUSES.has(again.status)) return false;
    throw err;
  }
}

// Pages of a charge's refunds read, at most. A charge carries a handful.
const MAX_REFUND_PAGES = 5;

// What has really come back to the venue: refunds Stripe says succeeded.
async function succeededRefundTotal(chargeId) {
  let total = 0;
  let after = null;
  for (let page = 0; page < MAX_REFUND_PAGES; page += 1) {
    const list = await stripe().refunds.list({ charge: chargeId, limit: 100, ...(after ? { starting_after: after } : {}) });
    const data = list && Array.isArray(list.data) ? list.data : [];
    for (const r of data) {
      if (r && r.status === 'succeeded' && Number.isFinite(r.amount)) total += r.amount;
    }
    if (!list || !list.has_more || data.length === 0) break;
    after = data[data.length - 1].id;
  }
  return total;
}

// A proration line, an invoice item, or a period that has since been renewed past does
// not count.
function linePaysPeriod(line, subscriptionId, periodEnd) {
  if (!line || !line.period || line.period.end !== periodEnd) return false;
  const details = line.parent && line.parent.type === 'subscription_item_details' ? line.parent.subscription_item_details : null;
  // An invoice rendered before Stripe's 2025-03-31 API names the line's kind
  // on the line itself.
  const subscriptionLine = details ? true : line.type === 'subscription';
  const proration = details ? details.proration === true : line.proration === true;
  const lineSub = details ? idOf(details.subscription) : idOf(line.subscription);
  return subscriptionLine && !proration && (!lineSub || lineSub === subscriptionId);
}

async function paysCurrentPeriod(invoice, sub) {
  const item = sub && sub.items && Array.isArray(sub.items.data) ? sub.items.data[0] : null;
  const periodEnd = (item && item.current_period_end) || sub.current_period_end || null;
  if (!invoice || !periodEnd) return false;
  const lines = invoice.lines && Array.isArray(invoice.lines.data) ? invoice.lines.data : [];
  if (lines.some((l) => linePaysPeriod(l, sub.id, periodEnd))) return true;
  if (!invoice.lines || !invoice.lines.has_more || !invoice.id) return false;
  const rest = await listAll((p, o) => stripe().invoices.listLineItems(invoice.id, p, o), {});
  return rest.some((l) => linePaysPeriod(l, sub.id, periodEnd));
}

// Called for charge.refunded and the refund events (routes/stripeWebhook.js),
// with the event's object, which is only used for the charge id: everything
// decided here is read back from Stripe, like every other venue event.
async function revokeRefundedSubscription(obj) {
  const refusals = await settleRefusalsForRefund(obj);
  const revoked = [];
  const answer = (ignored) => (revoked.length || refusals.length
    ? { ...(revoked.length ? { revoked } : {}), ...(refusals.length ? { refusals } : {}) }
    : { ignored });
  const chargeId = obj && obj.object === 'charge'
    ? (typeof obj.id === 'string' ? obj.id : null)
    : (typeof (obj && obj.charge) === 'string' ? obj.charge : obj && obj.charge && obj.charge.id) || null;
  if (!chargeId) return answer('no_charge');
  const recorded = await billing.endingsRecordedFor('refund', chargeId);
  for (const r of recorded) {
    if (revoked.includes(r.stripe_subscription_id)) continue;
    const sub = await stripe().subscriptions.retrieve(r.stripe_subscription_id);
    if (!isVenueObject(sub)) continue;
    await cancelNow(sub, `flock-refund-cancel-${sub.id}`);
    await syncVenueSubscription(sub.id);
    revoked.push(sub.id);
  }
  const charge = await stripe().charges.retrieve(chargeId);
  const amount = charge && Number.isFinite(charge.amount) ? charge.amount : 0;
  if (!(amount > 0)) return answer('no_payment');
  if ((await succeededRefundTotal(chargeId)) < amount) return answer('partial_refund');
  const { funded } = await billing.subscriptionsFundedBy(charge);
  if (funded.length === 0) return answer('no_subscription');
  for (const f of funded) {
    if (recorded.some((r) => r.stripe_subscription_id === f.subscriptionId)) continue;
    const sub = await stripe().subscriptions.retrieve(f.subscriptionId);
    if (!isVenueObject(sub)) continue;
    if (!(await paysCurrentPeriod(f.invoice, sub))) {
      console.log(`[venue-billing] charge ${chargeId} was refunded in full, but invoice ${f.invoiceId} did not pay for subscription ${sub.id}'s current period (an earlier period, or an adjustment), so Roost stands.`);
      continue;
    }
    await billing.recordEnding({ cause: 'refund', sourceId: chargeId, subscriptionId: sub.id, invoiceId: f.invoiceId, chargeId });
    await cancelNow(sub, `flock-refund-cancel-${sub.id}`);
    await syncVenueSubscription(sub.id);
    revoked.push(sub.id);
  }
  return answer('not_current_roost_period');
}


const idOf = (ref) => (typeof ref === 'string' && ref ? ref : ref && typeof ref.id === 'string' ? ref.id : null);

// WHEN A CLAIM IS REVOKED, ITS BILLING STOPS. Un-verifying a claim (routes/admin.js,
// PUT /api/admin/venues/:profileId/verify with verified: false) refuses Roost
// on the dashboard from that moment, and nothing told Stripe: an open checkout
// stayed payable, the subscription renewed, and the writer only logged the
// unverified profile on each event while the card was charged. This expires
// every open Roost checkout of the account's, on every customer it has on
// record, and cancels every Roost subscription of the account's.
//
// IMMEDIATELY, NOT AT THE PERIOD END. That is the fairer of the two for a
// revoked claim: the venue is served nothing from the moment of revocation,
// and a subscription left to its period end is still a standing authority to
// charge it, by a renewal, by a trial converting, or by Stripe retrying a
// failed invoice, which cancel_at_period_end does not stop and a cancellation
// does (Stripe turns off collection on a cancelled subscription's open
// invoices). No proration credit is made: a credit on a customer who can no
// longer buy anything is not money back. What the venue already paid for the
// current period is a refund for a person to decide, because a claim is
// revoked when we could not confirm the account runs the venue, which can be
// fraud, so the log names the subscription.
async function stopRoostForRevokedClaim(userId, { customerIds = null } = {}) {
  return billing.withCheckoutLock(venueCheckoutKey(userId), async () => {
    const customers = Array.isArray(customerIds) ? [...new Set(customerIds.filter(Boolean))] : await venueCustomerIdsFor(userId);
    const outcome = { checkoutsExpired: 0, subscriptionsCancelled: [] };
    if (customers.length === 0) return outcome;
    if (!billing.stripeConfigured()) {
      throw refusal(503, `venue user ${userId} has Roost customers on record (${customers.join(', ')}) and Stripe is not configured, so nothing was cancelled`, 'STRIPE_NOT_CONFIGURED');
    }
    // A customer Stripe has deleted (a failed account deletion keeps its id on
    // file) holds nothing to stop.
    const orNothing = (err) => {
      if (missingAtStripe(err)) return [];
      throw err;
    };
    for (const customerId of customers) {
      // Only this account's checkouts (expireOwnSessions).
      outcome.checkoutsExpired += await expireOwnSessions(customerId, userId);
      for (const s of await subscriptionsOn(customerId).catch(orNothing)) {
        if (!isVenueObject(s) || venueUserIdFrom(s.metadata) !== userId) continue;
        if (await cancelNow(s, `flock-claim-revoked-cancel-${s.id}`)) outcome.subscriptionsCancelled.push(s.id);
      }
    }
    // The grant is written from Stripe now, rather than when the deleted
    // events arrive.
    for (const subscriptionId of outcome.subscriptionsCancelled) await syncVenueSubscription(subscriptionId);
    if (outcome.subscriptionsCancelled.length) {
      console.error(`[venue-billing] venue user ${userId}'s claim was revoked, so Roost subscription(s) ${outcome.subscriptionsCancelled.join(', ')} were cancelled now. Whether to refund what was paid for the current period is a person's decision.`);
    }
    return outcome;
  });
}

// A session from before flock_venue_place_id existed names no listing, and then verified
// alone decides.
function claimIsGood(profile, placeId) {
  return !!profile && profile.verified === true && (!placeId || profile.google_place_id === placeId);
}

async function claimFor(userId, placeId) {
  const profile = await venueProfileFor(userId);
  if (!profile) return 'gone';
  return claimIsGood(profile, placeId) ? 'good' : 'bad';
}

const CLAIM_NOT_VERIFIED_REFUND = {
  reason: 'claim_not_verified', key: 'flock-claim-revoked-refund', cancelKey: 'flock-claim-revoked-cancel', code: 'CLAIM_NOT_VERIFIED',
};
const ACCOUNT_DELETED_REFUND = {
  reason: 'account_deleted', key: 'flock-account-deleted-refund', cancelKey: 'flock-account-deleted-cancel', code: 'ACCOUNT_DELETED',
};
// The kind a recorded refusal names (migration 123 allows only these two).
const refusalKind = (reason) => (reason === ACCOUNT_DELETED_REFUND.reason ? ACCOUNT_DELETED_REFUND : CLAIM_NOT_VERIFIED_REFUND);

// A refusal left open stays among the open ones (the partial index of
// migration 123), and every way of leaving it open says why in the log, with
// the amounts.
const REFUND_RETURNED_NOTHING = new Set(['failed', 'canceled']);
const MAX_REFUND_ATTEMPTS = 3;
// Passes of one settlement at most. Each pass answers, or settles an attempt,
// or numbers a new one, or finds another handling has moved the attempts on.
const MAX_SETTLE_PASSES = 2 * MAX_REFUND_ATTEMPTS + 4;

// The idempotency key of a refused purchase's attempt-th refund. The first
// keeps the key it always had.
function refusalRefundKey(why, invoiceId, attempt) {
  return attempt > 1 ? `${why.key}-${invoiceId}-attempt-${attempt}` : `${why.key}-${invoiceId}`;
}

// The attempt a refund was asked for as, from its metadata, or null for a
// refund this server did not ask for (one made by hand).
function refundAttemptOf(refund) {
  const raw = refund && refund.metadata ? refund.metadata.flock_refund_attempt : null;
  return typeof raw === 'string' && /^[1-9][0-9]{0,5}$/.test(raw) ? Number(raw) : null;
}

// Stripe turned a refund request down without making a refund: the charge is
// already refunded, or the amount is more than is left of it.
const madeNoRefund = (err) => !!err && (err.code === 'charge_already_refunded'
  || err.code === 'amount_too_large'
  || (err.param === 'amount' && err.statusCode === 400));

// Null while the invoice shows no payment.
async function paymentFor(invoiceId) {
  const list = await stripe().invoicePayments.list({ invoice: invoiceId, status: 'paid', limit: 10 });
  const paid = (list && Array.isArray(list.data) ? list.data : [])
    .find((p) => p && p.status === 'paid' && p.payment && idOf(p.payment.payment_intent));
  if (!paid) return null;
  let amount = Number.isFinite(paid.amount_paid) ? paid.amount_paid : null;
  let currency = typeof paid.currency === 'string' ? paid.currency : null;
  if (amount === null) {
    const invoice = await stripe().invoices.retrieve(invoiceId);
    amount = invoice && Number.isFinite(invoice.amount_paid) ? invoice.amount_paid : null;
    currency = currency || (invoice && typeof invoice.currency === 'string' ? invoice.currency : null);
  }
  return { paymentIntent: idOf(paid.payment.payment_intent), amount, currency };
}

// Every refund of a payment, in any status, whoever made it.
const refundsOf = (paymentIntent, requestOptions) =>
  listAll((p, o) => stripe().refunds.list(p, o), { payment_intent: paymentIntent }, requestOptions);

// Asks Stripe for a refused purchase's attempt-th refund: `amount` cents under `key`, the
// pair reserved for that attempt.
async function askForRefusalRefund(paymentIntent, key, amount, why, attempt) {
  try {
    return await stripe().refunds.create(
      { payment_intent: paymentIntent, amount, metadata: { flock_reason: why.reason, flock_refund_attempt: String(attempt) } },
      { idempotencyKey: key }
    );
  } catch (err) {
    if (madeNoRefund(err)) return null;
    throw err;
  }
}

function recordAttemptOutcome(db, subscriptionId, attempt, refund) {
  return db.query(RECORD_OUTCOME_SQL, [subscriptionId, attempt, refund ? 'refund' : 'nothing', refund ? refund.id : null]);
}

async function settlementPass(s) {
  const { subscriptionId, invoiceId, why, refused, paid, paymentIntent, money, made } = s;
  const said = [];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const locked = await client.query(REFUSAL_FOR_UPDATE_SQL, [subscriptionId]);
    const row = locked && Array.isArray(locked.rows) ? locked.rows[0] : null;
    if (!row) throw new Error(`the refusal of Roost subscription ${subscriptionId} was not found while it was settled`);
    // What Stripe holds, with what this handling made added in, in case a list
    // read straight after a request does not show it yet.
    const byId = new Map();
    for (const r of await refundsOf(paymentIntent, LOCKED_READ)) if (r && r.id) byId.set(r.id, r);
    for (const [id, r] of made) if (!byId.has(id)) byId.set(id, r);
    const all = [...byId.values()];
    const attempt = Number(row.refund_attempt) || 0;
    let step = null;

    // An attempt reserved with no answer recorded is settled first.
    if (attempt > 0 && !row.refund_attempt_outcome) {
      const found = all.find((r) => refundAttemptOf(r) === attempt) || null;
      const reservedAmount = Number(row.refund_attempt_amount);
      if (!found && row.refund_attempt_key && Number.isInteger(reservedAmount) && reservedAmount > 0) {
        step = { ask: { attempt, key: row.refund_attempt_key, amount: reservedAmount } };
      } else {
        if (found) made.set(found.id, found);
        await recordAttemptOutcome(client, subscriptionId, attempt, found);
        step = {};
      }
    } else {
      const succeeded = all.filter((r) => r.status === 'succeeded');
      const back = succeeded.reduce((total, r) => total + (Number.isFinite(r.amount) ? r.amount : 0), 0);
      const onItsWay = all.filter((r) => r.status !== 'succeeded' && !REFUND_RETURNED_NOTHING.has(r.status));
      const lostOnes = all.filter((r) => REFUND_RETURNED_NOTHING.has(r.status));
      const sofar = `${money(back)} of the ${money(paid)} it paid is back`;
      const lost = lostOnes.length
        ? ` (${lostOnes.map((r) => `refund ${r.id} ${r.status}${r.failure_reason ? `: ${r.failure_reason}` : ''}, ${money(r.amount)}`).join('; ')})`
        : '';
      if (row.finished_at) {
        if (back >= paid) {
          step = { answer: 'finished' };
        } else {
          await client.query(REOPEN_REFUSAL_SQL, [subscriptionId]);
          said.push(`[venue-billing] ${refused}; it was finished, but only ${sofar} now${lost}, so the refusal is open again.`);
        }
      }
      if (!step && back >= paid) {
        const finished = await client.query(FINISH_REFUSAL_SQL, [subscriptionId]);
        if (finished && finished.rowCount > 0) {
          said.push(`[venue-billing] ${refused} and the ${money(paid)} it paid refunded: ${succeeded.map((r) => `refund ${r.id} ${money(r.amount)}`).join(', ')}.`);
        }
        step = { answer: 'finished' };
      }
      if (!step && onItsWay.length) {
        const waits = onItsWay
          .map((r) => `refund ${r.id} (${r.status || 'no status'}${r.status === 'pending' && r.pending_reason ? `: ${r.pending_reason}` : ''}, ${money(r.amount)})`)
          .join(', ');
        said.push(`[venue-billing] ${refused}; ${sofar}, and ${waits} ${onItsWay.length === 1 ? 'is' : 'are'} still on the way, so the refusal stays open until refund.updated says the rest succeeded.`);
        step = { answer: onItsWay.some((r) => r.status === 'requires_action') ? 'requires_action' : 'pending' };
      }
      if (!step) {
        const owed = paid - back;
        if (attempt >= MAX_REFUND_ATTEMPTS) {
          said.push(`[venue-billing] ${refused}; ${sofar} and nothing more is on the way${lost}, and ${attempt} refunds have been asked for, so no more are and the refusal stays open. The ${money(owed)} still owed has to go back to the venue another way; then set finished_at on its roost_refused_purchases row.`);
          step = { answer: 'failed' };
        } else {
          const next = attempt + 1;
          const key = refusalRefundKey(why, invoiceId, next);
          const reserved = await client.query(RESERVE_ATTEMPT_SQL, [subscriptionId, attempt, next, owed, key]);
          if (reserved && reserved.rowCount > 0) {
            if (all.length || attempt > 0) {
              said.push(`[venue-billing] ${refused}; ${sofar} and nothing more is on the way${lost}, so refund ${next} of ${MAX_REFUND_ATTEMPTS} asks for the ${money(owed)} still owed.`);
            }
            step = { ask: { attempt: next, key, amount: owed } };
          } else {
            // The row moved on under another writer: read it again.
            step = {};
          }
        }
      }
    }
    await client.query('COMMIT');
    return { ...step, said };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Settles what a recorded refusal owes in money, from Stripe's own record of the refunds
// of its payment.
async function settleRefusalRefund(refusal, why) {
  const subscriptionId = refusal.stripe_subscription_id;
  const invoiceId = refusal.stripe_invoice_id;
  const refused = `checkout ${refusal.stripe_checkout_session_id || 'unknown'} was refused (${why.reason}), so subscription ${subscriptionId} was cancelled`;
  // A purchase that took nothing has nothing a refund event could be about,
  // so this finish needs no lock.
  const tookNothing = async () => {
    const r = await pool.query(FINISH_REFUSAL_SQL, [subscriptionId]);
    if (r && r.rowCount > 0) console.error(`[venue-billing] ${refused}; it took no payment, so there was nothing to give back.`);
    return 'finished';
  };
  if (!invoiceId) return tookNothing();
  const payment = await paymentFor(invoiceId);
  if (!payment) {
    console.error(`[venue-billing] invoice ${invoiceId} of a refused Roost purchase shows no payment to refund yet, so the refusal stays open until its checkout is handled again.`);
    return 'unpaid';
  }
  if (refusal.stripe_payment_intent_id !== payment.paymentIntent) {
    await pool.query(RECORD_PAYMENT_SQL, [subscriptionId, payment.paymentIntent]);
  }
  if (payment.amount === null) {
    console.error(`[venue-billing] ${refused}; Stripe shows no amount paid on invoice ${invoiceId}, so what is owed cannot be worked out and the refusal stays open.`);
    return 'unknown';
  }
  if (payment.amount <= 0) return tookNothing();
  const settling = {
    subscriptionId,
    invoiceId,
    why,
    refused,
    paid: payment.amount,
    paymentIntent: payment.paymentIntent,
    money: (cents) => (Number.isFinite(cents)
      ? billing.formatAmount({ unitAmount: cents, currency: String(payment.currency || 'usd').toUpperCase() })
      : 'an amount Stripe did not give'),
    made: new Map(),
  };
  for (let pass = 0; pass < MAX_SETTLE_PASSES; pass += 1) {
    const step = await settlementPass(settling);
    for (const line of step.said) console.error(line);
    if (step.answer) return step.answer;
    if (!step.ask) continue;
    // The attempt is reserved and committed, and the lock released: only now
    // is Stripe asked to make the refund.
    const { attempt, key, amount } = step.ask;
    const refund = await askForRefusalRefund(settling.paymentIntent, key, amount, why, attempt);
    if (refund) settling.made.set(refund.id, refund);
    await recordAttemptOutcome(pool, subscriptionId, attempt, refund);
  }
  throw new Error(`the refusal of Roost subscription ${subscriptionId} did not settle in ${MAX_SETTLE_PASSES} passes; its next handling reads it again`);
}

// The refund events carry the Refund (refund.updated, refund.failed, refund.created, and
// charge.refund.updated, the older name) or the Charge (charge.refunded).
async function settleRefusalsForRefund(obj) {
  const kind = obj && obj.object;
  const refundId = kind === 'refund' && typeof obj.id === 'string' ? obj.id : null;
  const paymentIntent = kind === 'refund' || kind === 'charge' ? idOf(obj.payment_intent) : null;
  if (!refundId && !paymentIntent) return [];
  const r = await pool.query(REFUSALS_FOR_REFUND_SQL, [refundId, paymentIntent]);
  const settled = [];
  for (const refusal of (r && Array.isArray(r.rows) ? r.rows : [])) {
    settled.push({ subscription: refusal.stripe_subscription_id, refund: await settleRefusalRefund(refusal, refusalKind(refusal.reason)) });
  }
  return settled;
}

// finished_at is set only once the refunds that succeeded cover what the purchase paid,
// so a later replay asks Stripe for nothing.
async function finishRefusal(session, refusal) {
  const why = refusalKind(refusal.reason);
  const subscriptionId = refusal.stripe_subscription_id;
  if (!refusal.finished_at) {
    const sub = await stripe().subscriptions.retrieve(subscriptionId);
    const buyer = venueUserIdFrom(session && session.metadata);
    if (isVenueObject(sub) && venueUserIdFrom(sub.metadata) === buyer) await cancelNow(sub, `${why.cancelKey}-${sub.id}`);
    await settleRefusalRefund(refusal, why);
  }
  const result = await syncVenueSubscription(subscriptionId);
  return { ...result, tier: 'free', refused: why.code };
}

// A PURCHASE FOR AN ACCOUNT THAT IS GONE. The deletion ended every Roost plan
// of the account's that Stripe listed, or was refused (closeVenueCustomer), so
// a plan of its still billing now is one the deletion never saw: a checkout
// that slipped past it on a customer it kept because another venue shares
// it. Fulfillment used to write it from Stripe and stop, which records
// nothing for an account that does not exist, so it renewed every period
// with nothing in Flock pointing at it. An account that is gone
// can never be served, so that plan is refused: the refusal is recorded first
// (no account in it, migration 123), then the plan is cancelled now and what
// it took refunded (finishRefusal). A plan the deletion already ended is left
// as it is: whether it was ever served went with the account's records, and a
// replay must not refund a plan used for months. Only a plan that still names
// the account is touched; one an operator has since moved to another account
// is theirs.
async function fulfillForGoneAccount(session, subscriptionId, userId) {
  const sub = await stripe().subscriptions.retrieve(subscriptionId);
  const theirs = isVenueObject(sub) && venueUserIdFrom(sub.metadata) === userId;
  if (theirs && !ENDED_STATUSES.has(sub.status)) {
    const refusal = await recordRefusal(pool, session, sub.id, ACCOUNT_DELETED_REFUND);
    return finishRefusal(session, refusal);
  }
  console.log(`[venue-billing] checkout ${session.id} was handed back for venue user ${userId}, whose account is gone, and subscription ${subscriptionId} is not billing for it, so nothing was cancelled or refunded.`);
  return syncVenueSubscription(subscriptionId);
}

async function fulfillVenueCheckout(session) {
  const subscriptionId = idOf(session && session.subscription);
  if (!subscriptionId) return { ignored: 'no_subscription' };
  const recorded = await refusalOnRecord(subscriptionId);
  if (recorded) return finishRefusal(session, recorded);
  const userId = venueUserIdFrom(session.metadata);
  const placeId = venuePlaceIdFrom(session.metadata);
  if (!userId) return syncVenueSubscription(subscriptionId);
  const claim = await claimFor(userId, placeId);
  if (claim === 'good') return syncVenueSubscription(subscriptionId);
  if (claim === 'gone') return fulfillForGoneAccount(session, subscriptionId, userId);
  const { decision, refusal, ...result } = await syncVenueSubscription(subscriptionId, {
    refuse: { session, userId, placeId, why: CLAIM_NOT_VERIFIED_REFUND },
  });
  if (decision === 'refused') return finishRefusal(session, refusal);
  if (decision === 'gone') return fulfillForGoneAccount(session, subscriptionId, userId);
  if (decision === 'delivered') {
    console.log(`[venue-billing] checkout ${session.id} was handed back for venue user ${userId}, whose claim is not verified for listing ${placeId || 'none'} now, but subscription ${subscriptionId} was already delivered, so nothing was cancelled or refunded.`);
  }
  return result;
}

// The Stripe webhook's venue branch. Only called for objects that carry
// kind='venue', so nothing here can touch a Pro event.
async function handleVenueEvent(event) {
  const obj = event.data && event.data.object ? event.data.object : {};
  if (event.type === 'checkout.session.completed') {
    if (obj.mode !== 'subscription') return { ignored: 'not_subscription' };
    return fulfillVenueCheckout(obj);
  }
  if (event.type.startsWith('customer.subscription.')) return syncVenueSubscription(obj.id);
  return { ignored: event.type };
}

async function confirmVenueCheckout(userId, sessionId) {
  const session = await stripe().checkout.sessions.retrieve(sessionId);
  if (!session || !isVenueObject(session) || venueUserIdFrom(session.metadata) !== userId) {
    throw refusal(404, 'That checkout does not belong to this account.');
  }
  if (session.status !== 'complete') return { complete: false, tier: null };
  if (!idOf(session.subscription)) return { complete: true, tier: null };
  const result = await fulfillVenueCheckout(session);
  if (result.refused) return { complete: true, tier: null, refused: result.refused };
  return { complete: true, tier: result.tier || null };
}

module.exports = {
  checkoutState,
  roostPrices,
  isVenueObject,
  createVenueCheckout,
  createVenuePortal,
  confirmVenueCheckout,
  syncVenueSubscription,
  handleVenueEvent,
  revokeRefundedSubscription,
  stopRoostForRevokedClaim,
  venueCustomerIdFor,
  venueCustomerIdsFor,
  latestVenueSubscription,
  plansLeftBehind,
  stillBilling,
  subscriptionDates,
  venueTrialUsed,
  closeVenueCustomer,
  venueCheckoutKey,
  grantFromSubscription,
  legacyRoostPrices,
  TRIAL_DAYS,
  ROOST_TIER,
  __test: { SYNC_SQL, venueUserIdFrom, GRACE_MS, STRIPE_MIN_TRIAL_MS, SYNC_LOCK_NAMESPACE, LOCKED_READ },
};
