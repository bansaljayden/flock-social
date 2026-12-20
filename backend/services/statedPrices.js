'use strict';
// This file is the list of those places.

// product: 'pro' (Flock Pro) or 'roost' (the venue plan).
const STATED_PRICES = [
  {
    id: 'pro-monthly-paywall-doc',
    product: 'pro',
    plan: 'monthly',
    usd: 3.99,
    file: 'PAYWALL.md',
    // The operator's working notes, kept out of the repository: checked
    // wherever the file exists, skipped in a checkout that does not have it.
    private: true,
    what: 'the settled Flock Pro prices',
    kind: 'doc',
    pattern: 'Prices are settled: \\$([\\d.]+) a month, \\$([\\d.]+) a year',
    group: 1,
  },
  {
    id: 'pro-yearly-paywall-doc',
    product: 'pro',
    plan: 'yearly',
    usd: 29.99,
    file: 'PAYWALL.md',
    // The operator's working notes, kept out of the repository: checked
    // wherever the file exists, skipped in a checkout that does not have it.
    private: true,
    what: 'the settled Flock Pro prices',
    kind: 'doc',
    pattern: 'Prices are settled: \\$([\\d.]+) a month, \\$([\\d.]+) a year',
    group: 2,
  },
  {
    id: 'pro-monthly-projections',
    product: 'pro',
    plan: 'monthly',
    usd: 3.99,
    file: 'frontend/src/screens/RevenueScreen.js',
    what: 'PRO_MONTHLY_USD, the break-even on the Projections tab',
    kind: 'code',
    pattern: 'const PRO_MONTHLY_USD = ([\\d.]+);',
    group: 1,
  },
  {
    id: 'roost-monthly-admin',
    product: 'roost',
    plan: 'monthly',
    usd: 99,
    file: 'backend/routes/admin.js',
    what: 'VENUE_PRICE_USD, the cost panel and the venue unit economics',
    kind: 'code',
    runtime: 'VENUE_PRICE_USD',
    pattern: 'const VENUE_PRICE_USD = (\\d+);',
    group: 1,
  },
  {
    id: 'roost-monthly-app',
    product: 'roost',
    plan: 'monthly',
    usd: 99,
    file: 'frontend/src/App.js',
    what: 'VENUE_PLAN_PRICE.pro, the Roost price the plan sheet and every lock fall back to',
    kind: 'code',
    pattern: 'const VENUE_PLAN_PRICE = \\{\\s*pro:\\s*(\\d+)\\s*\\};',
    group: 1,
  },
  {
    id: 'roost-monthly-terms',
    product: 'roost',
    plan: 'monthly',
    usd: 99,
    file: 'frontend/src/website/TermsOfService.js',
    what: 'Terms 9.6, the published venue price',
    kind: 'legal',
    pattern: '\\$(\\d+) a month, or \\$([\\d,]+) a year, per location',
    group: 1,
  },
  {
    id: 'roost-yearly-terms',
    product: 'roost',
    plan: 'yearly',
    usd: 990,
    file: 'frontend/src/website/TermsOfService.js',
    what: 'Terms 9.6, the published venue price',
    kind: 'legal',
    pattern: '\\$(\\d+) a month, or \\$([\\d,]+) a year, per location',
    group: 2,
  },
  // The same Terms text again, in the static page served to AI crawlers
  // (frontend/api/marketing-page.js).
  {
    id: 'roost-monthly-terms-served',
    product: 'roost',
    plan: 'monthly',
    usd: 99,
    file: 'frontend/api/marketing-page.js',
    what: 'Terms 9.6 in the server-rendered marketing page',
    kind: 'legal',
    pattern: '\\$(\\d+) a month, or \\$([\\d,]+) a year, per location',
    group: 1,
  },
  {
    id: 'roost-yearly-terms-served',
    product: 'roost',
    plan: 'yearly',
    usd: 990,
    file: 'frontend/api/marketing-page.js',
    what: 'Terms 9.6 in the server-rendered marketing page',
    kind: 'legal',
    pattern: '\\$(\\d+) a month, or \\$([\\d,]+) a year, per location',
    group: 2,
  },
  {
    id: 'roost-founding-env-doc',
    product: 'roost',
    plan: 'founding',
    usd: 59,
    file: 'backend/.env.example',
    what: 'STRIPE_PRICE_ROOST_FOUNDING, the founding-cohort rate sold by hand',
    kind: 'doc',
    pattern: 'The founding-cohort Roost price \\(\\$(\\d+)\\/month',
    group: 1,
  },
  // The crawler summary AI answer engines read (frontend/public/llms.txt).
  {
    id: 'roost-monthly-llms',
    product: 'roost',
    plan: 'monthly',
    usd: 99,
    file: 'frontend/public/llms.txt',
    what: 'the Roost price in the crawler summary',
    kind: 'public',
    pattern: 'Roost, the venue plan, is \\$(\\d+)\\s+a\\s+month\\s+or\\s+\\$([\\d,]+)\\s+a\\s+year\\s+per\\s+location',
    group: 1,
  },
  {
    id: 'roost-yearly-llms',
    product: 'roost',
    plan: 'yearly',
    usd: 990,
    file: 'frontend/public/llms.txt',
    what: 'the Roost price in the crawler summary',
    kind: 'public',
    pattern: 'Roost, the venue plan, is \\$(\\d+)\\s+a\\s+month\\s+or\\s+\\$([\\d,]+)\\s+a\\s+year\\s+per\\s+location',
    group: 2,
  },
  {
    id: 'roost-monthly-notice-email',
    product: 'roost',
    plan: 'monthly',
    usd: 99,
    file: 'backend/templates/roostNoticeEmail.js',
    what: 'ROOST_MONTHLY_USD, the price the Roost notice email names',
    kind: 'email',
    pattern: 'const ROOST_MONTHLY_USD = (\\d+);',
    group: 1,
  },
  {
    id: 'roost-yearly-notice-email',
    product: 'roost',
    plan: 'yearly',
    usd: 990,
    file: 'backend/templates/roostNoticeEmail.js',
    what: 'ROOST_YEARLY_USD, the price the Roost notice email names',
    kind: 'email',
    pattern: 'const ROOST_YEARLY_USD = (\\d+);',
    group: 1,
  },
  // The public docs (HOW-IT-WORKS.md and MONEY-MODEL.md ship to the repository).
  {
    id: 'roost-monthly-readme',
    product: 'roost',
    plan: 'monthly',
    usd: 99,
    file: 'HOW-IT-WORKS.md',
    what: 'the venue price in the repo docs table',
    kind: 'doc',
    pattern: 'Roost at \\$(\\d+)/month or \\$([\\d,]+)/year per location',
    group: 1,
  },
  {
    id: 'roost-yearly-readme',
    product: 'roost',
    plan: 'yearly',
    usd: 990,
    file: 'HOW-IT-WORKS.md',
    what: 'the venue price in the repo docs table',
    kind: 'doc',
    pattern: 'Roost at \\$(\\d+)/month or \\$([\\d,]+)/year per location',
    group: 2,
  },
  {
    id: 'pro-monthly-money-model',
    product: 'pro',
    plan: 'monthly',
    usd: 3.99,
    file: 'notes/MONEY-MODEL.md',
    what: 'the Flock Pro price in the public money model',
    kind: 'doc',
    pattern: 'Flock Pro costs \\$([\\d.]+) a month or \\$([\\d.]+) a year',
    group: 1,
  },
  {
    id: 'pro-yearly-money-model',
    product: 'pro',
    plan: 'yearly',
    usd: 29.99,
    file: 'notes/MONEY-MODEL.md',
    what: 'the Flock Pro price in the public money model',
    kind: 'doc',
    pattern: 'Flock Pro costs \\$([\\d.]+) a month or \\$([\\d.]+) a year',
    group: 2,
  },
  {
    id: 'roost-monthly-money-model',
    product: 'roost',
    plan: 'monthly',
    usd: 99,
    file: 'notes/MONEY-MODEL.md',
    what: 'the Roost price in the public money model',
    kind: 'doc',
    pattern: 'Roost costs\\s+\\$(\\d+) a month or \\$([\\d,]+) a year\\s+per location',
    group: 1,
  },
  {
    id: 'roost-yearly-money-model',
    product: 'roost',
    plan: 'yearly',
    usd: 990,
    file: 'notes/MONEY-MODEL.md',
    what: 'the Roost price in the public money model',
    kind: 'doc',
    pattern: 'Roost costs\\s+\\$(\\d+) a month or \\$([\\d,]+) a year\\s+per location',
    group: 2,
  },
  // Each offer states its price twice, as the offer and as its unit price; the pattern
  // matches only when the two agree (\\2 repeats the first).
  {
    id: 'pro-monthly-structured-data',
    product: 'pro',
    plan: 'monthly',
    usd: 3.99,
    file: 'frontend/public/index.html',
    what: 'the Flock Pro monthly offer in the site\'s structured data',
    kind: 'public',
    pattern: '"name": "Flock Pro, monthly",\\s+"price": "(([\\d.]+))",\\s+"priceCurrency": "USD",\\s+'
      + '"priceSpecification": \\{\\s+"@type": "UnitPriceSpecification",\\s+"price": "\\2"',
    group: 1,
  },
  {
    id: 'pro-yearly-structured-data',
    product: 'pro',
    plan: 'yearly',
    usd: 29.99,
    file: 'frontend/public/index.html',
    what: 'the Flock Pro yearly offer in the site\'s structured data',
    kind: 'public',
    pattern: '"name": "Flock Pro, yearly",\\s+"price": "(([\\d.]+))",\\s+"priceCurrency": "USD",\\s+'
      + '"priceSpecification": \\{\\s+"@type": "UnitPriceSpecification",\\s+"price": "\\2"',
    group: 1,
  },
];

