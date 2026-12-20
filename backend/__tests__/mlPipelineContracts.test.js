// Source-level pins for the Python training pipeline.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ML_DIR = path.join(__dirname, '..', 'scripts', 'ml');
const TRAIN_DIR = path.join(ML_DIR, 'train');

const read = (p) => fs.readFileSync(p, 'utf8');
const PREPARE = read(path.join(TRAIN_DIR, 'prepare_features.py'));
const QUICK_EVAL = read(path.join(TRAIN_DIR, 'quick_eval.py'));
const EVALUATE = read(path.join(TRAIN_DIR, 'evaluate_model.py'));
const RETRAIN_MD = read(path.join(ML_DIR, 'RETRAIN.md'));

const EXPORT_JS = read(path.join(TRAIN_DIR, 'export_training_data.js'));
const HEADER_COLUMNS = (() => {
  const m = EXPORT_JS.match(/const HEADER = \[([\s\S]*?)\]\.join\(','\)/);
  assert.ok(m, 'export_training_data.js no longer declares HEADER as a joined array literal');
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
})();

// Python list literals are the only structured data we can read out of a .py
// file without a Python runtime. Pull the string entries out of a named list.
function pyStringList(source, name) {
  const m = source.match(new RegExp(`^${name}[^=]*=\\s*\\[([\\s\\S]*?)^\\]`, 'm'));
  assert.ok(m, `${name} is not defined as a multi-line list literal in the Python source`);
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
}

test('prepare_features pins the exporter\'s exact 48-column contract', () => {
  const declared = pyStringList(PREPARE, 'EXPORT_COLUMNS');
  const exported = HEADER_COLUMNS;
  assert.deepEqual(declared, exported,
    'EXPORT_COLUMNS in prepare_features.py has drifted from HEADER in export_training_data.js. ' +
    'Change both together.');
  // mlExportColumnGrowth.test.js owns the detail of that growth; this stays a bare count
  // so a silent addition anywhere cannot slip past both files.
  assert.equal(exported.length, 48);
  assert.ok(exported.includes('venue_id') && exported.includes('label_provenance'),
    'venue_id drives the baseline smoothing and label_provenance the weight of a vendor forecast');
});

