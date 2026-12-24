// Nothing about that may change a number.

const { test } = require('node:test');
const { pythonSuite } = require('./helpers/toPython');

test('test_stream_prep.py passes: the streamed preparation equals the in-memory one',
  ...pythonSuite('test_stream_prep.py', { atLeast: 12 }));
