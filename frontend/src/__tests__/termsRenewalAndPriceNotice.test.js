/**
 * WHAT THE TERMS PROMISE ABOUT RENEWALS AND PRICE CHANGES, AND WHAT BACKS IT.
 *
 * Terms 9.6 (Roost) and 10.2 (Flock Pro on flockcorp.com) said "Before a
 * yearly plan renews, we email you" and "we email you at least 30 days before
 * a new price applies". Nothing in this repo sends either email:
 *
 *   - the renewal reminder is Stripe's own ("Send emails about upcoming
 *     renewals" in the Stripe account, 30 days ahead), so the Terms name Stripe
 *     as the sender, and the note in TermsOfService.js says the sentence goes
 *     if that setting is ever switched off;
 *   - no code can change the price of a plan somebody already has: Stripe
 *     charges each subscription the price it was created with, and the only
 *     change the backend ever makes to a live subscription is
 *     cancel_at_period_end. So the price line is written as the condition it
 *     is (a new price applies only after the email), not as a sender that runs.
 *
 * The pins below fail when either fact moves: a sender of our own for the
 * reminder, or code that moves a subscription to a new price, means these
 * sentences have to be read again. api/marketing-page.js mirrors the rendered
 * Terms and aiCrawlerSurface.test.js holds the two equal.
 *
 * Also here, two comment-only items from the same review: the homepage's
 * free crowd line is for the public, whatever the review list meters, and
 * says so; and CreateScreen.js describes its rebuild instead of quoting the
 * TestFlight report that asked for it.
 */
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(REPO, ...p), 'utf8').replace(/\r\n/g, '\n');
const TERMS = read('frontend', 'src', 'website', 'TermsOfService.js');
const MIRROR = read('frontend', 'api', 'marketing-page.js');