test('the contract is enforced on BOTH csvs before any feature is built', () => {
  assert.match(PREPARE, /def require_export_columns\(/);
  assert.match(PREPARE, /raise CorpusContractError\(/);
  const calls = [...PREPARE.matchAll(/require_export_columns\(\s*(\w+)/g)].map((m) => m[1]);
  assert.ok(calls.includes('train_df'), 'training_data.csv is not contract-checked');
  assert.ok(calls.includes('holdout_df'), 'holdout_data.csv is not contract-checked');
});

test('a missing column stops the run instead of skipping work', () => {
  const banned = [
    [/if\s+'venue_id'\s+in\s+df\.columns/, 'skipped baseline smoothing entirely'],
    [/if\s+'label_provenance'\s+not\s+in\s+train_df\.columns/, 'weighted every vendor forecast at 1.0'],
    [/if\s+'observed_date'\s+not\s+in\s+df\.columns/, 'zeroed the special-night features'],
    [/if\s+'baseline_busyness'\s+not\s+in\s+holdout_df\.columns/, 'made the holdout baseline 0'],
    [/if\s+'city'\s+in\s+train_df\.columns/, 'dropped the city grouping from the pickle'],
    [/df\.get\('is_weekend'/, 'zeroed the event interaction features'],
    [/df\.get\('is_dinner_hour'/, 'zeroed the event interaction features'],
  ];
  for (const [re, damage] of banned) {
    assert.ok(!re.test(PREPARE),
      `${re} is back in prepare_features.py: when the column is missing it ${damage}. ` +
      'Raise CorpusContractError instead.');
  }
});

test('the escape hatches default to require and are recorded in metadata', () => {
  assert.match(PREPARE, /FLOCK_WEATHER_POLICY['"]\s*,\s*['"]require['"]/,
    'the weather policy must default to require, not to a silent drop');
  assert.match(PREPARE, /FLOCK_CALENDAR_POLICY['"]\s*,\s*['"]require['"]/,
    'the calendar policy must default to require, not to a silent drop');
  assert.match(PREPARE, /'corpus_contract':/,
    'model_metadata.json must record which policy produced the artifact');
  assert.match(PREPARE, /'weather_policy': WEATHER_POLICY/);
  assert.match(PREPARE, /'calendar_policy': CALENDAR_POLICY/);
  assert.match(PREPARE, /'dropped_features': sorted\(DROPPED_FEATURES\)/);
});

test('baseline smoothing never uses a positional shift on the raw frame', () => {
  assert.ok(!/groupby\(\['venue_id',\s*'day_of_week'\]\)\['baseline_busyness'\]\.shift\(/.test(PREPARE),
    'shift(1) gives the previous row, which is not the previous hour when an hour holds several rows');
  assert.match(PREPARE, /def smooth_baseline_hours\(/);
  assert.match(PREPARE, /df = smooth_baseline_hours\(df\)/,
    'smooth_baseline_hours must actually be called from add_baseline_features');
  // Its defining property: collapse duplicates first, then lay them on a full grid.
  assert.match(PREPARE, /groupby\(\['venue_id', 'day_of_week', 'hour'\]/);
  assert.match(PREPARE, /MultiIndex\.from_product\(\s*\n?\s*\[venues, range\(7\), range\(24\)\]/,
    'the 7x24 grid is what makes a missing hour a gap');
  assert.match(PREPARE, /np\.roll\(arr, 1, axis=1\)/,
    'neighbours must wrap across the day boundary the way mlPredictor.getBaseline does');
});

test('every weather description in the shipped corpus maps to a condition code', () => {
  // Every weather_condition value found in an export.
  const OBSERVED = [
    'clear sky', 'overcast clouds', 'broken clouds', 'few clouds', 'scattered clouds',
    'haze', 'light rain', 'mist', 'heavy intensity rain', 'moderate rain',
    'light intensity shower rain', 'fog', 'thunderstorm', 'light intensity drizzle',
    'very heavy rain', 'light snow', 'thunderstorm with light rain', 'drizzle', 'snow',
    'smoke', 'thunderstorm with rain', 'ragged thunderstorm', 'extreme rain', 'sand',
    'thunderstorm with heavy rain',
  ];
  const mapBlock = PREPARE.match(/WEATHER_DESCRIPTION_CODES[^=]*=\s*\{([\s\S]*?)^\}/m);
  assert.ok(mapBlock, 'without WEATHER_DESCRIPTION_CODES the ten weather features are constant');
  const mapped = new Set([...mapBlock[1].matchAll(/'([^']+)':\s*\d+/g)].map((m) => m[1]));
  const unmapped = OBSERVED.filter((d) => !mapped.has(d));
  assert.deepEqual(unmapped, [],
    'these descriptions occur in the data but have no OpenWeatherMap code');
  assert.match(PREPARE, /def recover_weather_codes\(/);
  assert.match(PREPARE, /unmapped_descriptions/,
    'unmapped descriptions must be reported by name');
});

test('the gate\'s row filter is IMPORTED from training, not re-implemented', () => {
  assert.match(PREPARE, /def serving_population_mask\(/,
    'the rows production scores with the model are defined once, in prepare_features.py');
  assert.match(PREPARE, /train_df\[serving_population_mask\(train_df\['baseline_busyness'\]\)\]/,
    'the TRAINING filter must go through serving_population_mask');
  assert.match(QUICK_EVAL, /from prepare_features import serving_population_mask/,
    'quick_eval.py must import that definition, so the gate scores the rows production serves');
  assert.match(QUICK_EVAL, /served = serving_population_mask\(hold_baseline\)/);
  assert.match(QUICK_EVAL, /rt_mask = rt_all & served/,
    'the gate slice must be realtime AND servable');
  assert.match(QUICK_EVAL, /'excluded_no_baseline_rows': excluded_no_baseline/,
    'the number of rows left out of the gate must be reported');
  assert.match(QUICK_EVAL, /realtime_unfiltered_diagnostic/,
    'the unfiltered number is reported beside it');
});

test('quick_eval loads and scores the incumbent artifact', () => {
  assert.match(QUICK_EVAL, /INCUMBENT_DIR = MODELS_DIR \/ 'incumbent'/);
  assert.match(QUICK_EVAL, /def compare_incumbent\(/);
  assert.match(QUICK_EVAL, /inc_model = inc_data\['model'\]/,
    'the incumbent has to be loaded to be compared');
  assert.match(QUICK_EVAL, /inc_model\.predict\(/);
  // The two bases it may compare on, and the refusal when neither is there.
  assert.match(QUICK_EVAL, /same_rows_same_features/);
  assert.match(QUICK_EVAL, /same_rows_preserved_features/);
  assert.match(QUICK_EVAL, /'status': 'incomparable'/,
    'a changed feature set without the saved holdout must be reported as incomparable');
  assert.match(QUICK_EVAL, /np\.array_equal\(inc_y_actual/,
    'the two holdouts must be the same rows before they are compared');
});

test('a missing or unfair incumbent comparison fails the gate', () => {
  assert.match(QUICK_EVAL, /legacy_admission = bool\(rt_pass and incumbent_pass\)/,
    'the first way to pass must require the incumbent comparison');
  assert.match(QUICK_EVAL, /gate_b_pass and incumbent is not None and incumbent_pass/,
    'GATE-B must require it too');
  assert.match(QUICK_EVAL, /overall_pass = bool\(floor_pass and admission_path is not None\)/,
    'the floor holds on both ways to pass');
  assert.match(QUICK_EVAL, /ML_ALLOW_NO_INCUMBENT/,
    'a first model needs its own switch, never a default pass');
  assert.match(QUICK_EVAL, /ML_ALLOW_APPROXIMATE_INCUMBENT/);
  assert.match(QUICK_EVAL, /'incumbent': incumbent/,
    'the comparison must be persisted into ship_gate so it can be read after the fact');
});

test('the average miss may not grow, and there is a floor', () => {
  assert.match(QUICK_EVAL, /no_mae_regression = rt_mae_delta >= 0/,
    'a better R2 must not excuse a larger average miss');
  assert.match(QUICK_EVAL, /floor_value = incumbent\['incumbent_realtime_within_10'\]/,
    'the floor is the incumbent measured on the same rows');
  assert.match(QUICK_EVAL, /floor_basis = 'incumbent_measured_within_10_same_rows'/,
    'the record must say which floor was used');
  assert.match(QUICK_EVAL, /STATIC_FLOOR_FALLBACK = 29\.2/,
    'the constant is the fallback when there is no incumbent');
  assert.match(QUICK_EVAL, /rt_pass = bool\(relative_pass and no_mae_regression\)/);
  assert.match(QUICK_EVAL, /GATE_MAE_IMPROVEMENT = 5\.0/);
  assert.match(QUICK_EVAL, /GATE_R2_IMPROVEMENT = 0\.10/);
});

test('evaluate_model keeps each prediction with its own row', () => {
  assert.ok(!/read_csv\(SCRIPT_DIR \/ 'training_data\.csv'\)/.test(EVALUATE),
    'the raw CSV has other rows than the filtered features, so evaluate_model.py must not read it');
  assert.ok(!/\.values\[:len\(y_train_all_eval\)\]/.test(EVALUATE),
    'cutting the rows to length pairs predictions with the wrong rows');
  assert.match(EVALUATE, /train_hours = train_data\.get\('hour'\)/,
    'the hour has to come from the pickle, with the same rows as the predictions');
  assert.match(EVALUATE, /train_categories = train_data\.get\('venue_category'\)/);
  assert.match(EVALUATE, /len\(train_hours\) == len\(y_train_all_eval\)/,
    'the lengths must match, or the plot is skipped');
  assert.match(PREPARE, /'hour': train_df\['hour'\]\.values/,
    'prepare_features must write the aligned hour column into features_train.pkl');
  assert.match(PREPARE, /'venue_category': train_df\['venue_category'\]/);
});

test('the LOCO refit uses the sample weights the model was actually trained with', () => {
  assert.match(EVALUATE, /m\.fit\(X_train_all\[train_idx\], y_train_all\[train_idx\],\s*\n?\s*sample_weight=train_weight\[train_idx\]\)/,
    'a fold fitted without the weights describes another model than the one that ships');
});

test('RETRAIN.md starts the retrain at the export, not at prepare_features', () => {
  const exportIdx = RETRAIN_MD.indexOf('node export_training_data.js');
  const prepareIdx = RETRAIN_MD.indexOf('python prepare_features.py');
  assert.ok(exportIdx > -1,
    'the runbook must name the export step, or a run trains on whatever CSV is there');
  assert.ok(prepareIdx > -1);
  assert.ok(exportIdx < prepareIdx,
    'the export must come BEFORE prepare_features.py in the runbook');
});

test('RETRAIN.md saves the incumbent before anything overwrites it', () => {
  assert.match(RETRAIN_MD, /mkdir -p models\/incumbent/);
  assert.match(RETRAIN_MD, /cp train\/best_model\.pkl train\/features_holdout\.pkl models\/incumbent\//,
    'when the features change, the saved holdout is the only way to score the incumbent');
  assert.match(RETRAIN_MD, /holdout_realtime_served/,
    'the runbook must name the gate basis to check');
});

test('RETRAIN.md explains the unique key and the venue-local clock', () => {
  assert.match(RETRAIN_MD, /unique key on `ml_training_data`/i);
  assert.match(RETRAIN_MD, /024_ml_training_data_unique_slot\.sql/);
  assert.match(RETRAIN_MD, /023_backfill_ml_weekly_local_hours\.sql/);
  assert.match(RETRAIN_MD, /dinnerPeakAccuracy\.test\.js/);
});

const PREDICTOR_JS = read(path.join(__dirname, '..', 'services', 'mlPredictor.js'));

test('a constant feature column must be explained or it stops the run', () => {
  assert.match(PREPARE, /def enforce_dead_slot_contract\(/,
    'the check has to exist');
  assert.match(PREPARE, /dead_slot_record = enforce_dead_slot_contract\(constant_cols, feature_cols\)/,
    'and run on the final feature set');
  assert.match(PREPARE, /raise CorpusContractError\(\s*\n?\s*f'\{len\(unexplained\)\} feature\(s\) are CONSTANT/,
    'an unexplained constant column must stop the run');
  assert.ok(!/logger\.warning\(\s*\n?\s*'DEAD SLOTS — %d of %d features are CONSTANT across the training frame '\s*\n?\s*'and can never be split on: %s'/.test(PREPARE),
    'a warning is not enough');
});

test('every name excused as expected-sparse carries a reason and a fill-in condition', () => {
  const block = PREPARE.match(/EXPECTED_SPARSE_FEATURES: Dict\[str, str\] = \{([\s\S]*?)^\}/m);
  assert.ok(block, 'EXPECTED_SPARSE_FEATURES is not a dict literal any more');
  const names = [...block[1].matchAll(/^\s{4}'([^']+)':/gm)].map((x) => x[1]);
  assert.ok(names.length >= 10,
    'the list should name the ten explained constant columns');
  assert.ok(!names.includes('cold_outdoor'),
    'cold_outdoor was constant because of a unit bug, which belongs in the code and not in this list');
  assert.match(block[1], /FILLS IN/,
    'each entry has to say what would make the column vary');
  assert.match(block[1], /No lookahead: each row reads only the verified reports/,
    'the four venue_feedback columns must say which reports a row may read');
});

test('the dead-slot hatch defaults to require and is recorded in the artifact', () => {
  assert.match(PREPARE, /FLOCK_DEAD_SLOT_POLICY['"]\s*,\s*['"]require['"]/,
    'the policy must default to require');
  assert.match(PREPARE, /'dead_slot_policy': DEAD_SLOT_POLICY/,
    'model_metadata.json must record the policy');
  assert.match(PREPARE, /'dead_slots': dead_slot_record/,
    'and why a column is constant');
});

test('cold_outdoor uses the same Fahrenheit threshold in training and in serving', () => {
  // services/weatherService.js fetches OpenWeatherMap with units=imperial, so the corpus
  // temperature column is °F (minimum 14.7).
  const py = PREPARE.match(/COLD_OUTDOOR_MAX_TEMP_F = ([\d.]+)/);
  assert.ok(py, 'prepare_features.py no longer names the cold_outdoor threshold');
  const js = PREDICTOR_JS.match(/cold_outdoor: \(Number\.isFinite\(temp\) && temp < ([\d.]+)/);
  assert.ok(js, 'mlPredictor.js no longer computes cold_outdoor from a literal threshold');
  assert.equal(parseFloat(js[1]), parseFloat(py[1]),
    'training and serving disagree about what "cold" is');
  assert.equal(parseFloat(py[1]), 41,
    'temperatures are in Fahrenheit, and 41°F is 5°C');
});

test('the November retrain dead slots were decided before its export', () => {
  const block = PREPARE.match(/EXPECTED_SPARSE_FEATURES: Dict\[str, str\] = \{([\s\S]*?)^\}/m);
  assert.ok(block, 'EXPECTED_SPARSE_FEATURES is not a dict literal any more');
  const names = [...block[1].matchAll(/^\s{4}'([^']+)':/gm)].map((x) => x[1]);
  for (const n of ['weather_snow', 'weather_thunderstorm', 'weather_other', 'special_suppress']) {
    assert.ok(names.includes(n), `${n} is no longer named in EXPECTED_SPARSE_FEATURES`);
  }
  assert.match(PREPARE,
    /if 'cold_outdoor' in feature_cols and train_df\['cold_outdoor'\]\.nunique\(dropna=False\) <= 1:\s*\n\s*drop_features\(\['cold_outdoor'\]/,
    'cold_outdoor must be dropped only when it is constant in the training frame');
  assert.ok(PREPARE.indexOf("drop_features(['cold_outdoor']") < PREPARE.indexOf('dead_slot_record = enforce_dead_slot_contract('),
    'the cold_outdoor rule has to run before the dead-slot contract, or a constant cold_outdoor stops the run');
});
