"""Train the XGBoost crowd model.

Cross-validation leaves one whole city out at a time, so no venue is ever on both sides. The
script stops when an input is wrong: a feature that holds the answer, a label that is not what
serving adds to the baseline, weights out of order, or a number that is not finite.

Settings, all recorded in the metadata:
  FLOCK_TRAIN_DEVICE=auto|cpu|cuda     default auto
  FLOCK_TRAIN_THREADS=<int>            default os.cpu_count()
  FLOCK_EARLY_STOPPING_ROUNDS=<int>    default 0 (off)
  FLOCK_HYPERPARAM_SEARCH=true         default off
  FLOCK_MAX_DEPTH=<int 1..16>          default FIXED_PARAMS max_depth (8)
  FLOCK_N_ESTIMATORS=<int 1..20000>    default FIXED_PARAMS n_estimators (800)
"""

import json
import logging
import os
import pickle
import platform
import time
from pathlib import Path

import numpy as np
import pandas as pd
import sklearn
import xgboost
from sklearn.base import clone
from sklearn.model_selection import GroupKFold, RandomizedSearchCV
from sklearn.metrics import mean_squared_error, mean_absolute_error, r2_score
from xgboost import XGBRegressor

# prepare_features.py filters the training rows with the same mask and keys its cells the same
# way.
from prepare_features import serving_population_mask, realtime_flags, CAT_KEYS, REFINED_KEYS
# Which rows get a masked copy, and the values the mask uses.
from prepare_features import (CorpusContractError, LIVE_MISSING_AGE_H, LIVE_READING_FEATURES,
                              MASKED_COPY_CODES, live_mask_copy_sources, masked_copy_blocks,
                              masked_copy_flags)
from features_io import load_features

logging.basicConfig(level=logging.INFO, format='[%(levelname)s] %(message)s')
logger = logging.getLogger(__name__)

SCRIPT_DIR = Path(__file__).parent
MODELS_DIR = SCRIPT_DIR.parent / 'models'
RANDOM_STATE = 42

# Only when model_metadata.json holds none; mlPredictor.js reads it from there.
DEFAULT_DELTA_CLAMP = (-30.0, 30.0)


class LeakageError(RuntimeError):
    """A feature holds something the model must not see."""


class LabelContractError(RuntimeError):
    """The label is not what the server adds to the baseline."""


# get_feature_columns() already leaves these out. Training refuses them too, in case one comes
# back.
FORBIDDEN_FEATURES = {
    'busyness_pct': 'the absolute label',
    'delta_label': 'the training target',
    'y_actual': 'the absolute label',
    # With the baseline as a feature the model could score well by copying it.
    'baseline_busyness': 'the popular_times baseline — it is the answer, not an input',
    'has_venue_baseline': 'a one-bit copy of baseline_busyness > 0',
    'sample_weight': 'the training weight — encodes the label regime',
    'label_provenance': 'encodes the label regime',
    'is_realtime': ('1 on every prediction serving makes, so as a feature it encodes only the '
                    'label regime of a training row; carried in '
                    'the pickle, read through prepare_features.realtime_flags'),
    'venue_id': 'an identifier — as a feature it is pure venue memorization',
    'latitude': 'geographic overfitting — lat/lng are a city lookup table',
    'longitude': 'geographic overfitting — lat/lng are a city lookup table',
    'lat_bin': 'geographic overfitting',
    'lng_bin': 'geographic overfitting',
}

# A feature equal to one of these on this share of rows counts as a copy of it. Weekly rows have
# a delta of 0, so an honest all-zero feature stays well below.
COPY_DETECTION_THRESHOLD = 0.99
COPY_DETECTION_SAMPLE = 200_000

# quick_eval.py uses the same floor for its cities.
PER_CITY_MIN_ROWS = 50


def assert_no_forbidden_features(feature_cols) -> None:
    """Refuse a forbidden feature by name."""
    hits = [(c, FORBIDDEN_FEATURES[c]) for c in feature_cols if c in FORBIDDEN_FEATURES]
    if hits:
        raise LeakageError(
            'The feature matrix carries column(s) that must never be features:\n'
            + '\n'.join(f'    {c}: {why}' for c, why in hits)
            + '\n  These are excluded by name in prepare_features.get_feature_columns(). '
              'If one is back, the exclude set was relaxed — restore it there. '
              'Do NOT relax this check to make a retrain run.'
        )


def assert_no_label_shaped_feature(X, feature_cols, probes, rows=None) -> dict:
    """Refuse a forbidden feature under another name: any column that equals the baseline, the
    label or the target on almost every row.

    A fixed sample, so two runs agree. `rows` limits it to the first rows, the original ones
    of a matrix with masked copies.
    """
    n = X.shape[0] if rows is None else int(rows)
    if n > COPY_DETECTION_SAMPLE:
        idx = np.random.default_rng(RANDOM_STATE).choice(n, COPY_DETECTION_SAMPLE, replace=False)
        idx.sort()
    else:
        idx = np.arange(n)

    worst = {}
    offences = []
    # Read once: X may be mapped from a file beside the pickle.
    sampled = np.asarray(X[idx])
    refs = {probe_name: np.asarray(probe)[idx].astype(np.float64)
            for probe_name, probe in probes.items()}
    for j, name in enumerate(feature_cols):
        col = np.asarray(sampled[:, j], dtype=np.float64)
        if len(np.unique(col)) <= 1:
            # A constant column can leak nothing, and an all-zero one would match the many zero
            # deltas.
            continue
        for probe_name, ref in refs.items():
            share = float(np.mean(np.isclose(col, ref, rtol=1e-3, atol=1e-2)))
            if share > worst.get(name, (0.0, ''))[0]:
                worst[name] = (share, probe_name)
            if share > COPY_DETECTION_THRESHOLD:
                offences.append((name, probe_name, share))
    if offences:
        raise LeakageError(
            'Feature column(s) reproduce a quantity the model must not see:\n'
            + '\n'.join(f'    {c} matches {p} on {s * 100:.2f}% of sampled rows'
                        for c, p, s in offences)
            + '\n  This is the popular_times leak from the retrain doctrine, arriving '
              'under a different column name. A delta model whose features contain the '
              'baseline is scoring itself against its own answer.'
        )
    top = sorted(((s, n_, p) for n_, (s, p) in worst.items()), reverse=True)[:3]
    logger.info('Leak scan: %d features checked against %d reference quantities; '
                'closest matches %s',
                len(feature_cols), len(probes),
                ', '.join(f'{n_}~{p} {s * 100:.1f}%' for s, n_, p in top))
    return {'features_checked': len(feature_cols),
            'sampled_rows': int(len(idx)),
            'threshold_pct': COPY_DETECTION_THRESHOLD * 100,
            'closest_match': ({'feature': top[0][1], 'reference': top[0][2],
                               'match_pct': round(top[0][0] * 100, 2)} if top else None)}


# The delta contract, which has to agree with services/mlPredictor.js.
def resolve_clamp(metadata: dict) -> tuple:
    """The clamp the server applies, from the metadata it reads."""
    raw = metadata.get('delta_clamp_range')
    if raw is None:
        logger.warning('model_metadata.json has no delta_clamp_range yet — using the '
                       'default %s, the same fallback mlPredictor.js uses. '
                       'export_model.py writes the key.', list(DEFAULT_DELTA_CLAMP))
        return DEFAULT_DELTA_CLAMP
    if (not isinstance(raw, (list, tuple)) or len(raw) != 2
            or not all(isinstance(v, (int, float)) and np.isfinite(v) for v in raw)
            or raw[0] >= raw[1]):
        raise LabelContractError(
            f'metadata.delta_clamp_range={raw!r} is not a finite [lo, hi] pair with lo < hi. '
            'mlPredictor.js destructures it straight into Math.max/Math.min.')
    return (float(raw[0]), float(raw[1]))


def assert_delta_label(y, y_actual, baseline, label_type: str) -> None:
    """The target must be exactly what the server adds to the baseline: busyness_pct -
    baseline_busyness.
    """
    if label_type != 'delta':
        raise LabelContractError(
            f"features_train.pkl declares label_type={label_type!r}. "
            'services/mlPredictor.js only reconstructs `baseline + clamp(delta)` when '
            "metadata.label_type == 'delta'; anything else ships the raw model output "
            'as the score. This script evaluates on the delta contract, so it refuses '
            'to train a label it would then measure wrongly.')
    for name, arr in (('y_actual', y_actual), ('baseline', baseline)):
        if arr is None:
            raise LabelContractError(
                f'label_type is "delta" but features_train.pkl carries no {name}. '
                'Without it the absolute-scale reconstruction cannot be checked or '
                'measured. Re-run prepare_features.py.')
    implied = np.asarray(y_actual, dtype=np.float64) - np.asarray(baseline, dtype=np.float64)
    diff = np.abs(np.asarray(y, dtype=np.float64) - implied)
    worst = float(diff.max()) if len(diff) else 0.0
    if worst > 0.01:
        bad = int((diff > 0.01).sum())
        k = int(np.argmax(diff))
        raise LabelContractError(
            f'The training target is NOT the delta the server reconstructs from: '
            f'{bad} of {len(diff)} rows have y != y_actual - baseline (worst {worst:.4f} '
            f'at row {k}: y={float(y[k]):.4f}, y_actual={float(y_actual[k]):.4f}, '
            f'baseline={float(baseline[k]):.4f}).\n'
            '  services/mlPredictor.js computes score = baseline + clamp(model_output). '
            'A target that is not that difference is added to the baseline anyway at '
            'serving time — silently, and in the wrong units.')
    logger.info('Delta contract OK: y == y_actual - baseline on all %d rows '
                '(max deviation %.2e). Sign convention: positive delta = busier than '
                'the popular_times baseline, in busyness percentage points.',
                len(diff), worst)


