# Crowd model: retrain runbook + the continuous-learning loop

**Currently shipped: v2.6.0-starling** (`models/model_metadata.json`, trained
2026-08-18 on the clock-corrected corpus, 106 features, ship gate
`verdict: ship` on the realtime holdout slice, CPU-trained and bit-reproducible).
The artifact's own metadata is the authority on every live figure; this file is
the procedure that produces one.

The narrative in the v2.3 section below is kept because its *reasoning* still
holds, and its version numbers do not.

One rule governs every number this runbook reports: **score the realtime served
slice.** A high R² on the blended population means nothing here, because the
weekly rows carry a delta label of zero by construction. The realtime slice is
the population production serves and it is the only gate.

## The v2.3 change (why this retrain exists)

v2.2.1's real weakness: within-10pts on volatile realtime holdout rows was
18%. Root cause: 91% of training rows were weekly popular_times snapshots
where `busyness_pct == baseline` by construction → delta label exactly 0 →
the model learned to shrink every prediction toward "no deviation."

v2.3 trains on the exact population production serves: `is_realtime = 1 AND
baseline_busyness > 0` (~realtime 9% of rows). Production's no-baseline guard
(mlPredictor.js) already routes everything else to the rule engine, so the
model no longer trains on rows it will never serve.

## How to run a retrain

> **The runbook used to start at `prepare_features.py`.** That was the single
> most expensive line in this document: the checked-in CSVs were a 40-column
> pre-round-10 export, `prepare_features.py` degraded silently on them, and
> three shipped fixes (baseline smoothing, vendor-forecast weighting, the
> leave-one-out baseline) never reached an artifact. **A retrain starts at the
> export.** `prepare_features.py` now refuses a CSV that is not the current
> 44-column shape, so this cannot recur silently, but do not try.

```bash
# ── 0. PRESERVE THE INCUMBENT. Do this FIRST; it is unrecoverable afterwards.
cd backend/scripts/ml
mkdir -p models/incumbent
cp models/crowd_model.onnx models/model_metadata.json models/incumbent/
cp train/best_model.pkl train/features_holdout.pkl models/incumbent/
#    quick_eval.py FAILS THE GATE without models/incumbent/best_model.pkl.
#    features_holdout.pkl matters too: when the feature set changes (it will),
#    it is the only way to score the incumbent on the same holdout ROWS.

# ── 1. Clear stale artifacts so a partial failure cannot silently reuse them.
cd train
rm -f training_data.csv holdout_data.csv \
      features_train.pkl features_holdout.pkl best_model.pkl

# ── 2. Full pipeline, in this order. Never start in the middle.
node export_training_data.js                     # 44-column CSVs
head -1 training_data.csv | tr ',' '\n' | grep -c .   # must print 44
python prepare_features.py                       # contract-checked; see below
python train_model.py                            # LOCO CV -> best_model.pkl
python evaluate_model.py                         # diagnostics + plots
python quick_eval.py                             # SHIP GATE (must run last)
MODEL_VERSION=2.6.0-<name> python export_model.py

# ── 3. Verify the artifact the way production reads it.
cd ../../..                                      # backend/
node --test

# ── 4. Read the gate before committing anything.
node -e "const m=require('./scripts/ml/models/model_metadata.json');
         console.log(m.model_version, JSON.stringify(m.ship_gate,null,1))"
#    overall_pass must be true, gate_basis 'holdout_realtime_served', and
#    ship_gate.incumbent.no_regression must be true.

# ── 5. Commit crowd_model.onnx + model_metadata.json, push, Railway serves it.
```

`evaluate_model.py` prints **corpus mean busyness by hour** before the
MAE-by-hour plot. Read it. A peak anywhere but the evening means the clock axis
is bent and the gate cannot see it — the gate compares `baseline + clamp(delta)`
against `baseline`, so any error shared by both sides cancels.

### What `prepare_features.py` will now refuse to do

It fails loud instead of degrading. Each of these used to be a silent skip:

| It stops when | Because |
|---|---|
| the CSV is not the 44-column export | `venue_id` drives baseline smoothing, `label_provenance` drives the vendor-forecast weight; without them both were skipped in silence. An earlier change appended `label_source` and `vendor_forecast_pct` as CARRIED columns (validated and pickled, never features) — a CSV without them would still train, which is why their absence has to be an error: it means the file predates the exporter |
| `label_source` carries a value outside `{live, forecast}`, or `label_provenance` is not what `(is_realtime, label_source)` implies, or a `forecast` row disagrees with its own `vendor_forecast_pct` | the derived column is a pure function of the raw one, so the two check each other; a mismatch means a row rejoins the weight-1.0 pool as `unknown` with nothing said |
| a weather description is not in `WEATHER_DESCRIPTION_CODES` | guessing a group is inventing data — add the OpenWeatherMap id |
| no `weather_condition_code` survives recovery | all ten `weather_*` features would be constant again |
| any row lacks `month` / `season` | `month=0` with four zero season one-hots cannot occur at inference |
| a realtime row's `label_provenance` is `unknown` (EXCLUDED from both frames, not refused; `ML_ALLOW_UNKNOWN_PROVENANCE=true` admits them at the live weight and the artifact records it) | 457,402 rows predate `label_source` and cannot be told from a vendor forecast (migration 025). Since 2026-09-01 they sit beside rows that PROVED they are live, and the old all-unknown guard could no longer fire. There is no downweight tier for them because `train_model.assert_weighting_matches_provenance` allows one weight per non-forecast realtime row. Today this leaves 4,577 training rows (below the 50,000 floor) and a holdout with no realtime rows: the corpus has no live-labelled holdout yet, and the hatch is the only honest way to run until collection reaches a holdout city |
| `nearest_event_type` carries a value outside `music / sports / arts / family / other` that no alias covers | the `etype_*` one-hot cannot describe it, so the row trains as `has_nearby_event = 1` with five zero slots. `concert` and `film` (what `eventService.js` wrote until 2026-09-04, 1,964 live rows) are mapped by the fixed function's own reading (`concert -> music`, `film -> other`); anything else needs the writer fixed and its reading added to `LEGACY_EVENT_TYPE_ALIASES`. The exporter's preflight census names every value outside the vocabulary before the run |
| any row lacks a finite `latitude` / `longitude` | astronomy, the climate norm and the neighbour grid derive from them; the old `fillna(0)` trained such a row at 0N 0E |
| a feature column still carries NaN after every named fill | the blanket `fillna(0)` is gone. Each feature has its own fill with its own argument; a NaN here is a fill somebody forgot, and 0 is not neutral for any column in the matrix. The weather fills are now the ones serving performs on an outage: temperature takes the `(lat_band, month)` climate norm fitted from OBSERVED readings only (else the table mean), humidity 50, wind 0, is_raining 0, `weather_unknown = 1`; the city-month median that gave every weekly venue-batch one fabricated temperature is gone |
| the holdout is missing a non-one-hot feature | the two frames went through different code paths |
| a feature column is CONSTANT and is not named in `EXPECTED_SPARSE_FEATURES` | a constant column is never a split, so it produces no wrong number to notice — it just sits there while metadata advertises it and `mlPredictor.js` builds and parity-checks it. See "Dead feature slots" below |

