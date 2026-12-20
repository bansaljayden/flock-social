"""How good the model is in cities it already knows, which is how production uses it. The
numbers in model_metadata.json come from cities the model never saw.

Scored on live rows the server would give to the model, against the venue's usual curve on
the same rows. The saved model has seen every row, so each split trains a new one:

  date    train on live rows up to a cutoff and every weekly row, test on later dates
  venue   leave out a fifth of the venues in each city, with all their rows

A random split would put the same venue-hour on both sides. The two category baselines are
averages of the label, so each split refits them on its training side.

Run:  FLOCK_TRAIN_DEVICE=cpu FLOCK_TRAIN_THREADS=12 python within_city_eval.py

It reads training_data.csv, features_train.pkl and best_model.pkl, and writes only to its own
scratch folder.
"""

import json
import logging
import os
import pickle
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd

SCRIPT_DIR = Path(__file__).parent
sys.path.insert(0, str(SCRIPT_DIR))

import prepare_features as pf  # noqa: E402
from prepare_features import serving_population_mask  # noqa: E402
from features_io import X_FILE_KEY, load_features, x_is_external  # noqa: E402

logging.basicConfig(level=logging.INFO, format='[%(levelname)s] %(message)s')
logger = logging.getLogger(__name__)

# The CPU: GPU training does not repeat exactly.
os.environ.setdefault('FLOCK_TRAIN_DEVICE', 'cpu')
os.environ.setdefault('FLOCK_TRAIN_THREADS', '12')
DEVICE = os.environ['FLOCK_TRAIN_DEVICE']
THREADS = int(os.environ['FLOCK_TRAIN_THREADS'])
RANDOM_STATE = 42
if DEVICE != 'cpu':
    raise SystemExit('within_city_eval.py refuses to run on anything but cpu: the '
                     'refits must be reproducible. Unset FLOCK_TRAIN_DEVICE.')

# Copied from train_model.py, because importing it looks for a GPU. A test keeps the two equal.
FIXED_PARAMS = {
    'subsample': 0.9, 'reg_lambda': 1.0, 'reg_alpha': 0.5,
    'n_estimators': 800, 'min_child_weight': 7, 'max_depth': 8,
    'learning_rate': 0.01, 'colsample_bytree': 0.8,
}
CLAMP = (-30.0, 30.0)

# The last 15 days of the live rows, about 30% of them.
DATE_CUTOFF = '2026-05-03'
VENUE_HOLDOUT_FRACTION = 0.20

SCRATCH = Path(os.environ.get(
    'FLOCK_EVAL_SCRATCH',
    Path(os.environ.get('TEMP', '/tmp')) / 'flock_within_city_eval'))
SCRATCH.mkdir(parents=True, exist_ok=True)
FRAME_CACHE = SCRATCH / 'rebuilt_frame.pkl'
RESULTS_PATH = SCRATCH / 'results.json'

FOCUS_CITIES = ['philly', 'lehigh', 'la']

# People mostly use the app at dinner and in the evening.
HOUR_BANDS = [
    ('overnight_0_5', range(0, 6)),
    ('morning_6_10', range(6, 11)),
    ('midday_11_14', range(11, 15)),
    ('afternoon_15_16', range(15, 17)),
    ('dinner_17_20', range(17, 21)),
    ('evening_21_23', range(21, 24)),
]

# How many live readings a venue has on the training side.
OBS_BUCKETS = [
    ('0', 0, 0),
    ('1-9', 1, 9),
    ('10-24', 10, 24),
    ('25-49', 25, 49),
    ('50-99', 50, 99),
    ('100-199', 100, 199),
    ('200+', 200, 10 ** 9),
]


# The same arithmetic as train_model.py and quick_eval.py.
def metrics(target, preds) -> dict:
    target = np.asarray(target, dtype=float)
    preds = np.asarray(preds, dtype=float)
    errors = np.abs(target - preds)
    ss_res = float(np.sum((target - preds) ** 2))
    ss_tot = float(np.sum((target - target.mean()) ** 2))
    return {
        'rows': int(len(target)),
        'rmse': round(float(np.sqrt(np.mean((target - preds) ** 2))), 4),
        'mae': round(float(np.mean(errors)), 4),
        'r2': round(float(1 - ss_res / ss_tot) if ss_tot > 0 else float('nan'), 4),
        'median_ae': round(float(np.median(errors)), 4),
        'within_5': round(float(np.mean(errors <= 5) * 100), 1),
        'within_10': round(float(np.mean(errors <= 10) * 100), 1),
        'within_15': round(float(np.mean(errors <= 15) * 100), 1),
    }