def assert_weighting_matches_provenance(sample_weight, is_realtime, provenance,
                                        run_length_divisor=None, masked_copy=None) -> dict:
    """Weekly rows weigh less than forecast rows, and forecast rows less than live ones, with
    one weight per kind.

    prepare_features.py sets the numbers; only the order and consistency are checked here. A
    live row's weight may have been divided by `run_length_divisor`, and a masked copy keeps
    its source row's weight.
    """
    if sample_weight is None:
        raise LabelContractError(
            'features_train.pkl carries no sample_weight. The v2.3.1 blend weights '
            'weekly anchor rows at 0.05 and vendor-forecast labels at 0.3; training '
            'unweighted would put 84% of the loss on rows where the label equals the '
            'baseline by construction — the v2.2.1 failure.')
    w = np.asarray(sample_weight, dtype=np.float64)
    if not np.all(np.isfinite(w)) or np.any(w < 0) or w.sum() <= 0:
        raise LabelContractError('sample_weight must be finite, non-negative and not all zero.')

    rt = np.asarray(is_realtime).astype(bool)
    prov = np.asarray(provenance).astype(str) if provenance is not None else None
    if run_length_divisor is None:
        tier_w = w
    else:
        div = np.asarray(run_length_divisor, dtype=np.float64)
        if (len(div) != len(w) or not np.all(np.isfinite(div)) or np.any(div < 1)
                or np.any(div != np.floor(div))):
            raise LabelContractError(
                'run_length_divisor must be a whole number >= 1 on every row, aligned with '
                'sample_weight.')
        live = rt & (prov == 'live') if prov is not None else rt
        if np.any(div[~live] != 1):
            raise LabelContractError(
                f'{int((div[~live] != 1).sum())} row(s) that are not live readings carry a '
                'run-length divisor above 1. Only a live reading can repeat a vendor update.')
        tier_w = w * div
    copies = None
    if masked_copy is not None and np.asarray(masked_copy).any():
        copies = np.asarray(masked_copy) != 0
        if len(copies) != len(w):
            raise LabelContractError('masked_copy must be aligned with sample_weight.')
    tiers = {'weekly_anchor': ~rt}
    if prov is not None:
        tiers['realtime_vendor_forecast'] = rt & (prov == 'forecast')
        tiers['realtime_observed'] = rt & (prov != 'forecast')
    else:
        tiers['realtime'] = rt

    summary = {}
    for name, mask in tiers.items():
        if not mask.any():
            continue
        vals = np.unique(np.round(tier_w[mask], 6))
        if len(vals) > 1:
            raise LabelContractError(
                f'Tier {name} carries {len(vals)} different sample weights {vals.tolist()}'
                f'{" (weight x run-length divisor)" if run_length_divisor is not None else ""}. '
                'Each provenance tier must have one weight, or the loss no longer means '
                'what prepare_features.py says it means.')
        summary[name] = {'rows': int(mask.sum()), 'weight': float(vals[0]),
                         'weight_share_pct': round(float(w[mask].sum() / w.sum()) * 100, 2)}
        if run_length_divisor is not None and name != 'weekly_anchor':
            summary[name]['rows_divided_by_run_length'] = int((div[mask] > 1).sum())
            summary[name]['weight_sum'] = round(float(w[mask].sum()), 3)
        if copies is not None:
            summary[name]['masked_copy_rows'] = int(copies[mask].sum())

    order = [k for k in ('weekly_anchor', 'realtime_vendor_forecast', 'realtime_observed',
                         'realtime') if k in summary]
    weights = [summary[k]['weight'] for k in order]
    if weights != sorted(weights):
        raise LabelContractError(
            f'Sample weights are not ordered weekly <= vendor-forecast <= observed: '
            f'{ {k: summary[k]["weight"] for k in order} }. A vendor forecast outranking a '
            'live observation teaches the model to reproduce BestTime, not reality.')
    logger.info('Sample-weight tiers: %s', json.dumps(summary))
    return summary


# A matrix prepared with FLOCK_LIVE_MASK_COPIES=on carries copies of its live rows with the
# readings masked. They train in every fit, but every metric, the leak scan and the
# early-stopping split read the original rows only. Each copy is checked against its source row
# before anything counts on the mark.
def _same_rows(a, b) -> bool:
    a, b = np.asarray(a), np.asarray(b)
    return bool(np.array_equal(a, b, equal_nan=a.dtype.kind == 'f'))


def assert_masked_copies(masked_copy, X, feature_cols, is_realtime, per_row, cell_stats) -> dict:
    """Every row marked as a masked copy is the one prepare_features writes of its source row.

    `per_row` is {name: array} of the other per-row values; `cell_stats` is the pickle's
    category_cell_stats. Returns the row counts, or None without copies.
    """
    flags = np.asarray(masked_copy)
    if not flags.any():
        return None
    try:
        blocks = masked_copy_blocks(flags)
    except CorpusContractError as err:
        raise LabelContractError(str(err)) from err
    n0, n_b, n_c = blocks['original'], blocks['offset_only'], blocks['no_reading']
    cols = list(feature_cols)
    absent = [c for c in LIVE_READING_FEATURES if c not in cols]
    if absent:
        raise LabelContractError(
            f'features_train.pkl marks {n_b + n_c} rows as masked copies, but the feature '
            f'matrix has no {absent}: there is nothing a copy could have masked.')
    idx_b, idx_c = live_mask_copy_sources(X, cols, is_realtime, rows=n0)
    if (len(idx_b), len(idx_c)) != (n_b, n_c):
        raise LabelContractError(
            f'features_train.pkl marks {n_b} offset-only and {n_c} no-reading masked copies, '
            f'but its {n0} original rows call for {len(idx_b)} and {len(idx_c)} (one offset-only '
            'copy per realtime row with a reading and an offset, one no-reading copy per '
            'realtime row with either). The marked rows are not the copies '
            'prepare_features.py writes.')
    src = np.concatenate([idx_b, idx_c])
    for name, values in per_row.items():
        if values is None:
            continue
        values = np.asarray(values)
        if not _same_rows(values[n0:], values[src]):
            raise LabelContractError(
                f'A masked copy must carry its source row\'s {name}, and at least one does not. '
                'Everything but the masked live features is the source row\'s by definition; '
                'a copy with another label, weight or city is a new training row under a '
                'copy\'s mark.')
    if cell_stats:
        indexes = {'row_group': cell_stats.get('row_group')}
        for block_name in ('category', 'refined'):
            indexes[f'{block_name}.row_cell'] = (cell_stats.get(block_name) or {}).get('row_cell')
        for name, values in indexes.items():
            if values is None:
                continue
            values = np.asarray(values)
            if len(values) != len(flags):
                raise LabelContractError(
                    f'category_cell_stats.{name} has {len(values)} entries for {len(flags)} '
                    'rows, so a masked copy cannot be checked against its source row\'s '
                    'category cell.')
            if not np.array_equal(values[n0:], values[src]):
                raise LabelContractError(
                    'A masked copy must sit in its source row\'s category cell, and at least '
                    f'one does not (category_cell_stats.{name}). The per-fold category '
                    'features of a copy are read through these indexes and the subset rule '
                    'is held on the original rows alone, so a copy filed under another cell '
                    'would be scored against a category mean its source row never had.')
    every_copy = {cols.index('last_live_dev'): 0.0,
                  cols.index('last_live_age_h'): float(LIVE_MISSING_AGE_H)}
    no_reading_only = {cols.index('recent_offset'): 0.0, cols.index('recent_offset_n'): 0.0}
    for j, name in enumerate(cols):
        col = np.asarray(X[:, j])
        copies, source = col[n0:], col[src]
        if j in every_copy:
            ok = bool((copies == every_copy[j]).all())
        elif j in no_reading_only:
            ok = (_same_rows(copies[:n_b], source[:n_b])
                  and bool((copies[n_b:] == no_reading_only[j]).all()))
        else:
            ok = _same_rows(copies, source)
        if not ok:
            raise LabelContractError(
                f'Feature {name} of at least one masked copy is not what prepare_features.py '
                'writes: last_live_dev 0 and last_live_age_h '
                f'{LIVE_MISSING_AGE_H} on every copy, recent_offset and recent_offset_n 0 on '
                'the no-reading copies, and every other column the source row\'s.')
    logger.info('Masked copies OK: %d offset-only and %d no-reading copies after %d original '
                'rows, each equal to its source row outside the masked live features. '
                'Metrics below are measured on the original rows; the copies are reported '
                'as their own two populations.', n_b, n_c, n0)
    return {'original_rows': n0, 'offset_only': n_b, 'no_reading': n_c,
            'matrix_rows': int(len(flags))}


# category_baseline and refined_category_baseline are averages of the label over every training
# city. In cross-validation the held-out city would have helped build its own features, so both
# are refitted for each fold without it. RETRAIN.md explains why one shared map per fold is the
# only safe way, under "Category baselines".
#
# The shipped model still trains on the whole-frame map, because that is the one mlPredictor.js
# serves.
CATEGORY_FEATURES = ('category_baseline', 'refined_category_baseline')
CELL_STATS_MIN_VERSION = 2