Three escape hatches exist. All are explicit, all log a warning, all are
recorded in `model_metadata.json.corpus_contract`, and **none is acceptable
for a release**:

```bash
FLOCK_WEATHER_POLICY=drop    # remove the 10 weather features instead of faking them
FLOCK_CALENDAR_POLICY=drop   # remove the 12 calendar/month-derived features
FLOCK_DEAD_SLOT_POLICY=warn  # ship an unexplained constant column anyway
```

### Dead feature slots (2026-08-16)

The last run logged `DEAD SLOTS — 11 of 106 features are CONSTANT`. Ten were
true statements about a corpus collected inside one ten-week window
(2026-03-10..2026-05-18); one was a bug. Audited row by row against
`train/features_train.pkl`:

| slot | value | share | verdict |
|---|---|---|---|
| `cold_outdoor` | 0 | 100% | **BROKEN, FIXED.** `temperature < 5` was a Celsius threshold on a Fahrenheit column — `weatherService.js` fetches `units=imperial` and the corpus minimum is 14.7°F, so it could never fire. `mlPredictor.js` carried the identical expression, so the feature-parity gate was green while the slot was dead on **both** sides. Now 41°F (= 5°C) in both files; fires on 5,321 rows (0.28%) |
| `is_holiday` | 0 | 100% | EXPECTED-SPARSE. `config.js HOLIDAYS` is a US federal calendar and the window contains no entry (Memorial Day 2026-05-25 is 7 days past the last row). Fills in on the first run crossing a federal date |
| `season_spring` | 1 | 100% | EXPECTED-SPARSE. Every row is month 3-5, so this is 1 everywhere |
| `season_summer` / `season_fall` / `season_winter` | 0 | 100% | EXPECTED-SPARSE. Same cause. Fills in when collection spans a second quarter. Note the asymmetry: in July `mlPredictor` emits `season_summer=1`, a corner with zero training support — audit finding 5 pointing the other way |
| `avg_user_crowd`, `log_user_feedback_count`, `has_user_feedback`, `avg_prediction_error` | 0 | 100% | EXPECTED-SPARSE. The exporter joins `venue_feedback WHERE verified = true` and no presence-verified row exists yet. **Fix audit finding 13 before they fill in** — that join is per-venue over all time with no cutoff, so the day they stop being constant is the day a lookahead leak arms |
| `etype_family` | 0 | 100% | EXPECTED-SPARSE. A level of a one-hot whose other four are alive. `collectEvents.mapEventType` and `mlPredictor.mapTmEventType` both emit `family` (checked, they agree); the 206,925 enriched rows contain none. Same shape as `weather_snow`, alive on 1,605 rows |

Also checked and clean, so nobody re-derives it: `eventService.js`'s
`mapEventType` uses a *different* vocabulary (`concert`, `film`) from
`collectEvents.js` (`music`, `family`), but it only feeds `event_type`, which
`get_feature_columns` excludes. `nearest_event_type` — the column the `etype_*`
one-hots come from — is written solely by `enrichWithEvents.js` from
`ml_events`, on the `collectEvents` vocabulary. No divergence reaches a feature.

Not a dead slot but worth recording next to `season_*`: `getSeason()` in
`scripts/ml/config.js` is northern-hemisphere only, so Sydney rows collected in
March-May are stamped `spring` when it is autumn there. It does not cause the
dead slot (the ten-week window does) and it cannot be seen while the corpus has
one season in it.

Re-running `prepare_features.py` now **merges** into `model_metadata.json`
instead of rewriting it from scratch, but it deliberately evicts `ship_gate`,
`evaluation` and `training_metrics` and says so — those describe the previous
feature set. Until `quick_eval.py` writes a fresh gate, `mlPredictor.init()`
fails closed and the backend serves the rule engine. That is correct; it is no
longer silent.

If training dies, the feature pickles persist — rerun `train_model.py`.

> **Gitignore trap.** `.gitignore:37` lists
> `backend/scripts/ml/models/crowd_model.onnx`, but the file is already **tracked**,
> and gitignore does not apply to tracked files — so committing an updated model
> works today. If anyone ever runs `git rm --cached` on it, the ignore rule takes
> over and every future retrain will silently fail to ship while looking like it
> succeeded. After pushing, confirm with
> `git log --oneline -1 -- backend/scripts/ml/models/crowd_model.onnx`.

## Before you score anything ad hoc: the pickle does not match the shipped model

If you are about to write a throwaway script that loads
`train/features_holdout.pkl` and feeds it to `models/crowd_model.onnx` to test an
idea, read this first. Measured 2026-09-06:

```
metadata features: 106 | pickle features: 106
positions that differ: 19
in metadata not pickle: gtype_bakery
in pickle not metadata: gtype_night_club
```

The two are the same LENGTH and different ORDER, which is the worst combination:
onnxruntime consumes positions, so nothing throws, nothing warns, and every
number you get is confidently wrong. The pickles on disk are from a later
`prepare_features.py` run than the shipped v2.6.0 artifact, which is normal and
not a defect in either.

**Remap by NAME before scoring**, using `model_metadata.json`'s `feature_names`
as the order and zero-filling any column the pickle lacks. A correct remap
reproduces the shipped MAE of 29.34 on the served gate slice; if your number is
not close to that, your matrix is scrambled and nothing downstream of it means
anything.

THE SHIP GATE ITSELF IS NOT EXPOSED TO THIS, and the distinction matters. It
scores a model it has just trained against a matrix it has just prepared, and
`quick_eval.py` additionally refuses to run if `features_train.pkl` and
`features_holdout.pkl` disagree on their columns (it reads `is_realtime` out of
X by position, so a mismatch would silently select the wrong gate rows). The
exposure is ad-hoc measurement only. It is written here because ad-hoc
measurement is how every idea in this directory starts.

## The ship gate

