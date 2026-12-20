"""The release check. Scores the new model on the holdout cities against the popular-times
baseline and against the model it would replace, and writes the verdict mlPredictor.init()
reads.

Only rows the server would give to the model are scored, with the same filter training uses.
The old model is required by default: beating the baseline is not enough.
"""

import json
import logging
import os
import pickle
from pathlib import Path

import numpy as np

from features_io import load_features, LabelTrustError
from model_files import has_onnx
from prepare_features import serving_population_mask
# eval_two_head.py imports realtime_flags from here.
from prepare_features import realtime_flags  # noqa: F401
from prepare_features import masked_copy_blocks, masked_copy_flags

logging.basicConfig(level=logging.INFO, format='[%(levelname)s] %(message)s')
logger = logging.getLogger(__name__)

SCRIPT_DIR = Path(__file__).parent
MODELS_DIR = SCRIPT_DIR.parent / 'models'
INCUMBENT_DIR = MODELS_DIR / 'incumbent'

# How much better than the baseline a model has to be.
GATE_MAE_IMPROVEMENT = 5.0
GATE_R2_IMPROVEMENT = 0.10

# The share of forecasts within 10 points has to be at least the old model's on the same rows.
# This fixed number is only used when there is no old model.
STATIC_FLOOR_FALLBACK = 29.2  # pre-clock-fix v2.5 figure; used only when no

# For local work only, never for a release. Both are recorded.
ALLOW_NO_INCUMBENT = os.environ.get('ML_ALLOW_NO_INCUMBENT', '').lower() == 'true'
ALLOW_APPROXIMATE_INCUMBENT = os.environ.get('ML_ALLOW_APPROXIMATE_INCUMBENT', '').lower() == 'true'

# This script scores single points. What the product is judged on is how often the forecast
# lands in the right crowd band, and bandEval.js --gate measures that on the exported model.
# Until it has run, overall_pass stays false and the server will not load the model.
# ML_ALLOW_NO_BAND_GATE=true skips it, for local work.
ALLOW_NO_BAND_GATE = os.environ.get('ML_ALLOW_NO_BAND_GATE', '').lower() == 'true'


def metrics(y_true, y_pred):
    y_pred = np.clip(y_pred, 0, 100)
    errors = np.abs(y_true - y_pred)
    return {
        'rmse': round(float(np.sqrt(np.mean((y_true - y_pred) ** 2))), 4),
        'mae': round(float(np.mean(errors)), 4),
        'r2': round(float(1 - np.sum((y_true - y_pred) ** 2) / np.sum((y_true - np.mean(y_true)) ** 2)), 4),
        'within_5': round(float(np.mean(errors <= 5) * 100), 1),
        'within_10': round(float(np.mean(errors <= 10) * 100), 1),
        'within_15': round(float(np.mean(errors <= 15) * 100), 1),
        'within_20': round(float(np.mean(errors <= 20) * 100), 1),
        # The share of predictions that are a multiple of 5. Every live label is one, so a
        # prediction that lands on the grid scores better within 10 without being closer. Read
        # it beside within_10; nothing is decided on it.
        'on_grid_pct': round(float(np.mean(np.mod(np.round(y_pred), 5) == 0) * 100), 1),
        # within_10 with every prediction rounded to the same grid, so two models can be
        # compared without that advantage.
        'within_10_grid_equalised': round(float(np.mean(
            np.abs(y_true - np.round(np.clip(y_pred, 0, 100) / 5) * 5) <= 10) * 100), 1),
    }


def reconstruct(raw_delta, baseline):
    """The server's arithmetic, as in mlPredictor.js reconstructScore: baseline plus the delta
    clamped to 50 points, a 1-point push at the extremes, and the score map when it is on.

    If reconstructScore changes, this has to change with it.
    """
    score = np.clip(baseline + np.clip(raw_delta, -50, 50), 0, 100)
    score = np.where(score < 25, score - 1, np.where(score > 65, score + 1, score))
    score = np.clip(score, 0, 100)
    if QMAP_ENABLED:
        score = apply_score_qmap(score)
    # Production publishes whole numbers, so whole numbers are scored.
    return np.round(score)


# The score map: the same table and the same switch as services/mlPredictor.js, and the two must
# stay equal (mlTrainingContracts.test.js). It was fitted on 2.6.0-starling, and the server
# ignores it for any other model, so a newer model is checked with CROWD_QMAP_ENABLED=false.
QMAP_ENABLED = os.environ.get('CROWD_QMAP_ENABLED', 'true').lower() != 'false'
QMAP_FITTED_ON = '2.6.0-starling'
QMAP_X = np.array([0, 5, 8, 10, 12, 14, 16, 18, 20, 21, 23, 25, 27, 28, 29, 31,
                   32, 34, 35, 36, 37, 39, 40, 42, 43, 45, 46, 48, 50, 51, 53,
                   55, 58, 60, 63, 67, 70, 74, 80, 89], dtype=float)
QMAP_Y = np.array([0, 0, 0, 0, 5, 5, 5, 5, 5, 5, 10, 10, 10, 15, 15, 20, 20, 25,
                   25, 30, 30, 35, 40, 40, 45, 50, 55, 55, 60, 65, 70, 75, 80,
                   85, 95, 100, 100, 100, 100, 100], dtype=float)


def apply_score_qmap(score):
    return np.clip(np.interp(score, QMAP_X, QMAP_Y), 0, 100)