def reconstruct(raw_delta, baseline) -> np.ndarray:
    """The server's reconstruction, without its rounding."""
    lo, hi = CLAMP
    return np.clip(np.asarray(baseline, dtype=float)
                   + np.clip(np.asarray(raw_delta, dtype=float), lo, hi), 0, 100)


def head_to_head(y_actual, model_pred, baseline_pred, min_rows=100) -> dict:
    """The model and the baseline alone, on the same rows."""
    n = len(y_actual)
    if n < min_rows:
        return {'rows': int(n), 'note': f'fewer than {min_rows} rows — not measured'}
    m = metrics(y_actual, model_pred)
    b = metrics(y_actual, baseline_pred)
    return {
        'rows': int(n),
        'model': m,
        'baseline_alone': b,
        'mae_improvement': round(b['mae'] - m['mae'], 4),
        'mae_improvement_pct': round((b['mae'] - m['mae']) / b['mae'] * 100, 2) if b['mae'] else 0.0,
        'within_10_improvement': round(m['within_10'] - b['within_10'], 2),
        'r2_improvement': round(m['r2'] - b['r2'], 4),
        'model_beats_baseline': bool(m['mae'] < b['mae']),
        'rows_model_closer': int(np.sum(np.abs(y_actual - model_pred)
                                        < np.abs(y_actual - baseline_pred))),
        'rows_baseline_closer': int(np.sum(np.abs(y_actual - baseline_pred)
                                           < np.abs(y_actual - model_pred))),
    }


# features_train.pkl holds no venue or date, and the CSV cannot be lined up with it, because
# rows were dropped on the way. So the frame is rebuilt with prepare_features' own steps, and X
# has to come out identical to the saved one.
def filter_and_weight_like_prepare_features(train_df: pd.DataFrame) -> pd.DataFrame:
    """The serving filter and the sample weights, in main()'s order: live runs are counted
    before the filter removes any row.
    """
    train_df['live_run_length'] = pf.live_run_lengths(train_df)
    train_df = train_df[serving_population_mask(train_df['baseline_busyness'])].copy()
    train_df['label_provenance'] = train_df['label_provenance'].fillna('unknown')
    train_df, _unknown = pf.exclude_unknown_provenance(train_df, 'train')
    train_df = train_df.copy()
    pf.assign_sample_weights(train_df, pf.RUN_LENGTH_POLICY)
    return train_df


def apply_live_feature_policy() -> None:
    """main()'s FLOCK_LIVE_FEATURES switch, applied the same way."""
    if pf.LIVE_FEATURE_POLICY == 'off':
        pf.drop_features(pf.LIVE_FEATURE_NAMES, 'FLOCK_LIVE_FEATURES=off (ablation)')


def time_holdout_like_prepare_features(train_df: pd.DataFrame,
                                       holdout_dates: pd.DataFrame) -> pd.DataFrame:
    """main()'s time holdout: the cutoff is read from both exports, and only the training one
    loses rows.
    """
    time_holdout = pf.resolve_time_holdout([train_df, holdout_dates])
    train_df, split = pf.split_time_holdout(train_df, time_holdout['from_date'])
    logger.info('  time holdout (%s) from %s: %d realtime rows held out, as prepare_features cut them',
                time_holdout['policy'], time_holdout['from_date'], split['realtime_rows_held_out'])
    return train_df


# What a saved frame was built under; anything else is rebuilt.
REBUILD_VERSION = 3


def _source_identity(name: str):
    """(size, modified time) of an export file, or None."""
    p = SCRIPT_DIR / name
    if not p.exists():
        return None
    st = p.stat()
    return [int(st.st_size), int(st.st_mtime_ns)]


def rebuild_cache_key() -> dict:
    import features_io
    return {
        'rebuild_version': REBUILD_VERSION,
        'label_quarantine_sha256': features_io.quarantine_sha256(),
        'training_data_csv': _source_identity('training_data.csv'),
        'holdout_data_csv': _source_identity('holdout_data.csv'),
        'live_feature_policy': pf.LIVE_FEATURE_POLICY,
        'sports_features': bool(pf.sports_features_enabled()),
        'run_length_policy': pf.RUN_LENGTH_POLICY,
        'time_holdout_from': os.environ.get(pf.TIME_HOLDOUT_FROM_ENV, ''),
        'time_holdout_days': os.environ.get(pf.TIME_HOLDOUT_DAYS_ENV, ''),
    }


