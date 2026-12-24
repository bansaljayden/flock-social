// The arithmetic is pinned by scripts/ml/train/test_run_length_weights.py; this file runs
// it with the rest of the backend suite.

const { test } = require('node:test');
const { TRAINER, pythonSuite } = require('./helpers/toPython');

test('test_run_length_weights.py passes: what a run is, who is divided, and how it composes with the tiers',
  ...pythonSuite('test_run_length_weights.py', { modules: TRAINER, atLeast: 9 }));
