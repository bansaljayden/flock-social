// Skipped, not failed, where Python with pandas, scikit-learn and xgboost is absent.

const { test } = require('node:test');
const { TRAINER, pythonSuite } = require('./helpers/toPython');

test('test_size_switches.py passes: the registered size unless a switch names another, recorded, refused when malformed',
  ...pythonSuite('test_size_switches.py', { modules: TRAINER, atLeast: 7 }));