def load_reference_pickle() -> dict:
    """features_train.pkl. Refused when its X lives in a file beside it: this script copies X
    whole, and that one would not fit in memory.
    """
    path = SCRIPT_DIR / 'features_train.pkl'
    try:
        ref = load_features(path)  # an X beside the pickle is mapped here, never read
    except (FileNotFoundError, ValueError) as err:
        raise SystemExit(f'{path.name} cannot be read: {err}') from err
    if x_is_external(ref):
        name = ref.get(X_FILE_KEY)
        del ref
        raise SystemExit(f'{path.name} keeps X beside it ({name}): within_city_eval.py rebuilds '
                         'the frame and copies X in memory and does not support that layout. '
                         'Run it on a frame that keeps X in the pickle.')
    # The rebuild makes one row per source row, so masked copies are refused.
    pf.refuse_masked_copies(ref, 'within_city_eval.py')
    return ref


def rebuild_training_frame(feature_cols=None) -> pd.DataFrame:
    apply_live_feature_policy()
    cached = None
    if FRAME_CACHE.exists():
        logger.info('Loading cached rebuilt frame from %s', FRAME_CACHE)
        with open(FRAME_CACHE, 'rb') as f:
            stored = pickle.load(f)
        # A bare frame is an old cache without a key.
        if isinstance(stored, dict) and stored.get('key') == rebuild_cache_key():
            cached = stored['frame']
        else:
            logger.info('  the cached frame was built by an older rebuild or under other '
                        'policies; rebuilding it')
    if cached is not None:
        if not cached.attrs.get('feature_cols'):
            # Some pandas pickles lose attrs.
            cached.attrs['feature_cols'] = list(
                feature_cols if feature_cols is not None
                else load_features(SCRIPT_DIR / 'features_train.pkl')['feature_cols'])
        return cached

    logger.info('Rebuilding the training frame from training_data.csv '
                '(this replays prepare_features.main()\'s train branch)...')
    t0 = time.time()
    train_df = pd.read_csv(SCRIPT_DIR / 'training_data.csv')
    logger.info('  raw rows: %d', len(train_df))
    pf.require_export_columns(train_df, SCRIPT_DIR / 'training_data.csv', 'training_data.csv')
    # Before any row is dropped. No holdout city is near a training venue, so its rows are not
    # needed.
    neighbor_table = pf.build_neighbor_table([train_df])
    live_reading_table = pf.build_live_reading_table([train_df], neighbor_table)

    # In main()'s order, for the training frame only.
    pf.recover_weather_codes(train_df, 'train')
    pf.audit_calendar_coverage(train_df, 'train')

    holdout_path = SCRIPT_DIR / 'holdout_data.csv'
    if not holdout_path.exists():
        raise SystemExit(f'{holdout_path} does not exist; prepare_features resolved the time '
                         'holdout over it, so the rebuild cannot reproduce the cut without it.')
    holdout_dates = pd.read_csv(holdout_path, usecols=['is_realtime', 'label_source', 'observed_date'])
    train_df = time_holdout_like_prepare_features(train_df, holdout_dates)

    train_df = train_df.dropna(subset=['busyness_pct'])
    venue_means = train_df.groupby(
        ['city', 'venue_category', 'latitude', 'longitude'])['busyness_pct'].mean()
    always_zero = venue_means[venue_means == 0].index
    if len(always_zero) > 0:
        train_df = train_df.set_index(['city', 'venue_category', 'latitude', 'longitude'])
        train_df = train_df.drop(always_zero, errors='ignore')
        train_df = train_df.reset_index()

    train_df = pf.add_temporal_features(train_df)
    train_df, _venue_metadata = pf.add_venue_features(train_df)
    train_df = pf.add_weather_features(train_df)
    train_df, _cat_maps = pf.add_baseline_features(train_df)
    train_df = pf.add_user_feedback_features(train_df)
    train_df = pf.add_event_features(train_df)
    train_df = pf.add_astronomy_features(train_df)
    train_df, _temp_norms = pf.add_climate_anomaly(train_df)
    train_df = pf.add_neighbor_features(train_df, neighbor_table)
    train_df = pf.add_live_features(train_df, live_reading_table, neighbor_table)
    train_df = pf.add_holiday_features(train_df)
    # main() adds these columns last.
    train_df = pf.add_sports_features(train_df)

    train_df['baseline_busyness'] = train_df['baseline_busyness'].fillna(0)
    train_df['delta_label'] = (train_df['busyness_pct']
                               - train_df['baseline_busyness']).astype(float)
    train_df = filter_and_weight_like_prepare_features(train_df)

    feature_cols = pf.get_feature_columns(train_df)
    train_df[feature_cols] = train_df[feature_cols].fillna(0)
    # Not a feature, but every slice below needs it.
    keep = feature_cols + ['busyness_pct', 'delta_label', 'baseline_busyness', 'city',
                           'label_provenance', 'venue_category', 'sample_weight',
                           'venue_id', 'observed_date', 'day_of_week', 'price_level',
                           'rating', 'is_realtime', 'live_run_length']
    keep = list(dict.fromkeys(keep))
    train_df = train_df[keep].reset_index(drop=True)
    train_df.attrs['feature_cols'] = feature_cols
    logger.info('  rebuilt %d rows x %d features in %.1fs',
                len(train_df), len(feature_cols), time.time() - t0)

    with open(FRAME_CACHE, 'wb') as f:
        pickle.dump({'key': rebuild_cache_key(), 'frame': train_df}, f)
    return train_df