`quick_eval.py` writes `ship_gate` and `mlPredictor.init()` refuses to load an
artifact whose gate fails. The gate is measured on **the holdout rows production
actually serves** — `is_realtime == 1 AND baseline_busyness > 0` — using the same
`serving_population_mask` predicate `prepare_features.py` filters training with.
It is imported, not re-implemented, so the two cannot drift. All four of these
must hold:

1. vs the popular-times baseline on the gate slice: **MAE down ≥5 OR R² up ≥0.10**
2. the MAE arm must **not regress** (Δ MAE ≥ 0) even when the R² arm carries it
3. absolute floor: realtime **within-10 ≥ 29.2%**
4. **no MAE regression against the incumbent artifact**

Criteria 2–4 are new. Before them, v2.5 passed by failing the MAE arm by 2.7
points and clearing the R² arm by 0.0126, and the gate slice included realtime
rows with no baseline — rows where the model's reconstruction is capped at
`0 + clamp(delta) ≤ 30` against actuals up to 100. The excluded count is written
to `ship_gate.excluded_no_baseline_rows`, and the old unfiltered figure survives
as `ship_gate.realtime_unfiltered_diagnostic`.

> **The incumbent comparison now exists.** This document previously claimed
> "`quick_eval.py` does this" — it did not. It loaded exactly one model and one
> comparator (the popular-times baseline), so a retrain worse than v2.5 that
> still beat the raw baseline would have shipped. The "21.46 vs 22.77" figures
> quoted here were **not reproducible from any script in this repo** and appear
> in none of the checked-in logs; `eval_v25.log` records 21.2073 vs a 23.498
> popular-times baseline. Treat them as unverified.
>
> `quick_eval.py` now loads `models/incumbent/best_model.pkl` and scores it on
> the same holdout rows. If the feature set is unchanged it runs on the same
> matrix (`basis: same_rows_same_features`); if the feature set changed it runs
> the incumbent through `models/incumbent/features_holdout.pkl` and verifies the
> `y_actual` vectors are identical before comparing (`same_rows_preserved_features`).
> A missing incumbent, a missing preserved pickle, or a row mismatch **fails the
> gate**. `ML_ALLOW_NO_INCUMBENT=true` is the first-model-ever hatch;
> `ML_ALLOW_APPROXIMATE_INCUMBENT=true` accepts a labelled row mismatch. Both are
> recorded in `ship_gate.incumbent`.
>
> Do not hardcode any incumbent number in this document. Re-run the incumbent on
> the same holdout every time and compare within that run.

`quick_eval.py` is no longer advisory. It writes
`ship_gate.overall_pass` from the realtime-only holdout slice, and
`mlPredictor.init()` refuses to load an artifact whose gate fails — the backend
serves the rule engine instead and logs why at startup. So:

- `quick_eval.py` must run after `evaluate_model.py` and before you commit the
  artifact (`run_training.sh` now does this as step 5 of 6).
- Only `quick_eval.py` may write `ship_gate`. `evaluate_model.py` writes its
  validation-split comparison under `validation_baseline_delta`.
- Comparing model MAE to the popular_times baseline on the AGGREGATE holdout is
  meaningless: ~84% of those rows are weekly snapshots where the label equals
  the baseline by construction, and against a baseline MAE of ~6 the doctrinal
  "MAE down ≥5" threshold cannot be met by any model. Use the realtime slice.
- `ML_SHIP_GATE_OVERRIDE=true` promotes a failing artifact anyway (loudly).
  Local debugging only.

## GATE-B: the two-metric alternative — **ARMED 2026-08-28**, as the either-path gate

**The decision this section was written to wait for was taken on 2026-08-28:
within-10 is the primary metric, because it is the one number a user feels.**
The qmap serves by default from the same day. The arming interpretation, since the
draft predated the decision: the legacy arms and B1-B3 are ALTERNATIVE
admission paths (a routine retrain that spends no MAE ships the old way; a
deliberate dispersion-spending candidate ships the B way), the floor binds on
both, an honest incumbent comparison is required on both, and B4 re-verifies
the fixed table by enumeration per run. `quick_eval.py` gate_b() implements
it and `ship_gate.admission_path` records which path admitted every artifact.
The draft below is kept as written.

**The draft (2026-08-20), as it stood before arming.** `quick_eval.py` implements the four criteria
above and only those. GATE-B is written down so the trade it describes can be
taken deliberately, in one recorded decision, instead of being smuggled in as
a waiver of an arm that is doing its job. Arming it is a code change in
`quick_eval.py` plus that decision. The gate above is not modified.

### Why an alternative exists at all

The gate above is **MAE-protective by construction**: criteria 1 and 2 both
require no MAE regression against the popular-times baseline. That was the right
guard while the question was "is this model better than Google's curve".

The dispersion work changed the question. Reality on the gate slice is bimodal
(actual sd 36.65, 23.6% of served venue-hours at or below 5, 22.1% at or above
90), and the shipped number is compressed to 0.58 of that spread. A point
estimate cannot sit near both modes: **MAE is minimised by the conditional
median of a bimodal target, within-10 by committing to a mode.** So the two
metrics are not two views of one quality. They are opposite instructions, and
the MAE arm is a standing vote for one of them that nobody has ever cast on
purpose.

Measured, not asserted: across ~40 post-hoc corrections (clamp widths, affine
and quantile maps in delta and score space, isotonic, banded pushes, blends),
the largest within-10 gain available *inside* the MAE budget is **+0.26pp** —
the clamp-±50-plus-push that already shipped. Everything with real magnitude
costs MAE. Full grid: `train/RETRAIN-V27-LOG.md`, "Dispersion lab".

### GATE-B

Replaces criteria **1 and 2** (the MAE arms). Criteria **3 and 4** are unchanged
and still binding. All of B1–B5 must hold, on the gate slice, against the
incumbent measured on the same rows, with 95% CIs from a 2000-resample
date-block bootstrap.

