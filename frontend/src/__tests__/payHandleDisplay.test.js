/** The pay surface — one plain link to their handle, or a bird saying there isn't one. */

const fs = require('fs');
const path = require('path');
const React = require('react');
const { render } = require('@testing-library/react');
const { BirdieStill } = require('../components/ui/BirdieBird');

const REPO = path.resolve(__dirname, '..', '..', '..');
// Normalised to LF: these files are CRLF on disk, and a multi-line assertion
// written with \n would pass on one checkout convention and fail on the other.
const readSource = (...p) =>
  fs.readFileSync(path.join(REPO, ...p), 'utf8').replace(/\r\n/g, '\n');

// paymentRoutes, evaluated below, is module scope in App.js and stayed there.
const APP = readSource('frontend', 'src', 'App.js')
  + readSource('frontend', 'src', 'screens', 'ChatDetail.js')
  + readSource('frontend', 'src', 'screens', 'ProfileSettings.js')
  + readSource('frontend', 'src', 'components', 'PaymentSheets.js');
const BILLING = readSource('backend', 'routes', 'billing.js');

// The region under test: the pay sheet, from its own comment header to the start of the
// fallback sheet that follows it.
const REGION_START = '{/* The pay surface.';
const REGION_END = '{/* The wallet app never came to the foreground';

const slice = (from, to) => {
  const a = APP.indexOf(from);
  const b = APP.indexOf(to, a + 1);
  expect(a).toBeGreaterThan(-1);
  expect(b).toBeGreaterThan(a);
  return APP.slice(a, b);
};

const PAY_SHEET = slice(REGION_START, REGION_END);

// The Settle Up handler, from its declaration to its own catch.
const SETTLE_UP = slice(
  'const startSettleUp = async () => {',
  'Could not load payment links.'
);

const count = (src, re) => (src.match(re) || []).length;

// paymentRoutes, lifted out of App.js and evaluated, so "the audited href" is a value
// this file can check rather than a variable name it trusts.
function skipInert(source, i) {
  const ch = source[i];
  const next = source[i + 1];
  if (ch === '/' && next === '/') {
    const end = source.indexOf('\n', i);
    return end === -1 ? source.length : end;
  }
  if (ch === '/' && next === '*') {
    const end = source.indexOf('*/', i + 2);
    return end === -1 ? source.length : end + 2;
  }
  if (ch === "'" || ch === '"' || ch === '`') {
    let j = i + 1;
    while (j < source.length) {
      if (source[j] === '\\') { j += 2; continue; }
      if (source[j] === ch) return j + 1;
      j += 1;
    }
    return source.length;
  }
  return i;
}

function extractDeclaration(source, name) {
  const start = source.search(new RegExp(`^const ${name} = `, 'm'));
  expect(start).toBeGreaterThan(-1);
  let i = source.indexOf('=', start) + 1;
  let depth = 0;
  while (i < source.length) {
    const skipped = skipInert(source, i);
    if (skipped !== i) { i = skipped; continue; }
    const ch = source[i];
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
    else if (ch === ';' && depth === 0) return source.slice(start, i + 1);
    i += 1;
  }
  throw new Error(`unterminated declaration for ${name}`);
}

const { paymentRoutes } = new Function(
  `${extractDeclaration(APP, 'paymentRoutes')}\nreturn { paymentRoutes };`
)();

// The two shapes billing.js builds for a wallet, and the one it builds for
// Zelle. Split so this file never spells a custom scheme literal.
const SCHEME = (name) => `${name}:${'//'}pay?amount=12.50`;
const VENMO = { method: 'venmo', label: 'Venmo', handle: '@ben', deepLink: SCHEME('venmo'), webLink: 'https://venmo.com/ben?txn=pay' };
const CASHAPP = { method: 'cashapp', label: 'Cash App', handle: '$ben', deepLink: SCHEME('cashapp'), webLink: 'https://cash.app/$ben/12.5' };
const ZELLE = { method: 'zelle', label: 'Zelle', handle: 'ben@example.com', deepLink: null, webLink: null, instructions: 'Open your banking app and send $12.50 to ben@example.com via Zelle' };