def verify_rebuild(frame: pd.DataFrame, ref=None) -> dict:
    """The rebuilt X has to equal the saved one exactly. Then the venue and date columns line up
    with it too.
    """
    logger.info('Verifying the rebuild against features_train.pkl...')
    if ref is None:
        ref = load_reference_pickle()
    feature_cols = frame.attrs['feature_cols']
    checks = {}
    checks['row_count_matches'] = (len(frame) == len(ref['y_actual']))
    if not checks['row_count_matches']:
        raise SystemExit(f'Rebuild has {len(frame)} rows, features_train.pkl has '
                         f'{len(ref["y_actual"])}. The rebuild is not the same frame.')
    checks['feature_cols_match'] = (list(feature_cols) == list(ref['feature_cols']))
    if not checks['feature_cols_match']:
        raise SystemExit('Rebuilt feature columns differ from features_train.pkl.')

    X_new = frame[feature_cols].values.astype(np.float32)
    X_ref = ref['X']
    exact = bool(np.array_equal(X_new, X_ref))
    checks['X_bit_identical'] = exact
    if not exact:
        diff = ~np.isclose(X_new, X_ref, rtol=0, atol=0, equal_nan=True)
        bad_cols = [feature_cols[i] for i in np.unique(np.where(diff)[1])]
        max_abs = float(np.nanmax(np.abs(X_new.astype(np.float64)
                                         - X_ref.astype(np.float64))))
        checks['X_mismatch_columns'] = bad_cols[:20]
        checks['X_max_abs_diff'] = max_abs
        raise SystemExit(
            f'Rebuilt X is NOT identical to features_train.pkl (max |diff| {max_abs}, '
            f'columns {bad_cols[:20]}). Every number this script would print would '
            'describe a matrix the shipped model was not trained on.')

    for name, col in (('y_actual', 'busyness_pct'), ('baseline', 'baseline_busyness'),
                      ('sample_weight', 'sample_weight')):
        checks[f'{name}_identical'] = bool(np.array_equal(
            frame[col].values.astype(np.float32), ref[name]))
    checks['cities_identical'] = bool(np.array_equal(
        frame['city'].values.astype(str), np.asarray(ref['cities'], dtype=str)))
    for k, v in checks.items():
        if v is False:
            raise SystemExit(f'Rebuild verification failed on {k}.')
    logger.info('  rebuild verified: X bit-identical over %d rows x %d features',
                len(frame), len(feature_cols))
    checks['venue_id_nulls'] = int(frame['venue_id'].isna().sum())
    checks['distinct_venues'] = int(frame['venue_id'].nunique())
    return checks


def assert_split_disjoint(frame, train_idx, test_idx, key_col, label,
                          key_scope='all') -> dict:
    """The two sides may not share a key.

    key_scope='realtime' looks at live rows only, for the one split that keeps a held-out
    venue's weekly rows.
    """
    tr, te = np.asarray(train_idx), np.asarray(test_idx)
    if key_scope == 'realtime':
        tr_keys_from = tr[frame['is_realtime'].values[tr] == 1]
    else:
        tr_keys_from = tr
    if np.intersect1d(tr, te).size:
        raise SystemExit(f'{label}: {np.intersect1d(tr, te).size} rows are in both sides.')
    # As text: read_csv gives every missing value its own object, and each would count as a key.
    keys = frame[key_col].fillna('__missing__').astype(str).values
    keys_tr = set(keys[tr_keys_from].tolist())
    keys_te = set(keys[te].tolist())
    shared = keys_tr & keys_te
    report = {
        'grouping_key': key_col,
        'key_scope': key_scope,
        'train_rows': int(len(tr)),
        'test_rows': int(len(te)),
        'train_keys': len(keys_tr),
        'test_keys': len(keys_te),
        'shared_keys': len(shared),
        'row_overlap': 0,
    }
    if shared:
        raise SystemExit(
            f'{label}: {len(shared)} values of {key_col} appear on BOTH sides '
            f'(e.g. {sorted(map(str, shared))[:5]}). The split leaks.')
    # A venue-hour on both sides is only allowed in the date split.
    cell = (frame['venue_id'].astype(str) + '|' + frame['day_of_week'].astype(str)
            + '|' + frame['hour'].astype(str))
    shared_cells = set(cell.values[tr_keys_from]) & set(cell.values[te])
    report['shared_venue_hour_cells'] = len(shared_cells)
    if key_col == 'venue_id' and key_scope == 'all' and shared_cells:
        raise SystemExit(f'{label}: {len(shared_cells)} venue-hour cells on both sides.')
    if key_scope == 'realtime':
        # Whatever is left of a held-out venue in training has to be weekly rows.
        held = set(frame['venue_id'].astype(str).values[te].tolist())
        tr_live = frame['is_realtime'].values[tr] == 1
        leaked = np.isin(frame['venue_id'].astype(str).values[tr][tr_live], list(held)).sum()
        report['held_venue_live_rows_in_train'] = int(leaked)
        if leaked:
            raise SystemExit(f'{label}: {leaked} LIVE rows of held-out venues are in '
                             'training. The anchor-only exemption is not holding.')
    # Expected for the date split, and reported.
    report['shared_venue_hour_cells_expected'] = (key_col != 'venue_id')
    logger.info('  %s split disjoint on %s: %d train keys, %d test keys, 0 shared',
                label, key_col, len(keys_tr), len(keys_te))
    return report