def compare_incumbent(gate_mask, hold_y_actual, challenger_pred, current_feature_cols,
                      X_hold, hold_baseline):
    """Score the previous model on the same holdout rows as the new one.

    Returns (result, passed). When the two cannot be compared fairly, passed is False.
    """
    model_path = INCUMBENT_DIR / 'best_model.pkl'
    if not model_path.exists():
        if ALLOW_NO_INCUMBENT:
            logger.warning(
                'NO INCUMBENT at %s and ML_ALLOW_NO_INCUMBENT=true — shipping '
                'without a regression check. This is only correct for the FIRST '
                'model ever trained.', model_path)
            return {'status': 'absent_acknowledged',
                    'note': 'ML_ALLOW_NO_INCUMBENT=true — no regression check was performed'}, True
        logger.error(
            'NO INCUMBENT at %s. The gate cannot tell whether this model is better '
            'than the one in production.\n'
            '  Before training, run:\n'
            '    mkdir -p models/incumbent\n'
            '    cp models/crowd_model.onnx models/model_metadata.json models/incumbent/\n'
            '    (or models/crowd_model.onnx.gz, when that is the file models/ holds)\n'
            '    cp train/best_model.pkl train/features_holdout.pkl models/incumbent/\n'
            '  If this genuinely is the first model, set ML_ALLOW_NO_INCUMBENT=true.',
            model_path)
        return {'status': 'absent', 'reason': 'models/incumbent/best_model.pkl not found'}, False

    with open(model_path, 'rb') as f:
        inc_data = pickle.load(f)
    inc_model = inc_data['model']
    inc_feature_cols = list(inc_data.get('feature_cols') or [])

    inc_version = None
    inc_meta_path = INCUMBENT_DIR / 'model_metadata.json'
    if inc_meta_path.exists():
        try:
            inc_version = json.loads(inc_meta_path.read_text(encoding='utf-8')).get('model_version')
        except (json.JSONDecodeError, OSError):
            inc_version = None

    # The same features: score the old model on the same matrix.
    if inc_feature_cols == list(current_feature_cols):
        inc_pred = reconstruct(inc_model.predict(X_hold), hold_baseline)
        inc_baseline = hold_baseline
        basis = 'same_rows_same_features'
        comparable = True
        rows_note = None
    else:
        # Different features: score the old model on its own saved holdout, which has to hold
        # the same rows.
        inc_hold_path = INCUMBENT_DIR / 'features_holdout.pkl'
        if not inc_hold_path.exists():
            logger.error(
                'The feature set changed (%d incumbent columns vs %d now) and '
                'models/incumbent/features_holdout.pkl was not preserved, so the '
                'incumbent cannot consume this X and has no X of its own. '
                'No honest comparison is possible.',
                len(inc_feature_cols), len(current_feature_cols))
            return {'status': 'incomparable',
                    'reason': 'feature set changed and incumbent features_holdout.pkl was not preserved',
                    'incumbent_feature_count': len(inc_feature_cols),
                    'challenger_feature_count': len(current_feature_cols),
                    'incumbent_version': inc_version}, False

        # A holdout saved before the label check carries no stamp and is not read. The
        # comparison is then left to the band check.
        try:
            inc_hold = load_features(inc_hold_path, mmap=False, verify=True)
        except LabelTrustError as err:
            logger.error('The incumbent holdout pickle is refused by the label quarantine: %s', err)
            return {'status': 'incomparable',
                    'reason': f'incumbent features_holdout.pkl refused by the label quarantine: {err}',
                    'incumbent_feature_count': len(inc_feature_cols),
                    'challenger_feature_count': len(current_feature_cols),
                    'incumbent_version': inc_version}, False
        inc_y_actual = np.asarray(inc_hold['y_actual'], dtype=float)
        inc_baseline = np.asarray(inc_hold['baseline'], dtype=float)
        if len(inc_y_actual) != len(hold_y_actual):
            logger.error('Incumbent holdout has %d rows, current has %d — the row masks '
                         'cannot be applied to both.', len(inc_y_actual), len(hold_y_actual))
            return {'status': 'incomparable',
                    'reason': 'incumbent holdout row count differs from the current holdout',
                    'incumbent_rows': len(inc_y_actual),
                    'challenger_rows': len(hold_y_actual),
                    'incumbent_version': inc_version}, False
        same_rows = np.array_equal(inc_y_actual, np.asarray(hold_y_actual, dtype=float))
        inc_pred = reconstruct(inc_model.predict(inc_hold['X']), inc_baseline)
        if same_rows:
            basis = 'same_rows_preserved_features'
            comparable = True
            rows_note = None
        else:
            basis = 'approximate_different_rows'
            comparable = False
            rows_note = ('the two holdout exports have the same row COUNT but different '
                         'y_actual values — they are not the same rows')
            logger.error('APPROXIMATE incumbent comparison: %s', rows_note)

    # Only rows both models would serve. Where the old model had no baseline it would score
    # badly for no fault of its own.
    cmp_mask = gate_mask & serving_population_mask(inc_baseline)
    dropped = int(gate_mask.sum() - cmp_mask.sum())
    if int(cmp_mask.sum()) < 100:
        logger.error('Only %d rows are servable under BOTH the incumbent and the '
                     'challenger baselines — too few for an honest comparison.',
                     int(cmp_mask.sum()))
        return {'status': 'incomparable',
                'reason': 'fewer than 100 rows servable under both baselines',
                'comparable_rows': int(cmp_mask.sum()),
                'incumbent_version': inc_version}, False
    if dropped:
        logger.warning('%d gate rows have no incumbent baseline and are excluded from '
                       'the head-to-head (both models scored on the remaining %d).',
                       dropped, int(cmp_mask.sum()))

    inc_metrics = metrics(hold_y_actual[cmp_mask], inc_pred[cmp_mask])
    new_metrics = metrics(hold_y_actual[cmp_mask], challenger_pred[cmp_mask])
    mae_change = round(inc_metrics['mae'] - new_metrics['mae'], 4)  # positive = challenger better

    logger.info('\n========== INCUMBENT COMPARISON (%s, %d rows) ==========',
                basis, int(cmp_mask.sum()))
    logger.info('Incumbent %s — MAE: %s  R²: %s  W10: %s%%',
                inc_version or '(version unrecorded)', inc_metrics['mae'],
                inc_metrics['r2'], inc_metrics['within_10'])
    logger.info('Challenger        — MAE: %s  R²: %s  W10: %s%%',
                new_metrics['mae'], new_metrics['r2'], new_metrics['within_10'])
    logger.info('Δ MAE vs incumbent: %+.4f (positive = challenger better)', mae_change)

    no_regression = mae_change >= 0
    result = {
        'status': 'compared',
        # For GATE-B in main, and removed before the metadata is written.
        '_gate_rows': {
            'y': hold_y_actual[cmp_mask],
            'challenger': np.asarray(challenger_pred)[cmp_mask],
            'incumbent': inc_pred[cmp_mask],
            'cmp_mask': cmp_mask,
        },
        '_metrics_pair': (inc_metrics, new_metrics),
        'basis': basis,
        'comparable': comparable,
        'incumbent_version': inc_version,
        'comparable_rows': int(cmp_mask.sum()),
        'gate_rows_without_incumbent_baseline': dropped,
        'incumbent_realtime_mae': inc_metrics['mae'],
        'incumbent_realtime_r2': inc_metrics['r2'],
        'incumbent_realtime_within_10': inc_metrics['within_10'],
        'new_realtime_mae': new_metrics['mae'],
        'new_realtime_within_10': new_metrics['within_10'],
        'mae_improvement_vs_incumbent': mae_change,
        'no_regression': bool(no_regression),
        'rows_note': rows_note,
    }
    if not comparable and not ALLOW_APPROXIMATE_INCUMBENT:
        logger.error('Comparison is approximate and ML_ALLOW_APPROXIMATE_INCUMBENT is not set — '
                     'treating it as a gate failure.')
        return result, False
    if not no_regression:
        logger.error('REGRESSION: the challenger is %.4f MAE WORSE than the incumbent on '
                     'the gate slice.', -mae_change)
    return result, bool(no_regression)


