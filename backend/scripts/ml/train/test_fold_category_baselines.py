"""The category baselines refitted for each fold (train_model.FoldCategoryBaselines).

They are averages of the label, so a held-out city must not have helped build them. Two ways
of doing this wrong look right at first: one map per city computed once, and averages taken
after the serving filter. Leaving out no city has to give back the shipped columns exactly,
and that test catches the second.

Run:  python test_fold_category_baselines.py
"""
import sys
import traceback
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).parent))

from prepare_features import (  # noqa: E402
    CAT_KEYS, REFINED_KEYS, add_baseline_features, build_category_cell_aggregates,
    index_category_cells, serving_population_mask,
)
from train_model import (  # noqa: E402
    CATEGORY_FEATURES, FoldCategoryBaselines, LabelContractError, LeakageError,
)

CITIES = ['alpha', 'bravo', 'charlie', 'delta']
CATEGORIES = ['bar', 'cafe', 'club']


def make_frame(seed=7):
    """A frame on which a mistake shows: rows without a baseline, at another busyness level, and
    cities that differ from each other.
    """
    rng = np.random.default_rng(seed)
    rows = []
    for ci, city in enumerate(CITIES):
        for cat in CATEGORIES:
            for venue in range(3):
                served = venue > 0  # venue 0 has no baseline -> filtered out
                for dow in range(7):
                    for hour in range(8, 24):
                        level = 40 + 8 * ci + 5 * CATEGORIES.index(cat) + 0.4 * hour
                        if not served:
                            level -= 25  # the filtered-out population sits lower
                        rows.append({
                            'city': city,
                            'venue_id': f'{city}-{cat}-{venue}',
                            'venue_category': cat,
                            'day_of_week': dow,
                            'hour': hour,
                            'busyness_pct': float(np.clip(
                                level + rng.normal(0, 6), 0, 100)),
                            'baseline_busyness': float(level) if served else 0.0,
                            'price_level': float(venue % 3),
                            'rating': 4.0 + 0.2 * (venue % 2),
                            'is_realtime': int(hour % 3 == 0),
                        })
    return pd.DataFrame(rows)


def build_everything(seed=7, aggregate_after_filter=False):
    """The real pipeline on a small frame. `aggregate_after_filter` makes the mistake on
    purpose.
    """
    df = make_frame(seed)
    df, _maps = add_baseline_features(df)

    if aggregate_after_filter:
        rows = df[serving_population_mask(df['baseline_busyness'])].reset_index(drop=True)
        agg = build_category_cell_aggregates(rows, 'city')
        stats = index_category_cells(rows, agg)
    else:
        agg = build_category_cell_aggregates(df, 'city')
        rows = df[serving_population_mask(df['baseline_busyness'])].reset_index(drop=True)
        stats = index_category_cells(rows, agg)

    feature_cols = list(CATEGORY_FEATURES)
    X = rows[feature_cols].to_numpy(dtype=np.float32)
    fc = FoldCategoryBaselines(stats, rows['city'].to_numpy(), feature_cols,
                               rows['busyness_pct'].to_numpy())
    return df, rows, X, feature_cols, fc, stats


def test_no_city_held_out_reproduces_the_shipped_columns():
    """Equal, not close."""
    _df, rows, X, _cols, fc, _stats = build_everything()
    assert fc.active, fc.reason
    worst = fc.verify_reproduces_shipped(X)
    assert worst == 0.0, f'rebuilt columns differ from shipped by up to {worst}'
    assert len(rows) < len(_df), 'the fixture must exercise the serving filter'


def test_negative_control_old_population():
    """Averages taken from the filtered frame have to be refused."""
    _df, _rows, X, _cols, fc, _stats = build_everything(aggregate_after_filter=True)
    try:
        fc.verify_reproduces_shipped(X)
    except LeakageError as err:
        assert 'does not reproduce the shipped column' in str(err)
        return
    raise AssertionError(
        'aggregating after the serving-population filter reproduced the shipped '
        'columns exactly, which cannot be true for this fixture — the test has '
        'lost its teeth and would no longer catch the confound it was written for')