| arm | requirement | where the number comes from |
|---|---|---|
| **B1** | within-10 improves by **≥ +5.0pp**, and the bootstrap CI lower bound is **> +2.5pp** | The MAE-protective gate's entire admissible set tops out at +0.26pp. A threshold anywhere in 0.3–3pp would admit noise-scale gains that still spend MAE. +5.0pp is one more correct card in every twenty, the smallest change a user could notice across a browsing session, and it is deliberately **below** the only measured candidate (+8.40pp) so it is not that candidate's own number rounded down. |
| **B2** | MAE regresses by **no more than +3.5**, and the bootstrap CI upper bound is **< +4.0** | The measured frontier charges **0.16–0.36 MAE per +1pp** of within-10 (lab, section 2). Rounding the far-end price up to 0.40 and applying it to the largest gain anyone has produced (+8.4pp) gives **3.4**. So +3.5 is "the worst price the frontier charges, at the biggest gain on record". It is not a budget sized to fit a candidate, though it does fit the current one with 0.35 to spare. |
| **B3** | within-20 must **not regress** | This is the arm that distinguishes the trade from a plain loss. MAE rising while both within-10 and within-20 improve means the cost is concentrated in the tail, which is exactly what committing to a mode buys. MAE rising while within-20 *also* falls means the whole error distribution moved outward, which is not a trade, it is a worse model. |
| **B4** | the calibrator must be **monotone non-decreasing** on the published 0..100 domain, proved by enumeration, and its effect on within-venue-day hour pairs and same-hour cross-venue pairs must be **measured**, not argued from monotonicity | Ordering is a separate claim from level (`HOUR-RANKING-EVAL.md`). A recalibration measured only on point accuracy could silently reorder the best-time line. Monotonicity makes reversals impossible but it does **not** make ties impossible, and ties are what a rail-saturating map actually produces. |
| **B5** | the band must be assigned from the **mapped** number, and the published confidence figure must be the mapped number's **own** measurement | Otherwise the card shows one number, labels it from another, and quotes an accuracy measured on a third. |

**GATE-B does not waive the awkward fact, it records it.** A run under GATE-B
must write `ship_gate.mae_vs_baseline_broken: true` when MAE exceeds the
popular-times baseline on the same rows, along with both figures. That is not a
formality: it is the single strongest argument against this trade, and it must
appear in the verdict rather than in a doc nobody re-reads.

### What GATE-B says about score-qmap (measured 2026-08-20, prequential)

Fitted on the earliest 30% of gate dates (≤ 2026-03-28, 21,148 rows) from the
shipped 2.6.0-starling artifacts, scored forward on 46,101. Against the
reconstruction production performs today (clamp ±50 + push, rounded), **not**
the legacy ±30 arithmetic the 2026-08-19 lab used as its reference.

| arm | requirement | measured | |
|---|---|---|---|
| B1 | ≥ +5.0pp, CI lo > +2.5 | **+8.40pp**, CI95 [+7.17, +9.69] | PASS |
| B2 | ≤ +3.5, CI hi < +4.0 | **+3.15**, CI95 [+2.72, +3.57] | PASS |
| B3 | within-20 not worse | **+4.54pp**, CI95 [+3.57, +5.55] | PASS |
| B4 | monotone, ordering measured | **0 reversals** on 21,905 hour pairs and 123,051 cross-venue pairs; 6.4% / 10.3% new ties | PASS |
| B5 | band + confidence from the mapped number | implemented (`mlPredictor.js`, `applyScoreQuantileMap` before `getLabel`; confidence switches to `QMAP_MEASURED`) | PASS |
| — | `mae_vs_baseline_broken` | **true**: MAE 33.13 vs the popular-times baseline's 31.20 on the same rows | recorded |

So score-qmap **clears GATE-B and fails the gate in force**, which is the whole
point of writing both down. The number in the last row is the one to argue
about: with the map on, the model's average error is worse than publishing
Google's curve untouched, while its hit rate is ten points better than it. Both
of those are true at once, and that is what a bimodal target does.

Decision write-up, in plain terms: `train/QMAP-DECISION.md` (gitignored, local).
Implementation: `CROWD_QMAP_ENABLED`, default off, in `backend/.env.example`,
`services/mlPredictor.js` and `train/quick_eval.py`.

## Pre-retrain audit status (`PRE-RETRAIN-AUDIT.md`, 8 BLOCKING items)

Do not start the retrain until every BLOCKING row below reads DONE or has an
owner. The audit file itself is the specification and is not edited; this is the
status board.

| # | Blocking finding | Status |
|---|---|---|
| 1 | Stale 40-column CSVs; runbook started after the export | **DONE (python side).** `prepare_features.py` raises `CorpusContractError` on any CSV that is not the 44-column export, naming the missing columns and telling you to re-run the exporter. Runbook above now starts at step 0 (preserve incumbent) then `node export_training_data.js`. Deleting the stale CSVs is step 1 of the runbook. |
| 2 | No unique constraint on `ml_training_data`, so `ON CONFLICT DO NOTHING` is a no-op | **DONE.** Migration `024_ml_training_data_unique_slot.sql` collapses the duplicates and adds the key; both collectors now name a real conflict target. The index shape deviates from the one specified here — see "The unique key on `ml_training_data`" below for what changed and why the `COALESCE(observed_date,'1970-01-01')` form would have destroyed data. |
| 3 | Positional `shift(1)` smoothed an hour against itself on duplicate rows | **DONE.** `smooth_baseline_hours()` collapses to one value per (venue_id, dow, hour), lays them on a complete 7×24 grid so a missing hour is a real gap, blends against the true clock neighbours with the day/week wraps `mlPredictor.getBaseline` uses, and merges back. Measured on a duplicate-heavy fixture: the old code left 9,714 of 14,112 cells holding more than one distinct smoothed baseline; the new code leaves 0. |
| 4 | `weather_condition_code` NULL on 100% of rows → ten constant features | **DONE (recovery + contract).** `WEATHER_DESCRIPTION_CODES` maps every OpenWeatherMap description to its condition id and `recover_weather_codes()` backfills the column; the 25 descriptions present in the 2026-08-12 corpus are all covered. Unmapped descriptions are reported by name and count and stop the run. **The collector half is now DONE too:** both `collectWeekly.js` and `collectRealtime.js` write `weather.conditionId` into `weather_condition_code`, so recovery is a transitional path for old rows rather than a permanent one. The historical rows are deliberately NOT backfilled in SQL — the exporter already derives them, and a second full-table rewrite would have doubled the deploy's downtime for nothing. |
| 5 | 62.9% of rows carry `month=0` with all four season one-hots at 0 | **DONE, with one stated limitation.** `collectWeekly.js` now stamps `month`/`season` from the venue's own clock at collection (falling back to UTC if `ml_venues.timezone` is unusable), and migration 024 backfills every existing row from its `collected_at`, which is a real `DEFAULT NOW()` insert timestamp and not an invented date. Rows whose `collected_at` is NULL are skipped, not guessed. The limitation, which the retrain must not forget: on a weekly row `month` means "the month this typical-week snapshot was taken in", not "the month this busyness happened in", and because collection ran in a narrow window it does **not** stop `month` from proxying row provenance. What it does fix is the impossible corner — every stamped row now has a month in 1..12 and exactly one season, a region the serving path actually reaches. `prepare_features.py`'s refusal and `FLOCK_CALENDAR_POLICY=drop` both stay as the guard. |
| 6 | Gate measured on holdout rows production refuses to serve | **DONE.** `quick_eval.py` imports `serving_population_mask` from `prepare_features` and applies it to the gate slice; the excluded count is logged and persisted, and the old unfiltered number is kept as a labelled diagnostic. |
| 7 | No incumbent comparison, and this document claimed there was one | **DONE.** See "The ship gate" above. Absent or dishonest comparison = gate failure. |
| 8 | Gate structurally blind to corpus-wide corruption; v2.5 passed by 0.0126 | **PARTLY DONE.** Added here: the MAE arm may not regress, an absolute realtime within-10 floor of 29.2%, and a per-hour corpus mean printed by `evaluate_model.py` so a bent axis is visible. Still open: the hard assertion that category peak hours land in the evening, which now belongs with the retrain — the corpus-side clock fix shipped 2026-08-15 (migration 023 + both collectors), so `__tests__/dinnerPeakAccuracy.test.js:332` (PART 3) now *pins the shipped artifact's pre-fix vintage* (model_metadata.json's category_baselines are still on the bucket axis) and must be fully inverted when a model is exported from the corrected corpus, not worked around. |