// A trial is not a Stripe price, so the hub has nothing in Stripe to set these beside:
// checkout takes its trial from TRIAL_DAYS in backend/services/venueBilling.js.
const STATED_TRIALS = [
  {
    id: 'roost-trial-notice-email',
    product: 'roost',
    days: 14,
    file: 'backend/templates/roostNoticeEmail.js',
    what: 'ROOST_TRIAL_DAYS, the trial the Roost notice email names',
    pattern: 'const ROOST_TRIAL_DAYS = (\\d+);',
    group: 1,
  },
  {
    id: 'roost-trial-llms',
    product: 'roost',
    days: 14,
    file: 'frontend/public/llms.txt',
    what: 'the Roost trial in the crawler summary',
    pattern: 'with a (\\d+)-day free\\s+trial',
    group: 1,
  },
  {
    id: 'roost-trial-terms-served',
    product: 'roost',
    days: 14,
    file: 'frontend/api/marketing-page.js',
    what: 'Terms 9.6 in the server-rendered marketing page',
    pattern: 'New subscribers get (\\d+) days free, once per venue',
    group: 1,
  },
  {
    id: 'roost-trial-readme',
    product: 'roost',
    days: 14,
    file: 'HOW-IT-WORKS.md',
    what: 'the venue trial in the repo docs table',
    pattern: 'per location with a (\\d+)-day trial',
    group: 1,
  },
  {
    id: 'roost-trial-money-model',
    product: 'roost',
    days: 14,
    file: 'notes/MONEY-MODEL.md',
    what: 'the Roost trial in the public money model',
    pattern: 'per location, with a (\\d+)-day free trial',
    group: 1,
  },
];