class FoldCategoryBaselines:
    """Both category averages, refitted from a fold's training rows only.

    It reads `category_cell_stats` from the pickle: label sums and counts per city and cell,
    and each row's position in them. Those positions only mean something for this exact X, so
    they are checked against the rows first.
    """

    def __init__(self, cell_stats, cities, feature_cols, y_actual, masked_copy=None):
        self.active = False
        self.reason = None
        self.version = None
        self.col_index = {}
        # None when every row is an original.
        self.original = None
        if masked_copy is not None and np.asarray(masked_copy).any():
            self.original = np.asarray(masked_copy) == 0
            if len(self.original) != len(y_actual):
                raise LabelContractError(
                    f'masked_copy has {len(self.original)} entries for {len(y_actual)} rows.')
        present = [c for c in CATEGORY_FEATURES if c in feature_cols]
        if not present:
            self.reason = ('the feature matrix carries neither category_baseline nor '
                           'refined_category_baseline, so there is no label-mean feature '
                           'to refit')
            logger.info('Per-fold category baselines: not applicable — %s.', self.reason)
            return
        if len(present) != len(CATEGORY_FEATURES):
            raise LabelContractError(
                f'The feature matrix carries {present} but not all of {list(CATEGORY_FEATURES)}. '
                'Both are means of busyness_pct and both must be refitted per fold, or the '
                'one left behind keeps the leak open while the metadata claims it is closed.')
        if not cell_stats:
            raise LabelContractError(
                'features_train.pkl carries category_baseline / refined_category_baseline '
                'but no category_cell_stats. Those two features are label means fitted on '
                'the whole training frame; without the per-(city, cell) statistics this '
                'script cannot refit them inside a fold, and every cross-validation number '
                'below would be optimistic by an unmeasured amount. Re-run '
                'prepare_features.py, which writes them.')

        version = cell_stats.get('version', 1)
        if version < CELL_STATS_MIN_VERSION:
            raise LabelContractError(
                f'features_train.pkl carries category_cell_stats v{version}, but this '
                f'script requires v{CELL_STATS_MIN_VERSION}. v1 aggregated the label '
                'sums AFTER the serving-population filter while the feature they '
                'replace is fitted BEFORE it, so a "leak-corrected" fold map built '
                'from them moves category_baseline by ~9.3 points for reasons that '
                'have nothing to do with the leak (which moves it ~0.17). The '
                'resulting cross-validation number would not describe the shipped '
                'model. Re-run prepare_features.py, which now fits the aggregates on '
                'the pre-filter frame.')
        if cell_stats.get('fit_population') != 'pre_serving_filter':
            raise LabelContractError(
                'category_cell_stats.fit_population is '
                f'{cell_stats.get("fit_population")!r}; a per-fold refit is only a '
                'correction if its aggregates were fitted on the same population as '
                'the map it replaces (pre_serving_filter).')
        self.version = version
        n = len(y_actual)
        self.n_rows = n
        if cell_stats.get('group_col') != 'city':
            raise LabelContractError(
                f'category_cell_stats groups on {cell_stats.get("group_col")!r}, but this '
                'CV holds out a CITY per fold. A per-fold refit needs the statistics '
                'grouped on the same key the folds are.')
        self.groups = [str(g) for g in cell_stats['groups']]
        self.group_index = {g: i for i, g in enumerate(self.groups)}
        row_group = _row_index(cell_stats['row_group'])
        if len(row_group) != n:
            raise LabelContractError(
                f'category_cell_stats.row_group has {len(row_group)} entries for {n} rows. '
                'It is a positional index into X; a length mismatch means the statistics '
                'and the matrix came from different prepare_features.py runs.')
        # City codes instead of strings, which would take gigabytes.
        names, codes = city_codes(cities)
        code_of = {name: k for k, name in enumerate(names)}
        group_code = np.array([code_of.get(g, -1) for g in self.groups], dtype=np.int32)
        mismatch = group_code[row_group] != codes
        del codes
        if mismatch.any():
            bad = int(mismatch.sum())
            raise LeakageError(
                f'category_cell_stats.row_group disagrees with the city of {bad} rows. '
                'The statistics are positionally aligned to X by construction, so a '
                'disagreement means they describe a different row order — a per-fold map '
                'built from them would exclude the wrong city and the "honest" number '
                'would be fiction.')
        del mismatch
        self.row_group = row_group

        y64 = np.asarray(y_actual, dtype=np.float64)
        finite = np.isfinite(y64)
        self.blocks = {}
        for name, keys in (('category', CAT_KEYS), ('refined', REFINED_KEYS)):
            block = cell_stats.get(name)
            if block is None:
                raise LabelContractError(f'category_cell_stats has no {name!r} block.')
            if list(block['keys']) != list(keys):
                raise LabelContractError(
                    f'category_cell_stats[{name!r}] is keyed on {list(block["keys"])} but '
                    f'prepare_features keys that map on {list(keys)}. The refit would '
                    'aggregate over a different cell than the feature it replaces.')
            row_cell = _row_index(block['row_cell'])
            sums = np.asarray(block['sums'], dtype=np.float64)
            counts = np.asarray(block['counts'], dtype=np.int64)
            n_cells = len(block['cells'])
            if len(row_cell) != n:
                raise LabelContractError(
                    f'category_cell_stats[{name!r}].row_cell has {len(row_cell)} entries '
                    f'for {n} rows.')
            if sums.shape != (len(self.groups), n_cells) or counts.shape != sums.shape:
                raise LabelContractError(
                    f'category_cell_stats[{name!r}] sums/counts are {sums.shape}/'
                    f'{counts.shape}, expected {(len(self.groups), n_cells)}.')
            # Recount the sums from the rows themselves: if the positions belonged to another
            # matrix, the totals would differ. Compared with rows_sums, because sums covers more
            # rows than X.
            rows_counts = np.asarray(block['rows_counts'], dtype=np.int64)
            rows_sums = np.asarray(block['rows_sums'], dtype=np.float64)
            flat = row_group.astype(np.int64) * n_cells + row_cell
            rebuilt_sum = np.bincount(flat[finite], weights=y64[finite],
                                      minlength=len(self.groups) * n_cells)
            rebuilt_cnt = np.bincount(flat[finite],
                                      minlength=len(self.groups) * n_cells)
            if not np.array_equal(rebuilt_cnt.reshape(rows_counts.shape), rows_counts):
                raise LeakageError(
                    f'category_cell_stats[{name!r}].rows_counts do not match the counts '
                    'implied by row_cell/row_group on this pickle\'s own rows. The '
                    'statistics describe a different frame.')
            if not np.allclose(rebuilt_sum.reshape(rows_sums.shape), rows_sums,
                               rtol=0, atol=1e-6):
                raise LeakageError(
                    f'category_cell_stats[{name!r}].rows_sums do not match the label sums '
                    'implied by row_cell/row_group on this pickle\'s own rows.')
            # No cell may hold more original rows than the frame it was fitted on.
            if self.original is None:
                original_counts = rows_counts
            else:
                original_counts = np.bincount(
                    flat[finite & self.original],
                    minlength=len(self.groups) * n_cells).reshape(rows_counts.shape)
            if (original_counts > counts).any():
                raise LeakageError(
                    f'category_cell_stats[{name!r}] has more rows in a cell than the '
                    'pre-filter aggregates do. The matrix rows must be a subset of the '
                    'rows the aggregates were fitted on; they are not, so the two came '
                    'from different runs.')
            self.blocks[name] = {'row_cell': row_cell, 'sums': sums, 'counts': counts,
                                 'n_cells': n_cells}

        # A cell's neighbours are the hours present in the map, so the order is rebuilt for each
        # fold.
        cells = list(cell_stats['category']['cells'])
        cat_key = np.array([c[0] for c in cells], dtype=object)
        try:
            dow = np.array([float(c[1]) for c in cells])
            hour = np.array([float(c[2]) for c in cells])
        except (TypeError, ValueError) as err:
            raise LabelContractError(
                'category_cell_stats.category cell keys carry a non-numeric day_of_week or '
                f'hour ({err}). prepare_features sorts those columns numerically before '
                'smoothing; without the same order the rebuilt map blends the wrong '
                'neighbours.') from err
        self._cell_order = np.lexsort((hour, dow, cat_key.astype(str)))
        pair = np.array([f'{c}\x1f{d}' for c, d in zip(cat_key.astype(str), dow)], dtype=object)
        _, self._pair_id = np.unique(pair.astype(str), return_inverse=True)

        self.active = True
        self.col_index = {c: feature_cols.index(c) for c in CATEGORY_FEATURES}
        logger.info(
            'Per-fold category baselines ARMED: %d coarse cells, %d refined cells over %d '
            'cities; both label-mean features are rebuilt from each fold\'s training rows '
            'before that fold is fitted or scored.',
            self.blocks['category']['n_cells'], self.blocks['refined']['n_cells'],
            len(self.groups))

    def _cell_means(self, name, keep):
        block = self.blocks[name]
        s = block['sums'][keep].sum(0)
        c = block['counts'][keep].sum(0)
        supported = c > 0
        means = np.full(block['n_cells'], np.nan)
        means[supported] = np.round(s[supported] / c[supported], 1)
        return means, supported, float(s.sum()), int(c.sum())

    def _smooth_coarse(self, means, supported):
        """prepare_features._smooth_category_hours, on the cells the fold supports."""
        order = self._cell_order[supported[self._cell_order]]
        out = np.full(len(means), np.nan)
        if len(order) == 0:
            return out
        m = means[order]
        pair = self._pair_id[order]
        prev = m.copy()
        nxt = m.copy()
        if len(order) > 1:
            same_as_prev = pair[1:] == pair[:-1]
            prev[1:] = np.where(same_as_prev, m[:-1], m[1:])
            nxt[:-1] = np.where(same_as_prev, m[1:], m[:-1])
        out[order] = np.round(m * 0.6 + prev * 0.2 + nxt * 0.2, 1)
        return out

    def columns_for_fold(self, held_out_city):
        """The two feature columns as a map fitted without `held_out_city` (one name or
        several).

        Every row of the fold gets the same map, so nothing in it can give the held-out city
        away.
        """
        if not self.active:
            raise RuntimeError('columns_for_fold called on an inactive refitter.')
        held = ([held_out_city] if isinstance(held_out_city, str)
                else list(held_out_city))
        keep = np.ones(len(self.groups), dtype=bool)
        for name in held:
            g = self.group_index.get(str(name))
            if g is None:
                raise LabelContractError(
                    f'Fold holds out city {name!r}, which is not one of the '
                    f'{len(self.groups)} cities in category_cell_stats.')
            keep[g] = False

        cat_means, cat_supported, s_total, n_total = self._cell_means('category', keep)
        if n_total == 0:
            raise LabelContractError(
                f'Removing {held_out_city!r} leaves no labelled rows to fit the category '
                'baselines on.')
        global_mean = round(s_total / n_total, 1)
        cat_map = self._smooth_coarse(cat_means, cat_supported)
        cat_col = cat_map[self.blocks['category']['row_cell']]
        cat_col = np.where(np.isnan(cat_col), global_mean, cat_col)

        ref_means, _, _, _ = self._cell_means('refined', keep)
        ref_col = ref_means[self.blocks['refined']['row_cell']]
        # As add_baseline_features fills it: from the row's category value.
        ref_col = np.where(np.isnan(ref_col), cat_col, ref_col)
        return {self.col_index['category_baseline']: cat_col.astype(np.float32),
                self.col_index['refined_category_baseline']: ref_col.astype(np.float32)}

    def apply_to(self, X_block, rows, fold_cols):
        """A fold's map written into a copy of the matrix."""
        for j, col in fold_cols.items():
            X_block[:, j] = col[rows]
        return X_block

    def verify_reproduces_shipped(self, X):
        """Leave out no city and require the rebuilt columns to equal X's own exactly. Run
        before any fold is fitted. Returns the largest difference.
        """
        if not self.active:
            return None
        cols = self.columns_for_fold([])
        worst = 0.0
        for name, j in self.col_index.items():
            shipped = np.asarray(X[:, j], dtype=np.float64)
            rebuilt = np.asarray(cols[j], dtype=np.float64)
            diff = np.abs(rebuilt - shipped)
            worst = max(worst, float(diff.max()))
            if diff.max() > 0:
                bad = int((diff > 0).sum())
                raise LeakageError(
                    f'Rebuilding {name} from category_cell_stats with NO city held out '
                    f'does not reproduce the shipped column: {bad} of {len(diff)} rows '
                    f'differ, by up to {diff.max():.4f}. The per-fold map is therefore '
                    'not "the shipped map minus one city", and any cross-validation '
                    'number computed from it would describe a model that is not the one '
                    'this script saves. Most likely the aggregates were fitted on a '
                    'different population than build_category_baseline_maps was.')
        logger.info('Per-fold category baselines reproduce the shipped columns exactly '
                    'with no city held out (max |diff| = %g). The only thing a fold map '
                    'changes is the held-out city.', worst)
        return worst

    def fold_shift(self, X, fold_cols):
        """How far this fold's map moved the two features, on the original rows."""
        out = {}
        for name, j in self.col_index.items():
            before = np.asarray(X[:, j], dtype=np.float64)
            after = np.asarray(fold_cols[j], dtype=np.float64)
            diff = np.abs(after - before)
            if self.original is not None:
                diff = diff[self.original]
            out[name] = {'rows_changed_pct': round(float(np.mean(diff > 1e-6) * 100), 2),
                         'mean_abs_shift': round(float(diff.mean()), 4),
                         'max_abs_shift': round(float(diff.max()), 4)}
        return out


