// Four of the crowd model's live features are built from a venue's past live readings,
// and with no reading serving sends their missing values.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { TRAINER, pythonSuite } = require('./helpers/toPython');

const ML_DIR = path.join(__dirname, '..', 'scripts', 'ml');
const TRAIN_DIR = path.join(ML_DIR, 'train');
const read = (name) => fs.readFileSync(path.join(TRAIN_DIR, name), 'utf8');

test('test_live_mask_copies.py passes: off is unchanged, on appends the copies, the trainer tells them apart',
  ...pythonSuite('test_live_mask_copies.py', { modules: TRAINER, atLeast: 19 }));

test('the switch is a recorded policy, off by default, with no bypass in the trainer', () => {
  const prepare = read('prepare_features.py');
  assert.match(prepare, /LIVE_MASK_COPIES_ENV = 'FLOCK_LIVE_MASK_COPIES'/);
  assert.match(prepare, /LIVE_MASK_COPIES_POLICY = _policy\(LIVE_MASK_COPIES_ENV, 'off', \{'off', 'on'\}\)/,
    'the switch is declared with _policy and is off unless set');
  assert.match(prepare, /\*\*\(\{'live_mask_copies': live_mask_copies\} if live_mask_copies else \{\}\),/,
    'the record is written into corpus_contract only when the switch is on, so off metadata is unchanged');
  assert.match(prepare, /train_data, live_mask_copies = with_live_mask_copies\(train_data\)/,
    'main() appends the copies to the finished training dict');
  const streamed = prepare.slice(prepare.indexOf('def main_streamed('));
  assert.match(streamed, /require_live_mask_copies_possible\(streamed=True\)/,
    'the streamed preparation refuses the switch before its first pass');
  assert.ok(!/with_live_mask_copies|append_live_mask_copies/.test(streamed),
    'the streamed preparation must not make copies');
  assert.ok(!/masked_copy|MASKED_COPY_KEY/.test(prepare.slice(prepare.indexOf('def holdout_pickle_dict('),
    prepare.indexOf('def write_model_metadata('))), 'the holdout pickle never gets copies');

  const trainer = read('train_model.py');
  assert.match(trainer, /def assert_masked_copies\(/);
  assert.match(trainer, /if \(original_counts > counts\)\.any\(\):/,
    'the subset rule is held on the original rows');
  for (const name of fs.readdirSync(TRAIN_DIR).filter((n) => n.endsWith('.py') && !n.startsWith('test_'))) {
    assert.ok(!/FLOCK_AUGMENTED_COPIES/.test(read(name)), `${name} reads a bypass variable`);
  }
  assert.match(trainer, /slices = slice_report\(y_actual, absolute, is_realtime, baseline, masked_copy=masked_copy\)/);
  assert.match(trainer, /'realtime_offset_only': \(/);
  assert.match(trainer, /'realtime_no_reading': \(/);

  assert.match(read('quick_eval.py'), /original_rows = masked_copy_blocks\(masked_copy_flags\(train_data\)\)\['original'\]/,
    'the gate measures the training baseline on the rows training_metrics describes');
  assert.match(read('evaluate_model.py'), /copy_blocks = masked_copy_blocks\(masked_copy_flags\(train_data\)\)/);
  assert.match(read('final_refit_gate.py'), /out\.extend\(live_mask_copies_problems\(rc, gc\)\)/,
    'a final refit must be prepared with the gated run\'s policy');
});

