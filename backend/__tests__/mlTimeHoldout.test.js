// Skipped, not failed, where Python with pandas is absent (the mlTrainingContracts rule).

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { TRAIN_DIR, pythonSuite } = require('./helpers/toPython');

test('test_time_holdout.py passes: the cutoff, the split, the served-baseline blend, the anchor weight and the feed scenarios',
  ...pythonSuite('test_time_holdout.py', { atLeast: 16, passed: [
    'test_feed_dead_through_the_export_holds_out_09_29_to_10_12',
    'test_feed_back_by_10_20_and_running_to_10_31_holds_out_10_18_to_10_31',
  ] }));

test('test_final_refit.py passes: a refit needs a passed gate and the gated recipe',
  ...pythonSuite('test_final_refit.py', { atLeast: 8 }));

test('the pipeline runs the band gate last and the exporter is not skipped', () => {
  const sh = fs.readFileSync(path.join(TRAIN_DIR, 'run_training.sh'), 'utf8').replace(/\r\n/g, '\n');
  const order = ['node export_training_data.js', 'python prepare_features.py', 'python train_model.py',
    'python evaluate_model.py', 'python quick_eval.py', 'python export_model.py', 'node bandEval.js --gate'];
  let at = -1;
  for (const step of order) {
    const i = sh.indexOf(step);
    assert.ok(i > at, `${step} is missing or out of order in run_training.sh`);
    at = i;
  }
});