def city_codes(cities) -> tuple:
    """(names, codes): the distinct cities as sorted strings, and each row's index into them.
    Integers instead of strings, for memory.
    """
    local, uniques = pd.factorize(np.asarray(cities, dtype=object), use_na_sentinel=False)
    labels = [str(u) for u in uniques]
    names = sorted(set(labels))
    position = {name: k for k, name in enumerate(names)}
    dtype = np.int16 if len(names) <= np.iinfo(np.int16).max else np.int32
    remap = np.array([position[label] for label in labels], dtype=dtype)
    return names, remap[local]


def _row_index(values) -> np.ndarray:
    """A per-row index, int32 where it fits and int64 otherwise."""
    a = np.asarray(values)
    if (a.dtype.kind == 'i' and a.dtype.itemsize <= 4) or (a.dtype.kind == 'u' and a.dtype.itemsize <= 2):
        return a.astype(np.int32, copy=False)
    return np.asarray(a, dtype=np.int64)


def _cities_in(codes, rows, names) -> set:
    """The names of the cities among `rows`."""
    present = np.bincount(codes[rows], minlength=len(names))
    return {names[k] for k in np.flatnonzero(present)}


class LocoFolds:
    """The leave-one-city-out folds as (train rows, validation rows, city). The training rows
    are rebuilt when a fold is reached, as GroupKFold would give them, instead of keeping
    thirty long index arrays.
    """

    def __init__(self, n_rows):
        self._n = int(n_rows)
        self._held = []

    def append(self, va, city):
        if self._n <= np.iinfo(np.int32).max:
            va = np.asarray(va).astype(np.int32, copy=False)
        self._held.append((va, city))

    def __len__(self):
        return len(self._held)

    def held_out(self, i):
        """Fold i's validation rows and city."""
        return self._held[i]

    def training_mask(self, i):
        """Fold i's training rows as a mask."""
        va, _ = self._held[i]
        keep = np.ones(self._n, dtype=bool)
        keep[va] = False
        return keep

    def __getitem__(self, i):
        va, city = self._held[i]
        return np.flatnonzero(self.training_mask(i)), va, city

    def __iter__(self):
        for i in range(len(self._held)):
            yield self[i]


def assert_group_disjoint(cv, X, y, groups) -> LocoFolds:
    """No fold may share a city between its two sides, each fold holds out one city, and every
    row is predicted exactly once.
    """
    names, codes = city_codes(groups)
    seen = np.zeros(len(y), dtype=np.int32)
    folds = LocoFolds(len(y))
    for i, (tr, va) in enumerate(cv.split(X, y, groups=codes)):
        g_tr, g_va = _cities_in(codes, tr, names), _cities_in(codes, va, names)
        overlap = g_tr & g_va
        if overlap:
            raise LeakageError(
                f'CV fold {i} trains and validates on the same city/cities '
                f'{sorted(overlap)}. Cities are the grouping key precisely because a '
                'venue never spans two of them; an overlapping fold puts a venue on '
                'both sides and every metric below becomes memorization.')
        if len(g_va) != 1:
            raise LeakageError(
                f'CV fold {i} holds out {len(g_va)} cities {sorted(g_va)}, not 1. '
                'This is meant to be leave-one-city-out; n_splits must equal the '
                'number of cities.')
        seen[va] += 1
        folds.append(va, sorted(g_va)[0])
    if not np.all(seen == 1):
        raise LeakageError(
            f'{int((seen == 0).sum())} rows were never in a validation fold and '
            f'{int((seen > 1).sum())} were in more than one. Out-of-fold predictions '
            'would be NaN or overwritten.')
    logger.info('Split check OK: %d leave-one-city-out folds, no city on both sides, '
                'every row predicted exactly once.', len(folds))
    return folds


# A very large X is kept in a .npy file beside its pickle and read in row chunks, because X[tr]
# would be a second whole copy in memory. XGBoost gets the same rows either way;
# test_iter_train.py checks that the model comes out the same.
ITER_CHUNK_ROWS = 262_144


def reads_in_chunks(X) -> bool:
    """True for an X mapped from beside its pickle."""
    return isinstance(X, np.memmap)


def _check_rows(n_rows, rows):
    """None (every row), a mask, or sorted row indices."""
    if rows is None:
        return None
    rows = np.asarray(rows)
    if rows.dtype == bool:
        if len(rows) != n_rows:
            raise ValueError(f'a row mask of {len(rows)} entries for {n_rows} rows')
        return rows
    if rows.dtype.kind not in 'iu':
        raise ValueError(f'row indices must be integers, not {rows.dtype}')
    if len(rows) and (rows[0] < 0 or rows[-1] >= n_rows or np.any(rows[1:] <= rows[:-1])):
        raise ValueError('row indices must be sorted, distinct and within the matrix: a chunk '
                         'is handed to XGBoost in row order, and the labels must follow it')
    return rows


def _row_chunks(n_rows, rows, chunk_rows):
    """(start, stop, picked) per chunk, in row order. `picked` is None when the whole chunk is
    taken; a chunk that takes no row is skipped.
    """
    if rows is not None and rows.dtype != bool:
        bounds = np.searchsorted(rows, np.arange(0, n_rows + chunk_rows, chunk_rows))
    for k, start in enumerate(range(0, n_rows, chunk_rows)):
        stop = min(start + chunk_rows, n_rows)
        if rows is None:
            yield start, stop, None
            continue
        if rows.dtype == bool:
            mask = rows[start:stop]
            if mask.all():
                yield start, stop, None
                continue
            picked = start + np.flatnonzero(mask)
        else:
            picked = rows[bounds[k]:bounds[k + 1]]
        if len(picked) == stop - start:
            yield start, stop, None
        elif len(picked):
            yield int(picked[0]), int(picked[-1]) + 1, picked


def _chunk_matrix(X, start, stop, picked, fold_cats=None, fold_cols=None):
    """A copy of X's rows [start, stop), or of `picked` among them, with the fold's category map
    written in.
    """
    block = np.array(X[start:stop], order='C')
    if picked is not None:
        block = block[picked - start]
    if fold_cols is not None:
        fold_cats.apply_to(block, slice(start, stop) if picked is None else picked, fold_cols)
    return block


class RowChunks(xgboost.DataIter):
    """Rows of X handed to XGBoost a chunk at a time, in row order.

    `rows` is None (every row), a mask or sorted indices. `fold_cols` is written into each
    chunk's copy.
    """

    def __init__(self, X, rows, label, weight=None, fold_cats=None, fold_cols=None,
                 chunk_rows=None):
        self._X = X
        self._rows = _check_rows(X.shape[0], rows)
        self._label = np.asarray(label)
        self._weight = None if weight is None else np.asarray(weight)
        self._fold_cats, self._fold_cols = fold_cats, fold_cols
        self._chunk_rows = int(chunk_rows or ITER_CHUNK_ROWS)
        self._chunks = None
        self.reset()
        super().__init__(cache_prefix=None, release_data=True)

    def reset(self):
        self._chunks = _row_chunks(self._X.shape[0], self._rows, self._chunk_rows)

    def next(self, input_data):
        chunk = next(self._chunks, None)
        if chunk is None:
            return False
        start, stop, picked = chunk
        take = slice(start, stop) if picked is None else picked
        batch = {'data': _chunk_matrix(self._X, start, stop, picked, self._fold_cats, self._fold_cols),
                 'label': self._label[take]}
        if self._weight is not None:
            batch['weight'] = self._weight[take]
        input_data(**batch)
        return True


def predict_rows(model, X, rows=None, fold_cats=None, fold_cols=None, chunk_rows=None,
                 **predict_kwargs):
    """model.predict over `rows` of X, a chunk at a time."""
    rows = _check_rows(X.shape[0], rows)
    parts = [model.predict(_chunk_matrix(X, start, stop, picked, fold_cats, fold_cols),
                           **predict_kwargs)
             for start, stop, picked in _row_chunks(X.shape[0], rows,
                                                    int(chunk_rows or ITER_CHUNK_ROWS))]
    return np.concatenate(parts) if parts else np.zeros(0, dtype=np.float32)


def _fold_parts(folds):
    """(training rows, validation rows, city) per fold."""
    if isinstance(folds, LocoFolds):
        for i in range(len(folds)):
            va, city = folds.held_out(i)
            yield folds.training_mask(i), va, city
    else:
        yield from folds


def _metrics(target, preds) -> dict:
    errors = np.abs(target - preds)
    out = {
        'rmse': round(float(np.sqrt(mean_squared_error(target, preds))), 4),
        'mae': round(float(mean_absolute_error(target, preds)), 4),
        'r2': round(float(r2_score(target, preds)), 4),
        'median_ae': round(float(np.median(errors)), 4),
        'within_5': round(float(np.mean(errors <= 5) * 100), 1),
        'within_10': round(float(np.mean(errors <= 10) * 100), 1),
        'within_15': round(float(np.mean(errors <= 15) * 100), 1),
    }
    if not all(np.isfinite(v) for v in out.values()):
        raise ValueError(
            f'A metric is not finite: {out}. Writing this into model_metadata.json '
            'produces a bare NaN literal, which is not valid JSON, and '
            'mlPredictor.init() cannot parse the file at all.')
    return out


def reconstruct(raw_delta, baseline, clamp) -> np.ndarray:
    """The server's arithmetic from services/mlPredictor.js, without its rounding."""
    lo, hi = clamp
    return np.clip(baseline + np.clip(raw_delta, lo, hi), 0, 100)


