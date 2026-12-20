// is_realtime is carried, not a feature, under node --test.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');
const { NO_MODEL } = require('./helpers/trainedModel');

const TRAIN_DIR = path.join(__dirname, '..', 'scripts', 'ml', 'train');

const PY_TRAIN = (() => {
  for (const bin of ['python', 'python3']) {
    const probe = spawnSync(bin, ['-c', 'import pandas, numpy, sklearn, xgboost'], { encoding: 'utf8' });
    if (probe.status === 0) return bin;
  }
  return null;
})();

test('test_realtime_flag.py passes: the carried flag is read, the feature is gone and refused',
  { skip: PY_TRAIN ? false : 'python with pandas, scikit-learn and xgboost not available' }, () => {
    const r = spawnSync(PY_TRAIN, ['test_realtime_flag.py'], { cwd: TRAIN_DIR, encoding: 'utf8' });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const summary = r.stdout.match(/(\d+)\/(\d+) passed/);
    assert.ok(summary, r.stdout);
    assert.equal(summary[1], summary[2]);
    assert.ok(Number(summary[2]) >= 7, `only ${summary[2]} checks ran`);
  });

test('an artifact without is_realtime in feature_names builds a vector without it', { skip: NO_MODEL }, () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-realtime-flag';
  const { _internals: I } = require('../services/mlPredictor');
  const features = { hour: 20, is_realtime: 1, day_of_week: 5 };
  const withIt = I.orderFeatureVector(features, ['day_of_week', 'hour', 'is_realtime']);
  const without = I.orderFeatureVector(features, ['day_of_week', 'hour']);
  assert.deepEqual(Array.from(withIt), [5, 20, 1]);
  assert.deepEqual(Array.from(without), [5, 20], 'the flag serving sets is dropped by name, not by position');
  // (v2.6.0-starling listed it, which is why buildFeatureMap keeps the key.)
  const meta = require('../scripts/ml/models/model_metadata.json');
  assert.ok(!meta.feature_names.includes('is_realtime'), 'the shipped 2.8.0-starling does not list it');
  const zeros = Object.fromEntries(meta.feature_names.map((n) => [n, 0]));
  const shipped = I.orderFeatureVector({ ...zeros, is_realtime: 1 }, meta.feature_names);
  assert.equal(shipped.length, meta.feature_names.length);
  assert.ok(Array.from(shipped).every((v) => v === 0), 'the flag reached a position of the shipped vector');
});