Non-blocking items also closed in the same pass: **#10** (`evaluate_model.py` no
longer re-reads the raw CSV and positionally truncates it — `hour` and
`venue_category` travel inside the pickle, and the LOCO folds refit **with**
`sample_weight`, so `evaluation.validation` finally describes the model that was
actually trained) and the first half of **#11** (`prepare_features.py` merges
metadata instead of rewriting it, and names the keys it evicts).

Still open in `run_training.sh`, which is not owned here: its summary reads
`evaluation.validation`, a key `quick_eval.py` has never written (it writes
`training_loco_cv`), so the summary prints `?`; and step 4 imports matplotlib +
seaborn unguarded under `set -e`, so a missing plotting dependency aborts the
pipeline **before** the ship gate runs.

Left open in that pass and **closed on 2026-08-16**: the `category_baseline` /
`refined_category_baseline` leak that
`metadata.training_contracts.known_residual_leak` names. `prepare_features.py`
fits both on the whole training frame and applies them to it, so a city
`train_model.py` later holds out had already built the cells its own rows are
scored against. It made `training_metrics` optimistic; it never touched the
ship gate, whose holdout cities contribute to neither map. An earlier change attempted
the fix, measured it, and rejected the cheap formulation — see lever 2 for the
numbers — and shipped the raw material instead: `features_train.pkl` carries
`category_cell_stats`, so the correct per-fold refit is a subtraction inside
the fold loop rather than a second pass over the CSV. An earlier change consumed it, and
found on the way that the statistics had to be fitted on the pre-filter frame
or the correction would be swamped by a population confound fifty-four times
its size. `known_residual_leak` stays as a key and now reads CLOSED FOR THE
REPORTED METRICS, naming what remains by design; `corpus_contract
.category_baseline_fit` reads OPEN IN THIS FILE, which is true of
`prepare_features.py` and cannot be otherwise — it has no folds.


## Holiday / holiday-eve features (plumbing spec)

The data has `is_holiday` (stamped at collection) but NO date column, and
weekly rows are dateless by nature ("typical Tuesday"), so holiday-EVE
effects (Thanksgiving Eve, NYE, day-before-federal-holiday — the actual bar
nights) cannot be learned from the current dataset retroactively.

Go-forward plumbing:
1. DONE (2026-08-12) — `holidays.json` now has THREE layers, generated by
   `generate_holidays.py`:
   - `holidays`: official public holidays, 31 calendars, 2025-2028.
   - `party_nights`: the original small hand-curated layer (kept for compat).
   - `special_nights`: the full per-country nightlife research encoded as
     ~1,350 dated nights across 29 scopes. Schema:
     `{scope: {"YYYY-MM-DD": {name, effect: boost|suppress|mixed, conf: high|med|low}}}`
     where scope is an ISO country code (all cities in that country) or a
     city key (layered on top, city wins). Covers legal alcohol bans (India
     dry days, Thai Buddhist ban days, NSW restricted trading, Berlin
     Tanzverbot), exodus windows (CNY Beijing, Ferragosto, Obon, August
     Paris), and party spikes (Mardi Gras NOLA, Caribana, ADE, Carnival SP,
     Día del Amigo, Korea couples-Christmas — direction is per-country, do
     not assume the Western prior). 2028 lunar dates are estimates — re-run
     the generator when verified dates publish.
2. DONE (2026-08-12) — parity bug fixed: mlPredictor.buildFeatureVector was
   sending `is_holiday: 0` always while training rows stamped it from
   `config.js`. Inference now uses the same `isHoliday`/`isSchoolBreak`
   calendar (extended through 2028).
3. PARTLY DONE (2026-08-12) — `collectRealtime.js` now stamps every new
   realtime row with `observed_date`, `is_holiday_eve`, `special_night`,
   `special_night_effect`, `special_night_conf` (lookup module:
   `scripts/ml/specialNights.js`; columns self-migrate, mirrored in
   ml-schema.sql). STILL TO DO: venue_feedback export as dated realtime
   rows (needs prod DB session).
4. NEXT — add special-night features to prepare_features.py + matching
   mlPredictor computation, gated on metadata.feature_names (backward
   compatible). First retrain after a season of stamped data can actually
   learn the effects. Until then, eves ride on is_holiday + day-of-week.



## Next levers after v2.3 (in order)