describe('a payee with a handle gets a plain link to it', () => {
  test('the value bound to that href IS the audited web route', () => {
    // `r` is `paymentRoutes(m)` in the row, so this is the real derivation
    // rather than a name this test hoped meant the right thing.
    expect(PAY_SHEET).toMatch(/const r = paymentRoutes\(m\);/);
    for (const m of [VENMO, CASHAPP]) {
      expect(paymentRoutes(m).webUrl).toBe(m.webLink);
    }
  });

  test('a method with no destination is a button, never an anchor with a dead href', () => {
    // Zelle. deepLink and webLink are null on purpose, so there is nothing to
    // put in an href; it opens the instructions sheet instead.
    expect(paymentRoutes(ZELLE).webUrl).toBeNull();
    expect(paymentRoutes(ZELLE).actionable).toBe(true);
    expect(PAY_SHEET).toMatch(/return r\.webUrl \? \(/);
    expect(PAY_SHEET).toMatch(/<button className="hit44" type="button" key=\{m\.method\}/);
    expect(PAY_SHEET).toMatch(/`Pay with \$\{m\.label\}`/);
    // And it is not underlined, because an underline that opens no page is a
    // link that lies about where it goes.
    expect(PAY_SHEET).toMatch(/textDecoration: r\.webUrl \? 'underline' : 'none'/);
  });
});

describe('the link behaviour is the audited one, unchanged', () => {
  test('the anchor suppresses its own navigation so the deep link goes first', () => {
    // Without this the browser follows the href AND the handler opens the
    // wallet, which is two payments' worth of surface for one tap.
    expect(PAY_SHEET).toMatch(/e\.preventDefault\(\);\n\s+startPaymentHandoff\(m, paymentOptions\);/);
  });
});

describe('a payee with nothing saved gets a bird and a plain sentence', () => {
  test('that bird really is decorative and really does reserve its box', () => {
    const { container } = render(React.createElement(BirdieStill, { size: 64 }));
    const wrap = container.firstChild;
    expect(wrap.getAttribute('aria-hidden')).toBe('true');
    expect(wrap.style.width).toBe('64px');
    expect(wrap.style.height).toBe('64px');
    const imgs = [...container.querySelectorAll('img')];
    expect(imgs.length).toBeGreaterThan(0);
    for (const img of imgs) expect(img.getAttribute('alt')).toBe('');
  });
});

describe('tapping Settle Up opens the sheet instead of settling anything', () => {
  test('the handler no longer marks the debt paid by itself', () => {
    // The old zero-handle branch called settleShare here, so a payee with no handles
    // turned "Settle Up" into "record this as paid", with no payment and no confirmation.
    expect(SETTLE_UP).not.toMatch(/settleShare\(/);
    expect(SETTLE_UP).not.toMatch(/Marked as settled/);
  });

  test('it opens the one sheet for every payee, however many handles they saved', () => {
    expect(SETTLE_UP).toMatch(/const result = await getPaymentLinks\(selectedFlockId\);/);
    expect(SETTLE_UP).toMatch(/setPaymentOptions\(\{ \.\.\.result, methods \}\);/);
    expect(SETTLE_UP).toMatch(/setShowPaymentPicker\(true\);/);
    expect(count(SETTLE_UP, /setShowPaymentPicker\(true\)/g)).toBe(1);
  });

  test('rendered while loading: grey shapes and a Close, and no claim about the payee', () => {
    const PaymentSheets = require('../components/PaymentSheets').default;
    const close = jest.fn();
    const sheet = (paymentOptions) => render(React.createElement(PaymentSheets, {
      showPaymentPicker: true,
      setShowPaymentPicker: close,
      paymentOptions,
      paymentFallback: null,
      setPaymentFallback: jest.fn(),
      startPaymentHandoff: jest.fn(),
      showToast: jest.fn(),
      colors: { navy: '#16283d' },
      styles: { gradientButton: {} },
      DialogBehavior: () => null,
      paymentRoutes: () => ({ webUrl: null }),
      paymentWebHost: () => null,
      openExternal: jest.fn(),
    }));
    const loading = sheet({ loading: true, methods: [] });
    const text = loading.container.textContent;
    expect(text).toContain('Loading the ways to pay.');
    expect(text).not.toMatch(/has not added|Pay them|\$0\.00/);
    expect(loading.container.querySelectorAll('.skeleton').length).toBeGreaterThan(0);
    // The grey rows are the busy part and the sentence sits beside them, not inside
    // (components/ui/Skeleton.js SkeletonStatus says why); Close is in no busy element.
    const line = loading.getByRole('status');
    expect(line.textContent).toBe('Loading the ways to pay.');
    expect(line.closest('[aria-busy="true"]')).toBeNull();
    for (const shape of loading.container.querySelectorAll('.skeleton')) expect(shape.closest('[aria-busy="true"]')).not.toBeNull();
    expect(loading.getByText('Close').closest('[aria-busy="true"]')).toBeNull();
    loading.getByText('Close').click();
    expect(close).toHaveBeenCalledWith(false);
    loading.unmount();
    // The answer replaces the shapes with the payee, the amount and the rows.
    const ready = sheet({ payTo: 'Ava', amount: 12.5, note: 'Friday', methods: [{ method: 'zelle', label: 'Zelle', handle: 'ava@example.com' }] });
    expect(ready.container.querySelectorAll('.skeleton').length).toBe(0);
    expect(ready.container.textContent).toContain('Pay Ava');
    expect(ready.container.textContent).toContain('$12.50');
    expect(ready.container.textContent).toContain('Pay with Zelle');
  });

  test('methods that could do nothing when tapped are still filtered out first', () => {
    expect(SETTLE_UP).toMatch(/\.filter\(\(m\) => paymentRoutes\(m\)\.actionable\)/);
    expect(paymentRoutes({ method: 'venmo', deepLink: null, webLink: null }).actionable).toBe(false);
  });

  test('marking it paid by hand is still there, as a deliberate separate tap', () => {
    expect(APP).toContain('Mark as Paid (cash or other)');
    const manual = APP.slice(APP.indexOf('Mark as Paid (cash or other)') - 1400, APP.indexOf('Mark as Paid (cash or other)'));
    expect(manual).toMatch(/await settleShare\(selectedFlockId\);/);
  });
});

describe('a saved-but-empty handle is not a handle', () => {
  test('the route never builds a method for one', () => {
    for (const column of ['venmo_username', 'cashapp_cashtag', 'zelle_identifier']) {
      expect(BILLING).toMatch(new RegExp(`if \\(payer\\.${column}\\) \\{`));
    }
  });

  test('and the sheet refuses to print a handle line with nothing readable in it', () => {
    expect(PAY_SHEET).toMatch(/const readableHandle = \(h\) => \{/);
    expect(PAY_SHEET).toMatch(/return \/\[a-zA-Z0-9\]\/\.test\(t\) \? t : null;/);
    expect(PAY_SHEET).toMatch(/const handle = readableHandle\(m\.handle\);/);
    // The row survives it: the label still names the wallet, so the link is
    // never a naked chevron.
    expect(PAY_SHEET).toMatch(/\{handle && \(/);
  });

  test('and the one field that could store whitespace now trims it', () => {
    expect(APP).toMatch(
      /aria-label="Zelle email or phone number"[\s\S]{0,220}transform=\{\(v\) => v\.trim\(\)\.slice\(0, 255\)\}/
    );
    expect(APP).toMatch(/aria-label="Venmo username"[\s\S]{0,220}replace\(\/\[\^a-zA-Z0-9_-\]\/g, ''\)/);
  });
});