def test_fold_map_drops_exactly_the_held_out_city():
    """A fold's cell equals the average over the other cities, worked out again from the frame.
    """
    df, _rows, _X, _cols, fc, stats = build_everything()
    held = CITIES[1]
    cols = fc.columns_for_fold(held)
    coarse = np.asarray(cols[fc.col_index['category_baseline']], dtype=np.float64)

    kept = df[df['city'] != held]
    expected_cells = kept.groupby(CAT_KEYS)['busyness_pct'].mean().round(1)
    cells = stats['category']['cells']
    row_cell = np.asarray(stats['category']['row_cell'], dtype=np.int64)

    # The map is smoothed, so compare what goes into the smoothing.
    for idx in (0, len(cells) // 2, len(cells) - 1):
        key = cells[idx]
        want = expected_cells.loc[(key[0], int(key[1]), int(key[2]))]
        got_mean, supported, _s, _n = fc._cell_means('category', np.array(
            [g != held for g in fc.groups]))
        assert supported[idx], f'cell {key} lost all support without {held}'
        assert abs(got_mean[idx] - want) < 1e-9, (
            f'cell {key}: fold mean {got_mean[idx]} != other-cities mean {want}')

    # One finite value per cell.
    assert np.isfinite(coarse).all()
    order = np.argsort(row_cell, kind='stable')
    sc, sv = row_cell[order], coarse[order]
    starts = np.flatnonzero(np.r_[True, sc[1:] != sc[:-1]])
    spread = np.maximum.reduceat(sv, starts) - np.minimum.reduceat(sv, starts)
    assert spread.max() == 0.0, (
        'the fold map varies WITHIN a cell, which is the leave-one-city-out-'
        'computed-once formulation that measured six times worse than the leak')


def test_fold_map_actually_moves_the_feature():
    """Holding a city out has to change something."""
    _df, _rows, X, _cols, fc, _stats = build_everything()
    j = fc.col_index['category_baseline']
    shipped = np.asarray(X[:, j], dtype=np.float64)
    moved = []
    for city in CITIES:
        col = np.asarray(fc.columns_for_fold(city)[j], dtype=np.float64)
        moved.append(float(np.mean(np.abs(col - shipped) > 1e-6)))
    assert max(moved) > 0.05, (
        f'no fold moved more than {max(moved):.1%} of rows; the statistics are not '
        'city-separated and the refit is not removing anything')


def test_v1_statistics_are_refused():
    """An old pickle stops the run."""
    _df, rows, _X, cols, _fc, stats = build_everything()
    old = dict(stats)
    old.pop('version')
    old['fit_population'] = 'serving'
    try:
        FoldCategoryBaselines(old, rows['city'].to_numpy(), cols,
                              rows['busyness_pct'].to_numpy())
    except LabelContractError as err:
        assert 'v1' in str(err) and 'prepare_features' in str(err)
        return
    raise AssertionError('a v1 category_cell_stats block was accepted')


def test_misaligned_row_indexes_are_refused():
    """Row positions from another order are refused."""
    _df, rows, _X, cols, _fc, stats = build_everything()
    broken = {k: (dict(v) if k in ('category', 'refined') else v)
              for k, v in stats.items()}
    rc = np.array(broken['category']['row_cell'], copy=True)
    rc[:100] = rc[100:200]  # a plausible-looking shuffle, not a length change
    broken['category']['row_cell'] = rc
    try:
        FoldCategoryBaselines(broken, rows['city'].to_numpy(), cols,
                              rows['busyness_pct'].to_numpy())
    except LeakageError:
        return
    raise AssertionError('a misaligned row_cell was accepted')


def test_refined_falls_back_to_the_coarse_value():
    """A missing refined cell takes the row's category value, as in add_baseline_features."""
    _df, _rows, _X, _cols, fc, stats = build_everything()
    held = CITIES[0]
    cols = fc.columns_for_fold(held)
    coarse = np.asarray(cols[fc.col_index['category_baseline']], dtype=np.float64)
    refined = np.asarray(cols[fc.col_index['refined_category_baseline']], dtype=np.float64)
    counts = fc.blocks['refined']['counts']
    keep = np.array([g != held for g in fc.groups])
    lost = counts[keep].sum(0) == 0
    row_cell = np.asarray(stats['refined']['row_cell'], dtype=np.int64)
    orphaned = lost[row_cell]
    assert np.isfinite(refined).all()
    if orphaned.any():
        assert np.allclose(refined[orphaned], coarse[orphaned]), (
            'a refined cell with no support outside the held-out city did not fall '
            'back to the coarse value')


def main():
    tests = [v for k, v in sorted(globals().items()) if k.startswith('test_')]
    failed = 0
    for t in tests:
        try:
            t()
            print(f'  PASS  {t.__name__}')
        except Exception:
            failed += 1
            print(f'  FAIL  {t.__name__}')
            traceback.print_exc()
    print(f'\n{len(tests) - failed}/{len(tests)} passed')
    return 1 if failed else 0


if __name__ == '__main__':
    raise SystemExit(main())