1. Feedback-rows-as-labels export (closes the loop for real).
2. **In-fold `category_baseline` recomputation. It must be PER-FOLD. The cheap
   substitute is disproven — do not reach for it.**

   The leak: `prepare_features.build_category_baseline_maps` fits two means of
   `busyness_pct` on the whole training frame, `add_baseline_features` applies
   them to that same frame, and `train_model.py` then holds out one city per
   `GroupKFold` fold — so a held-out city built the cells its own rows are
   scored against. Optimistic `training_metrics`; the ship gate is untouched,
   because the holdout cities contribute to neither map.

   The obvious cheap fix — one leave-one-city-out map computed once, each row
   reading `(cell_sum - own_city_sum) / (cell_n - own_city_n)`, the subtraction
   `export_training_data.js` used for its round-13 anchor — **is eight times
   worse than the leak it removes.** Under it the feature varies by city inside
   a fold, and its deviation from the cell's typical value is an invertible
   function of the held-out city's own labels: a tree splits on
   (category, dow, hour) to find the cell, then on `category_baseline` inside
   it, and reads that city's mean level straight off the feature.

   Measured on a synthetic fixture over three independent draws (10 training
   cities, `GroupKFold` on city, identical hyperparameters, delta label whose
   only learnable signal is a per-city deviation, so an honest model cannot
   beat the predict-zero floor on a city it never saw). The per-fold refit is
   the reference: its final model is the same artifact the whole-frame fit
   produces, and on a pristine 3-city holdout the two score identically, so any
   difference in the *reported* CV number is reporting, not model quality.

   | category-baseline regime | reported MAE below the honest reference | reported within-10 above it |
   |---|---|---|
   | whole-frame fit (what ships today) | 0.21 – 0.42 | 1.4 – 2.1 pp |
   | leave-one-city-out computed once | **1.52 – 3.05** | **10.4 – 20.5 pp** |
   | K-fold block encoding, K = 2 / 3 / 5 | −0.05 – 0.80, no ordering in K | 0.9 – 5.0 pp |
   | per-fold refit from the fold's own rows | 0 by construction | 0 by construction |

   Within-10 matters here beyond the table: `mlPredictor.js` publishes a
   within-N figure as the venue card's confidence, so the compute-once
   formulation would move the number shown to users by 10 to 20 points on the
   strength of a leak. Block encoding is not even monotone in K — at K=3 on one
   draw it is worse than doing nothing. Only the per-fold refit is honest, and
   it is honest for a structural reason: inside a fold the map is one value per
   cell, shared by that fold's training and validation rows alike, so there is
   no city-varying residual left to invert. That property is what makes it
   correct, and it is why the fix cannot live in `prepare_features.py`, which
   emits one feature matrix and has no folds.

   **DONE (2026-08-16), and it took a second correction to get right.**
   `train_model.FoldCategoryBaselines` rebuilds both maps from each fold's own
   training cities, inside the LOCO loop and inside the early-stopping split,
   before that fold is fitted or scored. The shipped artifact is still fitted on
   the whole-frame matrix on purpose — that map is what `mlPredictor.js` is
   handed and serves, and inference has no held-out group — so what moved is the
   reported number, not the model.

   **The trap on the way there, because it is the same shape as the leak.** The
   statistics were first aggregated AFTER the serving-population filter, since
   `row_cell` / `row_group` are positional indexes into `X` and `X` is the
   filtered matrix. But the map they replace is fitted BEFORE that filter, on
   3,516,876 rows rather than 1,934,988. Measured on the shipped pickle:

   | difference the fold map carried | rows moved | mean abs shift |
   |---|---|---|
   | population (aggregated post-filter vs the shipped pre-filter map) | 99.9% | **9.27 pts** |
   | the leak itself (held-out city removed) | 74.9% | 0.17 pts |

   The confound was **fifty-four times** the effect. Publishing that as "the
   leak-corrected CV" would have described a model whose category feature is not
   the shipped one — the same sin as the 84% confidence figure, in a new place.
   `build_category_cell_aggregates` now runs on the pre-filter frame and
   `index_category_cells` attaches the indexes afterwards.

   **What makes it checkable rather than argued.** Hold out no city and the
   rebuilt columns must equal the shipped columns bit for bit.
   `FoldCategoryBaselines.verify_reproduces_shipped` asserts exactly that on the
   real matrix before a single fold is fitted, and writes the max abs diff into
   `metadata.training_contracts.category_baselines_refit_per_fold`.
   `train/test_fold_category_baselines.py` (7 tests, `python
   test_fold_category_baselines.py`, no pytest needed) runs the same property on
   a synthetic corpus through the real pipeline functions, and its negative
   control rebuilds the statistics the old way and requires the suite to catch
   it. Invariance checks are not used and must not be: the compute-once
   formulation in the table above passes one.

   **This means an old `features_train.pkl` is refused.** `category_cell_stats`
   is versioned; v1 stops the run with instructions. Re-run
   `prepare_features.py` — which the 42-vs-44-column export contract already
   forces anyway.
3. Ensemble XGBoost + LightGBM (+0.02-0.05 R² typical).
4. Absolute prediction head (second model for no-baseline venues) so the
   rule-engine fallback dies entirely.
5. Populate/verify `ml_venue_baselines` coverage in prod; set
   TICKETMASTER_API_KEY on Railway (event features currently zero).

## THE HOUR AXIS IS FIXED (2026-08-15) — what the next retrain must assume

The corpus the shipped model was trained on had **two clocks in one column**,
and the next retrain is the first one that does not. Read this before running
`export_training_data.js`.

**What was wrong.** `collectWeekly.js` wrote BestTime's `day_raw` ARRAY INDEX
into `ml_training_data.hour`. BestTime's day runs 06:00-05:59, so stored slot 18
was the venue's midnight (`stored = (local_hour - 6) mod 24`). `collectRealtime.js`
wrote the TRUE venue-local hour into the same column. `buildBaselines.js` copied
the weekly axis into `ml_venue_baselines`, which `mlPredictor.getBaseline` reads
as a wall clock — and this is a delta model, so the baseline is the answer. A
6 PM request was answered with the venue's overnight number.

**What changed, all of it free — no BestTime call was made.**

1. `collectWeekly.js` now writes `(slot + 6) % 24` as the hour and rolls
   `day_of_week` forward for slots 18-23 (BestTime day D covers local D 06:00
   through D+1 05:59, so Saturday slot 20 is *Sunday* 02:00). Exported as
   `bestTimeSlotToLocal()`.
2. New column `ml_training_data.hour_axis` (`'venue_local'` | `'besttime_index'`
   | NULL = written before the column existed). Both collectors declare
   `'venue_local'` on every row they write.
3. Migration `023_backfill_ml_weekly_local_hours.sql` applies the same transform
   to every existing weekly row, in batches, resumably, and rebuilds
   `ml_venue_baselines` from the corrected rows. It is idempotent and re-runnable
   forever: its predicate is `collection_mode = 'weekly' AND hour_axis IS NULL
   OR 'besttime_index'`, which is the disease itself. **Realtime rows are not
   touched at all** — their hour was always correct, and the test proves
   untouched by xmin, not by values.
4. A CHECK constraint now REJECTS a weekly insert that does not declare its axis.
5. `collectRealtime.js`'s baseline refresh was a second, drifted copy of
   `buildBaselines.js`'s statement with no `collection_mode` filter — it averaged
   live readings and weekly forecasts, on two clocks, into one slot. It now calls
   `buildBaselines.refreshCollectedBaselines()`. One writer, one definition.

**What the retrain must assume.**