def date_block_bootstrap(dates, y_true, pred_challenger, pred_incumbent,
                         n_resamples=2000, seed=26):
    """A confidence interval for (new - old), by drawing whole dates with replacement. Rows of
    one date share its weather and events, so they stay together.
    """
    dates = np.asarray(dates)
    uniq = np.unique(dates)
    if len(uniq) < 5:
        return None  # too few blocks for a CI anyone should trust
    idx_by_date = {d: np.where(dates == d)[0] for d in uniq}
    rng = np.random.default_rng(seed)
    w10_deltas = np.empty(n_resamples)
    mae_deltas = np.empty(n_resamples)
    for i in range(n_resamples):
        take = rng.choice(uniq, size=len(uniq), replace=True)
        rows = np.concatenate([idx_by_date[d] for d in take])
        ec = np.abs(y_true[rows] - pred_challenger[rows])
        ei = np.abs(y_true[rows] - pred_incumbent[rows])
        w10_deltas[i] = (np.mean(ec <= 10) - np.mean(ei <= 10)) * 100
        mae_deltas[i] = np.mean(ec) - np.mean(ei)
    return {
        'w10_delta_ci': [round(float(np.percentile(w10_deltas, 2.5)), 2),
                         round(float(np.percentile(w10_deltas, 97.5)), 2)],
        'mae_delta_ci': [round(float(np.percentile(mae_deltas, 2.5)), 3),
                         round(float(np.percentile(mae_deltas, 97.5)), 3)],
        'resamples': n_resamples,
        'date_blocks': int(len(uniq)),
    }


# The second way to pass, for a model that gives up some mean error to be within 10 points more
# often (GATE-B in RETRAIN.md). It needs clearly more hits within 10, a limited loss in mean
# error, no loss within 20, and the score map it was measured with. The floor and a fair
# comparison with the old model are required either way.
GATE_B_W10_MIN = 5.0
GATE_B_W10_CI_LOWER_MIN = 2.5
GATE_B_MAE_MAX = 3.5
GATE_B_MAE_CI_UPPER_MAX = 4.0
# The map GATE-B was measured with. It fails if the table changes.
GATE_B_MEASURED_TABLE = (float(np.sum(QMAP_X)), float(np.sum(QMAP_Y)), len(QMAP_X))


