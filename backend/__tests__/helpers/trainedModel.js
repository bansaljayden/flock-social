'use strict';
// The trained model is not in every checkout. What needs it is skipped where it is missing.
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const MODELS = path.join(__dirname, '..', '..', 'scripts', 'ml', 'models');
const has = (name) => fs.existsSync(path.join(MODELS, name));
const here = has('model_metadata.json') && (has('crowd_model.onnx') || has('crowd_model.onnx.gz'));

/** For one test: `test('...', { skip: NO_MODEL }, () => {})`. */
const NO_MODEL = here ? false : 'the trained model is not in this checkout';

/** For a whole file: `if (noModel()) return;` before anything reads the model. */
function noModel() {
  if (!here) test('this file needs the trained model', { skip: NO_MODEL });
  return !here;
}

module.exports = { NO_MODEL, noModel };