def date_split(frame) -> tuple:
    """Train: live rows up to the cutoff and every weekly row. Test: later live rows."""
    rt = frame['is_realtime'].values == 1
    date = frame['observed_date'].fillna('').astype(str).values
    after = rt & (date > DATE_CUTOFF)
    test_idx = np.where(after & serving_population_mask(frame['baseline_busyness'].values))[0]
    train_idx = np.where(~after)[0]
    return train_idx, test_idx


def scattered_date_split(frame) -> tuple:
    """15 dates spread over the whole window instead of the last 15. The difference from the
    date split is what predicting forward costs.
    """
    rt = frame['is_realtime'].values == 1
    date = frame['observed_date'].fillna('').astype(str).values
    all_dates = np.sort(np.unique(date[rt]))
    n_forward = int((all_dates > DATE_CUTOFF).sum())
    rng = np.random.default_rng(RANDOM_STATE)
    held = set(rng.choice(all_dates, size=n_forward, replace=False).tolist())
    is_held = rt & np.isin(date, list(held))
    return np.where(~is_held)[0], np.where(is_held)[0]


def venue_split(frame) -> tuple:
    """Leave out a fifth of the venues in every city, with all their rows."""
    rng = np.random.default_rng(RANDOM_STATE)
    venues = frame[['city', 'venue_id']].drop_duplicates()
    held = set()
    for city, grp in venues.groupby('city'):
        ids = np.sort(grp['venue_id'].unique())
        k = max(1, int(round(len(ids) * VENUE_HOLDOUT_FRACTION)))
        held.update(rng.choice(ids, size=k, replace=False).tolist())
    is_held = frame['venue_id'].isin(held).values
    rt = frame['is_realtime'].values == 1
    served = serving_population_mask(frame['baseline_busyness'].values)
    test_idx = np.where(is_held & rt & served)[0]
    train_idx = np.where(~is_held)[0]
    return train_idx, test_idx


def venue_with_anchor_split(frame) -> tuple:
    """The same venues left out, but their weekly rows stay in training. The difference from the
    venue split is what the weekly rows do: their delta is always 0, which pulls the
    prediction towards the usual curve.
    """
    tr_strict, test_idx = venue_split(frame)
    held = np.ones(len(frame), dtype=bool)
    held[tr_strict] = False
    rt = frame['is_realtime'].values == 1
    train_idx = np.where(~(held & rt))[0]
    return train_idx, test_idx


def refit_category_features(frame, train_idx, X):
    """The two category baselines refitted on the training rows, as prepare_features fits them.
    Returns a copy of X.
    """
    feature_cols = frame.attrs['feature_cols']
    maps = pf.build_category_baseline_maps(frame.iloc[train_idx])
    keys = frame[['venue_category', 'day_of_week', 'hour', 'price_level', 'rating',
                  'busyness_pct']].copy()
    keys = pf._slice_keys(keys)
    cat = pd.Series(keys.set_index(pf.CAT_KEYS).index.map(maps['category']).values,
                    index=keys.index).fillna(maps['global_mean'])
    ref = pd.Series(keys.set_index(pf.REFINED_KEYS).index.map(maps['refined']).values,
                    index=keys.index).fillna(cat)
    X = X.copy()
    X[:, feature_cols.index('category_baseline')] = cat.values.astype(np.float32)
    X[:, feature_cols.index('refined_category_baseline')] = ref.values.astype(np.float32)
    return X, {
        'cells_category': int(len(maps['category'])),
        'cells_refined': int(len(maps['refined'])),
        'global_mean': maps['global_mean'],
        'fitted_on_rows': int(len(train_idx)),
    }