def gate_b(y_true, pred_challenger, pred_incumbent, dates,
           inc_metrics, new_metrics):
    """Evaluate B1-B4. Returns (passed, details)."""
    w10_delta = round(new_metrics['within_10'] - inc_metrics['within_10'], 2)
    mae_regress = round(new_metrics['mae'] - inc_metrics['mae'], 4)
    w20_delta = round(new_metrics['within_20'] - inc_metrics['within_20'], 2)
    ci = date_block_bootstrap(dates, y_true, pred_challenger, pred_incumbent) if dates is not None else None

    b1 = w10_delta >= GATE_B_W10_MIN and ci is not None and ci['w10_delta_ci'][0] > GATE_B_W10_CI_LOWER_MIN
    b2 = mae_regress <= GATE_B_MAE_MAX and ci is not None and ci['mae_delta_ci'][1] < GATE_B_MAE_CI_UPPER_MAX
    b3 = w20_delta >= 0
    mapped = apply_score_qmap(np.arange(0, 101, dtype=float))
    monotone = bool(np.all(np.diff(mapped) >= 0))
    table_ok = (float(np.sum(QMAP_X)), float(np.sum(QMAP_Y)), len(QMAP_X)) == GATE_B_MEASURED_TABLE
    b4 = monotone and table_ok
    passed = bool(b1 and b2 and b3 and b4)
    return passed, {
        'b1_w10_delta': w10_delta, 'b1_pass': bool(b1),
        'b2_mae_regress': mae_regress, 'b2_pass': bool(b2),
        'b3_w20_delta': w20_delta, 'b3_pass': bool(b3),
        'b4_monotone': monotone, 'b4_table_is_measured': bool(table_ok), 'b4_pass': bool(b4),
        'b5_note': 'serving property: band from mapped number, confidence from QMAP_MEASURED (mlPredictor.js, pinned by node suites)',
        'bootstrap': ci,
    }