def evaluate_city_cv(model, X, y, folds, baseline, y_actual, sample_weight, clamp,
                     fold_cats=None, chunk_rows=None, report_rows=None) -> tuple:
    """Predictions for every city from a model that never saw it, on the absolute scale.

    Each fold trains with its own rows' weights and its own category map. `X` is never
    changed, because the shipped model is fitted on it afterwards. `report_rows` limits the
    metrics to the original rows; None measures every row.
    """
    oof = np.full(len(y), np.nan)
    per_city = {}
    shifts = {}
    guard = None
    if fold_cats is not None and fold_cats.active:
        guard = {j: X[:, j].copy() for j in fold_cats.col_index.values()}
    if reads_in_chunks(X):
        for i, (train_rows, va, city) in enumerate(_fold_parts(folds)):
            fold_cols = None
            if fold_cats is not None and fold_cats.active:
                fold_cols = fold_cats.columns_for_fold(city)
                shifts[str(city)] = fold_cats.fold_shift(X, fold_cols)
            t0 = time.time()
            m = clone(model)
            m.fit(RowChunks(X, train_rows, y, sample_weight, fold_cats=fold_cats,
                            fold_cols=fold_cols, chunk_rows=chunk_rows), None)
            del train_rows
            oof[va] = predict_rows(m, X, va, fold_cats=fold_cats, fold_cols=fold_cols,
                                   chunk_rows=chunk_rows)
            per_city[str(city)] = va
            logger.info('  fold %d/%d: %s held out (%d rows), %.0fs',
                        i + 1, len(folds), city, len(va), time.time() - t0)
            del m, fold_cols
    else:
        # One fold's copies at a time, each released before the next.
        for tr, va, city in folds:
            fold_cols = None
            if fold_cats is not None and fold_cats.active:
                fold_cols = fold_cats.columns_for_fold(city)
                shifts[str(city)] = fold_cats.fold_shift(X, fold_cols)
            Xtr = X[tr]
            if fold_cols is not None:
                fold_cats.apply_to(Xtr, tr, fold_cols)
            m = clone(model)
            m.fit(Xtr, y[tr], sample_weight=sample_weight[tr])
            del Xtr, tr
            Xva = X[va]
            if fold_cols is not None:
                fold_cats.apply_to(Xva, va, fold_cols)
            oof[va] = m.predict(Xva)
            per_city[str(city)] = va
            del Xva, m, fold_cols

    if guard is not None:
        for j, col in guard.items():
            if not np.array_equal(X[:, j], col):
                raise LeakageError(
                    f'The per-fold category refit mutated feature column {j} of the shared '
                    'matrix. The final model is fitted on X after this function returns, so '
                    'a leftover fold map would ship a model whose features do not match the '
                    'category_baselines metadata mlPredictor.js serves.')

    if np.isnan(oof).any():
        raise ValueError(f'{int(np.isnan(oof).sum())} out-of-fold predictions are NaN.')

    absolute = reconstruct(oof, baseline, clamp)
    if report_rows is None:
        overall = _metrics(y_actual, absolute)
    else:
        overall = _metrics(np.asarray(y_actual)[report_rows], absolute[report_rows])
    # Per city. Below the floor only the row count is reported: 48 rows say nothing about
    # accuracy.
    city_metrics = {}
    for c, idx in per_city.items():
        if report_rows is not None:
            idx = idx[report_rows[idx]]
        if len(idx) < PER_CITY_MIN_ROWS:
            city_metrics[c] = {'rows': int(len(idx)),
                               'note': f'fewer than {PER_CITY_MIN_ROWS} rows — not measured'}
            continue
        city_metrics[c] = {'rows': int(len(idx)), **_metrics(y_actual[idx], absolute[idx])}
    return overall, absolute, city_metrics, shifts


def slice_report(y_actual, absolute, is_realtime, baseline, masked_copy=None) -> dict:
    """The same numbers for each kind of row.

    Most rows are weekly ones whose label equals the baseline, so the blend looks better than
    the model is. realtime_served is what production serves, and mlPredictor.js publishes it
    as the confidence. Masked copies are two more groups: the newest reading masked, and no
    reading at all.
    """
    copy_masks = {}
    all_rows_note = 'every training row (weekly anchor + realtime)'
    if masked_copy is not None and np.asarray(masked_copy).any():
        code = np.asarray(masked_copy)
        full_y, full_abs = np.asarray(y_actual), np.asarray(absolute)
        full_served_rt = serving_population_mask(baseline) & np.asarray(is_realtime).astype(bool)
        copy_masks = {
            'realtime_offset_only': (
                full_served_rt & (code == MASKED_COPY_CODES['offset_only']),
                'masked copies of realtime_served rows that have a reading and an offset, with '
                'the newest reading masked (last_live_dev 0, last_live_age_h missing) and the '
                'trailing offset kept: the rows as the model is served them when the newest '
                'reading is too old to use. Out of fold, like every row; not in all_rows or '
                'realtime_served.'),
            'realtime_no_reading': (
                full_served_rt & (code == MASKED_COPY_CODES['no_reading']),
                'masked copies of realtime_served rows that have a reading or an offset, with '
                'all four reading-based live features at their missing values: the rows as the '
                'model is served them when the venue has no reading. Out of fold, like every '
                'row; not in all_rows or realtime_served.'),
        }
        original = code == 0
        y_actual, absolute = full_y[original], full_abs[original]
        is_realtime, baseline = np.asarray(is_realtime)[original], np.asarray(baseline)[original]
        all_rows_note = ('every original training row (weekly anchor + realtime); the masked '
                         'copies of realtime rows are reported apart, as realtime_offset_only '
                         'and realtime_no_reading')
    served = serving_population_mask(baseline)
    rt = np.asarray(is_realtime).astype(bool)
    out = {'all_rows': {'rows': int(len(y_actual)),
                        'population': all_rows_note,
                        **_metrics(y_actual, absolute)}}
    masks = {
        'realtime_served': (rt & served,
                            'is_realtime == 1 AND baseline > 0 — the serving_population_mask '
                            'quick_eval.py gates on. This is the honest accuracy.'),
        'weekly_anchor': (~rt & served,
                          'weekly popular_times snapshots: busyness_pct == baseline_busyness '
                          'by construction, so the delta label is 0 and these are close to '
                          'tautological. Diagnostic only.'),
    }
    for name, (mask, note) in masks.items():
        if int(mask.sum()) < 100:
            out[name] = {'rows': int(mask.sum()), 'population': note,
                         'note': 'fewer than 100 rows — not measured'}
            continue
        out[name] = {'rows': int(mask.sum()), 'population': note,
                     **_metrics(y_actual[mask], absolute[mask])}
    for name, (mask, note) in copy_masks.items():
        if int(mask.sum()) < 100:
            out[name] = {'rows': int(mask.sum()), 'population': note,
                         'note': 'fewer than 100 rows — not measured'}
            continue
        out[name] = {'rows': int(mask.sum()), 'population': note,
                     **_metrics(full_y[mask], full_abs[mask])}
    return out


def resolve_device() -> tuple:
    """The training device. Recorded, because the same seed gives slightly different models on a
    CPU and a GPU.
    """
    choice = os.environ.get('FLOCK_TRAIN_DEVICE', 'auto').strip().lower()
    if choice not in {'auto', 'cpu', 'cuda'}:
        raise ValueError(f'FLOCK_TRAIN_DEVICE={choice!r} must be auto, cpu or cuda.')
    if choice == 'cpu':
        return 'cpu', 'pinned by FLOCK_TRAIN_DEVICE=cpu'
    probe_error = None
    try:
        p = XGBRegressor(device='cuda', tree_method='hist', n_estimators=2, verbosity=0)
        p.fit(np.zeros((8, 2), dtype=np.float32), np.zeros(8, dtype=np.float32))
        usable = True
    except Exception as e:  # noqa: BLE001 — any CUDA failure means "no GPU here"
        usable, probe_error = False, f'{type(e).__name__}: {e}'
    if choice == 'cuda':
        if not usable:
            raise RuntimeError(
                f'FLOCK_TRAIN_DEVICE=cuda but CUDA is not usable ({probe_error}). '
                'Refusing to silently train on CPU: it would produce a different model '
                'from the one that was asked for.')
        return 'cuda', 'pinned by FLOCK_TRAIN_DEVICE=cuda'
    if usable:
        logger.warning(
            'Training on CUDA (probed at runtime). GPU histogram training is NOT '
            'bit-reproducible and a CPU box will produce a DIFFERENT model from the '
            'same seed and the same data. Set FLOCK_TRAIN_DEVICE=cpu for a run anyone '
            'can reproduce. The device is recorded in metadata.training_environment.')
        return 'cuda', 'probed (FLOCK_TRAIN_DEVICE=auto)'
    logger.info('CUDA not usable (%s) — training on CPU.', probe_error)
    return 'cpu', 'probed (FLOCK_TRAIN_DEVICE=auto), CUDA unavailable'


def resolve_threads() -> int:
    """The thread count. Recorded, because it changes the model slightly too."""
    raw = os.environ.get('FLOCK_TRAIN_THREADS', '').strip()
    if raw:
        n = int(raw)
        if n < 1:
            raise ValueError('FLOCK_TRAIN_THREADS must be >= 1.')
        return n
    return os.cpu_count() or 1


def environment_fingerprint(device: str, device_reason: str, threads: int) -> dict:
    reproducible = device == 'cpu'
    return {
        'device': device,
        'device_selection': device_reason,
        'n_jobs': threads,
        'random_state': RANDOM_STATE,
        'bit_reproducible': reproducible,
        'reproducibility_note': (
            'Same data + same seed + same library versions + '
            f'FLOCK_TRAIN_DEVICE={device} + FLOCK_TRAIN_THREADS={threads} reproduces this '
            'model exactly.' if reproducible else
            'CUDA histogram training is not bit-reproducible; this artifact cannot be '
            'reproduced exactly, not even on this machine. Re-run with '
            'FLOCK_TRAIN_DEVICE=cpu for a reproducible artifact.'),
        'python': platform.python_version(),
        'platform': platform.platform(),
        'xgboost': xgboost.__version__,
        'sklearn': sklearn.__version__,
        'numpy': np.__version__,
    }


# Fixed values from an earlier search grouped by city.
FIXED_PARAMS = {
    'subsample': 0.9, 'reg_lambda': 1.0, 'reg_alpha': 0.5,
    'n_estimators': 800, 'min_child_weight': 7, 'max_depth': 8,
    'learning_rate': 0.01, 'colsample_bytree': 0.8,
}

