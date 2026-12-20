// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');

const { analyticsEnvAllowed } = require('../routes/ai').__testables;

test('only production reports, and the suite never does', () => {
  assert.strictEqual(analyticsEnvAllowed({ NODE_ENV: 'production' }), true);

  // The three ways a developer's shell actually looks.
  assert.strictEqual(analyticsEnvAllowed({}), false);
  assert.strictEqual(analyticsEnvAllowed({ NODE_ENV: 'development' }), false);
  assert.strictEqual(analyticsEnvAllowed({ NODE_ENV: 'staging' }), false);

  // node --test, which additionally must never open the client's background
  // flush timer: it holds the event loop and the run never ends.
  assert.strictEqual(analyticsEnvAllowed({ NODE_ENV: 'test' }), false);
});

test('the local opt-in works, and cannot be switched on by the test suite', () => {
  assert.strictEqual(analyticsEnvAllowed({ POSTHOG_ALLOW_LOCAL: 'true' }), true);
  assert.strictEqual(
    analyticsEnvAllowed({ NODE_ENV: 'development', POSTHOG_ALLOW_LOCAL: 'true' }),
    true,
  );

  // 'test' wins over the opt-in on purpose.
  assert.strictEqual(
    analyticsEnvAllowed({ NODE_ENV: 'test', POSTHOG_ALLOW_LOCAL: 'true' }),
    false,
  );

  // The string, not the truthiness. `POSTHOG_ALLOW_LOCAL=false` in a .env is a
  // non-empty string and would arm the opt-in under any looser test.
  assert.strictEqual(analyticsEnvAllowed({ POSTHOG_ALLOW_LOCAL: 'false' }), false);
  assert.strictEqual(analyticsEnvAllowed({ POSTHOG_ALLOW_LOCAL: '1' }), false);
  assert.strictEqual(analyticsEnvAllowed({ POSTHOG_ALLOW_LOCAL: 'TRUE' }), false);
});

test('the default argument reads the real process env, so the route needs no argument', () => {
  // The route calls analyticsEnvAllowed() bare.
  const before = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'production';
    assert.strictEqual(analyticsEnvAllowed(), true);
    process.env.NODE_ENV = 'development';
    assert.strictEqual(analyticsEnvAllowed(), false);
  } finally {
    if (before === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = before;
  }
});