def main():
    logger.info('Loading training features...')
    # Only the baseline, the labels and the column names are read here.
    train_data = load_features(SCRIPT_DIR / 'features_train.pkl')
    train_baseline = train_data['baseline']
    train_y_actual = train_data['y_actual']
    feature_cols = train_data['feature_cols']
    # The baseline on the original rows, which is what training_metrics was measured on.
    original_rows = masked_copy_blocks(masked_copy_flags(train_data))['original']
    train_baseline, train_y_actual = train_baseline[:original_rows], train_y_actual[:original_rows]
    del train_data  # the rest of the training pickle is not read here

    logger.info('Loading holdout features + trained model...')
    # Small enough to load whole, after its checksum is compared.
    hold_data = load_features(SCRIPT_DIR / 'features_holdout.pkl', mmap=False, verify=True)
    X_hold = hold_data['X']
    # The model reads columns by position, so both files have to come from the same run.
    if list(hold_data['feature_cols']) != list(feature_cols):
        raise SystemExit(
            'features_train.pkl and features_holdout.pkl carry different feature '
            f'columns ({len(feature_cols)} vs {len(hold_data["feature_cols"])}). They '
            'are from different prepare_features.py runs. Re-run prepare_features.py.'
        )
    hold_baseline = np.asarray(hold_data['baseline'], dtype=float)
    hold_y_actual = np.asarray(hold_data['y_actual'], dtype=float)
    hold_cities = hold_data['cities']
    hold_is_realtime = realtime_flags(hold_data)
    if len(hold_is_realtime) != len(hold_y_actual):
        raise SystemExit('features_holdout.pkl carries an is_realtime key that is not row-aligned '
                         'with its y_actual. Re-run prepare_features.py.')

    with open(SCRIPT_DIR / 'best_model.pkl', 'rb') as f:
        model_data = pickle.load(f)
    model = model_data['model']
    # XGBoost notices a different number of columns but not a different order.
    challenger_cols = model_data.get('feature_cols')
    if challenger_cols is not None and list(challenger_cols) != list(feature_cols):
        raise SystemExit(
            'REFUSED: best_model.pkl was trained on a different feature vector than the '
            'matrix this gate scores.\n'
            f'  pickle:  {len(challenger_cols)} columns\n'
            f'  matrix:  {len(feature_cols)} columns\n'
            '  first divergence: '
            + next((f'index {i}: pickle {a!r} vs matrix {b!r}'
                    for i, (a, b) in enumerate(zip(challenger_cols, feature_cols)) if a != b),
                   'lengths differ only')
            + '\nRe-run prepare_features.py and train_model.py against the same corpus.')

    # The training numbers come from train_model.py's cross-validation.
    with open(MODELS_DIR / 'model_metadata.json') as f:
        meta = json.load(f)
    model_train_metrics = meta['training_metrics']

    train_baseline_pred = np.clip(train_baseline, 0, 100)
    baseline_train_metrics = metrics(train_y_actual, train_baseline_pred)

    logger.info('\n========== TRAINING SET (LOCO CV) ==========')
    logger.info(f'Model     — RMSE: {model_train_metrics["rmse"]}  MAE: {model_train_metrics["mae"]}  R²: {model_train_metrics["r2"]}  W10: {model_train_metrics["within_10"]}%')
    logger.info(f'Baseline  — RMSE: {baseline_train_metrics["rmse"]}  MAE: {baseline_train_metrics["mae"]}  R²: {baseline_train_metrics["r2"]}  W10: {baseline_train_metrics["within_10"]}%')

    train_mae_delta = baseline_train_metrics['mae'] - model_train_metrics['mae']
    train_r2_delta = model_train_metrics['r2'] - baseline_train_metrics['r2']
    logger.info(f'Δ         — MAE improvement: {train_mae_delta:+.4f}  R² improvement: {train_r2_delta:+.4f}')

    # The holdout, in one pass.
    logger.info('\nPredicting on holdout (one forward pass)...')
    hold_pred_absolute = reconstruct(model.predict(X_hold), hold_baseline)
    hold_baseline_pred = np.clip(hold_baseline, 0, 100)

    model_hold_metrics = metrics(hold_y_actual, hold_pred_absolute)
    baseline_hold_metrics = metrics(hold_y_actual, hold_baseline_pred)

    logger.info('\n========== HOLDOUT SET (miami + tokyo + barcelona, never seen during training) ==========')
    logger.info(f'Model     — RMSE: {model_hold_metrics["rmse"]}  MAE: {model_hold_metrics["mae"]}  R²: {model_hold_metrics["r2"]}  W10: {model_hold_metrics["within_10"]}%')
    logger.info(f'Baseline  — RMSE: {baseline_hold_metrics["rmse"]}  MAE: {baseline_hold_metrics["mae"]}  R²: {baseline_hold_metrics["r2"]}  W10: {baseline_hold_metrics["within_10"]}%')

    hold_mae_delta = baseline_hold_metrics['mae'] - model_hold_metrics['mae']
    hold_r2_delta = model_hold_metrics['r2'] - baseline_hold_metrics['r2']
    logger.info(f'Δ         — MAE improvement: {hold_mae_delta:+.4f}  R² improvement: {hold_r2_delta:+.4f}')

    # The rows that count: live rows the server would give to the model.
    served = serving_population_mask(hold_baseline)
    rt_all = hold_is_realtime == 1
    rt_mask = rt_all & served
    rt_count = int(rt_mask.sum())
    excluded_no_baseline = int((rt_all & ~served).sum())
    weekly_count = int((~rt_all & served).sum())
    logger.info(
        '\n========== HOLDOUT BREAKDOWN ==========\n'
        f'  gate slice (realtime AND baseline>0): {rt_count:,}\n'
        f'  EXCLUDED realtime rows with baseline==0: {excluded_no_baseline:,} '
        f'(production routes these to the rule engine; the model reconstructs '
        f'0 + clamp(delta) <= 50 against actuals up to 100)\n'
        f'  weekly rows with baseline>0: {weekly_count:,}'
    )

    # The same without the baseline filter, reported only.
    rt_unfiltered = None
    if int(rt_all.sum()) >= 100:
        u_model = metrics(hold_y_actual[rt_all], hold_pred_absolute[rt_all])
        u_base = metrics(hold_y_actual[rt_all], hold_baseline_pred[rt_all])
        rt_unfiltered = {
            'rows': int(rt_all.sum()),
            'model_mae': u_model['mae'], 'baseline_mae': u_base['mae'],
            'model_within_10': u_model['within_10'],
            'mae_improvement': round(u_base['mae'] - u_model['mae'], 4),
            'r2_improvement': round(u_model['r2'] - u_base['r2'], 4),
            'note': 'DIAGNOSTIC ONLY — includes rows production never scores with this model',
        }
        logger.info(f'REALTIME unfiltered (diagnostic, {rt_unfiltered["rows"]:,} rows): '
                    f'model MAE {u_model["mae"]}  baseline MAE {u_base["mae"]}  '
                    f'W10 {u_model["within_10"]}%')

    if rt_count >= 100:
        rt_model_metrics = metrics(hold_y_actual[rt_mask], hold_pred_absolute[rt_mask])
        rt_baseline_metrics = metrics(hold_y_actual[rt_mask], hold_baseline_pred[rt_mask])
        rt_mae_delta = rt_baseline_metrics['mae'] - rt_model_metrics['mae']
        rt_r2_delta = rt_model_metrics['r2'] - rt_baseline_metrics['r2']
        logger.info('GATE SLICE (realtime, baseline>0):')
        logger.info(f'  Model     — MAE: {rt_model_metrics["mae"]}  R²: {rt_model_metrics["r2"]}  W10: {rt_model_metrics["within_10"]}%')
        logger.info(f'  Baseline  — MAE: {rt_baseline_metrics["mae"]}  R²: {rt_baseline_metrics["r2"]}  W10: {rt_baseline_metrics["within_10"]}%')
        logger.info(f'  Δ         — MAE improvement: {rt_mae_delta:+.4f}  R² improvement: {rt_r2_delta:+.4f}')
    else:
        logger.info(f'Gate slice has only {rt_count} rows — too few to be meaningful')
        rt_model_metrics = None
        rt_baseline_metrics = None
        rt_mae_delta = None
        rt_r2_delta = None

    # Live readings only, reported but not decided on: a forecast row holds BestTime's own
    # forecast, and older rows do not say which kind they are.
    live_slice = None
    hold_prov = hold_data.get('label_provenance')
    if hold_prov is not None and rt_count >= 100:
        hold_prov = np.asarray(hold_prov)
        live_mask = rt_mask & (hold_prov == 'live')
        live_count = int(live_mask.sum())
        if live_count >= 100:
            lv_model = metrics(hold_y_actual[live_mask], hold_pred_absolute[live_mask])
            lv_base = metrics(hold_y_actual[live_mask], hold_baseline_pred[live_mask])
            live_slice = {
                'rows': live_count,
                'model_mae': lv_model['mae'], 'baseline_mae': lv_base['mae'],
                'mae_improvement': round(lv_base['mae'] - lv_model['mae'], 4),
                'r2_improvement': round(lv_model['r2'] - lv_base['r2'], 4),
            }
            logger.info(f'LIVE-OBSERVED-only (diagnostic, {live_count:,} rows):')
            logger.info(f'  Model MAE: {lv_model["mae"]}  Baseline MAE: {lv_base["mae"]}  '
                        f'Δ MAE: {live_slice["mae_improvement"]:+.4f}  Δ R²: {live_slice["r2_improvement"]:+.4f}')
        else:
            logger.info(f'LIVE-OBSERVED-only: only {live_count} rows — skipping diagnostic')
    if weekly_count >= 100:
        wk = ~rt_all & served
        wk_model_metrics = metrics(hold_y_actual[wk], hold_pred_absolute[wk])
        wk_baseline_metrics = metrics(hold_y_actual[wk], hold_baseline_pred[wk])
        logger.info(f'WEEKLY-only (mostly tautological if baseline = avg of weekly):')
        logger.info(f'  Model     — MAE: {wk_model_metrics["mae"]}  R²: {wk_model_metrics["r2"]}')
        logger.info(f'  Baseline  — MAE: {wk_baseline_metrics["mae"]}  R²: {wk_baseline_metrics["r2"]}')

    # Per holdout city.
    logger.info('\nPer-holdout-city breakdown (gate slice):')
    per_city = {}
    for city in np.unique(hold_cities):
        mask = (hold_cities == city) & rt_mask
        if int(mask.sum()) < 50:
            logger.info(f'  {city:10s} — only {int(mask.sum())} gate rows, skipping')
            continue
        cm = metrics(hold_y_actual[mask], hold_pred_absolute[mask])
        bm = metrics(hold_y_actual[mask], hold_baseline_pred[mask])
        per_city[str(city)] = {'rows': int(mask.sum()), 'model_mae': cm['mae'],
                               'baseline_mae': bm['mae'], 'model_within_10': cm['within_10']}
        logger.info(f'  {city:10s} — Model MAE: {cm["mae"]:6.2f} (baseline {bm["mae"]:6.2f}, '
                    f'Δ={bm["mae"]-cm["mae"]:+5.2f})  W10: {cm["within_10"]}%')

    incumbent = None
    incumbent_pass = None
    gate_b_result = None
    gate_b_pass = False
    if rt_count >= 100:
        incumbent, incumbent_pass = compare_incumbent(
            rt_mask, hold_y_actual, hold_pred_absolute, feature_cols, X_hold, hold_baseline)
        # GATE-B needs the score map and rows that line up with the old model. Without dates
        # there is no interval, and only the first way to pass is left.
        if QMAP_ENABLED and incumbent and incumbent.get('_gate_rows'):
            rows = incumbent.pop('_gate_rows')
            inc_m, new_m = incumbent.pop('_metrics_pair')
            hold_dates_all = hold_data.get('observed_date')
            gate_dates = None
            if hold_dates_all is not None:
                # cmp_mask covers the whole holdout, like the dates.
                gate_dates = np.asarray(hold_dates_all)[rows['cmp_mask']] \
                    if len(np.asarray(hold_dates_all)) == len(hold_y_actual) else None
            if gate_dates is None:
                logger.warning('GATE-B: features_holdout.pkl carries no observed_date '
                               '(re-run prepare_features.py); the CI arms cannot be '
                               'evaluated, so only the legacy path can admit this run.')
            gate_b_pass, gate_b_result = gate_b(
                rows['y'], rows['challenger'], rows['incumbent'], gate_dates, inc_m, new_m)
            logger.info('\n========== GATE-B (armed 2026-08-28) ==========')
            logger.info('  B1 within-10 vs incumbent: %+.2fpp (need >= +%.1f, CI low > +%.1f) -> %s',
                        gate_b_result['b1_w10_delta'], GATE_B_W10_MIN, GATE_B_W10_CI_LOWER_MIN,
                        'PASS' if gate_b_result['b1_pass'] else 'FAIL')
            logger.info('  B2 MAE regress vs incumbent: %+.3f (need <= +%.1f, CI high < +%.1f) -> %s',
                        gate_b_result['b2_mae_regress'], GATE_B_MAE_MAX, GATE_B_MAE_CI_UPPER_MAX,
                        'PASS' if gate_b_result['b2_pass'] else 'FAIL')
            logger.info('  B3 within-20 delta: %+.2fpp (need >= 0) -> %s',
                        gate_b_result['b3_w20_delta'], 'PASS' if gate_b_result['b3_pass'] else 'FAIL')
            logger.info('  B4 monotone + measured table -> %s',
                        'PASS' if gate_b_result['b4_pass'] else 'FAIL')
        elif incumbent:
            incumbent.pop('_gate_rows', None)
            incumbent.pop('_metrics_pair', None)

    # When the old model's saved holdout has other rows, it cannot be compared here. The band
    # check can: it replays both models on the same live readings. So the two comparisons are
    # left to it, and recorded as left, never as passed. A missing old model still fails.
    incumbent_deferred = bool(
        not ALLOW_NO_BAND_GATE
        and incumbent is not None
        and incumbent.get('status') == 'incomparable'
        and has_onnx(INCUMBENT_DIR)
        and (INCUMBENT_DIR / 'model_metadata.json').exists())
    if incumbent_deferred:
        incumbent['deferred_to_band_gate'] = True
        incumbent_pass = True
        logger.warning('INCUMBENT: %s. Arms 3 and 4 are DEFERRED to the band gate, which '
                       'replays models/incumbent/ through the serving code on the same live '
                       'readings as the candidate.', incumbent.get('reason'))

    logger.info('\n========== SHIP GATE ==========')
    logger.info('Criteria (ALL must hold):')
    logger.info('  1. vs popular_times on the gate slice: MAE down ≥%.0f OR R² up ≥%.2f',
                GATE_MAE_IMPROVEMENT, GATE_R2_IMPROVEMENT)
    logger.info('  2. the MAE arm must not REGRESS (Δ MAE ≥ 0) even when the R² arm carries it')
    logger.info('  3. absolute floor: realtime within-10 ≥ the incumbent\'s measured within-10 '
                'on the same corrected holdout rows (fallback %.1f%% only if no incumbent)',
                STATIC_FLOOR_FALLBACK)
    logger.info('  4. no regression against the incumbent artifact')

    # The floor is what people get today: the old model's share within 10, measured now on the
    # same rows.
    if incumbent and incumbent.get('status') == 'compared':
        floor_value = incumbent['incumbent_realtime_within_10']
        floor_basis = 'incumbent_measured_within_10_same_rows'
        floor_subject_within10 = incumbent['new_realtime_within_10']
        floor_derivation = (
            f"floor = incumbent {incumbent.get('incumbent_version') or '(unversioned)'} "
            f"within-10 = {floor_value}%, measured this run on the same "
            f"{incumbent['comparable_rows']} corrected-axis holdout rows "
            f"({incumbent['basis']}); challenger within-10 on those rows = "
            f"{floor_subject_within10}%. Replaces the stale pre-clock-fix "
            f"constant {STATIC_FLOOR_FALLBACK}% per RETRAIN.md/MODEL-METRICS.md."
        )
    elif incumbent_deferred:
        floor_value = None
        floor_basis = 'deferred_to_band_gate'
        floor_subject_within10 = rt_model_metrics['within_10'] if rt_model_metrics else None
        floor_derivation = (
            'the incumbent could not be aligned to this holdout by its preserved pickle '
            f"({incumbent.get('reason')}); the band gate compares the two artifacts on "
            'identical live readings instead.'
        )
    else:
        floor_value = STATIC_FLOOR_FALLBACK
        floor_basis = 'static_fallback_pre_clock_fix'
        floor_subject_within10 = rt_model_metrics['within_10'] if rt_model_metrics else None
        floor_derivation = (
            f'no measured incumbent available — stale pre-clock-fix constant '
            f'{STATIC_FLOOR_FALLBACK}% used as the floor. Not acceptable for a release.'
        )

    train_pass = (train_mae_delta >= GATE_MAE_IMPROVEMENT) or (train_r2_delta >= GATE_R2_IMPROVEMENT)
    hold_pass = (hold_mae_delta >= GATE_MAE_IMPROVEMENT) or (hold_r2_delta >= GATE_R2_IMPROVEMENT)

    rt_pass = floor_pass = None
    if rt_mae_delta is not None:
        relative_pass = (rt_mae_delta >= GATE_MAE_IMPROVEMENT) or (rt_r2_delta >= GATE_R2_IMPROVEMENT)
        no_mae_regression = rt_mae_delta >= 0
        rt_pass = bool(relative_pass and no_mae_regression)
        floor_pass = bool(floor_basis == 'deferred_to_band_gate'
                          or (floor_subject_within10 is not None
                              and floor_subject_within10 >= floor_value))
        logger.info(f'  1+2 relative:  MAE Δ={rt_mae_delta:+.2f}  R² Δ={rt_r2_delta:+.3f}  '
                    f'→ {"PASS" if rt_pass else "FAIL"}')
        deferred = 'DEFERRED to the band gate' if incumbent_deferred else None
        logger.info(f'  3   floor:     within-10 ={floor_subject_within10}% vs floor '
                    f'{floor_value}% ({floor_basis})  → {deferred or ("PASS" if floor_pass else "FAIL")}')
        logger.info(f'  4   incumbent: → {deferred or ("PASS" if incumbent_pass else "FAIL")}')

    logger.info(f'Diagnostics — training (LOCO CV) {"PASS" if train_pass else "FAIL"}, '
                f'holdout overall {"PASS" if hold_pass else "FAIL"} '
                f'(both dominated by rows where baseline == label)')

    admission_path = None
    if rt_pass is not None:
        # Either way in. The floor and a fair comparison with the old model are required for
        # both.
        legacy_admission = bool(rt_pass and incumbent_pass)
        if legacy_admission:
            admission_path = 'legacy'
        # `incumbent_pass`, not the status: an approximate comparison also says 'compared'.
        elif gate_b_pass and incumbent is not None and incumbent_pass:
            admission_path = 'gate_b'
        overall_pass = bool(floor_pass and admission_path is not None)
        gate_basis = 'holdout_realtime_served'
        verdict = 'ship' if overall_pass else 'do_not_ship'
        if overall_pass and admission_path == 'legacy':
            logger.info('VERDICT: ✅ SHIP (legacy path) — beats the popular_times baseline on '
                        'the served realtime rows, clears the absolute floor, and does not '
                        'regress against the incumbent.')
        elif overall_pass:
            logger.info('VERDICT: ✅ SHIP (GATE-B path) — spends bounded MAE for a within-10 '
                        'gain that clears B1-B4, and clears the absolute floor.')
        else:
            reasons = []
            if not rt_pass:
                reasons.append('does not beat the popular_times baseline on the gate slice')
            if not floor_pass:
                reasons.append(f'realtime within-10 below the {floor_value}% floor ({floor_basis})')
            if not incumbent_pass:
                reasons.append('no honest incumbent comparison, or a regression against it '
                               'that GATE-B did not admit either')
            if QMAP_ENABLED and gate_b_result is not None and not gate_b_pass:
                reasons.append('GATE-B arms not met')
            logger.info('VERDICT: ❌ DO NOT SHIP — %s.', '; '.join(reasons))
    else:
        overall_pass = False
        gate_basis = 'insufficient_gate_rows'
        verdict = 'do_not_ship'
        logger.info('VERDICT: ❌ DO NOT SHIP — fewer than 100 servable realtime holdout rows, '
                    'so nothing honest can be measured. The aggregate holdout number is not a '
                    'substitute: most of those rows are weekly snapshots where the label equals '
                    'the baseline by construction.')

    # The band check decides the rest. A failure here stays a failure.
    point_gate_pass = bool(overall_pass)
    band_gate_required = not ALLOW_NO_BAND_GATE
    if band_gate_required:
        overall_pass = False
        if point_gate_pass:
            verdict = 'pending_band_gate'
        logger.info('BAND GATE: %s. Export with export_model.py, then run '
                    '`node bandEval.js --gate` to score the exported artifact on the live '
                    'time holdout; it sets overall_pass = point AND band.',
                    'point gate passed, overall verdict pending' if point_gate_pass
                    else 'point gate failed, so the artifact cannot ship whatever the band gate says')
    else:
        logger.warning('ML_ALLOW_NO_BAND_GATE=true: the verdict stands on the point gate alone. '
                       'Recorded as band_gate_required false. Not for a release.')

    meta['ship_gate'] = {
        # Live holdout rows the server would serve.
        'overall_pass': overall_pass,
        'gate_basis': gate_basis,
        'verdict': verdict,
        # bandEval.js --gate combines this with its own result.
        'point_gate_pass': point_gate_pass,
        'band_gate_required': band_gate_required,
        'band_gate_status': 'pending' if band_gate_required else 'waived',
        # True when the comparison with the old model was left to the band check.
        'incumbent_deferred_to_band_gate': incumbent_deferred,
        'realtime_rows': rt_count,
        'excluded_no_baseline_rows': excluded_no_baseline,
        'realtime_mae_improvement': round(rt_mae_delta, 4) if rt_mae_delta is not None else None,
        'realtime_r2_improvement': round(rt_r2_delta, 4) if rt_r2_delta is not None else None,
        'realtime_within_10': rt_model_metrics['within_10'] if rt_model_metrics else None,
        'realtime_within_10_floor': floor_value,
        'floor_basis': floor_basis,
        'floor_subject_within_10': floor_subject_within10,
        'floor_derivation': floor_derivation,
        # Whether the score map was on for the numbers above.
        'score_qmap_enabled': bool(QMAP_ENABLED),
        'score_qmap_fitted_on': QMAP_FITTED_ON if QMAP_ENABLED else None,
        # Which way the model passed, and both figures when it costs mean error.
        'admission_path': admission_path,
        'gate_b': gate_b_result,
        'mae_vs_baseline_broken': bool(rt_mae_delta is not None and rt_mae_delta < 0),
        'mae_vs_baseline_figures': ({
            'model_mae': rt_model_metrics['mae'],
            'popular_times_mae': rt_baseline_metrics['mae'],
        } if rt_model_metrics else None),
        'realtime_pass': rt_pass,
        'floor_pass': floor_pass,
        'incumbent_pass': incumbent_pass,
        'incumbent': incumbent,
        # Reported only.
        'realtime_unfiltered_diagnostic': rt_unfiltered,
        'live_slice': live_slice,
        'per_city': per_city,
        # Reported only: mostly weekly rows, where the baseline equals the label.
        'training_mae_improvement': round(train_mae_delta, 4),
        'training_r2_improvement': round(train_r2_delta, 4),
        'holdout_mae_improvement': round(hold_mae_delta, 4),
        'holdout_r2_improvement': round(hold_r2_delta, 4),
        'training_pass_diagnostic': bool(train_pass),
        'holdout_pass_diagnostic': bool(hold_pass),
        'criteria': (
            f'On the holdout rows production actually serves (is_realtime == 1 AND '
            f'baseline_busyness > 0, the same serving_population_mask prepare_features '
            f'filters training with): MAE down ≥{GATE_MAE_IMPROVEMENT} OR R² up '
            f'≥{GATE_R2_IMPROVEMENT} vs the popular_times baseline, AND no MAE regression '
            f'vs that baseline, AND within-10 ≥ the incumbent measured on the same rows '
            f'this run ({floor_value}%, {floor_basis}), AND no MAE '
            f'regression vs the incumbent artifact.'
            + (' AND the band gate: bandEval.js --gate on the live time holdout, run on the '
               'exported artifact, sets overall_pass to point AND band.'
               if band_gate_required else ' (band gate waived by ML_ALLOW_NO_BAND_GATE.)')
        ),
    }
    meta['evaluation'] = {
        'training_loco_cv': model_train_metrics,
        'training_baseline': baseline_train_metrics,
        'holdout': model_hold_metrics,
        'holdout_baseline': baseline_hold_metrics,
        'holdout_cities': sorted(str(c) for c in np.unique(hold_cities)),
    }
    with open(MODELS_DIR / 'model_metadata.json', 'w') as f:
        json.dump(meta, f, indent=2)
    logger.info(f'\nSaved verdict to {MODELS_DIR / "model_metadata.json"}')


if __name__ == '__main__':
    main()