def _fit_key(X, y, sample_weight, train_idx, test_idx) -> str:
    """What a saved refit was trained on. A cache from other inputs, or without this key, is not
    used.
    """
    import hashlib
    import json as _json
    import features_io
    h = hashlib.sha256()
    h.update(features_io.quarantine_sha256().encode())
    h.update(_json.dumps(FIXED_PARAMS, sort_keys=True, default=str).encode())
    for a in (np.asarray(train_idx), np.asarray(test_idx), np.asarray(y)[train_idx],
              np.asarray(sample_weight)[train_idx], np.asarray(X.shape)):
        h.update(np.ascontiguousarray(a).tobytes())
    # A slice at a time.
    for idx in (np.asarray(train_idx), np.asarray(test_idx)):
        for start in range(0, len(idx), 100_000):
            h.update(np.ascontiguousarray(X[idx[start:start + 100_000]]).tobytes())
    return h.hexdigest()[:16]


def fit_and_predict(X, y, sample_weight, train_idx, test_idx, tag):
    from xgboost import XGBRegressor
    cache = SCRATCH / f'model_{tag}_{_fit_key(X, y, sample_weight, train_idx, test_idx)}.pkl'
    if cache.exists():
        logger.info('  reusing refit %s', cache)
        with open(cache, 'rb') as f:
            return pickle.load(f)['pred']
    logger.info('  fitting %s on %d rows (%d threads, %s)...',
                tag, len(train_idx), THREADS, DEVICE)
    t0 = time.time()
    model = XGBRegressor(random_state=RANDOM_STATE, tree_method='hist', device=DEVICE,
                         n_jobs=THREADS, verbosity=0, **FIXED_PARAMS)
    model.fit(X[train_idx], y[train_idx], sample_weight=sample_weight[train_idx])
    pred = model.predict(X[test_idx])
    logger.info('  %s fitted in %.1fs', tag, time.time() - t0)
    with open(cache, 'wb') as f:
        pickle.dump({'pred': pred, 'params': FIXED_PARAMS, 'tag': tag}, f)
    return pred


def breakdowns(frame, test_idx, y_actual, model_pred, baseline_pred, train_obs_by_venue):
    """Per city, hour band and number of live readings."""
    out = {'by_city': {}, 'by_hour_band': {}, 'by_venue_obs_count': {}}
    city = frame['city'].values[test_idx]
    hour = frame['hour'].values[test_idx]
    venue = frame['venue_id'].values[test_idx]

    for c in sorted(set(city.tolist())):
        m = city == c
        out['by_city'][str(c)] = head_to_head(y_actual[m], model_pred[m], baseline_pred[m])
    for name, hrs in HOUR_BANDS:
        m = np.isin(hour, list(hrs))
        out['by_hour_band'][name] = head_to_head(y_actual[m], model_pred[m], baseline_pred[m])

    obs = np.array([train_obs_by_venue.get(v, 0) for v in venue])
    out['venue_obs_stats'] = {
        'min': int(obs.min()) if len(obs) else 0,
        'median': float(np.median(obs)) if len(obs) else 0,
        'mean': round(float(obs.mean()), 1) if len(obs) else 0,
        'max': int(obs.max()) if len(obs) else 0,
    }
    for name, lo, hi in OBS_BUCKETS:
        m = (obs >= lo) & (obs <= hi)
        r = head_to_head(y_actual[m], model_pred[m], baseline_pred[m])
        r['distinct_test_venues'] = int(len(set(venue[m].tolist())))
        out['by_venue_obs_count'][name] = r

    # Per venue, so the large ones do not dominate: do more live readings go with a smaller
    # error?
    err = np.abs(y_actual - model_pred)
    berr = np.abs(y_actual - baseline_pred)
    dfv = pd.DataFrame({'venue': venue, 'obs': obs, 'err': err, 'berr': berr})
    agg = dfv.groupby('venue').agg(obs=('obs', 'first'), mae=('err', 'mean'),
                                   bmae=('berr', 'mean'), n=('err', 'size'))
    agg = agg[agg['n'] >= 20]
    if len(agg) >= 30 and agg['obs'].nunique() > 1:
        def rho(a, b):
            v = float(a.rank().corr(b.rank()))
            return round(v, 4) if np.isfinite(v) else None
        out['venue_level_trend'] = {
            'venues': int(len(agg)),
            'min_test_rows_per_venue': 20,
            'spearman_obs_vs_mae': rho(agg['obs'], agg['mae']),
            'spearman_obs_vs_model_minus_baseline': rho(agg['obs'], agg['mae'] - agg['bmae']),
            'note': ('negative spearman on obs_vs_mae = more live observations of a '
                     'venue means lower error on it'),
        }
    else:
        out['venue_level_trend'] = {
            'note': 'not measurable on this split — every test venue has the same '
                    'training-side observation count (the venue split holds ALL of '
                    'them out, so the count is 0 for every one).'}
    return out