- **The delta labels are different now.** `export_training_data.js` computes its
  leave-one-out baseline by grouping on `(google_place_id, day_of_week, hour)`
  across BOTH modes. Before, each group mixed weekly rows at index *h* with
  realtime rows at local hour *h* — two unrelated times of day — so every
  realtime row's `busyness - baseline` label was computed against the wrong
  anchor. That is fixed by the backfill alone; the export SQL needed no change.
- **Do not compare to the old metrics.** v2.5.0's realtime MAE of 21.46 was
  measured on the mixed axis. Re-run the incumbent on the same holdout, as the
  doc says above — but understand that this time the incumbent is being scored on
  data whose hour column means something different from what it was trained on.
  The honest comparison is new-vs-new plus the ship gate.
- `prepare_features.py`'s neighbouring-hour baseline smoothing (`shift(±1)`
  within `venue_id, day_of_week`) now smooths across real adjacent hours, and the
  00:00-05:00 block now sits in the correct weekday group.
- The category peaks inside the CURRENT `model_metadata.json` are still on the
  old axis. `__tests__/dinnerPeakAccuracy.test.js` PART 3 asserts that, and it
  will go red the first time a model is exported from corrected data. That is the
  signal to delete PART 3 and the long note above `getBaseline` in
  `services/mlPredictor.js`, and to flip `crowdEngine.ML_BASELINE_AXIS_VERIFIED`.
  Flip it only after the retrain ships — the baselines are correct now, but the
  weights are not yet.

**Order of operations for the retrain:**

```bash
# 1. migration 023 must have applied (it runs on server boot; check
#    schema_migrations). Then, and only then:
node scripts/ml/buildBaselines.js      # refuses if any weekly row is undeclared
node scripts/ml/train/export_training_data.js
# 2. usual pipeline from the top of this file
```

