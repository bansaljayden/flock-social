'use strict';
// Stripe Checkout in, RevenueCat as the one answer.

const pool = require('../config/database');

const RC_API = 'https://api.revenuecat.com/v1';
const PRO_ENTITLEMENT = process.env.REVENUECAT_ENTITLEMENT_ID || 'pro';

// A key shorter than this is a paste accident, not a key. Same floor for all
// three secrets, for the reason routes/revenuecat.js gives for its own.
const MIN_KEY_LENGTH = 16;

function keyValue(raw) {
  if (typeof raw !== 'string') return null;
  const v = raw.trim();
  return v.length >= MIN_KEY_LENGTH ? v : null;
}

function plain(raw) {
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

// Each variable is read by name, in the literal form, so the environment
// inventory test can see what this file depends on.
const stripeSecret = () => keyValue(process.env.STRIPE_SECRET_KEY);
const stripeWebhookSecret = () => keyValue(process.env.STRIPE_WEBHOOK_SECRET);
const rcSecret = () => keyValue(process.env.REVENUECAT_SECRET_API_KEY);
const rcStripePublic = () => keyValue(process.env.REVENUECAT_STRIPE_PUBLIC_KEY);
const stripeConfigured = () => !!stripeSecret();

// The one-time products that grant Pro for life (fetchProActive).
const LIFETIME_PRO_PRODUCTS = new Set(['flock_pro_lifetime']);

// Accounts allowed to be Pro through a SANDBOX purchase: App Review's demo account and
// the operator's own test account, as numeric ids, comma separated.
function sandboxUserIds() {
  const raw = plain(process.env.REVENUECAT_SANDBOX_USER_IDS) || '';
  return new Set(raw.split(',').map((s) => s.trim()).filter((s) => /^[1-9][0-9]{0,9}$/.test(s)));
}
function sandboxAllowed(userId) {
  return sandboxUserIds().has(String(userId));
}
const revenueCatApiConfigured = () => !!rcSecret();

let stripeClient = null;
let stripeKeySeen = null;
// One client per key. Lazy, so a process with no Stripe key never loads it,
// and rebuilt if the key changes under a test.
function stripe() {
  const key = stripeSecret();
  if (!key) return null;
  if (!stripeClient || stripeKeySeen !== key) {
    const Stripe = require('stripe');
    stripeClient = new Stripe(key, { maxNetworkRetries: 2, timeout: 15000 });
    stripeKeySeen = key;
  }
  return stripeClient;
}

function webBase() {
  const base = plain(process.env.PUBLIC_WEB_URL) || 'https://www.flockcorp.com';
  return base.replace(/\/+$/, '');
}

// The plans the web can sell, from price ids in the environment.
function planPrices() {
  const plans = {};
  const monthly = plain(process.env.STRIPE_PRICE_PRO_MONTHLY);
  const yearly = plain(process.env.STRIPE_PRICE_PRO_YEARLY);
  if (monthly) plans.monthly = monthly;
  if (yearly) plans.yearly = yearly;
  return plans;
}

// The signed-out offer (routes/proOffer.js) passes nothing and gets the global answer.
function webCheckout(userId) {
  // Required lazily: entitlements.js requires routes/revenuecat.js, which
  // requires this file.
  const { paywallEnabled, boolFlag } = require('./entitlements');
  const missing = [];
  if (!boolFlag('PRO_WEB_CHECKOUT_ENABLED')) missing.push('PRO_WEB_CHECKOUT_ENABLED');
  if (!paywallEnabled(userId)) missing.push('PAYWALL_ENABLED');
  if (!stripeConfigured()) missing.push('STRIPE_SECRET_KEY');
  if (!planPrices().monthly) missing.push('STRIPE_PRICE_PRO_MONTHLY');
  if (!revenueCatApiConfigured()) missing.push('REVENUECAT_SECRET_API_KEY');
  // Delivery must not depend on the buyer's browser coming back.
  if (!rcStripePublic()) missing.push('REVENUECAT_STRIPE_PUBLIC_KEY');
  if (!stripeWebhookSecret()) missing.push('STRIPE_WEBHOOK_SECRET');
  return { ready: missing.length === 0, missing };
}

// Stripe Tax is on only once the operator says a registration exists.
function taxEnabled() {
  const { boolFlag } = require('./entitlements');
  return boolFlag('STRIPE_AUTOMATIC_TAX');
}

// Trial length in days for web purchases.
function trialDays() {
  const n = Number.parseInt(plain(process.env.PRO_WEB_TRIAL_DAYS) || '0', 10);
  return Number.isFinite(n) && n > 0 && n <= 30 ? n : 0;
}

// Price display, read from Stripe rather than restated here, so the page can
// never show a number the checkout will not charge. Cached for ten minutes.
const priceCache = new Map();
const PRICE_TTL_MS = 10 * 60 * 1000;
// A failure is remembered for a minute too.
const PRICE_FAIL_TTL_MS = 60 * 1000;
async function describePrice(priceId) {
  const hit = priceCache.get(priceId);
  if (hit && hit.failed && Date.now() - hit.at < PRICE_FAIL_TTL_MS) throw new Error('price lookup failed recently');
  if (hit && !hit.failed && Date.now() - hit.at < PRICE_TTL_MS) return hit.value;
  let p;
  try {
    p = await stripe().prices.retrieve(priceId);
  } catch (err) {
    priceCache.set(priceId, { at: Date.now(), failed: true });
    throw err;
  }
  const value = {
    unitAmount: p.unit_amount,
    currency: String(p.currency || 'usd').toUpperCase(),
    interval: p.recurring ? p.recurring.interval : null,
  };
  priceCache.set(priceId, { at: Date.now(), value });
  return value;
}

function formatAmount({ unitAmount, currency }) {
  const dollars = (unitAmount / 100).toFixed(2);
  return currency === 'USD' ? `$${dollars}` : `${dollars} ${currency}`;
}


function rcHeaders(key, extra) {
  return { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...extra };
}

// Whether this account holds the Pro entitlement right now, per RevenueCat.
async function fetchProActive(userId) {
  const key = rcSecret();
  if (!key) throw new Error('REVENUECAT_SECRET_API_KEY is not configured');
  const r = await fetch(`${RC_API}/subscribers/${encodeURIComponent(String(userId))}`, {
    headers: rcHeaders(key),
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw new Error(`RevenueCat subscriber lookup answered ${r.status}`);
  const body = await r.json();
  const ent = body && body.subscriber && body.subscriber.entitlements
    ? body.subscriber.entitlements[PRO_ENTITLEMENT]
    : null;
  if (!ent) return false;
  const now = Date.now();
  const until = (v) => (v ? Date.parse(v) : null);
  const live = (x) => {
    if (!x) return false;
    // A null expires_date is a lifetime grant. A billing-retry grace period is
    // still Pro, which is what RevenueCat's own SDK reports for it.
    if (x.expires_date === null || x.expires_date === undefined) return true;
    const expires = until(x.expires_date);
    const grace = until(x.grace_period_expires_date);
    return (Number.isFinite(expires) && expires > now) || (Number.isFinite(grace) && grace > now);
  };
  if (!live(ent)) return false;
  // A sandbox purchase counts only for the accounts in REVENUECAT_SANDBOX_USER_IDS.
  const pid = ent.product_identifier;
  if (typeof pid !== 'string' || !pid) return true;
  const subs = body.subscriber.subscriptions || {};
  const oneTime = body.subscriber.non_subscriptions || {};
  const holds = (map) => Object.prototype.hasOwnProperty.call(map, pid);
  let purchases = null;
  if (holds(subs)) purchases = [subs[pid]];
  else if (holds(oneTime) && Array.isArray(oneTime[pid])) purchases = oneTime[pid];
  if (purchases && purchases.some((p) => p && p.is_sandbox !== true)) return true;
  if (sandboxAllowed(userId)) return true;
  const paid = (p) => !!p && p.is_sandbox !== true && !p.refunded_at && live(p);
  const paidElsewhere = Object.values(subs).some(paid)
    || Object.entries(oneTime).some(([product, list]) => LIFETIME_PRO_PRODUCTS.has(product) && Array.isArray(list) && list.some(paid));
  if (!paidElsewhere && !(purchases && purchases.length)) {
    console.error(`[pro] RevenueCat's ${PRO_ENTITLEMENT} entitlement for account ${userId} names product ${JSON.stringify(pid.slice(0, 80))} but lists no purchase of it, and nothing else paid is live, so it does not count as Pro.`);
  }
  return paidElsewhere;
}

// RevenueCat's own words for a refusal, as " (code 7225: ...)", so the log
// line says why and not only that. Its error body is { code, message };
// anything else, or no body, adds nothing, and reading it never throws. A
// renewal's refresh was refused twice on 2026-10-25 and the line said only
// "answered 400", so whether that comes back every month could not be told.
async function rcRefusalReason(r) {
  try {
    const body = JSON.parse(await r.text());
    const code = body && Number.isInteger(body.code) ? body.code : null;
    const message = body && typeof body.message === 'string' ? body.message.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
    if (code === null && !message) return '';
    return ` (${code === null ? 'no code' : `code ${code}`}${message ? `: ${message}` : ''})`;
  } catch {
    return '';
  }
}

// Tells RevenueCat about a Stripe subscription right away.
async function postStripeReceipt(userId, subscriptionId) {
  const key = rcStripePublic();
  if (!key || !subscriptionId) return false;
  const r = await fetch(`${RC_API}/receipts`, {
    method: 'POST',
    headers: rcHeaders(key, { 'X-Platform': 'stripe' }),
    body: JSON.stringify({ app_user_id: String(userId), fetch_token: subscriptionId }),
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) {
    console.warn(`[pro] RevenueCat receipt post answered ${r.status}${await rcRefusalReason(r)}`);
    return false;
  }
  return true;
}


async function customerIdFor(userId) {
  const r = await pool.query('SELECT stripe_customer_id FROM users WHERE id = $1', [userId]);
  const rows = r && Array.isArray(r.rows) ? r.rows : [];
  return rows[0] ? rows[0].stripe_customer_id || null : null;
}

// The account's Stripe customer, created once.
const missingAtStripe = (err) => !!err && (err.code === 'resource_missing' || err.statusCode === 404);
const MAX_CUSTOMER_REPLACEMENTS = 3;

async function customerLive(customerId) {
  const existing = await stripe().customers.retrieve(customerId).catch((err) => {
    if (missingAtStripe(err)) return { id: customerId, deleted: true };
    throw err;
  });
  return !existing || existing.deleted !== true;
}

function newCustomer(user, idempotencyKey) {
  return stripe().customers.create({
    email: user.email || undefined,
    name: user.name || undefined,
    metadata: { app_user_id: String(user.id) },
  }, { idempotencyKey });
}

async function ensureCustomer(user) {
  const current = await pool.query('SELECT stripe_customer_id FROM users WHERE id = $1', [user.id]);
  const row = current && Array.isArray(current.rows) ? current.rows[0] : null;
  if (!row) {
    const err = new Error('Account not found.');
    err.status = 404;
    throw err;
  }
  let onFile = row.stripe_customer_id;
  if (!onFile) {
    // The key rolls over every hour.
    const customer = await newCustomer(user, `flock-customer-${user.id}-${Math.floor(Date.now() / 3600e3)}`);
    const r = await pool.query(
      `UPDATE users SET stripe_customer_id = $1
        WHERE id = $2 AND stripe_customer_id IS NULL
        RETURNING stripe_customer_id`,
      [customer.id, user.id]
    );
    onFile = r.rows[0] ? r.rows[0].stripe_customer_id : await customerIdFor(user.id);
    if (!onFile) return null;
  }
  const dead = [];
  while (!(await customerLive(onFile))) {
    dead.push(onFile);
    if (dead.length > MAX_CUSTOMER_REPLACEMENTS) {
      throw new Error(`Stripe handed account ${user.id} only deleted customers (${dead.join(', ')})`);
    }
    const replacement = await newCustomer(user, `flock-customer-${user.id}-replaces-${dead.join('-')}`);
    const swapped = await pool.query(
      `UPDATE users SET stripe_customer_id = $1
        WHERE id = $2 AND stripe_customer_id = $3
        RETURNING stripe_customer_id`,
      [replacement.id, user.id, onFile]
    );
    onFile = swapped.rows[0] ? swapped.rows[0].stripe_customer_id : await customerIdFor(user.id);
    if (!onFile) return null;
  }
  return onFile;
}

// Statuses that mean a subscription is already running, so a second checkout would be a
// second charge for the same thing.
const LIVE_STATUSES = new Set(['active', 'trialing', 'past_due', 'unpaid']);

async function hasLiveSubscription(customerId) {
  const list = await stripe().subscriptions.list({ customer: customerId, status: 'all', limit: 10 });
  return list.data.some((s) => LIVE_STATUSES.has(s.status));
}

async function expireOpenSessions(customerId) {
  const open = await stripe().checkout.sessions.list({ customer: customerId, status: 'open', limit: 20 });
  const failed = [];
  for (const s of open.data) {
    try {
      await stripe().checkout.sessions.expire(s.id);
    } catch (err) {
      failed.push(s.id);
      console.warn('[pro] could not expire an open checkout session:', err?.message || err);
    }
  }
  for (const id of failed) {
    const again = await stripe().checkout.sessions.retrieve(id).catch(() => null);
    if (!again || again.status === 'open') {
      const err = new Error('A Flock Pro checkout is already open. Finish it, or wait a minute and try again.');
      err.status = 409;
      err.code = 'CHECKOUT_IN_PROGRESS';
      throw err;
    }
  }
}

// "Has ever subscribed" cannot become false again, so a yes is remembered for the life of
// the process and only a no asks Stripe again.
const everSubscribed = new Set();
const EVER_SUBSCRIBED_MAX = 50000;
async function hasEverSubscribed(customerId) {
  if (!customerId) return false;
  if (everSubscribed.has(customerId)) return true;
  const list = await stripe().subscriptions.list(
    { customer: customerId, status: 'all', limit: 1 },
    { timeout: 5000, maxNetworkRetries: 0 }
  );
  const yes = list.data.length > 0;
  if (yes) {
    if (everSubscribed.size >= EVER_SUBSCRIBED_MAX) everSubscribed.clear();
    everSubscribed.add(customerId);
  }
  return yes;
}

// The signed Stripe webhook's check. Throws on anything that is not a valid
// signature over these exact bytes.
function constructWebhookEvent(rawBody, signature) {
  const secret = stripeWebhookSecret();
  if (!secret) throw new Error('STRIPE_WEBHOOK_SECRET is not configured');
  return stripe().webhooks.constructEvent(rawBody, signature, secret);
}

// What is wrong with the shape of STRIPE_WEBHOOK_SECRET, in words, or null.
function stripeWebhookSecretProblem() {
  const secret = stripeWebhookSecret();
  if (!secret) return null;
  if (!secret.startsWith('whsec_')) {
    return 'does not start with whsec_, so it is not an endpoint signing secret (quotes around the value, or an API key pasted into the wrong variable, look like this)';
  }
  if (/\s/.test(secret)) return 'has a space or a line break inside it, which no signing secret has';
  return null;
}

// What keeps the Stripe webhook from applying anything, in words.
function stripeWebhookSetupProblems() {
  const problems = [];
  const keySet = stripeConfigured();
  const secretSet = !!stripeWebhookSecret();
  if (keySet && !secretSet) {
    problems.push('STRIPE_SECRET_KEY is set but STRIPE_WEBHOOK_SECRET is not set to a usable value (16 characters or more), so POST /api/stripe-webhook answers 503 to every Stripe event and no Pro or Roost change made at Stripe is applied. Copy the signing secret of the endpoint for /api/stripe-webhook (Webhooks in the Stripe dashboard) into it.');
  }
  if (secretSet && !keySet) {
    problems.push('STRIPE_WEBHOOK_SECRET is set but STRIPE_SECRET_KEY is not, and the webhook needs both, so POST /api/stripe-webhook answers 503 to every Stripe event.');
  }
  const problem = stripeWebhookSecretProblem();
  if (problem) {
    problems.push(`STRIPE_WEBHOOK_SECRET ${problem}, so every Stripe delivery will fail its signature check. Copy the endpoint's signing secret (Webhooks in the Stripe dashboard) exactly as shown.`);
  }
  return problems;
}

const checkoutQueues = new Map();
function withCheckoutLock(userId, fn) {
  const key = String(userId);
  const prev = checkoutQueues.get(key) || Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  const tail = run.catch(() => {});
  checkoutQueues.set(key, tail);
  tail.then(() => { if (checkoutQueues.get(key) === tail) checkoutQueues.delete(key); });
  return run;
}

// The same queue, held by a caller whose work is not one function.
function holdCheckoutLock(key) {
  return new Promise((held) => {
    withCheckoutLock(key, () => new Promise((release) => {
      let open = true;
      held(() => {
        if (!open) return;
        open = false;
        release();
      });
    }));
  });
}

// A fixed list, checked again here although the route already validates it: this string
// becomes part of a URL Stripe will send the buyer to.
const RETURN_FROM = new Set(['forecast', 'birdie', 'settings', 'pro_page']);
const RETURN_PLACE_RE = /^[A-Za-z0-9_-]{6,128}$/;
// A promotion code as a person types it. Stripe's own codes are letters and
// digits; anything else is not looked up at all.
const PROMO_CODE_RE = /^[A-Za-z0-9]{3,32}$/;

function successUrl(web, { from, place } = {}) {
  let url = `${web}/app?pro=success&session_id={CHECKOUT_SESSION_ID}`;
  if (RETURN_FROM.has(from)) {
    url += `&from=${from}`;
    if (from === 'forecast' && typeof place === 'string' && RETURN_PLACE_RE.test(place)) url += `&place=${place}`;
  }
  return url;
}

// A code in a shared link (/pro?code=FLOCKFRIENDS) is applied for the buyer, so they
// never meet the code field at all.
async function activePromotionCode(code) {
  if (typeof code !== 'string' || !PROMO_CODE_RE.test(code)) return null;
  try {
    const list = await stripe().promotionCodes.list({ code, active: true, limit: 1 }, { timeout: 5000, maxNetworkRetries: 0 });
    const pc = list && Array.isArray(list.data) ? list.data[0] : null;
    return pc && pc.active !== false ? pc.id : null;
  } catch (err) {
    console.warn('[pro] promotion code lookup failed; checkout keeps the code field:', err?.message || err);
    return null;
  }
}

// A live code can still be refused for this buyer: first-time customers only, a minimum
// amount, or a code tied to another customer.
function isStripeRequestError(err) {
  return !!err && (err.type === 'StripeInvalidRequestError' || err.rawType === 'invalid_request_error');
}

async function createSession(params) {
  try {
    return await stripe().checkout.sessions.create(params);
  } catch (err) {
    if (!params.discounts || !isStripeRequestError(err)) throw err;
    console.warn('[pro] checkout refused the shared code; offering the code field instead:', err?.message || err);
    const { discounts, ...rest } = params; // eslint-disable-line no-unused-vars
    return stripe().checkout.sessions.create({ ...rest, allow_promotion_codes: true });
  }
}

// The sentence directly above Stripe's Pay button.
function submitText({ amount, every, tax }) {
  return `Flock Pro renews every ${every} at ${amount}${tax ? ' plus tax' : ''} until you cancel, or at the lower price shown above while a code applies. `
    + `There is no minimum term. Cancel any time in Flock on the web (You, Flock Pro, Cancel subscription) or by emailing social@flockcorp.com, and you keep Pro until the paid ${every} ends. `
    + 'Full refund within 14 days of your first payment.';
}

function createCheckout(user, plan, options = {}) {
  return withCheckoutLock(user && user.id, () => buildCheckout(user, plan, options));
}

async function buildCheckout(user, plan, options = {}) {
  const prices = planPrices();
  const priceId = prices[plan];
  if (!priceId) {
    const err = new Error('That plan is not offered.');
    err.status = 400;
    throw err;
  }
  const customerId = await ensureCustomer(user);
  // Every open session this customer already has is expired before a new one is made, so
  // only the newest can ever be paid.
  await expireOpenSessions(customerId);
  if (await hasLiveSubscription(customerId)) {
    const err = new Error('You already have Flock Pro on the web. Manage it from your account.');
    err.status = 409;
    err.code = 'ALREADY_SUBSCRIBED';
    throw err;
  }
  const price = await describePrice(priceId);
  const every = price.interval === 'year' ? 'year' : 'month';
  const tax = taxEnabled();
  // One trial per customer, ever.
  const trial = trialDays() && !(await hasEverSubscribed(customerId)) ? trialDays() : 0;
  const web = webBase();
  const appUserId = String(user.id);
  const promotionCode = await activePromotionCode(options.code);
  const session = await createSession({
    mode: 'subscription',
    customer: customerId,
    client_reference_id: appUserId,
    line_items: [{ price: priceId, quantity: 1 }],
    metadata: { app_user_id: appUserId, plan },
    subscription_data: {
      metadata: { app_user_id: appUserId, plan },
      ...(trial ? { trial_period_days: trial } : {}),
    },
    automatic_tax: { enabled: tax },
    ...(tax ? { customer_update: { address: 'auto', name: 'auto' }, billing_address_collection: 'required' } : {}),
    // Codes are how Flock gives Pro away (a 100%-off coupon handed to friends and
    // testers).
    ...(promotionCode ? { discounts: [{ promotion_code: promotionCode }] } : { allow_promotion_codes: true }),
    payment_method_collection: trial ? 'always' : 'if_required',
    // The renewal terms sit next to an unchecked box the buyer has to tick, which is what
    // California's automatic renewal law asks of the consent.
    consent_collection: { terms_of_service: 'required' },
    custom_text: {
      terms_of_service_acceptance: {
        message: `I agree that Flock Pro renews every ${every} until I cancel, at ${formatAmount(price)}${tax ? ' plus tax' : ''} or the lower price shown above if a code applies, and to the [Terms](${web}/terms).`,
      },
      submit: { message: submitText({ amount: formatAmount(price), every, tax }) },
    },
    success_url: successUrl(web, options),
    cancel_url: `${web}/pro?checkout=cancelled`,
  });
  return session.url;
}

async function createPortal(userId) {
  const customerId = await customerIdFor(userId);
  if (!customerId) {
    const err = new Error('There is no web subscription on this account.');
    err.status = 404;
    err.code = 'NO_WEB_SUBSCRIPTION';
    throw err;
  }
  const session = await stripe().billingPortal.sessions.create({
    customer: customerId,
    return_url: `${webBase()}/app?pro=manage`,
  });
  return session.url;
}

// After the redirect back from Checkout: prove the session is this account's,
// tell RevenueCat about the subscription, and return what RevenueCat now says.
async function confirmCheckout(userId, sessionId) {
  const session = await stripe().checkout.sessions.retrieve(sessionId);
  const owner = session && session.metadata ? session.metadata.app_user_id : null;
  if (!session || owner !== String(userId)) {
    const err = new Error('That checkout does not belong to this account.');
    err.status = 404;
    throw err;
  }
  if (session.status !== 'complete') return { complete: false };
  const subscriptionId = typeof session.subscription === 'string'
    ? session.subscription
    : session.subscription && session.subscription.id;
  await postStripeReceipt(userId, subscriptionId).catch((err) => {
    console.warn('[pro] RevenueCat receipt post failed:', err?.message || err);
  });
  return { complete: true, session };
}

// The portal stays for a card or an invoice, which is the parent's business when a parent
// paid.
function proSubscriptionsOf(list, userId) {
  const data = list && Array.isArray(list.data) ? list.data : [];
  return data.filter((s) => LIVE_STATUSES.has(s.status) && s.metadata
    && s.metadata.app_user_id === String(userId) && s.metadata.kind !== 'venue');
}

// The end of the period already paid for, as ISO. Newer Stripe API versions
// keep it on the subscription item rather than the subscription.
function periodEndOf(s) {
  if (!s) return null;
  const item = s.items && Array.isArray(s.items.data) ? s.items.data[0] : null;
  const end = s.cancel_at || (item && item.current_period_end) || s.current_period_end || null;
  return Number.isFinite(end) ? new Date(end * 1000).toISOString() : null;
}

function noWebSubscription() {
  const err = new Error('There is no web subscription on this account.');
  err.status = 404;
  err.code = 'NO_WEB_SUBSCRIPTION';
  return err;
}

// For /status: whether the live web subscription is set to end, and when.
async function webSubscriptionState(userId) {
  const customerId = await customerIdFor(userId);
  if (!customerId) return null;
  const list = await stripe().subscriptions.list(
    { customer: customerId, status: 'all', limit: 10 },
    { timeout: 5000, maxNetworkRetries: 0 }
  );
  const subs = proSubscriptionsOf(list, userId);
  if (!subs.length) return null;
  // "Set to end" only when nothing live will renew; otherwise the page offers
  // Cancel, which reaches every one of them.
  return { cancelAtPeriodEnd: subs.every((s) => !!s.cancel_at_period_end), periodEnd: periodEndOf(subs[0]) };
}

async function setCancelAtPeriodEnd(userId, cancel) {
  const customerId = await customerIdFor(userId);
  if (!customerId) throw noWebSubscription();
  const list = await stripe().subscriptions.list({ customer: customerId, status: 'all', limit: 10 });
  const subs = proSubscriptionsOf(list, userId);
  if (!subs.length) throw noWebSubscription();
  let last = null;
  for (const s of subs) {
    last = await stripe().subscriptions.update(s.id, { cancel_at_period_end: !!cancel });
  }
  return { cancelAtPeriodEnd: !!cancel, periodEnd: periodEndOf(last) };
}

const cancelAtPeriodEnd = (userId) => setCancelAtPeriodEnd(userId, true);
const resumeSubscription = (userId) => setCancelAtPeriodEnd(userId, false);

// Deleting the Stripe customer cancels every subscription it holds at once, which is the
// point: a deleted account must never be charged again.
async function closeCustomer(customerId) {
  if (!customerId) return false;
  const client = stripe();
  if (!client) {
    // Deleting it here would leave the card billed with no record of which customer to
    // cancel.
    console.error(`[pro] STRIPE_SECRET_KEY is not set: Stripe customer ${customerId} was NOT cancelled, so the account deletion asking for it is refused. Restore the key, or cancel the customer in the Stripe dashboard.`);
    return false;
  }
  try {
    await client.customers.del(customerId);
  } catch (err) {
    // Already gone at Stripe is the outcome we wanted.
    if (err && (err.code === 'resource_missing' || err.statusCode === 404)) return true;
    throw err;
  }
  return true;
}

// The charge's INVOICE is the one link to the subscription that money paid for, and it
// never changes afterwards.
const idOf = (ref) => (typeof ref === 'string' && ref ? ref : ref && typeof ref.id === 'string' ? ref.id : null);

// Pages of InvoicePayments read for one PaymentIntent, at most.
const MAX_INVOICE_PAYMENT_PAGES = 5;

async function invoicesPaidBy(charge) {
  const legacy = idOf(charge && charge.invoice);
  if (legacy) return [legacy];
  const paymentIntent = idOf(charge && charge.payment_intent);
  if (!paymentIntent) return [];
  const ids = [];
  let after = null;
  for (let page = 0; page < MAX_INVOICE_PAYMENT_PAGES; page += 1) {
    const list = await stripe().invoicePayments.list({
      payment: { type: 'payment_intent', payment_intent: paymentIntent },
      status: 'paid',
      limit: 100,
      ...(after ? { starting_after: after } : {}),
    });
    const data = list && Array.isArray(list.data) ? list.data : [];
    for (const p of data) {
      const invoiceId = idOf(p && p.invoice);
      if (invoiceId && !ids.includes(invoiceId)) ids.push(invoiceId);
    }
    if (!list || !list.has_more || data.length === 0) break;
    after = data[data.length - 1].id;
  }
  return ids;
}

async function subscriptionsFundedBy(chargeOrId) {
  const charge = chargeOrId && typeof chargeOrId === 'object' ? chargeOrId : await stripe().charges.retrieve(chargeOrId);
  const customerId = idOf(charge && charge.customer);
  const funded = [];
  for (const invoiceId of await invoicesPaidBy(charge)) {
    const invoice = await stripe().invoices.retrieve(invoiceId);
    const details = invoice && invoice.parent ? invoice.parent.subscription_details : null;
    const subscriptionId = idOf(details && details.subscription) || idOf(invoice && invoice.subscription);
    if (subscriptionId && !funded.some((f) => f.subscriptionId === subscriptionId)) funded.push({ invoiceId, subscriptionId, invoice });
  }
  return { charge, customerId, funded };
}

// What ended a subscription early, recorded once per cause and source (migration 118).
const ENDINGS_FOR_SOURCE_SQL = 'SELECT stripe_subscription_id, stripe_invoice_id FROM stripe_subscription_endings WHERE cause = $1::text AND source_id = $2::text ORDER BY id';
const RECORD_ENDING_SQL = `INSERT INTO stripe_subscription_endings (cause, source_id, stripe_subscription_id, stripe_invoice_id, stripe_charge_id)
  VALUES ($1::text, $2::text, $3::text, $4::text, $5::text)
  ON CONFLICT (cause, source_id, stripe_subscription_id) DO NOTHING`;

async function endingsRecordedFor(cause, sourceId) {
  const r = await pool.query(ENDINGS_FOR_SOURCE_SQL, [cause, sourceId]);
  return r && Array.isArray(r.rows) ? r.rows : [];
}

function recordEnding({ cause, sourceId, subscriptionId, invoiceId = null, chargeId = null }) {
  return pool.query(RECORD_ENDING_SQL, [cause, sourceId, subscriptionId, invoiceId, chargeId]);
}

// Ours: made by this server for a Pro account (app_user_id) or for a venue
// (kind=venue). A subscription made by hand for something else is not.
const isOurSubscription = (s) => !!(s && s.metadata && (s.metadata.app_user_id || s.metadata.kind === 'venue'));

// A dispute takes the money back by force, and without this the subscription it paid for
// ran on to the end of its period, a year on the yearly plan.
async function cancelDisputedSubscriptions(dispute) {
  const disputeId = dispute && typeof dispute.id === 'string' && dispute.id ? dispute.id : null;
  const chargeId = idOf(dispute && dispute.charge);
  if (!chargeId) return { ignored: 'no_charge' };
  const recorded = disputeId ? await endingsRecordedFor('dispute', disputeId) : [];
  let targets = recorded.map((r) => ({ subscriptionId: r.stripe_subscription_id, invoiceId: r.stripe_invoice_id }));
  if (targets.length === 0) {
    const { customerId, funded } = await subscriptionsFundedBy(chargeId);
    if (!customerId) return { ignored: 'no_customer' };
    if (funded.length === 0) return { ignored: 'no_subscription' };
    targets = funded;
  }
  const ended = [];
  let cancelled = 0;
  for (const t of targets) {
    const sub = await stripe().subscriptions.retrieve(t.subscriptionId);
    if (!isOurSubscription(sub)) continue;
    // Recorded before the cancel, so a cancel that fails (the webhook then answers 500
    // and Stripe sends the dispute again) is retried on this subscription and no other.
    if (disputeId) await recordEnding({ cause: 'dispute', sourceId: disputeId, subscriptionId: sub.id, invoiceId: t.invoiceId, chargeId });
    ended.push(sub.id);
    if (!LIVE_STATUSES.has(sub.status)) continue;
    await stripe().subscriptions.cancel(sub.id, {}, { idempotencyKey: `flock-dispute-cancel-${sub.id}` });
    cancelled += 1;
  }
  if (ended.length === 0) return { ignored: 'not_ours' };
  return { cancelled, subscriptions: ended };
}

module.exports = {
  webCheckout,
  planPrices,
  describePrice,
  formatAmount,
  trialDays,
  taxEnabled,
  fetchProActive,
  postStripeReceipt,
  createCheckout,
  cancelDisputedSubscriptions,
  subscriptionsFundedBy,
  endingsRecordedFor,
  recordEnding,
  cancelAtPeriodEnd,
  resumeSubscription,
  webSubscriptionState,
  createPortal,
  confirmCheckout,
  closeCustomer,
  customerIdFor,
  hasEverSubscribed,
  sandboxAllowed,
  constructWebhookEvent,
  stripeWebhookConfigured: () => !!stripeWebhookSecret(),
  stripeWebhookSecretProblem,
  stripeWebhookSetupProblems,
  stripeConfigured,
  // The one Stripe client, shared with services/venueBilling.js (Roost), so
  // both products use the same key and the same retry and timeout settings.
  stripeClient: stripe,
  // The per-account checkout queue, shared with Roost for the same reason:
  // two interleaved builds can each leave a payable session.
  withCheckoutLock,
  holdCheckoutLock,
  webBase,
  revenueCatApiConfigured,
  PRO_ENTITLEMENT,
  // Tests only.
  __test: { LIVE_STATUSES, successUrl, submitText, PROMO_CODE_RE, everSubscribed, resetStripe: () => { stripeClient = null; stripeKeySeen = null; priceCache.clear(); everSubscribed.clear(); } },
};