// A stated price whose product and plan have no entry here reads as "nothing in Stripe
// sells it".
const PRICE_ENV = {
  pro: { monthly: 'STRIPE_PRICE_PRO_MONTHLY', yearly: 'STRIPE_PRICE_PRO_YEARLY' },
  roost: {
    monthly: 'STRIPE_PRICE_ROOST_MONTHLY',
    yearly: 'STRIPE_PRICE_ROOST_YEARLY',
    founding: 'STRIPE_PRICE_ROOST_FOUNDING',
  },
};

// Used to read an App Store purchase's plan and to check the current offering points each
// package at the right product.
const APP_STORE_PRODUCTS = {
  flock_pro_monthly: { plan: 'monthly', packageKey: '$rc_monthly', duration: 'P1M' },
  flock_pro_yearly: { plan: 'yearly', packageKey: '$rc_annual', duration: 'P1Y' },
};

const PRODUCT_LABEL = {
  pro: 'Flock Pro',
  roost: 'Roost',
};

// How often each plan bills, for comparing a stated price with a Stripe
// price's own interval.
const PLAN_INTERVAL = { monthly: 'month', yearly: 'year', founding: 'month' };

module.exports = {
  STATED_PRICES,
  STATED_TRIALS,
  PRICE_ENV,
  APP_STORE_PRODUCTS,
  PRODUCT_LABEL,
  PLAN_INTERVAL,
};