**~~Still broken, deliberately out of scope of that change:~~ FIXED 2026-09-04.**
`scripts/ml/discoverBestTime.js` `insertForecastData()` wrote the raw `day_raw`
index and never set `hour_axis`, so since 023 every row it wrote was rejected by
the axis CHECK — logged per row, "Training rows inserted: 0", exit 0. It now
routes the slots through `collectWeekly.bestTimeSlotToLocal` (imported, not
copied, because migration 023's SQL is pinned against that same function), sets
`hour_axis`, and names migration 024's weekly arbiter in its ON CONFLICT.
`database/ml-schema.sql` and `initTables.js` still predate the column;
migrations are the source of truth, and both collectors self-create it anyway.

The same pass fixed the more expensive half of that script: it minted a pseudo
`bt_<besttime_venue_id>` google_place_id and upserted on it, so a venue already
stored under its real Google place id got a SECOND ml_venues row. 933 BestTime
venue ids are held by two or more rows in the 2026-09-03 dump, 111 of those
groups are active philly/lehigh venues, and the hourly realtime cron pays two
credits and writes two rows for each of them. The arbiter is now
`besttime_venue_id`; migration `060_ml_venues_besttime_identity.sql` gives that
column its unique index and drops `ml_venues.review_count`'s `DEFAULT 0`; and
`scripts/ml/repairBestTimeDiscoveredVenues.js` merges the groups already stored
(report only by default, `--commit` to write). **Run it before the next export**
— `train/export_training_data.js` joins `ml_venues`, so until it runs both
copies are exported and every per-venue average and category baseline counts
the same building twice.

`train/prepare_features.py` also stopped filling a missing `review_count` with
0 and now fills it with the corpus median, published as
`median_review_count` in `venue_metadata` for the holdout. **Before the next
model ships, `services/mlPredictor.js` `buildFeatureMap` must read that same
median instead of `|| 0`**, or the model is trained with one fill and served
with another.

## THE UNIQUE KEY ON `ml_training_data` (2026-08-15) — audit findings 2, 4 and 5

`collectWeekly.js` inserted 168 rows per venue with `ON CONFLICT DO NOTHING` and
**no conflict target**, and no unique index existed for it to hit. Postgres
accepts a bare `DO NOTHING` without an arbiter, so the clause was decorative:
every re-collection stacked another full copy of the venue's week, and the log
line still read "168 rows inserted". 16.1% of (venue, dow, hour, mode) cells in
the last export held more than one row, up to 8 deep. Every average keyed on
(venue, dow, hour) — `ml_venue_baselines`, the leave-one-out baseline in
`export_training_data.js`, the category baselines — was an unweighted mean over
an uneven number of repeats.

Migration `024_ml_training_data_unique_slot.sql` fixes it. Read its header
before touching any of this; the short version:

**The survivor rule.** Duplicates differ in `busyness_pct`, `collected_at`,
`baseline_busyness`, `hour_axis` and `observed_date`, so the choice is written
down rather than left to the planner:

```
ORDER BY (hour_axis = 'venue_local') DESC NULLS LAST,   -- corrected beats legacy
         collected_at              DESC NULLS LAST,     -- newest snapshot
         besttime_epoch            DESC NULLS LAST,     -- newest vendor analysis
         id                        DESC                 -- total order
```

Collapsed, not averaged: a weekly row is BestTime's *estimate* of a typical
week, and three re-reads are one estimand sampled three times. Averaging would
invent a busyness the vendor never reported and would leave a row whose label
came from one fetch and whose weather came from another. The axis clause is
first so recency can never promote a `besttime_index` row — whose `hour` is an
array index six hours from what the column means — over a corrected one.

**The index is not the one this document specified.** The audit asked for
`(venue_id, collection_mode, day_of_week, hour, COALESCE(observed_date,
'1970-01-01'))`. That key maps every *undated* legacy realtime row of a venue-hour
onto one key, and undated realtime rows are exactly the rows the audit itself
calls "legitimately repeated across dates". Enforcing it would have deleted real
observations that carry sample weight 1.0 and whose dates cannot be
reconstructed. Two partial indexes instead:

```
ml_training_data_weekly_slot_uniq    (venue_id, day_of_week, hour)
    WHERE collection_mode = 'weekly' AND hour_axis = 'venue_local'
ml_training_data_realtime_slot_uniq  (venue_id, day_of_week, hour, observed_date)
    WHERE collection_mode = 'realtime' AND observed_date IS NOT NULL
```

The weekly one is scoped to the corrected axis for two reasons: an hour means
nothing without its clock, and **migration 023's transform is a rotation of the
168-cell week** — rows chase each other through it, so an axis-blind unique index
would reject the intermediate state and 023 would stop being re-runnable. 023
writes the shift and the axis stamp in the same UPDATE, which is what lets the
rotation pass through this index. `__tests__/mlCorpusDedupe.test.js` pins that.

**What the collectors do now.**

- `collectWeekly.js` — `ON CONFLICT … DO UPDATE`: a re-collection **refreshes**
  the venue's week in place rather than stacking. Same rule as the migration
  applied to history. Its log now distinguishes new rows from refreshed ones
  (`xmax = 0`), because "168 rows inserted" for a run that inserted nothing is
  how the missing index stayed hidden. It also de-duplicates cells within a
  single vendor response, since `DO UPDATE` raises 21000 if one statement hits
  the same key twice.
- `collectRealtime.js` — `ON CONFLICT … DO NOTHING`, and it counts and prints
  what it turned away. The asymmetry is deliberate: a weekly row is an estimate
  worth refreshing, a realtime row is an observation of one venue-hour on one
  date and overwriting it is a different act.
- **Both now write `weather_condition_code` from `weather.conditionId`**
  (finding 4) and **`month` / `season`** (finding 5). `collectWeekly` takes the
  calendar from the venue's own clock, falling back to UTC when
  `ml_venues.timezone` is unusable, because a typo'd zone must not cost a venue
  its whole week.
- Both **refuse to run** against a database where the index is missing or
  INVALID, naming migration 024. Without that, Postgres raises 42P10 once per
  venue and thousands of venues report zero rows with no stated cause.

**month / season on old rows: yes, honestly — with one thing the retrain must
not forget.** They are derived from `collected_at`, which is `DEFAULT NOW()`,
written by Postgres at insert time and never set by a caller. That is reading a
date the row already carries, not inventing one; rows whose `collected_at` is
NULL are skipped rather than guessed. Limits, stated: it is extracted in **UTC**,
so a row collected near a month boundary can land in the adjacent month
(consulting `ml_venues.timezone` would raise on the unusable zone strings 023
already refused to depend on); on a weekly row `month` means "the month the
snapshot was taken in", not "the month the busyness happened in"; and because
collection ran in a narrow window it does **not** stop `month` from proxying row
provenance. What it does fix is the impossible corner — `month = 0` with four
zero season one-hots, which `mlPredictor` can never produce.

`weather_condition_code` is deliberately **not** backfilled in SQL:
`prepare_features.py`'s `recover_weather_codes()` already derives it from
`weather_condition` for the whole corpus, and a second full-table rewrite would
have doubled the deploy's downtime to store what the exporter computes anyway.

**Deploy cost, measured.** Migrations run before `server.listen()`, so this is
closed-port time. On an embedded Postgres holding a corpus of the export's shape
(3,705,600 rows / 708 MB, 489,600 surplus weekly rows, 64.1% without a month):
024 totals **31.7s** — 26.4s for the batched dedupe and calendar stamp, 4.6s and
0.7s for the two concurrent index builds — against **38.0s** for 023's rotation
UPDATE measured the same way. Production ran all of 023 (rotation *plus* an
`ml_venue_baselines` rebuild) in 540s, which bounds the local-to-Railway factor
at 14.2x and 024 at **451s, under eight minutes**. That bound credits the whole
outage to the rotation and the rebuild was certainly most of it, so **two to
four minutes is the realistic figure**; 024 has no baseline rebuild at all. It
deletes 491,100 rows and leaves zero rows without a month.

**Not covered, on purpose:** undated legacy realtime rows (no key can prove they
are duplicates), and weekly rows still on `hour_axis = 'besttime_index'` (nothing
writes them; 023's CHECK constraint makes an undeclared weekly row impossible,
and `buildBaselines.js` refuses on a mixed-axis corpus). `database/ml-schema.sql`
and `initTables.js` do not declare either index — same standing caveat as
`hour_axis`: migrations are the source of truth.

---

## Measured results, 2026-08-15 retrain

Full numbers, method and caveats: **`MODEL-METRICS.md`** in this directory.
Read it before quoting any accuracy figure. Short version:

- Challenger beats the incumbent (MAE 29.42 vs 30.77) and beats baseline-alone
  (31.48) on the served population: live rows, usable baseline, holdout cities.
- Ship gate says DO NOT SHIP on one criterion only: an absolute floor of 29.2%
  realtime within-10, which the challenger misses at 20.6%.
- **That floor's constant is stale.** It was derived before the clock axis was
  corrected. The incumbent, measured honestly on the same rows, scores 19.3%.
  Re-derive the floor from measurement; do not lower it to admit a model.
- The 85% within-10 figure reported by training is a blend dominated by rows
  whose label equals the baseline by construction. It is not an accuracy claim,
  and `mlPredictor.js` currently publishes that family of number to users as
  venue-card confidence.






## Ticketmaster backfill: CLOSED, impossible (measured 2026-09-01)

The backlog carried "Philly Ticketmaster event backfill + ablation" since
2026-08-28. A research pass killed it with a clean experiment: Discovery v2
returns ZERO events for any past window (June mid-corpus window: 0; a window
that ended ten days ago: 0) while an identical future-window control returned
77 events across 16 pages, so the key and query shape are proven good and
the API simply drops events once they occur, on every tier. No call budget
fixes unfetchable data. The intended experiment, real historical event
signal on PA rows then ablate, is exactly what the sports pipeline already
delivers (62 distinct game-days, 119 games, inside the corpus window of
2026-03-10 to 2026-05-18, counted from sports_events.csv on 2026-09-01; an
earlier version of this line said 146, which no count of the file supports,
real schedules,
no attendance guessing) via FLOCK_SPORTS_FEATURES=1 plus sports_ablation.py.
The only path to real GENERAL event features is forward accumulation:
collectEvents.js is currently wired into nothing; putting it on a cadence
would let post-045 provenance stamp future rows honestly. That is a decision
for when collection economics are settled, not a backfill.

## user_report interlock: what actually lifts it (scoped 2026-09-01)

The queue has carried "fix the user_report lookahead leak" since 2026-08-28.
Scoped against the code, the real shape is mlFeedbackLabels.test.js's three
interlocks: (1) the crowd_level to busyness_pct MAPPING must be measured,
not defaulted, and nothing in the repo could justify one; (2) the WEIGHT
TIER must land in the same change that widens the domain; (3) the CLOCK
check (finding 13's fourth clock) on pre-021 bucket keys. The unlock for
(1) is data that starts existing the day the live pilot runs: a feedback
row paired with a same-venue same-hour live observation is a direct
measurement of what a 1, 2, or 3 means in vendor percentage terms. So this
work is sequenced AFTER two to four weeks of live pilot accumulation, as a
measurement first and an export change second. Do not lift it by guess; the
locks exist because a wrong mapping trains worse than no rows.