def run_split(name, frame, X_base, y, y_actual, baseline, sample_weight,
              train_idx, test_idx, key_col, shipped_model, key_scope='all'):
    logger.info('=== %s split ===', name)
    disjoint = assert_split_disjoint(frame, train_idx, test_idx, key_col, name, key_scope)

    X, cat_info = refit_category_features(frame, train_idx, X_base)
    pred_delta = fit_and_predict(X, y, sample_weight, train_idx, test_idx, name)

    yt = y_actual[test_idx]
    bl = np.clip(baseline[test_idx], 0, 100)
    model_pred = reconstruct(pred_delta, baseline[test_idx])

    result = {
        'split': name,
        'disjointness': disjoint,
        'category_refit': cat_info,
        'headline': head_to_head(yt, model_pred, bl),
    }

    # The shipped model has seen these rows. It only shows how much of a good number is memory.
    ship_pred = reconstruct(shipped_model.predict(X_base[test_idx]), baseline[test_idx])
    result['shipped_model_in_sample'] = {
        **head_to_head(yt, ship_pred, bl),
        'WARNING': ('best_model.pkl was FITTED on these rows. This is in-sample and '
                    'is NOT an accuracy claim; it bounds how much of the honest '
                    'number could be memorisation.'),
    }

    train_rt = train_idx[frame['is_realtime'].values[train_idx] == 1]
    obs_by_venue = pd.Series(frame['venue_id'].values[train_rt]).value_counts().to_dict()
    result.update(breakdowns(frame, test_idx, yt, model_pred, bl, obs_by_venue))
    result['focus_cities'] = {c: result['by_city'].get(c) for c in FOCUS_CITIES}
    return result, test_idx, model_pred


def paired_familiarity_test(frame, y_actual, baseline, preds, tests):
    """Does a venue's own live history help?

    Scores the rows left out by both the venue split and the scattered dates. Neither model
    saw them, and only one has seen the venue live.
    """
    common = np.intersect1d(tests['venue'], tests['scattered_date'])
    if len(common) < 500:
        return {'note': f'only {len(common)} shared rows — not measured'}
    pos_v = {r: i for i, r in enumerate(tests['venue'])}
    pos_s = {r: i for i, r in enumerate(tests['scattered_date'])}
    pv = np.array([preds['venue'][pos_v[r]] for r in common])
    ps = np.array([preds['scattered_date'][pos_s[r]] for r in common])
    yt = y_actual[common]
    bl = np.clip(baseline[common], 0, 100)
    rt_train = ((frame['is_realtime'].values == 1)
                & ~np.isin(np.arange(len(frame)), tests['scattered_date']))
    obs = pd.Series(frame['venue_id'].values[rt_train]).value_counts().to_dict()
    seen = np.array([obs.get(v, 0) for v in frame['venue_id'].values[common]])
    out = {
        'rows': int(len(common)),
        'venue_unfamiliar_model': head_to_head(yt, pv, bl),
        'venue_familiar_model': head_to_head(yt, ps, bl),
        'familiar_minus_unfamiliar_mae': round(
            float(np.mean(np.abs(yt - ps)) - np.mean(np.abs(yt - pv))), 4),
        'median_live_rows_the_familiar_model_had_for_these_venues': float(np.median(seen)),
        'reading': ('positive familiar_minus_unfamiliar_mae means the model that HAD '
                    'the venue live history was WORSE on the identical rows.'),
    }
    # Venues with more live rows also have better baselines, so the groups are compared on the
    # same rows.
    out['by_depth'] = {}
    for name, lo, hi in OBS_BUCKETS:
        m = (seen >= lo) & (seen <= hi)
        if int(m.sum()) < 300:
            out['by_depth'][name] = {'rows': int(m.sum()), 'note': 'too few rows'}
            continue
        out['by_depth'][name] = {
            'rows': int(m.sum()),
            'unfamiliar_mae': round(float(np.mean(np.abs(yt[m] - pv[m]))), 4),
            'familiar_mae': round(float(np.mean(np.abs(yt[m] - ps[m]))), 4),
            'baseline_mae': round(float(np.mean(np.abs(yt[m] - bl[m]))), 4),
            'familiar_minus_unfamiliar': round(
                float(np.mean(np.abs(yt[m] - ps[m])) - np.mean(np.abs(yt[m] - pv[m]))), 4),
        }
    return out