describe('the renewal reminder names the sender that exists', () => {
  test('9.6 and 10.2 both say Stripe sends it, and neither says we do', () => {
    const says = TERMS.match(/Before a yearly plan renews, Stripe emails you a reminder on our behalf\./g) || [];
    expect(says).toHaveLength(2);
    expect(TERMS).not.toMatch(/Before a yearly plan renews, we email you/);
    expect(MIRROR).not.toMatch(/Before a yearly plan renews, we email you/);
  });

  test('the note names the Stripe setting and what happens if it is switched off', () => {
    expect(TERMS).toMatch(/"Send emails about\s+upcoming renewals" in the Stripe account's billing settings/);
    expect(TERMS).toMatch(/if that setting is ever switched\s+off the sentence comes\s+out with it/);
  });

  test('no reminder sender of our own exists; if one is added, reread these lines', () => {
    const webhook = read('backend', 'routes', 'stripeWebhook.js');
    expect(webhook).not.toMatch(/invoice\.upcoming/);
  });
});

describe('the price-change line is a condition, not a sender', () => {
  test('both sections say a new price applies only after the email', () => {
    expect(TERMS).toContain('A new price applies to your plan only after we have emailed the address on the venue account about it, at least 30 days ahead, and you can cancel before it does.');
    expect(TERMS).toContain('a new price applies to your plan only after we have emailed you about it, at least 30 days ahead, and you can cancel before it does.');
    expect(TERMS).not.toMatch(/we email you at least 30 days before a new price applies/i);
  });

  test('the only change the backend makes to a live subscription is cancel_at_period_end', () => {
    const services = ['proBilling.js', 'venueBilling.js'].map((f) => read('backend', 'services', f)).join('\n');
    const updates = services.match(/subscriptions\.update\([^)]*\)/g) || [];
    expect(updates.length).toBeGreaterThan(0);
    for (const call of updates) expect(call).toMatch(/cancel_at_period_end/);
    expect(services).not.toMatch(/subscriptionSchedules|subscription_schedule/);
  });

  test('the Terms carry the new effective date, and so does the mirror', () => {
    // Moved on again to September 27, when section 12 gained the one plan an
    // account deletion hands on instead of deleting. The mirror moves with it.
    // September 27: 9.6 renamed "the Monday digest" to "the Monday email", the
    // name the dashboard's switch uses. October 6: 9.4 no longer calls the
    // crowd model the one "that serves every venue" (production serves each
    // venue's own curve; the model is trained on every venue). Later that
    // day 7 stopped saying a venue's own reading adjusts the estimate (it
    // replaces it) and 9.5 stopped crediting the dashboard to "our model",
    // under the same date. October 18: section 1 says sign-up on the
    // website asks for a year of birth and the iPhone app asks for none
    // (App Review, 5.1.1(v)). October 29: section 5 names the You tab for
    // blocked accounts, and 7 says Roost lists its sources, with their dates,
    // at the end of an answer. November 26: 7 says the crowd model makes the
    // number and busyness collection ended on November 25, and 14 says Flock
    // is free to use instead of "free today". November 28: 7 no longer says a
    // collected reading can adjust an estimate for four weeks, since the label
    // quarantine keeps the provider's generated readings of 23 October to 25
    // November out of every estimate. A later change to the words moves it
    // again.
    expect(TERMS).toContain("const EFFECTIVE_DATE = 'November 28, 2026';");
    const terms = MIRROR.slice(MIRROR.indexOf('  terms: ['));
    expect(terms).toContain('["p", "Effective November 28, 2026"],');
    const flat = (s) => s.replace(/\s+/g, ' ');
    for (const copy of [flat(TERMS), terms]) {
      expect(copy).toContain("since November 28, 2026 no reading we collected adjusts a venue's estimate.");
      expect(copy).not.toMatch(/can still adjust a venue's estimate for up to four weeks/);
    }
  });
});

describe('where Flock Pro is sold', () => {
  // No iOS build sells Flock Pro (the App Store one is built with
  // REACT_APP_PURCHASES=off), so the Terms no longer say it can be bought in
  // the app. The App Store terms in 10.1 stay whole, for a version that does.
  const BOTH = [['Terms', TERMS], ['mirror', MIRROR]];

  test('neither copy says Pro can be bought in the iOS app today', () => {
    for (const [, text] of BOTH) {
      expect(text).not.toMatch(/Buy it in the iOS app and you cancel through Apple/);
      expect(text).not.toMatch(/Flock Pro can be bought in two places/);
      expect(text).toContain('The iOS app does not currently sell it; if a version of the app does, a subscription bought there is cancelled through Apple.');
      expect(text).toContain('Flock Pro is sold on flockcorp.com, under 10.2. The iOS app does not currently sell it. If a version of the app offers it, 10.1 sets out how a subscription bought there works.');
      expect(text).toContain('10.1 If bought in the iOS app');
    }
  });

  test('every App Store disclosure in 10.1 is still there', () => {
    for (const [, text] of BOTH) {
      expect(text).toMatch(/renews automatically at the end of each term at the then-current price/);
      expect(text).toMatch(/you manage and cancel the subscription in your Apple ID settings, not in Flock/);
      expect(text).toMatch(/handled by Apple under its own policies/);
      expect(text).toMatch(/Deleting your Flock account does not cancel a store subscription\./);
    }
  });
});

describe('the homepage speaks to the public', () => {
  test('its free crowd line says why the review list does not change it', () => {
    const landing = read('frontend', 'src', 'website', 'LandingPage.js');
    // The line without an offer names no allowance (2026-11-13): it is also
    // what shows while the offer loads and what crawlers get, with Pro on sale.
    const at = landing.indexOf("<li>{proOffer ? 'Crowd levels for 30 venues a month' : 'Crowd levels'}</li>");
    expect(at).toBeGreaterThan(-1);
    const note = landing.slice(landing.lastIndexOf('{/*', at), at);
    expect(note).toMatch(/PAYWALL_PREVIEW_USER_IDS/);
    expect(note).toMatch(/\/api\/pro-offer is asked without an account and answers for\s+the public/);
  });
});

describe('source comments describe changes instead of quoting the people who asked', () => {
  test('CreateScreen.js no longer quotes the TestFlight report', () => {
    const create = read('frontend', 'src', 'screens', 'CreateScreen.js');
    expect(create).not.toMatch(/TestFlight report: "/);
    expect(create).toMatch(/rebuilt after a TestFlight report, to be more\s+\* detailed and better looking/);
  });
});