PARAM_DIST = {
    'n_estimators': [200, 500, 800, 1200, 1500],
    'max_depth': [4, 6, 8, 10, 12],
    'learning_rate': [0.01, 0.03, 0.05, 0.1],
    'min_child_weight': [1, 3, 5, 7],
    'subsample': [0.7, 0.8, 0.9],
    'colsample_bytree': [0.7, 0.8, 0.9],
    'reg_alpha': [0, 0.1, 0.5, 1.0],
    'reg_lambda': [1.0, 1.5, 2.0, 3.0],
}
SEARCH_ITERATIONS = 24

# Only the model's size can be changed from outside, for the candidates and the final refit
# alike.
SIZE_SWITCHES = {
    'FLOCK_MAX_DEPTH': ('max_depth', 1, 16),
    'FLOCK_N_ESTIMATORS': ('n_estimators', 1, 20000),
}


def size_overrides() -> dict:
    """{param: value} for each size switch that is set. A value out of range, or a blank one, is
    refused.
    """
    out = {}
    for var, (param, lo, hi) in SIZE_SWITCHES.items():
        if var not in os.environ:
            continue
        raw = os.environ[var].strip()
        if not raw.isdigit() or not raw.isascii():
            raise ValueError(f'{var}={raw!r} must be a whole number from {lo} to {hi}.')
        value = int(raw)
        if not lo <= value <= hi:
            raise ValueError(f'{var}={value} must be from {lo} to {hi}.')
        out[param] = value
    return out


def run_hyperparameter_search(base_model, X, y, cv, groups, sample_weight) -> tuple:
    """Randomized search grouped by city, with the weights routed into each fold.

    Scored by plain mean absolute error, which is what the release check reads. The scorer is
    unweighted, because that check counts every row once.
    """
    sklearn.set_config(enable_metadata_routing=True)
    try:
        routed = clone(base_model).set_fit_request(sample_weight=True)
        search = RandomizedSearchCV(
            routed, PARAM_DIST,
            n_iter=SEARCH_ITERATIONS,
            cv=cv,
            scoring='neg_mean_absolute_error',
            random_state=RANDOM_STATE,
            n_jobs=1,
            verbose=0,
        )
        search.fit(X, y, groups=groups, sample_weight=sample_weight)
        best = dict(search.best_params_)
    finally:
        sklearn.set_config(enable_metadata_routing=False)
    return best, {
        'source': 'randomized_search_this_run',
        'n_iter': SEARCH_ITERATIONS,
        'scoring': 'neg_mean_absolute_error',
        'cv': 'GroupKFold on city (leave-one-city-out)',
        'sample_weight_routed_per_fold': True,
        'best_score_mae': round(float(-search.best_score_), 4),
    }


def early_stopping_split(groups, rows_fraction=0.15, counted=None) -> tuple:
    """Whole cities, in name order, until the fraction is met. `counted` marks the rows the
    fraction is counted on; the masks returned cover every row.
    """
    g = np.asarray(groups)
    sized = g if counted is None else g[counted]
    names = sorted(set(g.tolist()))
    if len(names) < 3:
        raise ValueError('Early stopping needs at least 3 cities so the held-out set '
                         'can be whole cities and still leave a training set.')
    target = rows_fraction * len(sized)
    held, total = [], 0
    for name in names:
        if total >= target or len(held) >= len(names) - 2:
            break
        held.append(name)
        total += int((sized == name).sum())
    val = np.isin(g, held)
    return ~val, val, held


def fit_with_early_stopping(base_model, params, X, y, groups, sample_weight,
                            baseline, y_actual, clamp, rounds, fold_cats=None,
                            chunk_rows=None, report_rows=None) -> tuple:
    """Choose the number of trees on held-out cities, by the release check's own error.

    The category averages are refitted without those cities. `report_rows` limits the score
    to the original rows.
    """
    tr, va, held = early_stopping_split(groups, counted=report_rows)
    if report_rows is not None:
        va = va & report_rows
    counted_rows = len(y) if report_rows is None else int(np.asarray(report_rows).sum())
    va_baseline = np.asarray(baseline, dtype=np.float64)[va]
    va_actual = np.asarray(y_actual, dtype=np.float64)[va]

    def gate_mae(y_true, y_pred):
        return float(np.mean(np.abs(va_actual - reconstruct(np.asarray(y_pred, dtype=np.float64),
                                                            va_baseline, clamp))))

    probe = clone(base_model).set_params(**params, early_stopping_rounds=rounds,
                                         eval_metric=gate_mae)
    if reads_in_chunks(X):
        # Fed a chunk at a time, with the map written into each chunk.
        fold_cols = None
        if fold_cats is not None and fold_cats.active:
            fold_cols = fold_cats.columns_for_fold(held)
        probe.fit(RowChunks(X, tr, y, sample_weight, fold_cats=fold_cats, fold_cols=fold_cols,
                            chunk_rows=chunk_rows), None,
                  eval_set=[(RowChunks(X, va, y, fold_cats=fold_cats, fold_cols=fold_cols,
                                       chunk_rows=chunk_rows), None)], verbose=False)
    else:
        Xtr, Xva = X[tr], X[va]
        if fold_cats is not None and fold_cats.active:
            fold_cols = fold_cats.columns_for_fold(held)
            fold_cats.apply_to(Xtr, tr, fold_cols)
            fold_cats.apply_to(Xva, va, fold_cols)
        probe.fit(Xtr, y[tr], sample_weight=sample_weight[tr],
                  eval_set=[(Xva, y[va])], verbose=False)

    # XGBoost also records rmse and stops on the last metric listed. Check that it used ours.
    history = probe.evals_result()['validation_0']
    if 'gate_mae' not in history or list(history)[-1] != 'gate_mae':
        raise LeakageError(
            f'Early stopping is not driven by the gate metric: XGBoost recorded '
            f'{list(history)} and stops on the last of them.')
    if int(np.argmin(history['gate_mae'])) != int(probe.best_iteration):
        raise LeakageError(
            f'best_iteration {probe.best_iteration} is not the minimum of the '
            f'gate-aligned MAE series (argmin {int(np.argmin(history["gate_mae"]))}).')
    best_iter = int(probe.best_iteration) + 1
    logger.info('Early stopping: held out %s (%d rows, %.1f%%), stopped at %d of %d '
                'rounds on gate-aligned MAE %.4f',
                held, int(va.sum()), va.sum() / counted_rows * 100, best_iter,
                params['n_estimators'], float(probe.best_score))
    info = {
        'enabled': True,
        'rounds': rounds,
        'held_out_cities': held,
        'held_out_rows': int(va.sum()),
        'held_out_is_group_disjoint': True,
        'metric': 'MAE on the reconstructed absolute scale (baseline + clamp(delta)) — '
                  'the same quantity the ship gate measures',
        'best_iteration': best_iter,
        'best_score_gate_mae': round(float(probe.best_score), 4),
        'n_estimators_requested': params['n_estimators'],
        'category_baselines_refit_on_train_side': bool(fold_cats is not None
                                                       and fold_cats.active),
        'note': ('n_estimators was chosen on these cities and the final model is then '
                 'refit on ALL cities, so the LOCO folds covering them are mildly '
                 'optimistic by one integer of hyperparameter choice. The ship gate is '
                 'measured on the separate holdout cities and is unaffected.'),
    }
    return best_iter, info


def train_xgboost(X, y, cv, folds, groups, baseline, y_actual, sample_weight, clamp,
                  device, threads, fold_cats=None, chunk_rows=None, report_rows=None) -> tuple:
    """Fit the shipped model on every row, then measure it leave-one-city-out.

    `report_rows` is a mask of the original rows when the matrix carries masked copies, else
    None.
    """
    logger.info('\n=== Training XGBoost ===')
    start = time.time()

    base_model = XGBRegressor(
        random_state=RANDOM_STATE,
        tree_method='hist',
        device=device,
        n_jobs=threads,
        verbosity=0,
    )

    sizes = size_overrides()
    if os.environ.get('FLOCK_HYPERPARAM_SEARCH', '').strip().lower() == 'true':
        if sizes:
            raise ValueError(
                f'FLOCK_HYPERPARAM_SEARCH=true and a size switch ({sorted(sizes)}) are both '
                'set: the search would choose the size the switch names. Unset one.')
        if reads_in_chunks(X):
            raise ValueError(
                'FLOCK_HYPERPARAM_SEARCH=true, but X lives beside the pickle (features_io): '
                'RandomizedSearchCV fits every candidate on whole in-memory copies of the '
                'matrix, which is what keeping X outside the pickle avoids. Search on a frame '
                'that keeps X in the pickle, or leave the search off.')
        if report_rows is not None:
            raise ValueError(
                'FLOCK_HYPERPARAM_SEARCH=true, but the matrix carries masked copies of its '
                'realtime rows (FLOCK_LIVE_MASK_COPIES=on): RandomizedSearchCV scores every '
                'validation row once, so it would rank candidates on the copies as well as '
                'on the rows the gate scores. Search on a frame prepared with the switch off, '
                'or leave the search off.')
        logger.info('Running the grouped randomized search (%d candidates x %d folds)...',
                    SEARCH_ITERATIONS, cv.get_n_splits())
        params, hp_info = run_hyperparameter_search(base_model, X, y, cv, groups, sample_weight)
    else:
        params = {**FIXED_PARAMS, **sizes}
        hp_info = {
            'source': 'fixed_from_v2.3.0_search',
            'searched_this_run': False,
            'note': ('These are FIXED values carried over from the v2.3.0 realtime-only '
                     'grouped search; no search ran in this run. Set '
                     'FLOCK_HYPERPARAM_SEARCH=true to search (scoring is MAE, weights are '
                     'routed per fold). Earlier versions of this file built a '
                     'RandomizedSearchCV object, never fitted it, and wrote this same '
                     'dict into metadata.best_params as if it were the search result.'),
        }
    # {} means FIXED_PARAMS' size.
    hp_info['size_switches'] = {var: sizes[param] for var, (param, _, _) in SIZE_SWITCHES.items()
                                if param in sizes}

    es_info = {'enabled': False,
               'note': 'n_estimators is fixed; no early stopping. If it is turned on '
                       '(FLOCK_EARLY_STOPPING_ROUNDS), the eval set is whole held-out '
                       'cities and the metric is the gate\'s MAE.'}
    es_rounds = int(os.environ.get('FLOCK_EARLY_STOPPING_ROUNDS', '0') or 0)
    if es_rounds > 0:
        best_iter, es_info = fit_with_early_stopping(
            base_model, params, X, y, groups, sample_weight, baseline, y_actual,
            clamp, es_rounds, fold_cats=fold_cats, chunk_rows=chunk_rows,
            report_rows=report_rows)
        params = {**params, 'n_estimators': best_iter}
    if hp_info.get('searched_this_run') is False:
        # Name every value that differs from the fixed ones.
        moved = []
        if sizes:
            moved.append('the size switches set ' + ' and '.join(sorted(sizes)) + ' (size_switches)')
        if es_rounds > 0:
            moved.append('early stopping chose n_estimators (early_stopping)')
        if moved:
            said = '; '.join(moved)
            hp_info['note'] += f" {said[0].upper()}{said[1:]}; every other value is the v2.3.0 search's."

    # Early stopping without an eval set would fail, or stop on rows the model trained on.
    if 'early_stopping_rounds' in params or 'eval_metric' in params:
        raise LeakageError(
            'early_stopping_rounds / eval_metric must not be baked into the parameter '
            'dict — the final fit has no eval_set, so the stopping round would be '
            'chosen on training rows. Use FLOCK_EARLY_STOPPING_ROUNDS, which holds out '
            'whole cities.')

    logger.info('Params (%s): %s', hp_info['source'], params)
    model = clone(base_model).set_params(**params)
    # The shipped fit, with the whole-frame category map that mlPredictor.js serves.
    if reads_in_chunks(X):
        model.fit(RowChunks(X, None, y, sample_weight, chunk_rows=chunk_rows), None)
    else:
        model.fit(X, y, sample_weight=sample_weight)

    logger.info('Computing leave-one-city-out metrics...')
    metrics, absolute, per_city, cat_shifts = evaluate_city_cv(
        model, X, y, folds, baseline, y_actual, sample_weight, clamp,
        fold_cats=fold_cats, chunk_rows=chunk_rows, report_rows=report_rows)
    elapsed = time.time() - start

    logger.info('City CV RMSE: %.4f, MAE: %.4f, R2: %.4f',
                metrics['rmse'], metrics['mae'], metrics['r2'])
    logger.info('Within 10 pts: %s%%', metrics['within_10'])
    logger.info('Training time: %.1fs', elapsed)

    return (model, metrics, absolute, per_city, params, hp_info, es_info, elapsed,
            cat_shifts)