def main():
    # This measures the registered size only.
    for var in ('FLOCK_MAX_DEPTH', 'FLOCK_N_ESTIMATORS'):
        if var in os.environ:
            raise SystemExit(f'{var} is set, but {os.path.basename(__file__)} fits the '
                             'registered size only (800 trees, depth 8). Unset it to run.')
    # Read before the rebuild, so a file it cannot use stops it early.
    ref = load_reference_pickle()
    t0 = time.time()
    frame = rebuild_training_frame(ref['feature_cols'])
    feature_cols = frame.attrs['feature_cols']
    verification = verify_rebuild(frame, ref)
    del ref

    X_base = frame[feature_cols].values.astype(np.float32)
    y = frame['delta_label'].values.astype(np.float32)
    y_actual = frame['busyness_pct'].values.astype(np.float32)
    baseline = frame['baseline_busyness'].values.astype(np.float32)
    sample_weight = frame['sample_weight'].values.astype(np.float32)

    with open(SCRIPT_DIR / 'best_model.pkl', 'rb') as f:
        shipped_model = pickle.load(f)['model']

    results = {
        'generated_at': time.strftime('%Y-%m-%dT%H:%M:%S'),
        'environment': {'device': DEVICE, 'n_jobs': THREADS,
                        'random_state': RANDOM_STATE, 'params': FIXED_PARAMS,
                        'clamp': list(CLAMP)},
        'rebuild_verification': verification,
        'corpus': {
            'rows': int(len(frame)),
            'realtime_served_rows': int(((frame['is_realtime'].values == 1)
                                         & serving_population_mask(baseline)).sum()),
            'date_range': [str(frame.loc[frame['is_realtime'] == 1, 'observed_date'].min()),
                           str(frame.loc[frame['is_realtime'] == 1, 'observed_date'].max())],
            'date_cutoff': DATE_CUTOFF,
            'venue_holdout_fraction': VENUE_HOLDOUT_FRACTION,
        },
        'splits': {},
    }

    # Two numbers that need no training: the baseline alone on all live rows, and how many live
    # readings each venue has.
    rt_all = (frame['is_realtime'].values == 1) & serving_population_mask(baseline)
    results['reference'] = {
        'baseline_alone_on_all_realtime_served':
            metrics(y_actual[rt_all], np.clip(baseline[rt_all], 0, 100)),
        'loco_model_from_metadata': {
            'mae': 27.5426, 'r2': 0.1272, 'within_10': 22.8, 'rows': 369076,
            'source': 'models/model_metadata.json training_metrics_by_population'
                      '.realtime_served (leave-one-city-out)'},
    }
    depth = pd.Series(frame['venue_id'].values[rt_all]).value_counts()
    results['reference']['live_observation_depth_per_venue'] = {
        'venues_with_any_live_row': int(len(depth)),
        'venues_in_corpus': int(frame['venue_id'].nunique()),
        'median': float(depth.median()), 'mean': round(float(depth.mean()), 1),
        'p90': float(depth.quantile(0.9)), 'max': int(depth.max()),
        'total_live_rows': int(depth.sum()),
    }

    tests, preds = {}, {}
    for name, splitter, key, scope in (
            ('date', date_split, 'observed_date', 'all'),
            ('scattered_date', scattered_date_split, 'observed_date', 'all'),
            ('venue', venue_split, 'venue_id', 'all'),
            ('venue_with_anchor', venue_with_anchor_split, 'venue_id', 'realtime')):
        tr, te = splitter(frame)
        results['splits'][name], tests[name], preds[name] = run_split(
            name, frame, X_base, y, y_actual, baseline, sample_weight,
            tr, te, key, shipped_model, scope)

    results['paired_familiarity_test'] = paired_familiarity_test(
        frame, y_actual, baseline, preds, tests)

    results['elapsed_seconds'] = round(time.time() - t0, 1)
    with open(RESULTS_PATH, 'w') as f:
        json.dump(results, f, indent=2)
    logger.info('Wrote %s (%.1fs)', RESULTS_PATH, results['elapsed_seconds'])

    for name, r in results['splits'].items():
        h = r['headline']
        logger.info('%s: model MAE %s / W10 %s%%  |  baseline-alone MAE %s / W10 %s%%  '
                    '| improvement %+.2f MAE, %+.1f pp W10',
                    name, h['model']['mae'], h['model']['within_10'],
                    h['baseline_alone']['mae'], h['baseline_alone']['within_10'],
                    h['mae_improvement'], h['within_10_improvement'])


if __name__ == '__main__':
    main()
