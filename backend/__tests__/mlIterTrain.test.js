// Skipped, not failed, where Python with pandas, scikit-learn and xgboost is absent.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { TRAIN_DIR, TRAINER, pythonSuite } = require('./helpers/toPython');

const read = (name) => fs.readFileSync(path.join(TRAIN_DIR, name), 'utf8').replace(/\r\n/g, '\n');

test('test_iter_train.py passes: row chunks fit the booster the whole matrix fits',
  ...pythonSuite('test_iter_train.py', { modules: TRAINER, atLeast: 9, env: { FLOCK_TRAIN_DEVICE: 'cpu' } }));

test('test_features_io.py passes: an X beside the pickle loads only when its hash, shape, dtype and layout agree',
  ...pythonSuite('test_features_io.py', { modules: TRAINER, atLeast: 5 }));

test('the chunked fits keep the weights, the fold maps and the reads through features_io', () => {
  const src = read('train_model.py');
  assert.match(src, /data = load_features\(features_path, verify=True\)/,
    'the trainer opens its pickle through features_io, with the X file checked against it');
  assert.match(src, /m\.fit\(RowChunks\(X, train_rows, y, sample_weight, fold_cats=fold_cats,\s*fold_cols=fold_cols, chunk_rows=chunk_rows\), None\)/,
    'each chunked fold fits WITH its own rows\' weights and the fold\'s category map');
  assert.match(src, /model\.fit\(RowChunks\(X, None, y, sample_weight, chunk_rows=chunk_rows\), None\)/,
    'the shipped fit from chunks carries the weights and no fold map');
  assert.match(src, /probe\.fit\(RowChunks\(X, tr, y, sample_weight, fold_cats=fold_cats, fold_cols=fold_cols,/,
    'early stopping from chunks trains on the complement of the held-out cities, with their map');
  assert.match(src, /eval_set=\[\(RowChunks\(X, va, y, fold_cats=fold_cats, fold_cols=fold_cols,/,
    'and evaluates on the held-out cities, unweighted as the in-memory eval set is');
  assert.match(src, /if reads_in_chunks\(X\):\s*raise ValueError\(\s*'FLOCK_HYPERPARAM_SEARCH=true, but X lives beside the pickle/,
    'the search fits whole in-memory copies and is refused on an X kept beside the pickle');
  assert.match(src, /block = np\.array\(X\[start:stop\], order='C'\)/,
    'a chunk is always a copy, so a fold map is never written into X');

  const evaluate = read('evaluate_model.py');
  assert.match(evaluate, /m\.fit\(RowChunks\(X_train_all, train_idx, y_train_all, train_weight\), None\)/,
    'evaluate_model\'s chunked folds refit with the training weights too');
  assert.match(evaluate, /train_data = load_features\(SCRIPT_DIR \/ 'features_train\.pkl', verify=True\)/);

  const gate = read('quick_eval.py');
  assert.match(gate, /train_data = load_features\(SCRIPT_DIR \/ 'features_train\.pkl'\)\r?\n/,
    'the gate reads only baseline, y_actual and feature_cols, so an X beside the pickle stays mapped');
  for (const [name, re] of [
    ['quick_eval.py', /hold_data = load_features\(SCRIPT_DIR \/ 'features_holdout\.pkl', mmap=False, verify=True\)/],
    ['quick_eval.py', /inc_hold = load_features\(inc_hold_path, mmap=False, verify=True\)/],
    ['evaluate_model.py', /holdout_data = load_features\(holdout_path, mmap=False, verify=True\)/],
    ['eval_two_head.py', /hold = load_features\(SCRIPT_DIR \/ 'features_holdout\.pkl', mmap=False, verify=True\)/],
    ['hour_ranking_eval.py', /hold = load_features\(hp, mmap=False, verify=True\)/],
    ['sports_ablation.py', /ho = load_features\(os\.path\.join\(SCRIPT_DIR, 'features_holdout\.pkl'\), mmap=False, verify=True\)/],
  ]) {
    assert.match(read(name), re, `${name} reads a holdout X that feeds predictions without verify=True`);
  }

  for (const name of ['train_model.py', 'evaluate_model.py', 'quick_eval.py', 'sports_ablation.py',
    'train_two_head.py', 'within_city_eval.py', 'eval_two_head.py', 'hour_ranking_eval.py']) {
    const code = read(name).replace(/"""[\s\S]*?"""/g, '').replace(/#[^\n]*/g, '');
    assert.ok(!/open\([^)]*features_(train|holdout)\.pkl[^)]*\)/.test(code)
      && !/open\((hp|inc_hold_path|holdout_path|features_path)\b/.test(code),
    `${name} opens a feature pickle with open(); read it through features_io.load_features`);
  }
  for (const name of ['sports_ablation.py', 'train_two_head.py']) {
    assert.match(read(name), /if x_is_external\((tr|data)\):\s*\n(\s*#[^\n]*\n)*\s*raise SystemExit/,
      `${name} fits in memory and must refuse an X kept beside the pickle`);
  }
});