# What main() reads from features_train.pkl.
TRAINER_KEYS = ('X', 'y', 'feature_cols', 'cities', 'baseline', 'y_actual', 'sample_weight',
                'label_provenance', 'label_type', 'is_realtime', 'run_length_divisor',
                'category_cell_stats', 'masked_copy')


def assert_copies_match_metadata(copies, metadata: dict) -> None:
    """The pickle's masked copies and the metadata's record of them have to come from one
    prepare run.
    """
    record = (metadata.get('corpus_contract') or {}).get('live_mask_copies')
    if record is None:
        recorded = None
    elif isinstance(record, dict) and record.get('policy') == 'on':
        recorded = (record.get('offset_only'), record.get('no_reading'), record.get('source_rows'))
    else:
        raise LabelContractError(
            f'model_metadata.json corpus_contract.live_mask_copies is {record!r}, not the record '
            'prepare_features.py writes under FLOCK_LIVE_MASK_COPIES=on.')
    held = (copies['offset_only'], copies['no_reading'], copies['original_rows']) if copies else None
    if recorded is not None and recorded[:2] == (0, 0) and held is None:
        return   # the switch was on and no realtime row had a reading or an offset to mask
    if recorded != held:
        raise LabelContractError(
            'features_train.pkl and model_metadata.json disagree about the masked copies '
            f'(offset-only, no-reading, source rows): the pickle holds {held}, the metadata '
            f'records {recorded}; None is none. They are from different prepare_features.py '
            'runs. Re-run prepare_features.py.')


def main():
    logger.info('Loading prepared features...')
    features_path = SCRIPT_DIR / 'features_train.pkl'
    if not features_path.exists():
        raise FileNotFoundError(
            f'{features_path} does not exist. Run `node export_training_data.js` then '
            '`python prepare_features.py` first — a retrain starts at the export.')
    # An X beside the pickle is mapped read-only once its checksum matches.
    data = load_features(features_path, verify=True)
    if reads_in_chunks(data['X']):
        logger.info('X is memory-mapped from %s (%d x %d); it is read a row chunk at a time.',
                    data.get('X_file'), *data['X'].shape)
    # The other keys are for the diagnostics and would take gigabytes.
    data = {k: v for k, v in data.items() if k in TRAINER_KEYS}

    X, y = data['X'], data['y']
    feature_cols = list(data['feature_cols'])
    cities = data.get('cities')
    baseline = data.get('baseline')
    y_actual = data.get('y_actual')
    sample_weight = data.get('sample_weight')
    provenance = data.get('label_provenance')
    label_type = data.get('label_type', 'absolute')

    if cities is None:
        raise ValueError('City information not found in features. Re-run prepare_features.py.')

    n = len(y)
    for name, arr in (('X', X), ('cities', cities), ('baseline', baseline),
                      ('y_actual', y_actual), ('sample_weight', sample_weight)):
        if arr is not None and len(arr) != n:
            raise ValueError(f'{name} has {len(arr)} rows but y has {n}. The pickle is '
                             'internally inconsistent; re-run prepare_features.py.')
    if X.shape[1] != len(feature_cols):
        raise ValueError(f'X has {X.shape[1]} columns but feature_cols names '
                         f'{len(feature_cols)}.')
    if not np.all(np.isfinite(y)):
        raise ValueError(f'{int((~np.isfinite(y)).sum())} target values are not finite.')
    # One column at a time, to save memory and to name the column.
    non_finite = {feature_cols[j]: int((~np.isfinite(X[:, j])).sum())
                  for j in range(X.shape[1])
                  if not np.isfinite(X[:, j]).all()}
    if non_finite:
        raise ValueError(
            f'Feature values are NaN or infinite in {non_finite}. '
            'prepare_features.py fills features with 0 before saving, so this means the '
            'pickle was not written by it. XGBoost would route the NaNs down a "missing" '
            'branch that inference, which always sends a dense finite vector, can never '
            'reach.')
    if any(c is None or (isinstance(c, float) and c != c)
           or (isinstance(c, str) and not c.strip())
           for c in np.asarray(cities).tolist()):
        raise ValueError(
            'Some rows have no city. City is the grouping key for the whole split; a '
            'row without one cannot be assigned to a fold. Fix the export.')

    # The metadata first: every metric needs the server's clamp.
    meta_path = MODELS_DIR / 'model_metadata.json'
    if not meta_path.exists():
        raise FileNotFoundError(
            f'{meta_path} does not exist. prepare_features.py writes it; run the '
            'pipeline in order (export -> prepare_features -> train_model).')
    with open(meta_path, 'r', encoding='utf-8') as f:
        metadata = json.load(f)
    clamp = resolve_clamp(metadata)
    meta_label_type = metadata.get('label_type')
    if meta_label_type is not None and meta_label_type != label_type:
        raise LabelContractError(
            f'features_train.pkl says label_type={label_type!r} but model_metadata.json '
            f'says {meta_label_type!r}. mlPredictor.js branches on the metadata value.')
    # The pickle and the metadata have to come from the same run: serving builds its inputs in
    # the metadata's order.
    meta_features = metadata.get('feature_names')
    if meta_features is not None and list(meta_features) != feature_cols:
        raise LabelContractError(
            f'features_train.pkl carries {len(feature_cols)} feature columns but '
            f'model_metadata.json.feature_names lists {len(meta_features)}, or they are in '
            'a different order. They are from different prepare_features.py runs. '
            'mlPredictor.js builds its input vector from feature_names, so a mismatch '
            'feeds the model a permuted vector at serving time. Re-run prepare_features.py.')

    assert_no_forbidden_features(feature_cols)
    assert_delta_label(y, y_actual, baseline, label_type)
    # From here on `original` is the mask of original rows, or None when every row is one.
    masked_copy = masked_copy_flags(data)
    copies = None
    if masked_copy.any():
        copies = assert_masked_copies(masked_copy, X, feature_cols, realtime_flags(data), {
            'y': y, 'y_actual': y_actual, 'baseline': baseline, 'sample_weight': sample_weight,
            'run_length_divisor': data.get('run_length_divisor'), 'cities': cities,
            'label_provenance': provenance, 'is_realtime': realtime_flags(data)},
            data.get('category_cell_stats'))
    assert_copies_match_metadata(copies, metadata)
    original = (masked_copy == 0) if copies else None
    if not copies:
        masked_copy = None
    leak_scan = assert_no_label_shaped_feature(X, feature_cols, {
        'baseline_busyness': baseline,
        'busyness_pct (the label)': y_actual,
        'delta_label (the target)': y,
    }, rows=copies['original_rows'] if copies else None)

    # Carried beside the features, never filled with zeros.
    is_realtime = realtime_flags(data) == 1
    if len(is_realtime) != n:
        raise ValueError(f'is_realtime has {len(is_realtime)} rows but y has {n}. Re-run '
                         'prepare_features.py.')
    weight_tiers = assert_weighting_matches_provenance(sample_weight, is_realtime, provenance,
                                                       data.get('run_length_divisor'),
                                                       masked_copy=masked_copy)

    logger.info('Data shape: %s, Label type: %s, Label range: [%.1f, %.1f]',
                X.shape, label_type, y.min(), y.max())
    logger.info('DELTA label (busyness_pct - baseline_busyness). Server reconstructs '
                'score = clip(baseline + clamp(delta, %g, %g), 0, 100); every metric '
                'below is on that absolute scale.', clamp[0], clamp[1])

    unique_cities = np.unique(cities)
    n_cities = len(unique_cities)
    # Original rows only: a masked copy is not another reading.
    counted_cities = cities if original is None else cities[original]
    n_counted = len(counted_cities)
    city_rows = {str(c): int(np.sum(counted_cities == c)) for c in unique_cities}
    logger.info('Cities (%d): %s', n_cities, ', '.join(str(c) for c in unique_cities))
    for c, count in city_rows.items():
        logger.info('  %s: %d rows (%.1f%%)', c, count, count / n_counted * 100)
    if n_cities < 3:
        raise ValueError(f'Only {n_cities} cities — leave-one-city-out needs at least 3.')
    thin = {c: r for c, r in city_rows.items() if r < 1000}
    if thin:
        logger.warning('Thin LOCO folds (each is a whole fold of the CV, so its metrics '
                       'are noise, and its per-city row count is why): %s', thin)

    device, device_reason = resolve_device()
    threads = resolve_threads()
    size_overrides()  # a malformed size switch stops the run here, before any fit
    env = environment_fingerprint(device, device_reason, threads)
    logger.info('Training device: %s (%s), threads: %d, reproducible: %s',
                device, device_reason, threads, env['bit_reproducible'])

    cv = GroupKFold(n_splits=n_cities)
    logger.info('Using GroupKFold with %d splits (leave-one-city-out)', n_cities)
    folds = assert_group_disjoint(cv, X, y, cities)

    fold_cats = FoldCategoryBaselines(data.get('category_cell_stats'), cities,
                                      feature_cols, y_actual, masked_copy=masked_copy)
    # Before any fold is fitted.
    shipped_repro = fold_cats.verify_reproduces_shipped(X)

    (model, metrics, absolute, per_city, params, hp_info, es_info, elapsed,
     cat_shifts) = train_xgboost(
        X, y, cv, folds, cities, baseline, y_actual, sample_weight, clamp, device,
        threads, fold_cats=fold_cats, report_rows=original)

    slices = slice_report(y_actual, absolute, is_realtime, baseline, masked_copy=masked_copy)

    logger.info('\n*** XGBoost Results (leave-one-city-out, absolute scale) ***')
    for name, block in slices.items():
        if 'mae' not in block:
            logger.info('    %-16s %d rows — not measured', name, block['rows'])
            continue
        logger.info('    %-16s %7d rows  MAE %6.3f  R2 %6.3f  within_10 %5.1f%%  '
                    'within_15 %5.1f%%',
                    name, block['rows'], block['mae'], block['r2'],
                    block['within_10'], block['within_15'])
    logger.info('    training_metrics (the blend above under "all_rows") is what '
                'mlPredictor.js publishes as the venue card confidence; '
                'realtime_served is the population it actually scores.')

    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    model_path = SCRIPT_DIR / 'best_model.pkl'
    with open(model_path, 'wb') as f:
        pickle.dump({
            'model': model,
            'name': 'xgboost',
            'feature_cols': feature_cols,
        }, f)
    logger.info('Saved model to %s', model_path)

    metadata['best_model'] = 'xgboost'
    metadata['best_params'] = params
    metadata['hyperparameters'] = {**hp_info, 'params': params}
    metadata['early_stopping'] = es_info
    metadata['training_metrics'] = {
        **metrics,
        'population': ('leave-one-city-out out-of-fold predictions over EVERY training '
                       'row, on the absolute scale. ~84% of those rows are weekly '
                       'popular_times snapshots where busyness_pct equals '
                       'baseline_busyness by construction, so this figure is close to a '
                       'tautology on that majority. See training_metrics_by_population '
                       '.realtime_served for the rows production scores. Each fold\'s '
                       'category_baseline / refined_category_baseline were rebuilt from '
                       'that fold\'s own training rows — see training_contracts.'
                       'category_baselines_refit_per_fold.'),
    }
    if copies:
        metadata['training_metrics']['population'] += (
            ' The matrix also carries masked copies of its realtime rows '
            '(FLOCK_LIVE_MASK_COPIES=on): they train in every fold and are predicted out of '
            'fold, but "every training row" here is every ORIGINAL row. The copies are '
            'measured apart, in training_metrics_by_population.realtime_offset_only and '
            '.realtime_no_reading; see training_contracts.masked_copies.')
    metadata['training_metrics_by_population'] = slices
    metadata['training_loco_per_city'] = per_city
    metadata['cv_method'] = f'GroupKFold(n_splits={n_cities}) - leave-one-city-out'
    metadata['training_cities'] = [str(c) for c in unique_cities]
    metadata['training_city_rows'] = city_rows
    metadata['training_environment'] = {**env, 'training_seconds': round(elapsed, 1)}

    if fold_cats.active:
        moved = [s['category_baseline']['rows_changed_pct'] for s in cat_shifts.values()]
        shift = [s['category_baseline']['mean_abs_shift'] for s in cat_shifts.values()]
        cat_refit_contract = {
            'applies_to': 'every leave-one-city-out fold, and the early-stopping split '
                          'when it is enabled',
            'features': list(CATEGORY_FEATURES),
            'method': ('both maps are rebuilt from the fold\'s TRAINING rows only, using '
                       'the per-(city, cell) label sums and counts in '
                       'features_train.pkl["category_cell_stats"], with the coarse map\'s '
                       '0.6/0.2/0.2 adjacent-hour smoothing redone over the cells that '
                       'fold supports. One value per cell, shared by the fold\'s training '
                       'and validation rows alike.'),
            'why_one_value_per_cell': (
                'a per-city ("leave-one-city-out computed once") map is NOT equivalent and '
                'was measured roughly six times worse than the leak it removes: the feature '
                'then varies by city inside a fold and its deviation from the cell\'s '
                'typical value is an invertible function of the held-out city\'s own '
                'labels. It also passes a label-perturbation invariance check, so this fix '
                'is validated against a held-out population instead.'),
            'final_model_unchanged': (
                'the shipped artifact is still fitted on the whole-frame matrix, which '
                'carries the same maps served as metadata.category_baselines'),
            'isolates_the_leak': (
                'the aggregates are fitted on the pre-filter frame, the same population '
                'build_category_baseline_maps fits the shipped map on, so the ONLY '
                'difference a fold map carries is the held-out city. Verified before '
                'training rather than asserted: holding out no city reproduces the '
                'shipped columns with max |diff| = '
                f'{shipped_repro!r}. An earlier version of these statistics was '
                'aggregated after the serving-population filter, which moved the '
                'feature ~9.3 points on 99.9% of rows against ~0.17 for the leak '
                'itself; that pickle is now refused by version.'),
            'shipped_column_reproduced_max_abs_diff': shipped_repro,
            'cell_stats_version': fold_cats.version,
            'cells': {'category': fold_cats.blocks['category']['n_cells'],
                      'refined': fold_cats.blocks['refined']['n_cells'],
                      'groups': len(fold_cats.groups)},
            'alignment_checked': ('row_cell/row_group are positional indexes into X; the '
                                  'shipped sums and counts were re-derived from this '
                                  'pickle\'s own rows and matched exactly'),
            'fold_feature_shift': {
                'rows_changed_pct_min': round(float(min(moved)), 2),
                'rows_changed_pct_max': round(float(max(moved)), 2),
                'mean_abs_shift_min': round(float(min(shift)), 4),
                'mean_abs_shift_max': round(float(max(shift)), 4),
            },
            'per_fold': cat_shifts,
        }
    else:
        cat_refit_contract = {'applies_to': 'nothing', 'reason': fold_cats.reason}

    metadata['training_contracts'] = {
        'delta_clamp_range_used': list(clamp),
        'delta_clamp_source': 'model_metadata.json' if metadata.get('delta_clamp_range')
                              else 'default (metadata key absent)',
        'label_contract': 'y == y_actual - baseline, verified on every row',
        'forbidden_features_checked': sorted(FORBIDDEN_FEATURES),
        'leak_scan': leak_scan,
        'split': 'GroupKFold on city; every fold verified train/validation city-disjoint '
                 'and every row predicted exactly once',
        'sample_weight_tiers': weight_tiers,
        'category_baselines_refit_per_fold': cat_refit_contract,
        # What is still open, so nobody reads a missing key as nothing.
        'known_residual_leak': (
            'CLOSED FOR THE REPORTED METRICS, still present in the shipped feature '
            'matrix by design. category_baseline and refined_category_baseline are '
            'averages of busyness_pct that prepare_features.py fits on the WHOLE '
            'training frame; every fold above now rebuilds both from that fold\'s own '
            'training rows (see category_baselines_refit_per_fold), so a held-out city '
            'no longer contributes to the cells its rows are scored against and '
            'training_metrics / training_metrics_by_population / training_loco_per_city '
            'are no longer inflated by it. The final artifact is deliberately still '
            'fitted on the whole-frame matrix, because that map is the one shipped as '
            'metadata.category_baselines and served by mlPredictor.js — inference has '
            'no held-out group. The ship gate never had this leak: it is measured on '
            'the separate holdout cities, whose category features were built from '
            'training rows only. NOTE: corpus_contract.category_baseline_fit says OPEN '
            'IN THIS FILE — correctly, about prepare_features.py itself: that file does '
            'fit on the frame it applies to, and it cannot do otherwise, because being '
            'constant within a fold is what makes the correction honest and '
            'prepare_features has no folds. What it leaks is the reported CV number, '
            'and this is where that is closed.'),
    }
    if copies:
        # Only for a matrix with masked copies.
        metadata['training_contracts']['masked_copies'] = {
            **copies,
            'checked': ('every row marked a masked copy equals its source row in the label, '
                        'the baseline, the sample weight, the run-length divisor, the city, '
                        'the provenance and every feature except the masked live features, '
                        'which hold their missing values; the counts are the ones the '
                        'original rows call for and the ones corpus_contract.live_mask_copies '
                        'records'),
            'trained': 'in the shipped fit and in every fold they are not held out of',
            'measured_on_original_rows': [
                'training_metrics', 'training_metrics_by_population.all_rows / realtime_served '
                '/ weekly_anchor', 'training_loco_per_city', 'training_city_rows',
                'the leak scan', 'the per-fold category feature shifts',
                'the category cell subset rule (no cell holds more original rows than the '
                'pre-filter frame)', 'the early-stopping split and its metric'],
            'measured_apart': ['training_metrics_by_population.realtime_offset_only',
                               'training_metrics_by_population.realtime_no_reading'],
            'counted_with_copies': ['training_contracts.sample_weight_tiers (the loss as it '
                                    'was trained; masked_copy_rows per tier)'],
        }

    # JSON.parse rejects NaN, and then the server could not load the model at all.
    try:
        rendered = json.dumps(metadata, indent=2, allow_nan=False)
    except ValueError as err:
        raise ValueError(
            f'model_metadata.json would contain a non-finite number ({err}), which is '
            'not valid JSON and cannot be read by services/mlPredictor.js. Find the key '
            'and fix the step that wrote it; do not relax allow_nan.') from err
    with open(meta_path, 'w', encoding='utf-8') as f:
        f.write(rendered)

    logger.info('Updated model_metadata.json')
    logger.info('Training complete!')


if __name__ == '__main__':
    main()
