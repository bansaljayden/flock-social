# Crowd model: retrain runbook + the continuous-learning loop

**Currently shipped: 2.8.0-starling** (`models/model_metadata.json`, trained
2026-11-26 on the 2026-11-25 export, 104 features, 2,000 trees up to 10 deep,
ship gate `verdict: ship` with the point gate and the band gate both passed,
CPU-trained and bit-reproducible). It replaced v2.6.0-starling (trained
2026-08-18 on the clock-corrected corpus, 106 features). The dated sections
below were written before the November run, so where they say v2.6.0-starling
is shipped or serving they describe the model 2.8.0 replaced.
The artifact's own metadata is the authority on every live figure; this file is
the procedure that produces one.

**2026-11-27:** the readings the provider sent from 2026-10-23 to 2026-11-25
were generated from its own weekly forecast, not measured, so 2.8.0's gate
verdict stands as arithmetic and is withdrawn as a test of forecasting, and
the card's confidence for 2.8.0 is the figure measured on real readings
(37.4% within 15 points with no reading input, the state since the label
quarantine of 2026-11-28). The note under "The ship gate" says what changed,
and what a future gate checks first. MODEL-METRICS.md holds the figures.

The narrative in the v2.3 section below is kept because its *reasoning* still
holds, and its version numbers do not.

One rule governs every number this runbook reports: **score the realtime served
slice.** A high R² on the blended population means nothing here, because the
weekly rows carry a delta label of zero by construction. Since 2026-09-25 there
are two gates on that slice and an artifact must pass both: the point gate
(`quick_eval.py`, city holdout) and the band gate (`bandEval.js --gate`, live
readings held out in time, scored the way the admin Overview "Model" card
scores the product). See "The mid-October retrain" directly below.

## The mid-October 2026 retrain: the plan (written 2026-09-25)

**2026-10-14: the run moves to early November, after Halloween.** Nothing in
the plan, the gates or the decision rule changes; only the date does. Waiting
collects more live readings, and the busiest weeks of the autumn, before the
export. The 14-day time holdout is still anchored on the last date with live
readings (`resolve_time_holdout`, unchanged since 817c9760). If the provider's
live feed, silent since about 16:00 EDT on 10-12, returns and runs to the
end of October, the window falls entirely after 10-08, the last date of the
30-day test the research paper reports, so the paper's figures and the held-out
days no longer overlap. If the feed stays silent, the window stays 09-29..10-12,
and ten of its dates overlap that test; the paper says so. Do not set
`FLOCK_TIME_HOLDOUT_FROM` by hand; the registered rule picks the window.

**The November runbook** (`RETRAIN-NOVEMBER-RUNBOOK.md`, kept with the paper in
the research folder's `studies/`, outside this repo) is the command block below
with the checks around it: the go/no-go counts read off the export, the
expected output of each step, how to read the verdict and lay out the paper's
table, the ship switch and rollback. What a readiness audit of every step on
2026-10-14 found, beyond the command block (no threshold or rule changed):

- Run where `models/incumbent/` holds all four files. Without
  `best_model.pkl` and `features_holdout.pkl` `quick_eval.py` records the
  incumbent as absent and fails the point gate; only an incumbent that is
  present but cannot be lined up defers to the band gate.
- `prepare_features.py` will stop on five constant columns. A dry run on the
  2026-10-08 export, cut at the window the feed outage leaves (training through
  09-28), named `cold_outdoor`, `special_suppress`, `weather_other`,
  `weather_snow` and `weather_thunderstorm`; more training dates can only
  shorten the list. Decide each before the export. `cold_outdoor` cannot be
  excused (`mlPipelineContracts.test.js`: it once hid a unit bug), so it is
  dropped or that pin is revisited. The same dry run built 104 features from
  72,949 live training rows (floor 50,000) with live rows at 80% of the loss,
  and `train_model.py`'s pre-fit contracts pass on it.
- `run_training.sh` does not carry this run's switches, and its band gate
  scores the incumbent under the shell's own `CROWD_*` variables.
- An hourly run that refuses on zero rows also skips the game-schedule
  refresh, so during an outage `ml_sports_events` stays as of the last run that
  completed.
- The gate compares against rule (b) (`mlRetrainReadiness.test.js`). The
  configuration the paper tested is not a serving setting any more; the
  runbook recomputes it from `--rows-out` (it reproduces the 10-08 run's
  `served[curve_offset+nowcast]` on all 119,939 rows).
- A candidate that passes changes nothing users see until `CROWD_SERVE_MODE`
  is set to `model` on the main service: `curve_offset` never runs a model.
  Setting it back to `curve_offset` is the rollback.

**2026-11-02: decisions recorded before the November export.**

- **When.** The export waits until the BestTime plan's current cycle, which
  runs to 2026-11-29, has been used to its end, so the run holds every live
  reading the plan buys. No crowd training runs while another model trains on
  the same machine.
- **Comparator.** Rule (b), as registered: `--incumbent-serve=curve_offset+nowcast`,
  pinned in `mlRetrainReadiness.test.js`. Production has served v2.6.0-starling
  in model mode (quantile map, model-table nowcast) since the evening of
  2026-11-01, so a candidate that ships changes users' numbers when it deploys
  (the bullet above about `CROWD_SERVE_MODE` predates that). Production as
  served is scored on the gate's readings after the verdict is written,
  decides nothing, and is reported under its own label.
- **Recipe.** The code as committed. Three lines of the 09-25 plan below are
  made by no script and are not in the gated run: `reg:absoluteerror`
  ("Target and calibration"), dropping Beijing ("Labels", item 4), and
  dropping `is_school_break`, the four user-feedback features and
  `etype_family` ("Features"; the constant ones stay as named dead slots).
  Each runs after the verdict as an exploratory ablation, never as the result.
- **No-curve fallback.** Its table was measured with v2.6.0-starling only
  (`NO_CURVE_FALLBACK_FITTED_ON`), and any other version switches it off.
  Before a candidate ships, its own table is re-measured on the new export's
  time-holdout window, from `backend/`, after the band gate and while
  `models/` still holds the gated artifact (the script refuses to run without
  a `--csv`):

  ```bash
  node --max-old-space-size=16384 scripts/ml/train/noCurveFallbackEval.js \
    --csv=scripts/ml/train/training_data.csv --csv=scripts/ml/train/holdout_data.csv \
    --from=<time_holdout.from_date> --allow-version=2.8.0-starling --out=<report.json>
  ```

  The constant, the measured figure and their tests move in the ship commit
  only if it still beats the rule engine; otherwise the candidate ships with
  the rule engine for those venues, and this file says so.
- **The final refit's table (added 2026-11-03, before the export).** A final
  refit (2.8.1-starling; see `train/final_refit_gate.py`) ships its own
  `category_baselines`, the gated candidate's recipe fitted on more rows.
  `prepare_features.py`'s refit branch folds the time-holdout window and the
  three holdout cities into training and records `time_holdout.from_date` as
  null, so that table has nothing left to be scored on, and scoring it on the
  window would be in-sample. It is not re-measured. The 2.8.0-starling
  measurement above, out of sample on the window, is carried to it by
  reference, the way `final_refit_gate.py` carries the ship verdict: when
  2.8.1 ships, `NO_CURVE_FALLBACK_FITTED_ON` moves to 2.8.1-starling, and
  `NO_CURVE_FALLBACK_MEASURED` and its population string cite 2.8.0's
  out-of-sample result as the measurement behind 2.8.1's table. If 2.8.0's
  table does not beat the rule engine, neither artifact serves a table.
  `services/mlPredictor.js` does not change before a ship, so production
  serves the table beside v2.6.0-starling only.
- **What the later export changes, with no code change.** The 14-day window
  falls in late November, so the fill-city readings taken from 2026-10-30
  until the window opens train the gated candidate. "The gate's cities" below
  was written for an early-November export, in which all of them would have
  been held out; its reasons for the six-city verdict stand, because about
  half the window's readings are still fill-city readings and
  `no city regresses` would still bind about 30 cities. And with more than a
  million live training readings, `FLOCK_WEEKLY_ANCHOR_WEIGHT=auto` sits at
  its 0.05 ceiling, so live rows carry about 90% of the loss rather than the
  80% described below; `sample_weight_policy.realtime_loss_share` records the
  share the run trained with.
- **The provider after the ship (added 2026-11-03, before the export).** The
  BestTime plan stays for two to three weeks after the crowd model ships,
  instead of being cancelled when its current cycle ends on 2026-11-29, so
  that a final refit that ships (2.8.1-starling) is scored forward as the
  November runbook registers: the 14 days of live readings after it ships,
  replayed with `train/bandEval.js` against rule (b), and a rollback to the
  gated artifact if its within-one-band share falls more than 1.0 point below
  rule (b)'s (95% interval). The check needs readings taken after the ship;
  without them the five live features and rule (b)'s hour-old reading and
  offset would sit at their no-reading values. Only the cancellation moves:
  the export still waits for the end of the current cycle.

**2026-11-26: the November model is depth 10 with 2,000 trees, chosen on
training cities.** The November runbook fixed the rule on 2026-11-25, before
the export: grow the model at depths 8, 10 and 12 to 5,000 trees on the
registered November features, every other setting as registered, and score it
on the trainer's own early-stopping split, which holds out whole training
cities (here Amsterdam, Austin, Bangkok, Beijing, Berlin, Boston and Buenos
Aires: 533,204 rows, 137,791 of them served; the fits used the other
3,000,276). Miami, Tokyo, Barcelona and the time holdout were never read. The
lowest served MAE wins if it is at least 2% below the registered setting's and
no worse on all rows; among settings within 0.5% of the best, the smaller is
taken.

| Served MAE (all-rows MAE) | 800 trees | 1,600 | 2,000 | 3,000 | 5,000 |
|---|---|---|---|---|---|
| depth 8 | 4.7941 (2.7742) | 4.7541 (2.7477) | 4.7461 (2.7421) | 4.7344 (2.7342) | 4.7216 (2.7233) |
| depth 10 | 4.7218 (2.7022) | 4.7001 (2.6848) | 4.6967 (2.6812) | 4.6938 (2.6771) | 4.6962 (2.6834) |
| depth 12 | 4.6891 (2.6534) | 4.6826 (2.6446) | 4.6815 (2.6425) | 4.6850 (2.6456) | 4.7015 (2.6603) |

- The best is depth 12 at 2,000 trees, 2.35% below the registered 800 trees
  at depth 8 on served rows and 4.75% below on all rows, so the size changes.
  Depth 8 never gets within 0.5% of it, even at 5,000 trees.
- Within 0.5% (served MAE up to 4.7049): depth 10 from 1,600 trees and
  depth 12 from 800. Smaller means fewer learned values at the setting's
  limit, trees x (3 x 2^depth - 2): 6.14 million for depth 10 at 2,000 trees,
  9.83 million for depth 12 at 800, against 612,800 for the registered size.
- Depth 10 at 1,600 trees is smaller still (4.91 million), but its served MAE
  is only 1.96% below the registered setting's, under the 2% a replacement
  must clear. The setting taken has to pass every part of the rule, so it is
  depth 10 at 2,000 trees: served MAE 4.6967 (2.03% lower), all rows 2.6812
  (3.35% lower), 89.72% of served readings within 10 points against 89.29%.
  Read with the bar on the best alone, the rule would take the 1,600 trees,
  0.07% worse on served rows.
- Every candidate and the final refit train at this size:
  `FLOCK_MAX_DEPTH=10 FLOCK_N_ESTIMATORS=2000` as a prefix on the
  `train_model.py` command alone, never exported: the runbook's go/no-go
  check and the within-city, two-head and sports experiments refuse the
  switches, and `node --test` fails with them in the shell. They are recorded
  in `metadata.hyperparameters.size_switches`, and the final refit must match
  the gated run's `best_params`. The gate judges this size; no threshold,
  criterion or comparator changes. The experiments keep the registered 800
  trees at depth 8, so their numbers describe that size.

**2026-11-13: the retrain is gated and served alone, the model making every
number. This supersedes the 2026-11-05 mix below, before the export.**

- **What.** The candidate is scored as production serves today, the model
  with the nowcast on and the quantile map off: `--candidate-serve=model+nowcast
  --qmap=false` in step 7 below, recorded as `band_gate.candidate_serving`
  `{"serve_mode":"model","nowcast":true}`. Production already runs
  `CROWD_SERVE_MODE=model`, `CROWD_NOWCAST_ENABLED=true` and
  `CROWD_QMAP_ENABLED=false` (since 2026-11-10), so the ship sets no variable;
  with a retrained artifact the map and the model-table nowcast stand aside,
  so what users get is the model alone. The mix, rule (b) and curve + offset
  stay in the printout as benchmarks the model has to beat, and the
  `model_when_fresh` serving code stays, unused. The final refit's forward
  check scores the refit the same way, `model+nowcast --qmap=false`.
- **Why.** The aim is a model that makes every number on its own, not a
  serving rule that hands the hard cases to the curve. On 2026-10-23..11-05
  the mix led production's model (82.8% within 10 against 78.7%, MAE 6.89
  against 7.66), and switching production to it was still declined, because
  the aim is the model alone.
- **What it costs.** On the rehearsal below the retrain alone failed one
  criterion, within 10 against rule (b), because of the readings with no
  hour-old reading. If the November retrain fails the same way it does not
  ship and v2.6.0-starling keeps serving through the model. The work is in the
  model: its numbers for venues not read in the hour before.
- **Rollback.** `git revert` the artifact commit restores v2.6.0-starling,
  served through the model. `CROWD_SERVE_MODE=curve_offset` (rule (b)) is for a
  broken model path only.

**2026-11-05 (superseded on 2026-11-13, above): the retrain is gated and served
as a mix, decided before the November export.**

- **What.** Where the venue has the live reading rule (b)'s nowcast would
  carry (the reading from one venue-local hour earlier, under the 2026-10-14
  table), the retrain answers; everywhere else rule (b)'s curve + 0.85 x the
  trailing offset answers, which is what rule (b) itself serves there. In code
  it is `CROWD_SERVE_MODE=model_when_fresh` (`services/mlPredictor.js`). Which
  side answers is decided by `isFreshReading`, the nowcast's own pick and
  table, not by a second definition of an hour-old reading.
  `CROWD_NOWCAST_ENABLED=true` stays as the main service has it. The band gate
  scores the candidate the same way, `--candidate-serve=model_when_fresh+nowcast`
  (step 7 below), and records the configuration as `band_gate.candidate_serving`;
  the ship sets that configuration, and the final refit's forward check scores
  the refit the same way. With `CROWD_SERVE_MODE` unset, `model` or a value the
  file does not know, every number is served exactly as before.
- **Why: the rehearsal of 2026-11-05.** The November run was rehearsed through
  the verdict on an export taken that morning: artifact `2.8.0-rehearsal`, trained on
  live readings through 2026-10-15, gated on 2026-10-23..11-05 in the six gate
  cities (410,606 readings, 14 dates) against rule (b). Every reading of that
  window was generated by the data provider from its own weekly forecast (see
  the note of 2026-11-27 above), so the figures below describe agreement with
  its numbers and are not evidence of forecasting. Served alone, the
  retrain failed one criterion, within 10 against rule (b): -1.69 points
  (95% interval -3.21 to -0.18). Split by the reading, on the 82.6% of
  readings that had an hour-old reading the retrain matched rule (b) within 10
  (88.5% against 88.2%) and beat it on MAE (5.36 against 6.26). On the other
  17.4% it trailed by 11 points (65.7% against 76.8%; MAE 9.15 against 7.28),
  biased 7.95 points high where rule (b) was 1.85. Served as the mix on the
  same readings it passed all eight criteria: within one level +0.40 (0.35 to
  0.44), within 10 +0.25 (-0.82 to +1.32), against the weekly curve +6.39
  (4.93 to 8.20) with band MAE 0.240 against the curve's 0.509, against the
  rule engine +13.76 (13.06 to 14.53), every city +0.3 to +0.5 within one
  level, MAE 5.69 against 6.43. Exact level 76.5% against 72.0%, bias +1.98.
- **What that evidence is.** The mix was chosen on the rehearsal window,
  2026-10-23..11-05, not on the November test window. In the real run those
  dates are training data, so the November gate scores the mix on later
  readings that no choice here was made on. On the rehearsal the within-10
  interval ended 0.18 points above the -1.0 bar.
- **Outside the six cities (report only, as the verdict has been since
  2026-10-30).** In the 25 other cities (291,189 readings) the split ran the
  other way: without an hour-old reading the retrain beat curve + offset within
  10, 71.3% against 65.6%, and only 52.5% of those cities' readings had an
  hour-old reading (82.6% in the six). There the mix was level with rule (b)
  within 10 (78.1% against 78.0%) and below the retrain alone (80.8%).
- **The ship.** `CROWD_SERVE_MODE=model_when_fresh` on the main service, with
  `CROWD_NOWCAST_ENABLED` left true; the rollback stays
  `CROWD_SERVE_MODE=curve_offset`, rule (b). The order of the variable and the
  artifact does not matter: with v2.6.0-starling loaded and the nowcast on, the
  mix serves rule (b)'s numbers and confidence figures, because v2.6.0's
  model-table nowcast carries an hour-old reading at full weight as rule (b)
  does (every row of the band fixture, quantile map on and off). The admin
  Overview's "Made by" row names the mix (`services/moneyHub.js` readServing
  and the revenue screen). The Birdie eval reads `CROWD_SERVE_MODE` through
  the serving code's readers, so under the mix its fixture answers take the
  model where a venue has an hour-old reading and the curve elsewhere. Its
  model side answers as the artifact serving loads, read from that
  artifact's metadata, and `--artifact=F` names a candidate's
  `model_metadata.json` to run it before the ship. As a retrained artifact
  that reads the live features, a venue with an hour-old reading tells
  Birdie no `crowd_method`, live readings yes and the artifact's own
  confidence figure, and every other number carries the figure serving
  publishes for the arithmetic that made it (`scripts/birdie/birdieEval.js`,
  pinned by `__tests__/birdieEvalServeModes.test.js`). A model number from
  an artifact that reads the live features says `usedLiveReadings: true`
  when the hour-old reading or the trailing offset was one of its inputs
  (`liveFeaturesUsedReadings` in `services/mlPredictor.js`, pinned by
  `__tests__/mlFeatureFamiliesServe.test.js`); until 2026-11-06 it said
  false there, because such a model takes no offset after it and a retrained
  version gets no model-table nowcast.

Everything in this section was measured on the local export of 2026-09-08
(`train/*.csv.partial`, interrupted after the `nyc` city block, so it holds
Lehigh's 7,276 live readings of 09-01..09-08 and Miami's 730 of 09-05..09-08,
and **no Philadelphia rows**). It replays the shipped v2.6.0-starling through
the serving code (`train/bandEval.js`, described under "The band evaluation"
below). 7,920 of those 8,006 readings reach the model; the rest have no served
baseline and get the rule engine. Every figure is within one crowd band unless
it says otherwise. Eight days of mostly one city: treat each number as a
direction, and re-measure on the October export with the same command.

### What the card is scored on, and what it gets

The admin card's figure is served `ml` forecasts within one band of the live
reading for the same venue and local hour: **52.6%** over the last 30 days
(n = 192 venue-hours over 9 days, only venues somebody opened). The replay over
every live reading gives the same order of number:

| on the 7,920 model-served September readings | within 1 band | band exact | band MAE | MAE | bias |
|---|---|---|---|---|---|
| **as served today** (quantile map on, + half the trailing offset) | **57.4%** | 32.0% | 1.340 | 31.00 | +15.2 |
| the same model, quantile map off, + offset | 67.9% | 28.5% | 1.123 | 25.90 | +8.0 |
| the same model, no map, no offset | 64.0% | 25.7% | 1.206 | 27.52 | +11.2 |
| the venue's weekly curve at that hour (naive) | 64.5% | 31.2% | 1.163 | 26.42 | +6.5 |
| curve + the full trailing offset | 67.6% | 34.9% | 1.093 | 25.24 | +0.3 |
| rule engine (crowdEngine) | 60.3% | 22.0% | 1.295 | 29.48 | +4.6 |
| served, but the venue's last live reading carried forward when it is at most 2 h old (reference, not served) | 71.8% | 44.9% | 0.986 | 23.05 | +9.0 |
| **a constant "Not Busy"** | **75.8%** | 14.4% | 1.262 | 28.12 | −11.5 |

Read the last row before quoting any within-one-band number. Real venue-hours
are bimodal (37.7% Quiet, 16.5% Packed here), and the second band covers three
of the five, so a forecast that always says "Not Busy" beats everything the
product has ever served on this metric while being right about the band 14% of
the time. Within one band is only meaningful next to band exact and band MAE,
which is why the band gate below never reads it alone.

The spring reference (the unknown-provenance March-May rows of Miami and
Barcelona that every gate before September was scored on, 43,858 rows): served
59.2%, no map 62.9%, curve 57.4%, rule engine 52.5%, constant "Not Busy" 69.3%.
The replay reproduces the pickle-based gate there: its point MAE on these rows
is 28.03 and MODEL-METRICS.md's per-city figures (Miami 27.54, Barcelona 29.25)
weighted by the same row counts give 28.04.

### Where the misses come from, ranked by the points they could recover

Misses (two or more bands off) are 42.6% of served September readings, and they
are mostly OVER-prediction: 32.9% of rows are shown two or more bands busier
than they were (Steady rooms shown Packed 10.0%, Quiet shown Steady 7.3%,
Quiet shown Packed 5.4%), against 9.7% shown quieter. Dinner, 17:00-20:00, holds
38% of all misses. Prequential means fitted on 09-01..05 and scored on
09-06..08 (4,183 readings); the rest is measured on all 7,920.

| # | cause | evidence | points of within-one-band | fix |
|---|---|---|---|---|
| 1 | **the score quantile map** | 57.4% on vs 67.9% off (prequential 58.5 vs 69.2); band MAE 1.340 on vs 1.123 off, worse than the constant; it moves Steady rooms to Packed | **+10.5** | `CROWD_QMAP_ENABLED=false` on the main service, no retrain. The map is fitted to 2.6.0-starling and never applies to a new artifact anyway (mlPredictor's version check) |
| 2 | **no use of the venue's latest live reading** | a reading one hour old predicts the next hour within one band 92.0% (band exact 86.5%, 3,169 rows); deviations from the curve correlate 0.815 at 1 h, 0.487 at 2 h, 0.203 at 3 h | **+7.7** at September's coverage (41% of readings had one an hour earlier); **+20** on the rows that have one (70.1 → 90.2) | serve-time nowcast plus training features, see "Features" below |
| 3 | systematic over-prediction, most of it the month epoch artifact | bias +8 after the offset; v2.6.0's mean delta is −22.8 at month 3, +5.8 at month 5, +4.5 at month 9 (September's, what it serves); `month` carries 20.1% of the booster's split gain (274 of 800 root splits), `month_cos`/`month_sin` another 4.8%; the smoothed curve alone (65.9%) beats the model's own reconstruction (64.0%) | +1.6 to +2.2 (prequential de-bias) | drop the month family; `is_realtime` too (below) |
| 4 | live readings lag the curve by about an hour | the curve one hour EARLIER matches the reading better: MAE 25.76 at −1 h vs 26.42 at 0 h; within one band 71.5% vs 65.1% on the 1,720 held-out readings that have a reading an hour earlier | +2.5 (curve only); overlaps with #2 | `curve_prev_hour` feature; store BestTime's `hour_analysis` |
| 5 | venues with little live history | 0-1 prior readings (17% of rows): 55-58%; 10+ readings: 73-78% | ~+1.5, from collection | none in the model; it closes as readings accrue |
| 6 | Miami | 51.9% vs Lehigh 65.3% (no map, no offset); Miami's curve alone is +13 biased there; collected at two hours a day | ~+1 | more Miami hours, or accept; it is a holdout city |
| 7 | neighbour features computed differently in training | the count differs on 58.6% of rows (mean 1.58 venues), the mean by 3.2 points (p90 6.8): a 0.005° grid over smoothed curves in training, a ±0.0075° box over raw curves in serving | < 0.5 (both carry ~6% of gain) | **done 2026-09-26**: training computes serving's box arithmetic, 0 disagreements on the 8,006 readings |
| 8 | category from `guessCategory(types)` rather than the corpus category | 64.0% vs 64.3% | +0.3 | none |
| 9 | late night | the BEST hours: 20-25% miss rate at 00:00-05:00 against 51% at dinner | 0 | none |
| 10 | the Steady/Busy boundary | adjacent bands are hits for this metric; Busy readings are within one band 82-84% | 0 (band exact only) | none |
| 11 | the six-hour baseline stamp | fixed (status board below). The curve against the same readings shifted by k hours: MAE 26.42 at 0 h, 34.62 at −6 h, 41.06 at +6 h | 0 | none |

The rows do not add. Cumulatively, prequential on 09-06..08: 58.5% as served →
69.2% map off → 71.4% with a fitted per-hour-group de-bias → **79.1%** with the
last-hour nowcast where one exists.

One property of the labels matters for all of it. **81% of consecutive-hour
live readings of a venue are identical**, 82% even where the venue's own
weekly curve moves 10+ points between the two hours, and identical runs rarely
exceed three hours (531 runs of three, 57 longer). Our fetch has no cache; the
live value BestTime returns updates on a slower cadence than hourly. So a live
reading is a slowly refreshed vendor estimate, consecutive readings are not
independent observations, and that stickiness is part of why the last reading
predicts the next one so well.

### Is 85% reachable?

**Not by retraining this model on more rows.** On live September readings the
delta layer adds nothing over the venue's own curve (the model's reconstruction
64.0% against the smoothed curve's 65.9%; on spring rows WITHIN-CITY-EVAL.md
found it worth +0.3 points of within-10), and a venue's live depth does not
change that (WITHIN-CITY-EVAL.md section 5). A retrain that fixes causes 3, 4
and 7 is worth a few points, which puts the model near 70% (the rehearsal
below: 70.0%).

**Yes, on the venue-hours that have a fresh live reading, if the product uses
it.** Carrying the last reading forward is 90-92% within one band and 65-86%
band exact on those rows, which is real accuracy rather than hedging. The card's
figure only counts venue-hours that have a live reading, and BestTime's live
coverage is persistent from hour to hour, so most of those venue-hours had a
reading the hour before. Estimated card figure with the map off and the nowcast
served: about 80% at September's coverage, crossing 85% when three quarters of
scored venue-hours have a reading at most an hour old, which the full hourly
sweeps since 2026-09-25 should reach. Venues with no live coverage stay near
70%, and a product-wide 85% for them is not reachable from these inputs.

Two things 85% must never mean: a within-one-band figure bought by hedging (the
constant scores 75.8%), or a figure measured on rows the card never serves. The
band gate below enforces both.

### What will exist by mid-October

Live readings arrived at about 2,000 a day before the sweeps were fixed (15,835
live- or forecast-labelled realtime rows by 2026-09-08, `train/export_v28.log`)
and about 2,100 a day now. At that rate the corpus holds **roughly 50,000 live
readings on 2026-09-25 and 90,000 to 95,000 on 2026-10-15**, over about 45
observation dates. The 2026-09-08 split was about half Philadelphia (≈7,800),
46% Lehigh (7,276) and 5% Miami (730, two named hours a day). A 14-day time
holdout keeps about 29,000 of them out of training and leaves about 60,000 for
it, above the 50,000 proven-live floor (`FLOCK_MIN_REALTIME_ROWS`). If the
export lands short of that, hold out 10 days rather than lower the floor.

**If the live feed is out when the export runs.** It went out at about 16:00
EDT on 2026-10-12, on the provider's side: every hourly run fired on schedule,
got "no live data" for nearly every venue, stored nothing and ended on the
collector's zero-row refusal, and the provider's own venue search timed out
for areas we never collect. A gap leaves no rows at all, never zero-filled
ones. `resolve_time_holdout` anchors the 14 days on the last date that has a
live reading, not on the export date, so an export taken during or after a
gap holds out the last 14 live days (2026-09-29..10-12 if the feed is still
out) without any flag. Do not wait for the feed to come back. Compare
the artifact meta's `time_holdout.last_live_date` with the export date, and when
they are more than a day apart, write the gap into the verdict so nobody
reads the window as ending on the export date.

**Re-weight the weekly anchors for that corpus.** The v2.3.1 blend gives every
weekly row weight 0.05. With v2.6.0's 369,076 realtime rows that left live rows
82% of the loss; with 60,000 live rows against ~1.7M servable weekly rows it
leaves them about 41%, and the anchors (whose correct delta is 0) pull every
deviation back toward the curve, which is the v2.2.1 failure. The local dry run
(3,579 live training rows) put live rows at 5% of the loss.
`FLOCK_WEEKLY_ANCHOR_WEIGHT=auto` (prepare_features.py) sets the weekly weight
so live rows carry 80% of the loss again (≈0.01 at 60,000; never above 0.05)
and records it as `sample_weight_policy`; `=0` trains on live rows alone. Run
both and let the band gate choose.

To measure the coverage that decides the nowcast's value (the share of live
readings whose venue was also read the hour before), the owner can run, read
only, against production:

```sql
BEGIN READ ONLY;
WITH live AS (
  SELECT venue_id, observed_date + make_interval(hours => hour::int) AS slot
    FROM ml_training_data
   WHERE collection_mode = 'realtime' AND label_source = 'live'
     AND observed_date >= CURRENT_DATE - 7
)
-- (venue_id, day_of_week, hour, observed_date) is unique for realtime rows
-- (migration 024), so the join matches at most one earlier reading.
SELECT COUNT(*) AS readings, COUNT(p.venue_id) AS read_the_hour_before
  FROM live l
  LEFT JOIN live p ON p.venue_id = l.venue_id AND p.slot = l.slot - interval '1 hour';
ROLLBACK;
```

The 457,402 realtime rows of March-May stay excluded (unknown provenance,
migration 025). Weekly rows: 3.4M, the Pennsylvania ones re-collected in
September (their `month` is 9, everyone else's is 3, 4 or 5).

### Labels

1. **Live only.** The default already excludes unknown-provenance rows. Keep
   forecast-labelled rows at weight 0.3, and run one ablation without them; the
   band gate decides.
2. **One weight per vendor update, not per hour.** Weight each maximal run of
   identical consecutive-hour readings of a venue by 1/run length in training,
   so a sticky venue does not count three times. Evaluation keeps every reading,
   because the card is judged per venue-hour. **Done 2026-09-26**, default on,
   `FLOCK_RUN_LENGTH_WEIGHTS=off` to ablate; the weekly anchor weight under
   `auto` is solved against the divided total (rehearsed below).
3. **Record what BestTime says the reading is about.** **Done 2026-09-26**
   (migration 094, on the collector deploy path). The live response has no
   `hour_analysis` and no `analysis.venue_open`; bestTimeService read both from
   those keys, so both were null on every call. What it does carry, per
   BestTime's documentation, is `analysis.hour_start` (the hour the live value
   is measured for), `venue_info.venue_open` ('Open' / 'Closed') and
   `venue_info.venue_current_localtime`. The collector now stores them as
   `live_hour_start`, `live_venue_open` and `live_local_time` on every realtime
   row, and the export carries them as columns 46-48. They are NOT features:
   no stored reading has them yet, so the band replay cannot measure them, and
   serving has no live answer for an hour it forecasts. Their use is to
   separate the one-hour lag in cause 4 from a labelling problem (compare
   `live_hour_start` with the row's `hour`) and to explain the 246 readings
   (81% of them non-zero) at slots whose curve says the venue is shut; re-test
   them as features only once a month of readings carries them.
4. Drop Beijing (2,057 rows, a statistically empty cross-validation fold).

### Features

Drop, all measured above or in `train/RETRAIN-V27-LOG.md`:

- `month`, `month_sin`, `month_cos`, the four `season_*` and the month-derived
  astronomy/anomaly slots: `FLOCK_CALENDAR_POLICY=drop`. The epoch artifact
  carries a quarter of the booster's gain and, in September, adds +4.5 to every
  prediction. Re-admit when the live corpus spans seasons.
- `is_realtime`: a provenance flag that is always 1 at serving and carries 6.1%
  of the gain (197 of its splits at depth 0-1). **Dropped 2026-09-26.** Six
  scripts read it out of X by position, not four (quick_eval, eval_two_head
  through quick_eval, train_model, train_two_head, sports_ablation,
  hour_ranking_eval); all read the carried key through
  `prepare_features.realtime_flags` now. Serving needs no change: the vector is
  built from the artifact's own `feature_names`.
- `is_school_break` (dropped in the v2.7 experiment for the same epoch reason),
  the four user-feedback features (constant; audit finding 13's leak arms the
  day they stop being constant) and `etype_family` (constant).

Add, each computable at serve time from tables production already has, and
each needing a twin in `mlPredictor.buildFeatureMap` in the same change (the
load-time coverage check refuses an artifact whose features serving cannot
build) and a parity test like `__tests__/mlSmoothingParity.test.js`:

**All three families below are done (2026-09-26)**, with serving twins, parity
suites and a leak test; "The live features, rehearsed" further down has the
numbers.

- `last_live_dev`, `last_live_age_h`: the venue's newest live reading from a
  slot strictly before the row's (pickNowcastReading, the nowcast's own
  choice, within 12 hours) as a LEVEL against the row's served curve, the
  way the nowcast carries it, and its age in hours (missing: age 99,
  deviation 0). Measured against the target hour's curve and not the
  reading's own hour's for the reason the nowcast is: 81% of consecutive
  readings are identical, so a reading predicts the next as a level. This is
  cause 2, learned instead of hard-coded.
- `recent_offset`, `recent_offset_n`: the strictly-past trailing offset
  (trailingOffsetBefore, the one a switched number reads) and its count. An
  artifact that lists `recent_offset` is not handed the offset again after
  the model (`mlPredictor.artifactLearnsOffset`).
- `curve_prev_hour`: the served curve one clock hour earlier (cause 4).
- The six `sports_*` columns, which until now had no serving twin and were
  ablation-only: `mlPredictor.sportsFeatureValues` over a cached read of
  `ml_sports_events`. They are features whenever `train/sports_events.csv` is
  present (`FLOCK_SPORTS_FEATURES=0/1` overrides).

Where each is computed: `prepare_features.add_live_features` and
`add_sports_features`; `mlPredictor.liveFeatureValues` and
`sportsFeatureValues`, read only for an artifact whose `feature_names` lists
them (v2.6.0-starling lists none, and `mlServeModes.test.js` pins its
responses and statements under every switch configuration to the ones
recorded before the change). Tests: `mlLiveFeatureParity`, `mlSportsParity`,
`mlFeatureFamiliesServe` (predictBusyness hands the graph the vector the band
replay builds) and `train/test_live_features.py` (every reading at or after a
row's slot, its own label included, is changed and none of the row's values
may move). The export needed no change for them: every column they read is
already in it.

**Masked copies of the realtime rows (2026-11-27): `FLOCK_LIVE_MASK_COPIES=on`,
off by default.** With no reading, serving sends the four reading-based live
features at their missing values (`last_live_dev` 0, `last_live_age_h` 99,
`recent_offset` 0, `recent_offset_n` 0). The live feed stopped on 2026-11-25,
so that is the state production serves in now, and 2.8.0-starling almost never
trained on it: 98.4% of its 1,481,472 realtime training rows had a reading or
an offset. With the switch on, `prepare_features.py` appends masked copies of
the realtime training rows to `features_train.pkl`, after the original rows:

- **offset only**: the newest reading masked (`last_live_dev` 0,
  `last_live_age_h` 99), the offset kept; one for each row with both a reading
  and an offset.
- **no reading**: all four at their missing values; one for each row with a
  reading or an offset.

`curve_prev_hour`, the label, the baseline, the sample weight and every other
value are the source row's. A per-row `masked_copy` key marks the rows (0
original, 1 offset only, 2 no reading) and `corpus_contract.live_mask_copies`
records the policy and both counts; with the switch off neither is written and
the outputs are what they were. The weights are the source rows', so realtime
rows carry more of the loss than `sample_weight_policy` records for the
original rows; the record's `realtime_loss_share` is the share trained with.
`training_rows` stays the count of original rows.

`train_model.py` checks every copy against its source row, trains on all of
them, and still measures `training_metrics`, the three populations and the
per-city tables on original rows, with the copies reported beside them as
`realtime_offset_only` and `realtime_no_reading`. `evaluate_model.py` and
`quick_eval.py` read the original rows the same way, and `final_refit_gate.py`
requires a refit to be prepared with the gated run's policy. The holdout
pickle gets no copies. In-memory preparation only: the streamed mode refuses
the switch, and so does `FLOCK_LIVE_FEATURES=off`. The side experiments
(`train_two_head.py`, `sports_ablation.py`, `within_city_eval.py`) refuse a
pickle that carries copies. The variable goes on the `prepare_features.py`
command alone, beside that run's other preparation switches; every later step
reads the mark in the pickle, not the variable.
`train/test_live_mask_copies.py` pins all of it.

What it was measured to do, once (exploratory, chosen on the November
verdict's own days): within 10 points on a held-out fortnight went from 84.5%
to 87.1% with no readings and from 87.1% to 88.7% with only an old offset, at
a cost of 0.13 points with the feed on, all on readings the provider generated
from its weekly forecast, so as agreement with its numbers and not as accuracy
(the 2026-11-27 note under "The ship gate"). On real readings the candidate
it led to, 2.9.0-starling, is no better than 2.8.0 (MODEL-METRICS.md), and
neither it nor its refit ships. That run used a post-processing script
and a patched copy of the trainer, not this switch. It is the reason to train
a candidate, not a result: a candidate trained with the switch is gated like
any other, by the same point gate and band gate, with no threshold, criterion
or comparator changed.

Fixed before the run (2026-09-26): the neighbour features' training arithmetic
(cause 7) is serving's; `__tests__/mlNeighborParity.test.js` pins it.

### Target and calibration

- Keep the delta label and the point head: the card shows a number, and
  `label_type: 'delta'` is what serving reconstructs.
- Train it with `reg:absoluteerror`. The target is bimodal; squared error pulls
  every prediction toward the middle, which is where the Quiet-shown-Steady
  misses come from (the two-head ablation found absolute error "wins every
  column at once").
- No quantile map for the new artifact. Run the point gate with
  `CROWD_QMAP_ENABLED=false`: gated with the 2.6.0 map on, a new artifact is
  refused at load (`mlPredictor.evaluateShipGate`) because the map it was scored
  through is not its own. Any refit map has to pass the band gate like a model.
- A band (ordinal) head is a diagnostic only in October. A decision rule that
  maximises within one band hedges toward "Not Busy"; it becomes useful with
  band exact and band MAE in the objective, and with a product decision about
  showing a likelihood instead of a number.
- The published confidence is still the spring gate slice's within-15
  (QMAP_MEASURED, 36.4%). The served number's within-15 on the September
  readings is 37.1% with the map on and 36.6% off. After the retrain, publish
  the band gate's measured figure for the served number instead (a follow-up in
  `mlPredictor.readServedAccuracy`). *2026-11-27:* the band gate's readings
  were generated by the provider, so that figure is not published either;
  2.8.0 publishes 37.4%, measured on real readings in Miami with no reading
  input (`REAL_READINGS_MEASURED`).

### Validation

- **Time**: the last 14 days of live readings are held out of training in every
  city (`prepare_features.py`, `FLOCK_TIME_HOLDOUT_DAYS`, recorded as
  `metadata.time_holdout`). The band gate scores them.
- **City**: the existing leave-one-city-out CV in `train_model.py` and the
  Miami live readings in the point gate. Only Philadelphia and Lehigh carry live
  training rows, so leave-one-city-out is a transfer check here, not a gate.
- Every interval is a date-block bootstrap: readings repeat hour to hour and a
  night's weather moves a whole city, so row-level intervals would be too narrow.

### The ship gate

`quick_eval.py` writes the point verdict as `ship_gate.point_gate_pass` and
leaves `overall_pass` false with verdict `pending_band_gate`. After
`export_model.py`, `node bandEval.js --gate` replays the exported candidate and
`models/incumbent/` through the serving code on the time holdout and sets
`overall_pass` = point AND band. mlPredictor refuses an artifact whose
`overall_pass` is false, so an artifact that skipped the band gate cannot load.
When the point gate cannot line the incumbent up by its preserved pickle (it
cannot, for October; see the rehearsal below), its incumbent arms are recorded
as deferred and the band gate's head-to-head on identical live readings decides
them.
The band gate requires, on the model-served live readings of the window
(`BAND_GATE` in `bandEval.js`):

| criterion | requirement |
|---|---|
| sample | at least 1,000 readings over at least 5 dates |
| the incumbent never saw the window | its `time_holdout.training_live_through` (else `trained_at`) is before the window |
| beats the incumbent | within one band up, and the date-block CI95 lower bound above −1.0 point |
| within-10 not worse (2026-09-26) | within-10 against the incumbent, CI95 lower bound above −1.0 point |
| beats the weekly curve | within one band up with a CI95 lower bound above 0, AND band MAE no worse than the curve's (this is what stops a hedge) |
| not worse than the rule engine | within one band not below it |
| no city regresses | every city with 300+ readings within 2 points of the incumbent |
| point error | MAE at most 1 point above the incumbent's |

**The gate's cities (2026-10-30, before the November export).** From the 06:07 EDT run on 2026-10-30 the hourly sweep also reads 24 fill cities (`--fill-cities`) in the time the six hourly cities leave. Every fill-city reading taken before an early-November export lands in the time holdout, the newest 14 days, so the gated candidate trains on none of them, and scored as registered the gate's population would be mostly cities the sweep had never read live when the gate was set, with `no city regresses` binding about 30 cities on raw deltas instead of six. The verdict is therefore taken on the six hourly cities' readings (`BAND_GATE_CITIES` in `train/bandEval.js`: philly, lehigh, la, seattle, chicago, denver). Every other city's readings are scored the same way and recorded beside the verdict as `other_cities_report_only`, never ANDed into it. The thresholds, the criteria and the window rule are unchanged, and the final refit still trains on every city.

Every verdict also records the constant-answer reference, so no within-one-band
figure is read without what it costs to fake.

**2026-11-27: the November verdict stands as arithmetic and is withdrawn as a
test of forecasting.** 2.8.0-starling passed all eight tests on 2026-11-26,
and 2.9.0-starling passed them on 2026-11-27, on the 712,165 six-city readings
of 2026-11-12..11-25. Those readings, like every reading the provider sent
from 2026-10-23 on, were generated from its own weekly forecast, not measured
(MODEL-METRICS.md, the section of 2026-11-27): a venue's reading is the same
number as seven days earlier in 89% to 99% of pairs, against 13% to 18% for
real readings. So the verdict measures how closely a model reproduces the
provider's numbers. The arithmetic is right and stays on record: 2.8.0 did
score 96.2% within 10 points on those readings. What is withdrawn is its
meaning as evidence that the model forecasts real crowds. A plain lookup of a
venue's own earlier stored value for the same weekday and hour, built from
the training weeks alone, was within 10 points 98.7% of the time on the 83.5%
of those readings it covers, above both models, and it was not among the
registered comparators. On real readings with no fresh reading (Miami,
2026-09-05..10-12, out of sample), 2.8.0 is within 10 points 27.0% of the
time and the weekly curve 28.4%.

The same readings carried the serving choices measured on them: the
zero-curve hours (`CROWD_ZERO_CURVE_MODEL`, replayed on 2026-10-30..11-05 and
11-12..11-25), the month average (`CROWD_MONTH_SUPPORT`, chosen on
10-23..11-05) and 2.8.0's category table (`CROWD_NO_CURVE_FALLBACK`, checked on
11-12..11-25). Their figures are no longer published (`SWITCHED_UNMEASURED`
and `noCurveFallbackResponse` in `services/mlPredictor.js`). Every switch still
serves as it did; whether each should is a separate decision, to be made on
real readings. Real readings at a zero-curve hour were above zero most of the time:
where the provider's forecast was zero, 80% of real readings before the outage
were above zero, and on the 111 real readings at such hours in the week before
it (one in ten of them 0) v2.6.0 at a curve of 0 missed by 35.6 points on
average against the rule engine's 30.6.

What a future gate must do first, before any candidate is scored, on columns
the collector already writes beside every reading:

1. **Week-to-week repetition.** The share of the window's readings that equal
   the same venue's reading for the same weekday and hour seven days earlier,
   week by week. Real readings: 13% to 18%. The generated ones: 89% to 99%.
2. **Correlation with the provider's forecast.** Per hourly city cell of 100
   or more readings, the correlation between each live reading and the
   forecast stored beside it: at most 0.57 in every one of 563 cells before
   2026-10-12, at least 0.75 in every one of 6,008 after 2026-10-23.
3. **Zeros that follow the forecast.** Live values above zero where the
   forecast is zero or the provider marks the venue closed: always some
   before, never after.
4. **The top of the scale.** A cell of 100 or more readings with no value of
   90 or more: never before, 96% of cells after.

A window whose labels fail these checks does not hold measurements and is not
a test of forecasting. The checks in place at the feed's return counted rows
only. And the comparators gain one, scored beside rule (b) and the weekly
curve: a same-slot lookup, the venue's own newest earlier stored reading for
the same weekday and hour from the training weeks alone, with rule (b) where
it has none. A candidate that does not beat it has learned nothing the stored
readings did not already hold.

**What the incumbent scores before the window opens** (measured 2026-10-08,
MODEL-METRICS.md, "The served number over the month since it shipped"). The
arithmetic the gate compares against, curve + 0.85 x offset + nowcast, on every
model-served live reading from 2026-09-09 to 2026-10-08 (119,939 readings, 30
dates): band exact 54.9%, within one band 78.4%, within 10 55.2%, MAE 18.00. A
candidate has to beat that, not v2.6.0's own model-mode numbers in the tables
above. Two parts of it move little: at two and three hours a reading adds almost
nothing over curve plus offset (40.7% and 38.6% within 15), and Miami, read at
two fixed hours a day, never has an hour-old reading. The live features are
meant to close exactly those gaps, so the city and reading-age slices of the
gate report are where a real gain should show.

**2026-10-14: the incumbent's nowcast weights changed, the gate did not.** On
the curve_offset base the nowcast now carries a reading one hour old at weight
1 and nothing older (it was 1.0 / 0.85 / 0.25 / 0 for 1 / 2 / 3 / 4-12 hours;
it is 1.0 / 0 / 0 / 0). On the same 119,939 readings the two-hour rows (14,778)
scored worse at 0.85 than curve plus offset alone, MAE 28.56 against 25.83
(+2.73, date-block CI95 1.41 to 3.63) and within one band 63.4% against 67.9%
(−4.54, −6.12 to −2.41); at three hours (7,794) 0.25 was a wash. The 0.85 and
0.25 were fitted on 09-01..05, when 81% of consecutive-hour live readings were
identical; over 09-26..10-08 about 45-48% were. With the new weights the
arithmetic the gate compares against scores, on that window: band exact 54.7%,
within one band 78.9%, within 10 54.9%, band MAE 0.756, MAE 17.68 (MODEL-METRICS.md,
the 2026-10-14 note). Those weights were chosen on that window, so the figures
are not out-of-sample for them; the pre-registered October holdout scores them
next. The band gate compares a candidate against production **as served at gate
time**: `--incumbent-serve=curve_offset+nowcast` reads `NOWCAST_WEIGHTS` from
`services/mlPredictor.js`, so it now scores the incumbent with these weights.
No threshold or rule above changed.

### The commands, in order

Pre-work in code before the export: all done. On 2026-09-26: the live and
sports feature families with their serving twins, the event columns the
collector stores (serving's own computation), BestTime's live-answer signals
(migration 094), the neighbour arithmetic (cause 7), `is_realtime` out of X,
and the run-length weights (default on). Earlier: the time holdout, the band
gate, the served-baseline smoothing parity and the anchor weight switch.

```bash
# Serving, now, no retrain (cause 1): on the main Railway service
#   CROWD_QMAP_ENABLED=false        then restart. Reversible by unsetting it.

# ── On the training machine, from backend/scripts/ml ─────────────────────────
# 0. Preserve the incumbent. models/incumbent/ already holds v2.6.0-starling's
#    best_model.pkl and features_holdout.pkl from 2026-08-18; add the pair the
#    band gate replays (identical to the tracked files):
mkdir -p models/incumbent
cp models/crowd_model.onnx models/model_metadata.json models/incumbent/
#    (If models/ ships crowd_model.onnx.gz instead, copy that: the band gate
#    and quick_eval read either. See models/README.md.)

# 1. Clear stale artifacts, the interrupted 2026-09-08 export included.
cd train
rm -f training_data.csv holdout_data.csv training_data.csv.partial holdout_data.csv.partial \
      features_train.pkl features_holdout.pkl best_model.pkl band_gate_report.json

# 2. THE PRODUCTION EXPORT. Run by the owner, with backend/.env pointing at
#    production. Read-only: the exporter opens every statement inside
#    BEGIN READ ONLY with default_transaction_read_only=on.
node export_training_data.js
head -1 training_data.csv | tr ',' '\n' | grep -c .     # must print 48
#    The game schedule, same owner, same read-only rule. With the file present
#    the six sports_* columns are features (FLOCK_SPORTS_FEATURES=0 to ablate).
#    Refresh the table first (see "The game schedule" below): the local copy
#    ends before September 2026 and lit only 292 of the training rows.
node exportSportsEvents.js
#    From here on nothing touches the database.

# 3. Features: 14-day time holdout (the default), no month epoch, live rows at
#    80% of the loss. (Ablation: FLOCK_WEEKLY_ANCHOR_WEIGHT=0, same steps 3-7,
#    into a copy of models/; ship whichever passes the band gate higher.)
FLOCK_CALENDAR_POLICY=drop FLOCK_WEEKLY_ANCHOR_WEIGHT=auto python prepare_features.py
python test_fold_category_baselines.py && python test_time_holdout.py
#    If it stops on DEAD SLOTS (the local dry run named cold_outdoor,
#    is_holiday_eve, is_special_night, rain_x_weekend, special_boost,
#    special_suppress, weather_other, weather_snow, weather_thunderstorm: only
#    live rows carry weather now), decide each one in EXPECTED_SPARSE_FEATURES
#    or drop it. Do not set FLOCK_DEAD_SLOT_POLICY=warn for a release.

# 4. Train, CPU-pinned so the artifact reproduces, then the diagnostics. The
#    size is the capacity probe's choice (2026-11-26, above), recorded in
#    metadata.hyperparameters.size_switches.
FLOCK_TRAIN_DEVICE=cpu FLOCK_TRAIN_THREADS=12 FLOCK_MAX_DEPTH=10 FLOCK_N_ESTIMATORS=2000 python train_model.py
python evaluate_model.py

# 5. Point gate, without the 2.6.0 quantile map.
CROWD_QMAP_ENABLED=false python quick_eval.py

# 6. Export.
MODEL_VERSION=2.8.0-starling python export_model.py

# 7. Band gate: writes ship_gate.band_gate, sets overall_pass = point AND band.
#    The incumbent is rule (b), the registered comparator: curve_offset +
#    nowcast under the 2026-10-14 weights. Production served curve_offset +
#    nowcast from 2026-09-26 (these weights from 2026-10-14) until
#    2026-11-01. Beating the model alone is not the bar. The candidate is
#    scored as it will be served (2026-11-13): the model alone, with the
#    nowcast on and the quantile map off, as production serves.
node bandEval.js --gate --incumbent-serve=curve_offset+nowcast --candidate-serve=model+nowcast --qmap=false --out=band_gate_report.json

# 8. Verify the artifact the way production reads it, then read the verdict.
#    The per-test timeout turns a hang into a red instead of a stall.
cd ../../..
node --test --test-timeout=120000
node -e "const g=require('./scripts/ml/models/model_metadata.json').ship_gate;
         console.log(g.overall_pass, g.point_gate_pass, g.band_gate_status,
                     JSON.stringify(g.band_gate && g.band_gate.candidate))"

# 9. Ship, on a pass. Step 6 wrote crowd_model.onnx AND crowd_model.onnx.gz.
#    The 2,000-tree model is about 120-135 MB as a plain .onnx, over GitHub's
#    100 MB per-file limit, so when the .onnx is over ~50 MB commit the .gz
#    in its place (mlPredictor reads it when the .onnx is absent), from the
#    repository root:
#      git rm backend/scripts/ml/models/crowd_model.onnx
#      git add backend/scripts/ml/models/crowd_model.onnx.gz backend/scripts/ml/models/model_metadata.json
#      git ls-files backend/scripts/ml/models/    # the .gz and the .json, no .onnx
#    Under ~50 MB, commit crowd_model.onnx + model_metadata.json as before.
```

`run_training.sh` runs the same scripts in the same order, without this run's
switches, the schedule export, `--incumbent-serve` or `--candidate-serve`; use
the block above for the November run. Step 7 turns the quantile map off with
`--qmap=false`, as the main service has run since 2026-11-10; the flag overrides
`CROWD_QMAP_ENABLED` in the shell, so the band gate scores the candidate as
production serves it.

### A rehearsal on the local export (2026-09-25)

The whole sequence, prepare → train → point gate → export → band gate, run on
the 2026-09-08 partial export in a scratch copy of this directory, with the
last three days of live readings held out (`FLOCK_TIME_HOLDOUT_DAYS=3`) and the
proven-live floor lowered by its smoke-test hatch (`FLOCK_MIN_REALTIME_ROWS=1000`;
the partial export holds only Lehigh's live rows for training). It trained on
3,579 live readings and 1,315,242 weekly anchors, and it found three things the
October run would otherwise have found the hard way:

1. **The dead-slot contract stops the run.** With weather only on live rows,
   `cold_outdoor`, `is_holiday_eve`, `is_special_night`, `rain_x_weekend`,
   `special_boost`, `special_suppress`, `weather_other`, `weather_snow` and
   `weather_thunderstorm` were constant. October will name some of the same.
   Decide each (the rehearsal used `FLOCK_DEAD_SLOT_POLICY=warn` to go on).
2. **The point gate's incumbent arm could not pass for any candidate.** It
   scores the incumbent through its preserved `features_holdout.pkl`, whose
   395,464 spring rows no longer match any holdout built since the
   unknown-provenance exclusion (240,657 rows here): "incomparable", gate FAIL,
   by construction. Fixed in this change: when the band gate is required and
   `models/incumbent/` holds the ONNX artifact, arms 3 and 4 are recorded as
   `deferred_to_band_gate`, and the band gate compares the two artifacts on
   identical live readings through the serving code.
3. **Live rows were 5% of the loss** (the weekly anchor weight, above).

The verdicts, on the 4,183 held-out readings (Lehigh 09-06..08 and Miami):

| on the held-out readings | within 1 band | band exact | band MAE | MAE |
|---|---|---|---|---|
| rehearsal candidate as served (no map, + offset) | 70.0% | 35.0% | 1.047 | 24.67 |
| v2.6.0-starling as served today (map on) | 58.5% | 32.2% | 1.321 | 30.61 |
| v2.6.0-starling, map off (prequential table above) | 69.2% | | | 25.41 |
| weekly curve | 65.9% | 31.5% | 1.128 | 25.66 |
| rule engine | 61.7% | 22.8% | 1.269 | 29.03 |
| last reading carried forward, else served (reference) | 78.2% | 46.7% | 0.822 | 19.43 |
| constant "Not Busy" (reference) | 78.8% | 14.2% | 1.212 | 26.82 |

Band gate: beats the incumbent by +11.6 points (CI95 11.2 to 13.4), the curve
by +4.2 (CI95 2.9 to 6.1) with a lower band MAE, the rule engine by +8.3, no
city regression, MAE guard passed; FAIL on sample only (3 dates, 5 required),
which is the right answer for a three-day window. Point gate: FAIL on criterion
1 alone, R² +0.077 against the curve on Miami's 726 live readings where +0.10
is required.

### The training fixes, rehearsed (2026-09-26)

The same partial export and window (Lehigh 09-06..08 and Miami, 4,183
model-served readings over 3 dates), `FLOCK_TIME_HOLDOUT_DAYS=3`,
`FLOCK_MIN_REALTIME_ROWS=1000`, `FLOCK_DEAD_SLOT_POLICY=warn`, CPU training at 12
threads. Each row adds one change to the one above; each is scored by
`node bandEval.js --gate` against v2.6.0-starling as served today (quantile map
on). Within-10 (w10) is the primary metric, within one band (w1b) is the card's.

| candidate, as served (no map, + offset) | w10 | w1b | band exact | band MAE | MAE | bias |
|---|---|---|---|---|---|---|
| the 2026-09-25 rehearsal, reproduced (anchor 0.05, calendar kept) | 29.9% | 70.0% | 35.0% | 1.047 | 24.67 | −4.37 |
| A baseline: calendar dropped, `FLOCK_WEEKLY_ANCHOR_WEIGHT=auto` | 31.7% | 70.1% | 35.8% | 1.044 | 24.42 | −5.07 |
| B + serving's neighbour arithmetic | 31.6% | 70.1% | 35.9% | 1.044 | 24.51 | −5.38 |
| C + run-length weights | 31.7% | 70.8% | 35.3% | 1.041 | 24.24 | −4.91 |
| **D + `is_realtime` dropped** (all three) | **31.9%** | **70.7%** | 35.7% | **1.037** | **24.23** | −5.25 |
| D with `FLOCK_RUN_LENGTH_WEIGHTS=off` | 31.6% | 70.2% | 35.8% | 1.044 | 24.46 | −5.58 |
| v2.6.0-starling as served today (map on) | 28.6% | 58.5% | 32.2% | 1.321 | 30.61 | +13.00 |
| weekly curve | 32.3% | 65.9% | 31.5% | 1.128 | 25.66 | +4.39 |
| curve + full trailing offset | 34.1% | 68.7% | 35.0% | 1.078 | 24.86 | −2.61 |

Date-block bootstrap (bandEval's, 2,000 resamples over only 3 dates, so the
intervals are coarse), change in points [CI95]:

| comparison | w1b | w10 |
|---|---|---|
| D vs the incumbent | +12.26 [11.63, 12.90] | +3.28 [−0.17, 4.92] |
| D vs the weekly curve | +4.85 [4.01, 6.47] | −0.48 [−4.46, 2.11] |
| D vs curve + full offset | +2.08 [1.07, 5.32] | −2.22 [−4.37, −1.24] |
| A vs the reproduced rehearsal | +0.02 [−0.65, 0.44] | +1.79 [1.12, 2.90] |
| B vs A (neighbours) | +0.07 [−0.35, 0.33] | −0.07 [−0.97, 0.58] |
| C vs B (run-length) | +0.62 [−0.32, 0.99] | +0.05 [−0.08, 0.35] |
| D vs C (`is_realtime`) | −0.02 [−0.17, 0.65] | +0.22 [0.00, 0.97] |
| D vs D without run-length | +0.53 [0.50, 0.65] | +0.26 [−0.16, 0.44] |

By city, D: Lehigh (3,615) w10 33.6%, w1b 71.8%, exact 37.5%, band MAE 1.007,
MAE 23.55, bias −6.63 (A: 33.3 / 71.4 / 37.5 / 1.014 / 23.77); Miami (568) w10
21.0%, w1b 63.9%, exact 24.3%, band MAE 1.229, MAE 28.61, bias +3.53 (A: 21.7 /
61.8 / 25.2 / 1.232 / 28.54). Miami loses 0.7 of w10 and 0.9 of band exact
from A to D while gaining 2.1 of w1b, on 568 readings.

What it says, without rounding it up:

- **The three fixes together are worth a fraction of a point.** D beats A by
  +0.2 w10, +0.6 w1b, −0.1 band exact, −0.19 MAE. That is what cause 7's row
  predicted (< 0.5) and the size of the other two; none of it is outside the
  noise of three dates. They are correctness fixes first: the model now trains
  on the neighbour values it is served, no longer spends splits on a flag that
  is constant at serving, and no longer counts a stale vendor value once per
  hour.
- **Run-length weights trade band exact for within one band** in C (+0.6 w1b,
  −0.6 exact, w10 flat), and much less so on top of D (+0.5 w1b, −0.1 exact,
  +0.3 w10). Kept on by default because every other column moves the right way
  in D; re-run the D pair on the October export and switch it off if band
  exact pays for it there.
- **The neighbour fix is neutral on these readings** (+0.1 w1b, −0.1 w10). It
  was expected to be small: the feature carries little gain.
- **Most of the within-10 gain over the 2026-09-25 rehearsal is the anchor
  weight** (`auto`, +1.8 w10 with a CI above zero), not these changes.
- **Every candidate is still below the curve plus its full offset on within-10**
  (−2.2 points, CI entirely below zero) while beating it on within one band.
  The model wins the card's metric and loses the owner's primary one to a
  two-line heuristic; the nowcast features are what the plan expects to change
  that.
- The previous rehearsal's within-10, not recorded then: **29.9%**
  (reproduced exactly: 70.0% / 35.0% / 1.047 / 24.67, with the default anchor
  weight and the calendar family kept).
- The rehearsal found one defect before October did: with `is_realtime` out of
  the feature list, the holdout frame was cut to `feature_cols` before the flag
  was pickled, and `prepare_features.py` stopped with a KeyError. Fixed in the
  same change (`keep_extra`), pinned by `mlTrainingContracts.test.js`.
- Training with `FLOCK_RUN_LENGTH_WEIGHTS=off` reproduced the run without the
  change bit for bit (C with the switch off equals B on every reading), so the
  switch is a clean ablation.

**A decision to take before October.** Criterion 1 (MAE down 5 OR R² up 0.10
against the curve on the city holdout) was calibrated on spring rows. Its gate
slice is now Miami's live readings at two hours of the day, where v2.6.0 itself
is worse than the curve (MAE 32.2 against 30.3). A candidate can beat the
incumbent and the curve by clear margins on the band gate and still be refused
there. Keep it, or make it advisory whenever the band gate is required (the
band gate's "beats the weekly curve" asks the same question on the population
the card is scored on). This change keeps it binding.

### The live features, rehearsed (2026-09-26)

The same partial export and window as the rehearsal above (the 4,183
model-served readings of Lehigh 09-06..08 and Miami, 3 dates),
`FLOCK_TIME_HOLDOUT_DAYS=3`, `FLOCK_MIN_REALTIME_ROWS=1000`,
`FLOCK_DEAD_SLOT_POLICY=warn`, `FLOCK_CALENDAR_POLICY=drop`,
`FLOCK_WEEKLY_ANCHOR_WEIGHT=auto`, CPU. The export was widened to the 48-column
contract with migration 094's three columns empty (the truth for every row
it holds) and the local `sports_events.csv` (2026-08-30) present, so the
sports family was on. Three candidates: **new** (live features on, month
family off), **month on** (the same with `FLOCK_CALENDAR_POLICY=require`) and
**no live** (`FLOCK_LIVE_FEATURES=off`, otherwise new). Each is served the way
predictBusyness serves it: model mode, no quantile map, no post-hoc offset
for an artifact that learns it, and no nowcast (its weights belong to
2.6.0-starling).

| on the held-out readings | w10 | w1b | band exact | band MAE | MAE | bias | Packed w1b |
|---|---|---|---|---|---|---|---|
| **production today: curve_offset + nowcast** (the bar) | **53.8%** | 78.8% | **56.0%** | **0.735** | **17.06** | −0.98 | 53.0% |
| new: live features, month off | 41.6% | 79.7% | 43.1% | 0.817 | 18.96 | +0.40 | 41.9% |
| month on | 39.7% | **80.0%** | 42.3% | 0.818 | 19.17 | +1.00 | 41.2% |
| no live features | 31.7% | 70.8% | 35.5% | 1.039 | 24.21 | −5.12 | 19.5% |
| curve_offset alone | 30.2% | 70.2% | 33.5% | 1.061 | 24.45 | −1.75 | 24.6% |
| v2.6.0-starling as served before the switches (map on) | 28.6% | 58.5% | 32.2% | 1.321 | 30.61 | +13.00 | 62.3% |
| weekly curve | 32.3% | 65.9% | 31.5% | 1.128 | 25.66 | +4.39 | 32.3% |

Date-block bootstrap, change in points [CI95] (three dates, so coarse):

| comparison | w10 | w1b |
|---|---|---|
| new vs production (curve_offset + nowcast) | −12.19 [−16.29, −2.74] | +0.88 [0.33, 3.71] |
| new vs curve_offset alone | +11.40 [9.00, 12.98] | +9.47 [5.65, 11.49] |
| new vs v2.6.0 as served before the switches | +13.05 [9.35, 15.17] | +21.18 [15.81, 24.22] |
| new vs weekly curve | +9.30 [5.07, 12.36] | +13.77 [8.06, 15.83] |
| new minus no live (what the live features buy) | +9.97 [8.87, 10.54] | +8.87 [2.42, 11.70] |
| **new minus month on (the month ablation)** | **+1.91 [1.32, 3.39]** | **−0.33 [−0.81, −0.09]** |
| month on vs production | −14.10 [−17.61, −6.13] | +1.22 [0.61, 4.52] |

Band gate against production's arithmetic (`--incumbent-serve=curve_offset+nowcast`):
new and month on pass beats-the-incumbent, beats-the-curve (with a lower band
MAE), the rule engine and the city check, and FAIL the point-error guard (MAE
18.96 and 19.17 against 17.06 + 1) and the sample (3 dates). No live fails
against production outright.

What it says:

- **The live features are the change that matters.** They carry 47% of the new
  candidate's split gain (`last_live_dev` 23.1%, `curve_prev_hour` 10.1%,
  `last_live_age_h` 6.2%, `recent_offset` 5.1%, `recent_offset_n` 2.7%) and
  are worth +10.0 within-10 and +8.9 within one band over the same candidate
  without them. The sports family carries 0.02% (the local schedule lights 292
  training rows); it cannot be judged until the table is refreshed.
- **The model does not yet beat production on the owner's metric.** It wins
  within one band by +0.9 and loses within-10 by 12.2 and exact band by 12.9.
  The reason is the sticky vendor value: production carries a one-hour-old
  reading as the number itself, which is within 10 points 86% of the time on
  those rows; the model, trained on 3,579 live readings, learns to move toward
  the reading but not to copy it. With 60,000 live training rows in October it
  has fifteen times the evidence; re-measure before concluding anything.
- **The month decision: keep it dropped for October.** Month on gains 0.33 of
  within one band and loses 1.91 of within-10, the primary metric, with both
  intervals excluding zero. Every training row here is from one month (the
  weekly anchors carry the collection month and all live rows are September),
  so month can only learn "when collected". Re-admit the month family when
  the live corpus spans at least two full seasons (live collection started
  2026-09-01, so no earlier than June 2027), and then only if this same
  ablation, re-run on that export, wins within-10 with a CI above zero.
- **What ships in October is decided by the band gate against production**,
  not against the model alone: `--incumbent-serve=curve_offset+nowcast`. A
  candidate that loses within-10 to production does not ship even if it wins
  within one band; production keeps the switches and the candidate waits.
- **The next thing to measure** is the new model as the nowcast's base (the
  switch's model table re-fitted for it). It cannot be fitted honestly here:
  the fit dates are the model's own training rows. In October, with a 14-day
  holdout, fit the weights on its first seven days and score the last seven.

The October runbook adds, to the commands above: export the schedule after a
refresh (`collectSportsSchedules.js`, then `exportSportsEvents.js`); run the
three variants (new, `FLOCK_CALENDAR_POLICY=require`,
`FLOCK_LIVE_FEATURES=off`) into copies of `models/`; gate each with
`--incumbent-serve=curve_offset+nowcast`; ship only a candidate that passes
every criterion, which now includes `within_10_not_worse` (within-10 against
the incumbent as served, CI95 lower bound above −1 point; added to
`bandGate` after this rehearsal); otherwise keep v2.6.0-starling with both
switches on.

### Packed rooms under the serving switches (2026-09-26): no change shipped

Packed is the one band the switches made worse: within one band 69.5% for the
model as served before them against 57.6% for curve_offset + nowcast, over all
eight dates. On the scored dates (09-06..08, 594 Packed readings of 4,183)
production is 53.0% within one band. Of the 279 Packed readings it misses by
two or more bands, 109 have no reading within 12 hours, 148 had a reading the
hour(s) before that was Steady or lower (the vendor value jumped), 22 had a
high reading three or more hours old, and none had a high reading one hour
old. The nowcast cannot see a jump before it happens, so most of the gap is
not reachable by reweighting.

Every candidate below was fitted on 09-01..05 (MAE, weight grid 0..1 by 0.05)
and scored on 09-06..08 against production, date-block bootstrap over the
three dates (points, [CI95]):

| candidate | w10 | w1b | Packed w1b |
|---|---|---|---|
| A: separate nowcast weights when the carried reading is Packed (fitted 1 / 1 / 0.15 / 0) | +0.12 [0, 0.26] | −0.10 [−0.17, 0] | 0 [0, 0] |
| A': the same when the reading is at the venue's own curve peak | +0.10 [0, 0.17] | 0 | 0 |
| B: offset weight split by sign (fitted +0, −0.55) | +0.60 [0.08, 3.06] | +0.84 [0.29, 2.90] | −1.52 [−3.67, 1.96] |
| C: full offset where the curve is at the venue's peak (fitted 0.95) | 0 | +0.02 [0, 0.16] | 0 |
| D: a Packed reading floors the number at a fraction of it (fitted 0.10) | +0.02 | 0 | 0 |
| E: carry the curve's change since the reading's hour (fitted rho 0) | 0 | 0 | 0 |

None improves Packed without costing overall within-10 or within one band, so
nothing changed and SERVE_MEASURED stands. B is the one real gain in the
table, overall, and it costs Packed; it is recorded here as the first thing to
re-test on the October export, not shipped. The trained model with the live
features (rehearsed below) is the other route to Packed: it can learn per
category and hour when a high reading persists.

### The event columns a live reading stores (2026-09-26)

A census of the 8,006 live readings in the local export: `event_size` 0%
filled, `nearest_event_attendance` and `total_nearby_attendance` 0 on every
row (185 + 115 readings with an event nearby carried NULL, trained as 0). The
collector sized an event only from the capacity Ticketmaster prints, which it
almost never does, counted one event and took the nearest that started in the
window. Serving, for the same listing, counts every event within 2 km ongoing
at the hour and sizes each by the printed capacity or else the size class
`estimateTmAttendance` assigns by segment and venue name (the same function
`collectEvents.estimateAttendance` used for the spring corpus). The collector
now writes serving's own values (`services/eventFeatures.buildEventResult`,
moved out of mlPredictor unchanged; `mlEventCollectionParity.test.js` drives
both real paths over 400 listings). No number is invented: an unmeasured
lookup is still NULL, and `event_size` stays a carried capacity column, not a
feature. Readings collected before the collector redeploys keep the old
semantics (1,467 live rows with an event in the local export); the October run
should either train on them as they are or cut event rows before the deploy
date, and the band gate decides. The three user-feedback columns stay constant
and stay in the plan's drop list.

### The game schedule refreshes from the hourly collector (2026-09-26)

`collectSportsSchedules.js` ran on no schedule until 2026-09-26, and the local
copy of `ml_sports_events` held 12 September games. A model trained with the
sports family reads that table at serve time (cached six hours), so a stale
table serves "no game" on game nights. Now `collectRealtime.js` calls
`refreshSportsIfDue(pool)` at the end of every hourly run, after the
recent-deviation rebuild and inside its try, holdout runs included. It skips
when `SPORTSDB_API_KEY` is unset on the collector service (and logs that it
did) or when `MAX(collected_at)` is under 20 hours old, so it pulls about once
a day: the seasons `currentSeasons()` names for today (football by start year
with January and February still last season's, NBA and NHL switching to the
next season in July, the rest by calendar year), a few dozen SportsDB requests
on the flat $9 key and no BestTime credits. It never throws; a SportsDB outage
is a log line and the crowd rows are already committed. The collector service
needs `SPORTSDB_API_KEY` for this to do anything, which the log line reports
every hour it is missing. The by-hand CLI (`--verify`, `--seasons=`, the
corpus-covering defaults) still works, and is still the way to backfill
seasons older than the current one. Tests: `mlSportsRefresh`.

### Context-feature parity, checked (2026-09-26)

`mlContextFeatureParity.test.js` runs prepare_features and buildFeatureMap
over one grid of live rows in every configured city and a year of chosen
dates (special nights, holiday eves, federal holidays, school breaks), for 62
calendar, weather and event columns: 0 disagreements after the float32 cast.
It found one skew, fixed: training filled and differenced temperatures with
unrounded climate norms while serving reads the two-decimal ones the artifact
ships (922 values differed before the fix). On the 8,006 real live readings,
the exported `is_holiday` and `is_school_break` equal `config.isHoliday` /
`isSchoolBreak` of `observed_date`, and the special-night and holiday-eve
values training derives from the row's city equal what serving derives from
the venue's coordinates, on every row. One difference stays and is not
arithmetic: the collector records the weather at the city centre, serving
reads it at the venue.

## The band evaluation (`train/bandEval.js`, 2026-09-25)

The replay behind the numbers above and the band gate. For every live-labelled
realtime reading in an export it rebuilds what production would have served:
the baseline through `mlPredictor.blendBaselineRows` over the venue's weekly
curve, the neighbours with `getNeighborActivity`'s box arithmetic, the vector
with `buildFeatureVector` under the scored artifact's own metadata, then
`reconstructScore`, the quantile map under the same flag and version check, half
the venue's trailing live offset computed past-only with
`buildRecentDeviation.js`'s window, and the band; the rule engine wherever there
is no served baseline. It scores any artifact directory (a fresh `mlPredictor`
is loaded per artifact with its two file paths pointed at that directory), and
it never opens a database connection: `DATABASE_URL` is pointed at an address
nothing listens on before any service module loads.

`__tests__/mlBandEval.test.js` runs the real `predictBusyness` against a pool
stubbed from the same synthetic corpus and requires the replay's published
score to match it on every row, rule-engine rows, the zero-slot edge, offsets
and the quantile map included.

```bash
# from backend/: a report on the current model (any export, .partial included)
node scripts/ml/train/bandEval.js --train=scripts/ml/train/training_data.csv \
     --holdout=scripts/ml/train/holdout_data.csv --model=scripts/ml/models \
     --legacy --out=band_report.json --rows-out=band_rows.csv
```

What it cannot replay: the venue record of the moment (production scores the
Google Places payload and guesses the category from its types; the replay uses
the corpus copy of those fields and the same guess), the weather and event
lookups of the moment (it uses what the collector recorded at the reading), and
which venues users open (the card counts only served venue-hours).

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
> 48-column shape (44 until round 25 appended `events_observed`, 45 until
> migration 094 appended the three live-answer columns), so this
> cannot recur silently, but do not try.

For the October 2026 run use the command block in "The mid-October 2026
retrain" above; it is this procedure with that run's settings filled in.

```bash
# ── 0. PRESERVE THE INCUMBENT. Do this FIRST; it is unrecoverable afterwards.
cd backend/scripts/ml
mkdir -p models/incumbent
cp models/crowd_model.onnx models/model_metadata.json models/incumbent/
cp train/best_model.pkl train/features_holdout.pkl models/incumbent/
#    quick_eval.py FAILS THE GATE without models/incumbent/best_model.pkl.
#    features_holdout.pkl matters too: when the feature set changes (it will),
#    it is the only way to score the incumbent on the same holdout ROWS.
#    ONLY when train/ holds the pickles of the model being replaced. After a
#    run that did not ship (v2.7, the two-head and sports experiments), train/
#    holds that run's pickles or none, and this line would overwrite the true
#    incumbent. models/incumbent/ has held v2.6.0-starling's pair since
#    2026-08-18; check its model_metadata.json version before copying.

# ── 1. Clear stale artifacts so a partial failure cannot silently reuse them.
cd train
rm -f training_data.csv holdout_data.csv training_data.csv.partial holdout_data.csv.partial \
      features_train.pkl features_holdout.pkl best_model.pkl band_gate_report.json

# ── 2. Full pipeline, in this order. Never start in the middle.
node export_training_data.js                     # 48-column CSVs
head -1 training_data.csv | tr ',' '\n' | grep -c .   # must print 48
python prepare_features.py                       # contract-checked; see below
python train_model.py                            # LOCO CV -> best_model.pkl
python evaluate_model.py                         # diagnostics + plots
CROWD_QMAP_ENABLED=false python quick_eval.py    # POINT GATE; overall_pass stays
                                                 #  false, pending the band gate.
                                                 #  The map is 2.6.0-starling's own:
                                                 #  a new artifact gated through it
                                                 #  is refused at load.
MODEL_VERSION=2.6.0-<name> python export_model.py
node bandEval.js --gate --out=band_gate_report.json   # BAND GATE: overall_pass =
                                                       #  point AND band

# ── 3. Verify the artifact the way production reads it.
cd ../../..                                      # backend/
node --test

# ── 4. Read the gate before committing anything.
node -e "const m=require('./scripts/ml/models/model_metadata.json');
         console.log(m.model_version, JSON.stringify(m.ship_gate,null,1))"
#    overall_pass must be true, gate_basis 'holdout_realtime_served',
#    ship_gate.incumbent.no_regression must be true, point_gate_pass true and
#    band_gate_status 'pass'.

# ── 5. Commit crowd_model.onnx + model_metadata.json, push, Railway serves it.
#    Over ~50 MB, commit crowd_model.onnx.gz in place of crowd_model.onnx
#    (git rm the .onnx, git add the .gz; models/README.md has the commands).
```

`evaluate_model.py` prints **corpus mean busyness by hour** before the
MAE-by-hour plot. Read it. A peak anywhere but the evening means the clock axis
is bent and the gate cannot see it — the gate compares `baseline + clamp(delta)`
against `baseline`, so any error shared by both sides cancels.

### What `prepare_features.py` will now refuse to do

It fails loud instead of degrading. Each of these used to be a silent skip:

| It stops when | Because |
|---|---|
| the CSV is not the 48-column export | `venue_id` drives baseline smoothing, `label_provenance` drives the vendor-forecast weight; without them both were skipped in silence. Round 20 appended `label_source` and `vendor_forecast_pct` as CARRIED columns (validated and pickled, never features) — a CSV without them would still train, which is why their absence has to be an error: it means the file predates the exporter |
| `label_source` carries a value outside `{live, forecast}`, or `label_provenance` is not what `(is_realtime, label_source)` implies, or a `forecast` row disagrees with its own `vendor_forecast_pct` | the derived column is a pure function of the raw one, so the two check each other; a mismatch means a row rejoins the weight-1.0 pool as `unknown` with nothing said |
| a weather description is not in `WEATHER_DESCRIPTION_CODES` | guessing a group is inventing data — add the OpenWeatherMap id |
| no `weather_condition_code` survives recovery | all ten `weather_*` features would be constant again |
| any row lacks `month` / `season` | `month=0` with four zero season one-hots cannot occur at inference |
| a realtime row's `label_provenance` is `unknown` (round 26: EXCLUDED from both frames, not refused; `ML_ALLOW_UNKNOWN_PROVENANCE=true` admits them at the live weight and the artifact records it) | 457,402 rows predate `label_source` and cannot be told from a vendor forecast (migration 025). Since 2026-09-01 they sit beside rows that PROVED they are live, and the old all-unknown guard could no longer fire. There is no downweight tier for them because `train_model.assert_weighting_matches_provenance` allows one weight per non-forecast realtime row. Today this leaves 4,577 training rows (below the 50,000 floor) and a holdout with no realtime rows: the corpus has no live-labelled holdout yet, and the hatch is the only honest way to run until collection reaches a holdout city |
| `nearest_event_type` carries a value outside `music / sports / arts / family / other` that no alias covers | the `etype_*` one-hot cannot describe it, so the row trains as `has_nearby_event = 1` with five zero slots. `concert` and `film` (what `eventService.js` wrote until 2026-09-04, 1,964 live rows) are mapped by the fixed function's own reading (`concert -> music`, `film -> other`); anything else needs the writer fixed and its reading added to `LEGACY_EVENT_TYPE_ALIASES`. The exporter's preflight census names every value outside the vocabulary before the run |
| any row lacks a finite `latitude` / `longitude` | astronomy, the climate norm and the neighbour grid derive from them; the old `fillna(0)` trained such a row at 0N 0E |
| a feature column still carries NaN after every named fill | the blanket `fillna(0)` is gone (round 26). Each feature has its own fill with its own argument; a NaN here is a fill somebody forgot, and 0 is not neutral for any column in the matrix. The weather fills are now the ones serving performs on an outage: temperature takes the `(lat_band, month)` climate norm fitted from OBSERVED readings only (else the table mean), humidity 50, wind 0, is_raining 0, `weather_unknown = 1`; the city-month median that gave every weekly venue-batch one fabricated temperature is gone |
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
| `avg_user_crowd`, `log_user_feedback_count`, `has_user_feedback`, `avg_prediction_error` | 0 | 100% | EXPECTED-SPARSE. The exporter joins `venue_feedback WHERE verified = true` and no presence-verified row exists yet. **Fix audit finding 13 before they fill in** — that join is per-venue over all time with no cutoff, so the day they stop being constant is the day a lookahead leak arms (fixed 2026-10-14: each row's aggregate now ends at its own hour) |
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

**Round 10:** `quick_eval.py` is no longer advisory. It writes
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

**Re-verified against the code on 2026-09-25**, finding by finding, with the
three defects the audit's section 0 confirmed listed first (K1-K3). Every
blocking finding is closed in code. Two gaps turned up while checking: the
runbook still said 44 columns (fixed here), and the served baseline and the
trained one disagreed on one shape of slot (fixed here, row 3).

| # | Finding | Status 2026-09-25 | Evidence in the current code |
|---|---|---|---|
| K1 | `collectWeekly.js` wrote BestTime's array index into `hour` | **FIXED** | `bestTimeSlotToLocal` writes `(slot + 6) % 24` and rolls the day forward for slots 18-23, for every row (collectWeekly.js, the per-day loop), stamping `hour_axis = 'venue_local'`; migration 023 rotated the history; `buildBaselines.js` and the exporter refuse an undeclared weekly row; `discoverBestTime.js` routes through the same function. Data: on the September live readings the weekly curve matches best at 0 and −1 h and is 8-15 MAE worse at ±6 h |
| K2 | Two writers of `ml_venue_baselines` with different definitions | **FIXED** | `collectRealtime.run()` calls `buildBaselines.refreshCollectedBaselines` (weekly, venue-local only); the exporter's `BASELINE_AGGREGATE_SQL` is the same statement, proved row by row in `mlExportContracts.test.js`. The third writer (`storeGoogleBaselines`) is unreachable from every request path; see #14 below |
| K3 | Realtime rows stamped with the baseline of a slot six hours off | **FIXED, and inert** | `storeReading` reads weekly rows at the reading's own `obs.dayOfWeek`/`obs.hour` with `hour_axis = 'venue_local'`; and nothing reads the stamped column: the exporter recomputes `baseline_busyness` from the weekly aggregate, `buildRecentDeviation.js` joins `ml_venue_baselines` |
| 1 | Stale 40-column CSVs; runbook started after the export | **FIXED in code; the runbook said "must print 44" until today** | `prepare_features.py` raises `CorpusContractError` on any CSV that is not the 45-column export (44 until round 25 appended `events_observed`), naming the missing columns and telling you to re-run the exporter. Runbook starts at step 0 (preserve incumbent) then `node export_training_data.js`; the header check now expects 45, step 1 also removes the interrupted `.partial` export, and step 0 warns that copying `train/` pickles into `models/incumbent/` would overwrite the true incumbent after a run that did not ship. |
| 2 | No unique constraint on `ml_training_data`, so `ON CONFLICT DO NOTHING` is a no-op | **FIXED** | Migration `024_ml_training_data_unique_slot.sql` collapses the duplicates and adds the key; `collectWeekly.js` upserts `ON CONFLICT (venue_id, day_of_week, hour) WHERE collection_mode = 'weekly' AND hour_axis = 'venue_local'`, `collectRealtime.js` inserts `ON CONFLICT (venue_id, day_of_week, hour, observed_date) WHERE ... DO NOTHING`, and both refuse to run without the index (`requireSlotIndex`). The index shape deviates from the one specified here; see "The unique key on `ml_training_data`" below for why the `COALESCE(observed_date,'1970-01-01')` form would have destroyed data. `mlCorpusDedupe.test.js`. |
| 3 | Positional `shift(1)` smoothed an hour against itself on duplicate rows | **FIXED; a parity gap FIXED 2026-09-25** | `smooth_baseline_hours()` blends on a complete 7×24 grid against the true clock neighbours. It still differed from `mlPredictor.blendBaselineRows` on one shape: a slot whose own baseline row holds 0 beside a positive neighbour, which production blends to a positive baseline and serves with the MODEL, and training kept at 0 and then dropped. That was 202,030 rows of the local corpus (195,619 weekly edge-of-opening slots, 160 live September readings). `slot_has_baseline_row` now mirrors production; `__tests__/mlSmoothingParity.test.js` runs both implementations over one random grid (the pre-fix code disagrees on 377 of its 1,488 rows). |
| 4 | `weather_condition_code` NULL on 100% of rows → ten constant features | **FIXED** | `collectRealtime.js` writes `weather.conditionId` (every live reading in the local export carries one); `collectWeekly.js` writes NULL weather on purpose (a typical week has no moment), and `repairWeeklyWeather.js` cleared the old weekly weather on 2026-09-05; `recover_weather_codes()` still maps legacy descriptions and stops on an unmapped one. |
| 5 | 62.9% of rows carry `month=0` with all four season one-hots at 0 | **FIXED as written; the epoch it warned about is MEASURED and belongs to the retrain** | `collectWeekly.venueCalendar` stamps `month`/`season`, migration 024 backfilled from `collected_at`, and `prepare_features.py` refuses a row without a month. The limitation this row always named is now a number: in the shipped booster `month` carries 20.1% of all split gain (274 of 800 root splits), and in September it adds about +4.5 points to every served prediction. The plan above drops the month family (`FLOCK_CALENDAR_POLICY=drop`). |
| 6 | Gate measured on holdout rows production refuses to serve | **FIXED** | `quick_eval.py` imports `serving_population_mask` from `prepare_features`, applies it to the gate slice, persists `excluded_no_baseline_rows` and keeps the unfiltered figure as a labelled diagnostic. `mlPipelineContracts.test.js`. |
| 7 | No incumbent comparison, and this document claimed there was one | **FIXED** | `quick_eval.compare_incumbent` scores `models/incumbent/` on the same rows and fails the gate without it; since 2026-09-25 the band gate also replays `models/incumbent/` through the serving code on the time holdout. |
| 8 | Gate structurally blind to corpus-wide corruption; v2.5 passed by 0.0126 | **FIXED** | The MAE arm may not regress; the within-10 floor is the incumbent's measured figure on the same rows; `evaluate_model.py` prints the corpus mean by hour; and `dinnerPeakAccuracy.test.js` PART 3 (the audit's `dinnerPeakAccuracy.test.js:332`, now at line 350) was inverted on 2026-08-18 to assert that the exported artifact's category peaks sit in the evening and that the old +6 h shift makes them worse, which the runbook's `node --test` step runs on the new artifact. Strengthened 2026-09-25: the band gate scores the artifact against live readings taken on the venue's own clock, which share nothing with the baseline comparator, so a corpus-wide error can no longer cancel. |

The non-blocking findings that touch label or feature quality, re-verified the
same day:

| # | Finding | Status 2026-09-25 |
|---|---|---|
| 9 | confidence published from the blend | **FIXED.** `readServedAccuracy` publishes `training_metrics_by_population.realtime_served.within_15`, or `QMAP_MEASURED` with the map on. Both are spring-slice measurements; the plan publishes the band gate's live figure after the retrain |
| 10 | per-hour diagnostic on misaligned rows; unweighted LOCO refit | **FIXED.** `hour` and `venue_category` travel in the pickle; the refit passes `sample_weight` |
| 11 | metadata rewritten from scratch | **FIXED.** Merge plus a named eviction list; `run_training.sh`'s summary reads `training_loco_cv`; `evaluate_model.py`'s plotting imports are guarded |
| 12 | weekly rows carry one weather snapshot | **FIXED.** NULL weather on weekly rows; 0% of weekly rows in the local export carry a temperature |
| 13 | `venue_feedback` join is a lookahead | **FIXED 2026-10-14, while dormant.** The aggregate was 28 days back from NOW(), not from each row's date. `export_training_data.js` now aggregates per row: verified reports created strictly before the start of the row's own venue-local hour and within 28 days of it (weekly and undated rows: the hour they were collected), one per reporter after the verified and owner-card filters, as `getUserFeedback` reads them at serve time. 0 verified feedback rows existed, so no exported value changed; `mlFeedbackLabels.test.js` (PART 5) proves on a real database that reports at or after a row's hour cannot move its features |
| 14 | third baseline writer; `source` not reset | **OPEN, dormant.** `storeGoogleBaselines` is unreachable from every request path; `buildBaselines`' update still does not reset `source` |
| 15 | event features alive in training, dead in production | **CHANGED.** `TICKETMASTER_API_KEY` is set in production, so serving computes them; live readings record `events_observed` (99.9% of the local live rows, 1,467 with an event). The spring corpus's defaulted negatives remain (54% of rows sit in cities with zero events, `export_v28.log`) |
| 16 | city imbalance | **OPEN.** Beijing holds 2,057 rows; the plan drops it |
| 17 | unknown cities skipped silently; city clock; US holidays | **PARTLY FIXED.** Each reading uses the venue's own zone (`getLocalTime(venue.timezone \|\| cityConfig.tz, startedAt)`); an unknown city is still skipped without a log line (`sweepVenues`); the US calendar still applies everywhere, inert while collection is Pennsylvania and Miami |
| 18 | `is_realtime` a provenance feature kept for itself | **CONFIRMED** (was SUSPECTED). 6.1% of the shipped booster's gain, 197 splits at depth 0-1, constant 1 at serving. **Closed 2026-09-26**: out of the feature set, refused by `train_model`, all six positional readers take the carried key (`prepare_features.realtime_flags`) |
| 19 | repeatability gaps | **FIXED.** Device and library versions recorded, `MODEL_VERSION` warned, CPU path bit-reproducible |
| 20 | coordinate-keyed identity | **FIXED 2026-09-26.** `add_neighbor_features` keyed venues on rounded coordinates and used a 0.005° grid over smoothed baselines where serving uses a ±0.0075° box over raw ones (the count differed on 58.6% of live September readings). It now rebuilds serving's table per venue_id from the raw export and computes `getNeighborActivity`'s arithmetic; `mlNeighborParity.test.js` requires equality with the real function on a random grid |
| 21 | holiday features near-constant | **CHANGED.** Labor Day 2026-09-07 gives `is_holiday` its first 1,174 live readings |

Left open in that pass and **closed on 2026-08-16**: the `category_baseline` /
`refined_category_baseline` leak that
`metadata.training_contracts.known_residual_leak` names. `prepare_features.py`
fits both on the whole training frame and applies them to it, so a city
`train_model.py` later holds out had already built the cells its own rows are
scored against. It made `training_metrics` optimistic; it never touched the
ship gate, whose holdout cities contribute to neither map. Round 14 attempted
the fix, measured it, and rejected the cheap formulation — see lever 2 for the
numbers — and shipped the raw material instead: `features_train.pkl` carries
`category_cell_stats`, so the correct per-fold refit is a subtraction inside
the fold loop rather than a second pass over the CSV. Round 21 consumed it, and
found on the way that the statistics had to be fitted on the pre-filter frame
or the correction would be swamped by a population confound fifty-four times
its size. `known_residual_leak` stays as a key and now reads CLOSED FOR THE
REPORTED METRICS, naming what remains by design; `corpus_contract
.category_baseline_fit` reads OPEN IN THIS FILE, which is true of
`prepare_features.py` and cannot be otherwise — it has no folds.

## The continuous-learning loop ("constantly machine learning")

The model gets better as the app is used. Ground-truth sources that accrue in
prod, in order of value:

1. **`venue_feedback`** — users report actual crowd levels in-app. Already
   joined into training as per-venue aggregates. NEXT EXPORT UPGRADE: also emit
   each feedback row as a realtime training row (crowd_level -> busyness_pct
   at that venue/day/hour, with the REAL DATE — which unlocks holiday-eve
   learning, see below).
2. **`venue_sensor_data`**: Pi sensor headcounts where deployed. Would be the
   highest quality ground truth, but nothing exports this table into training
   yet and no sensor has ever run on real hardware. The pipeline is written and
   software-tested (flock-sensor/test_main.py, in CI), which is not the same
   claim as proven; the 2026-05-02 "proven" referred to a curl test of the
   ingest route. Building this exporter requires the provenance review
   prepare_features.py demands for a new source.
3. **`venue_checkins`** — check-in counts as a weak busyness proxy.
4. **BestTime realtime re-pulls** — paid; see ml_besttime_limits memory before
   ANY run (quota rules).

Cadence: retrain when meaningful new realtime rows accumulate (rule of thumb:
+20% over the last training set, or quarterly, whichever first). Each retrain
re-runs the same gate. With ~0 users the loop idles; the pipeline being ready
is the point.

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

## Research findings (2026-08-12, commissioned)

**Public data verdict:** NO free, commercially-licensed venue-hour busyness
dataset exists anywhere — the BestTime rows ARE the moat. Explicitly OFF
LIMITS (non-commercial licenses): Yelp Open Dataset, Dewey/Advan academic
seats. USABLE free adds: MTA subway hourly ridership + NYC TLC taxi
(commercial-OK area-hour demand proxies, NYC), Foursquare OS Places
(Apache-2.0, static venue features for all 31 cities), OSM (density features,
mind ODbL share-alike). Bikeshare GBFS per-city (read Lyft's Citi Bike terms
first).

**Holiday evidence (all magnitudes = industry estimates, validate against our
own BestTime history via event-study before trusting):** the EVE beats the day
for bars — Thanksgiving Eve beer +85%, 2018's top bar days were NYE / July 3
/ Thanksgiving Eve (July 3rd, not 4th); UK "Mad Friday" +142%. Named events
have distinct shapes, so one is_holiday flag averages them away. Feature spec
(supersedes the sketch above): is_public_holiday + is_public_holiday_tomorrow
+ days_to_next_holiday (clipped) + days_since_last_holiday + named one-hots
(~10: nye, halloween_weekend, st_patricks, cinco_de_mayo, thanksgiving_eve,
july_3, mad_friday-UK, san_juan-ES, bonenkai_friday-JP Dec 1-22, golden_week-
JP) + is_bridge_day + payday flags (low confidence, let importance decide) +
college-calendar flags interacted with market_type. Spain: city fiestas (La
Mercè, San Isidro) matter beyond national calendars; peak club entry 1-3 AM
shifts eve effects past midnight. Japan: NYE is family/shrine — do NOT copy
the Western prior; Shibuya Halloween street ban (2025) displaced demand INTO
clubs. Base calendar: Python `holidays` pkg (MIT, subdivision support) + a
hand-curated party-nights YAML (~30 rows/yr).

## Feature roadmap (commissioned research 2026-08-12, ranked evidence x feasibility)

**Zero-cost, ship first (derive from data we already fetch):**
1. Evening-rain timing (rain 18-23h vs daytime rain, "dry evening after wet day")
2. Sunset/daylight via `suncalc` npm (BSD-2): minutes-after-sunset, daylight
   duration, patio-dusk hour — JPMC found DST spend effects; sunset encoding
   subsumes a DST flag
3. Temperature ANOMALY vs city-month normal (literature: beats absolute temp;
   "first warm Friday of spring" flag) — needs a one-time 31x12 normals JSON
4. Big-TV-event calendar (~20 dates/yr/region, hand-curated JSON: Super Bowl,
   World Cup/UCL finals, El Clasico, Eurovision) — documented +36% traffic days

**From our own DB (strongest academic support — spatial):**
5. Neighbor-venue same-hour baseline within 300-800m + same-category counts
   (agglomeration lit: neighbor demand predicts a venue's demand)
6. Nightlife-cluster features (DBSCAN per city: cluster id, dist-to-centroid,
   rank-in-cluster)

**Cheap paid / enrichment:**
7. TheSportsDB $9/mo Single Developer tier (dedicated key, commercial OK,
   attribution): game nights x venue proximity x category — documented
   +21-70% sports-bar lifts. Scope expanded 2026-08-29 below; read that
   section before building this, the original one-liner here undersold it.
8. Anchor proximity (stadium/theater/campus <=1km) via Overture Maps Places
   (CDLA-P 2.0, clean commercial license) — also late-close/hours-shape flags
   and chain-vs-independent from FSQ OS Places/Overture
9. NYC permitted-events open data (street festivals Ticketmaster misses)
10. Tourism seasonality index (Eurostat etc., static 31x12 table)

**DO NOT BOTHER (verified):** moon phase (junk), Google Trends (no commercial
API), ESPN hidden API (ToS), Eventbrite search (dead since 2019), Songkick
(dormant), OpenTable/Resy availability (partner-gated), happy-hour datasets
(don't exist), warehoused Google photo/review metadata (Places ToS: no caching
>30 days, no ML training on Maps content — keep ALL stored venue metadata on
FSQ/Overture instead; see vault note on the baseline provenance question).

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
- DONE 2026-08-18, kept for the record. When this was written the category
  peaks inside `model_metadata.json` were still on the old axis, and
  `__tests__/dinnerPeakAccuracy.test.js` PART 3 asserted it. v2.6.0-starling was
  exported from the corrected corpus on 2026-08-18: PART 3 was inverted rather
  than deleted, and now pins that the stored peaks are venue-local evening peaks
  and that adding the old six hours makes them worse, and
  `crowdEngine.ML_BASELINE_AXIS_VERIFIED` is `true`. For every export since,
  PART 3 must stay green; red there means the new artifact came from an
  uncorrected corpus (check `ml_training_data.hour_axis` and migration 023), not
  that it is time to delete PART 3 or flip the flag.

**Order of operations for the retrain:**

```bash
# 1. migration 023 must have applied (it runs on server boot; check
#    schema_migrations). Then, and only then:
node scripts/ml/buildBaselines.js      # refuses if any weekly row is undeclared
node scripts/ml/train/export_training_data.js   # harvested venues left out; see "Venue Filter harvest"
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

## The paid refresh runbook (2026-08-28; superseded numbers below, see the $500 plan v2 that follows)

Two fresh collection windows were approved for purchase. The order below is load
bearing; the traps it guards against are pinned in
`__tests__/besttimeRefreshPrep.test.js`.

1. **SUPERSEDED 2026-09-01, kept for the record.** Collection restarted that
   day on a Pro Package 100 plan ($119/month, a FIXED allowance, not metered),
   the key lives on the Railway BESTTIME service by design, and that service
   ran `collectRealtime.js` once a night at 02:00 UTC rather than sweeping
   every three hours. The paragraph that follows described the state before
   that decision and the $4,500/day figure only ever applied to a metered key
   on the old three-hour schedule, neither of which exists now. (**Cadence
   corrected 2026-09-06:** it is hourly, cron `7 * * * *`. The nightly slot in
   this paragraph is the 2026-09-01 state. Under Package 100 the schedule costs
   nothing either way, because the plan meters new venue admissions and not
   calls.)
   *Original text:* Revive the existing BestTime account, from the vendor
   dashboard. The 403 is account level, and the stored `besttime_venue_id`s
   belong to that account: a fresh account re-forecasts all 1,915 PA venues by
   name at 2 credits instead of 1, $153 per window instead of $77. Basic
   metered plan, $0.04 per credit, $29/mo minimum. The key goes in
   `backend/.env` locally and never onto Railway: the dead BESTTIME cron
   service there sweeps every 3 hours and would spend roughly $4,500/day on a
   metered key.
2. **Archive window 1 BEFORE the first refresh call**:
   `node scripts/ml/archiveWeeklyWindow.js` (refuses to overwrite an existing
   archive; verifies its own row count). The weekly upsert is newest-wins, so
   skipping this destroys the very drift signal the second window is bought
   to create.
3. **Window 2, now (ideally before Sept 1, so the corpus gains real summer
   rows)**:
   `node scripts/ml/collectWeekly.js --city=philly --only-found`
   `node scripts/ml/collectWeekly.js --city=lehigh --only-found`
   `--only-found` is the 1-credit by-id path and skips historical 404s that
   would re-bill at a credit per failure. About 1,915 credits, ~$77.
4. **The demand want-list, ~$7.60**: 95 distinct venues that real users were
   served, voted on, or checked into and the corpus lacks (measured off
   served_predictions/venue_votes 2026-08-28; 56.5% of all serves were such
   venues, and 69.6% of serves fell back to category curves). Add them by
   name via the normal collect path before breadth-by-category spends
   anything: they are the venues users already proved they meet.
5. **Window 3, around Nov 15**: archive again
   (`--suffix=w2`), then the same two `--only-found` runs. Ten-plus weeks of
   separation makes the windows statistically independent; that second
   interval is the precondition for dropping the `month` epoch artifact
   (see the re-admission condition above).
6. **Optional live stream**: only on the Pro Package (fixed fee, unlimited
   by-id and live), and only after `collectRealtime.js`'s PA-only default has
   shipped (it has: philly+lehigh unless `--all-cities` is passed on
   purpose).

## The $500 plan, v3 (2026-08-29, Package beats metered — see below)

The standing instruction: spend on model quality, and treat the budget as a
guideline rather than a wall. Tier prices VERIFIED off the live
pricing page. Basic metered has NO live data. Pro metered is $99/mo minimum
credited to usage at $0.009/credit ($0.006 after 10K) — our month-one load
(1,915 by-id refreshes + 95 by-name adds) is ~2,105 credits, ~$19, so month
one bills the $99 floor flat and the rest buys a live pilot capped by that
floor to roughly 300 venues/night. Two negotiate-by-contact discounts exist
regardless of tier: a student/nonprofit discount and free credits for a
backlink to BestTime.app on our site.

**v2 (below, superseded) planned metered-first with a mid-October maybe-switch
to Package. That was caution earned by not knowing what a Package tier's
monthly cap actually counts. Research on 2026-08-29 resolved it: BestTime's
own API documentation states plainly that Package plans have "unlimited
forecast, live, query and venue API calls" and the monthly "unique venues"
cap governs only NEW venue admissions — a venue already on the account can be
polled by id, live-observed, and historical-queried without limit, forever,
regardless of tier size. The pricing page's own line items agree: "by ID" and
"live data" show Unlimited\* on every tier, unscaled, while only "by name"
(first-time admission) and "search by query" scale with the tier's price.
Metered has no such ceiling-free tier — its $99 floor caps usable volume at
roughly 11,500 credits/month before real marginal cost starts, and polling
the FULL 2,010-venue corpus nightly instead of a 300-venue sample would cost
metered ~$375/mo forever. The same full-corpus nightly coverage is INCLUDED
in a $119/mo Package tier at no extra charge, once a venue is admitted.**

Pro Package tiers, monthly, no lock-in (cancel or downgrade any time,
effective at the next cycle boundary, confirmed in their ToS — no annual
commitment anywhere): 1/$66, 50/$96, **100/$119**, 500/$149, 1K/$249,
5K/$399, 20K/$999.

**The one real unknown, worth a $119 test rather than a guess:** whether a
venue admitted under the EXISTING metered account carries its "already known"
status across a switch to Package, or whether Package treats every venue as
new on first touch under the new plan — undocumented publicly either way.

The allocation:

1. **September, Pro Package 100, $119.** Switch from metered (or subscribe
   fresh if metered was never completed) to the 100-tier. Immediately call
   "by id" on one already-admitted venue and check the account's usage
   dashboard for whether the new-venues-this-month counter moved:
   - **Did not move (the documented, expected reading):** admit the 95-venue
     demand want-list by name (well inside the 100/mo cap), then switch the
     nightly pilot from ~300 sampled venues to the FULL corpus, all 2,010
     venues, live-observed and historical-refreshed every night, at no
     marginal cost. This is the single biggest upgrade available in the
     whole $500 program — it removes the sampling bias that has left ~85% of
     the corpus with zero nightly observation since the pilot was scoped.
   - **Did move (the undocumented, unfavorable case):** admit only the
     highest-priority slice of the want-list this month within the 100-venue
     room, then October becomes a one-month bulk-readmit on Package 5K
     ($399) to re-admit the full 2,010-venue corpus in one cycle (well under
     its 5,000 cap), then downgrade back to Package 100 for every month
     after.
2. **October, Pro Package 100, $119** (favorable branch) **or Package 5K,
   $399, one month only** (unfavorable branch, then downgrade). Full-corpus
   nightly live pilot continues either way; the first provenance-labeled
   retrain measures whether the wider live coverage moves the gate.
3. **November, Pro Package 100, $119.** Steady state. Reassess the tier size
   once real new-venue admission volume is observed post-backlog — ongoing
   organic demand (users searching for venues not yet in the corpus) is
   likely well under 100/mo, so Package 50 ($96, cheaper than metered's own
   floor) may cover steady state just as well; downgrading costs nothing.
4. **TheSportsDB Single Developer, $9/mo for three months, $27.** Key
   acquired 2026-08-29 (`SPORTSDB_API_KEY` in `backend/.env`, confirmed a
   dedicated production key, not the shared test key). Game nights for
   Philadelphia pro and college teams, the rare signal that varies inside a
   category-day-hour cell. Scope expanded 2026-08-29 below; measured against
   the EXISTING frozen corpus first, for free, before spending a second month
   on it — cancelled if the feature earns nothing.
5. **Human ground-truth audit, ~$120.** Paid head-counts at 8-10 PA venues at
   known hours across two weekends, the only fully independent yardstick for
   the whole program.
6. **Buffer, ~$56** for a fourth Package month or an unplanned upgrade.

Total: $119 x 3 + $27 + $120 + $56 = **$560** favorable branch, **$840** if
the unfavorable case hits and a Package 5K bulk-readmit month is needed
($119+$399+$119 across September-November instead of $119 x 3). Both exceed
the original $500 line by design — the corpus-wide nightly coverage this
buys was not available on the metered plan at any price point near $500, and
the instruction this round was value over the ceiling. Confirm with BestTime
support before relying on it long-term: (a) whether admitted-venue status
survives a metered-to-package switch (self-answering via the September test
above, cheaper than asking and waiting), and (b) the literal fair-use limit
behind the "Unlimited\*" asterisk (their documented rate limits, 300
req/min or 200 req/10s depending which doc page, clear our whole corpus in
well under 10 minutes of wall-clock time either way — not a practical
constraint at our scale, but worth having in writing before treating it as a
permanent ceiling).

Free levers riding along: a backlink to BestTime.app in the flockcorp.com
footer (their standing free-credits offer) and one student-discount email to
their contact address, both free and worth doing before September's
invoice.

## Prep status (2026-08-29 evening): everything staged, NOTHING spends without an explicit go

The standing order: get everything ready for SportsDB and BestTime, but do not
use BestTime yet. The rule in force: NO BestTime API call of any kind without a
fresh, unambiguous go. State:

- **Account**: Package-100 is LIVE ($119/mo). The original "FLock" key
  (Mar 9) is dead; resubscribing did not revive it. The working key is the
  Aug 29 "MCP" key set, now in `backend/.env`. Observed and important:
  despite the dashboard's warning that venue data is tied to key sets, the
  new key resolved an old-corpus venue BY ID and refreshed it (168 rows),
  so the corpus is reachable. The usage panel then showed "Unique venues: 1"
  for that call; per the Package docs (unlimited by-id on admitted venues)
  that panel reads as an activity log, not a cap meter, and on a fixed-price
  plan a wrong reading costs nothing. Unresolved on purpose; the month-one
  test in the v3 plan settles it empirically.
- **BestTime usage so far, total**: 10 venues touched (1 test + 9 of 843
  when the philly refresh was stopped seconds after usage was paused).
  All by-id refreshes of already-owned venues. Partial refresh is harmless:
  the collector upserts, and the full run redoes it.
- **Archive: DONE.** 3,454,955 weekly rows copied to
  `ml_training_data_weekly_w1` BEFORE any refresh touched the live table.
- **Want-list: validated, staged, not yet committed.** addDemandVenues.js
  (new) derives demand from served_predictions + venue_votes +
  venue_checkins, PA-only by geometry, dry-run by default. First validation
  pass: 96 candidates, 47 confirmed real and in-area, 8 out of area (demo
  serves), rest unresolved because the backend Places key rate-limited
  (429), which the script now treats as stop-and-resume, never as
  venue-dead. Finish the dry run when the Places quota window resets, then
  `--commit`, then admission waits for the BestTime go.
- **SportsDB: READY and verified live.** Migration 057 (`ml_sports_events`,
  pure CREATE) + collectSportsSchedules.js (new): resolves the five teams
  by name at runtime, pulls league season schedules, keeps games home AND
  away, arena coordinates resolved via lookupvenue.php strMap (probed live:
  Sixers arena 39.901111,-75.171944). `--verify` proved the key with one
  call and zero writes. Full pull + the free corpus ablation are the next
  moves and cost nothing but the flat $9/mo already paid.

The armed sequence, in order, once BestTime is cleared to spend:
1. finish addDemandVenues dry run, review, `--commit`
2. `node scripts/ml/collectWeekly.js --city=philly --only-found` (843)
3. `node scripts/ml/collectWeekly.js --city=lehigh --only-found`
4. `--skip-attempted` runs to admit the committed want-list by name
5. arm the nightly live pilot (infrastructure decision rides with him:
   this machine sleeps, so nightly means either his PC on a schedule or a
   deliberately created Railway cron, which is his call, not an autonomous
   one)

## Venue Filter harvest (2026-09-28): weekly curves without spending admissions

`scripts/ml/harvestVenueFilter.js` asks BestTime's Venue Filter for every
venue BestTime holds a forecast for in a market, one weekday at a time, and
files each curve as weekly rows. The filter bills query credits (about one per
ten venues returned), which the package does not meter. The script cannot call
a forecast by name, a venue search or a live endpoint (a guard refuses them
before the request leaves, pinned in `__tests__/harvestVenueFilter.test.js`),
so it spends none of the month's 100 admissions. Dry run is the default.

### The commands

One market at a time, and write down the time each `--commit` starts: every
row it refreshes gets `collected_at` at or after that moment, which is how its
writes are found afterwards.

```bash
# from backend/. Read each dry run in full before its --commit.
node scripts/ml/archiveWeeklyWindow.js --suffix=<next free, e.g. w2>   # before the first --commit: keeps the current weekly rows
node scripts/ml/harvestVenueFilter.js --city=philly                     # dry run
node scripts/ml/harvestVenueFilter.js --city=philly --commit            # note the start time
node scripts/ml/harvestVenueFilter.js --city=lehigh                     # dry run
node scripts/ml/harvestVenueFilter.js --city=lehigh --commit            # note the start time
```

`--days=0` asks Monday only, for a first look. `--radius-km` is how far from
the market's centroid it reaches: 20 by default, the circle `discoverVenues.js`
searches and so the corpus's own footprint; `--radius-km=80` asks for
everything the market rule (`addDemandVenues.nearestPaCity`, 80 km) accepts. A
tile's corner reaches past the circle: a known venue found there is refreshed,
a new one is skipped (`outsideRadius`).

A new venue takes its market's time zone, not its own, so a radius must stay
inside that zone. At 40 km every training city does but Singapore, whose circle
reaches Batam, Indonesia (an hour behind) at about 29 km: the 40 km pass of
2026-11-21 runs Singapore at 25 km, which adds the rest of Johor Bahru, on
Singapore's clock. Check the map before widening a city that sits near a border.

Measured on the first philly dry run (Monday, 20 km): 91 requests over 29 leaf
tiles, about 756 query credits, 3,933 venues found; 219 known by BestTime id,
54 by Google place id, 1 near-duplicate, 2,791 new; 73,560 weekly rows for the
one day. A full week is about seven times the requests and credits (about 45
minutes at one request every four seconds) and up to seven times the rows.
Every run prints the key's counters before and after; the besttime.app
dashboard is the authority for the admission count.

The first commits, 2026-09-28, all seven days at 20 km: philly 427 requests,
about 3,193 query credits, 586,632 weekly rows for 3,578 venues and 3,243 new
rows, 71 minutes, gate at rotation 0 with 99.7% of cells within five and 100%
of 276 venues; lehigh 70 requests, about 392 credits, gate 99.5% and 100% of
142. The write phase prints nothing until its summary, so a quiet log for most
of an hour is normal; the node process's CPU time is the progress signal.

**One row was filed under the wrong venue, and repaired (2026-09-29).** The
planner used to take place-id matches and near-duplicates in one pass, so a
similar name 40 m away with a lower BestTime id could take a row before the
venue whose Google place id WAS that row. The first philly commit reported it
as one `placeClaimedTwice` beside one near-duplicate filing: that row got its
neighbour's curves. Exact place ids now claim first (a831e358), and a full
philly rerun at 03:18 rewrote the row with its own week (583,488 rows, 432
new, 583,056 refreshed in place; `placeClaimedTwice 0`, `nearDupClaimed 1`).
The same review made the harvest refuse redirects (the admission guard only
approves the address asked for), page an unsplittable box to the cap, and
re-check near-duplicates under the write lock. A `placeClaimedTwice` above
zero next to a near-duplicate filing in a future run's summary is this bug
coming back.

**Judge the gate on the week, not on a Monday dry run.** Lehigh's `--days=0`
dry run was refused at 73.2% of venues agreeing (99.6% of cells exact at
rotation 0, no venue better at any hour shift): with one day asked, a venue
whose days look alike ties with a whole-day rotation, and a tie does not count
as agreeing. The seven-day dry run of the same market passed at 100%. A
one-day refusal with the cells still exact at 0 means ask the whole week, never
lower the threshold.

### Every training city, new venues only (2026-11-17)

`--city` takes any `scripts/ml/config.js` CITIES key, a comma list, or `all`
(every key but the holdout cities, which the script reads from
`train/export_training_data.js` HOLDOUT_CITIES, and beijing). In PowerShell
quote a comma list (`'--city=chicago,la'`): unquoted, the comma makes an array
and the second city arrives as a separate argument.

`--new-only` writes nothing for a venue the corpus already holds (by BestTime
id, Google place id or as a near-duplicate). Before an export whose plan is
fixed, that is the only safe way to add curves: every weekly row the plan was
measured on stays as it was, and only venues new to the corpus are added.

**The gate under `--new-only` judges the hour origin, not agreement with old
curves.** Denver's first commit (2026-11-18) was refused at 88.1% of cells
within five points, though rotation 0 fitted 528 of 540 venues best (r 0.972
against 0.884 at +1): its stored curves were months older than PA's, so the
within-five share measured curve drift as much as the hour origin. A
`--new-only` commit writes nothing for those venues, so the only question is
whether the NEW venues' curves start at the right hour and day, and it passes
when rotation 0 is the best pooled rotation, rotation 0's r beats every other
rotation's by at least 0.05, at least 20 venues were compared, and the venue
share holds on two questions, each at 90%:

- **The hour:** of all compared venues, those whose best rotation is 0 or a
  whole number of days from it.
- **The day:** a venue votes only if it holds all 168 cells on both sides and
  its stored week differs from itself a whole number of days on by at least 3
  points (MAE, at the closest such rotation); at least 20 must vote. A voter
  lines up when its best is a whole number of days and its fit at rotation 0
  is within 1 point of that best. The share is taken over every compared
  venue, so one that cannot vote counts against it.

A commit without `--new-only` refreshes known venues' rows and keeps the 90%
within-five rule unchanged; the rule above for a one-day refusal ("ask the
whole week, never lower the threshold") still holds for it.

**Amended 2026-11-18, after NYC's refusal: the venue share asks the hour and
the day separately.** As first written the share counted only venues best at
rotation 0, and NYC's commit was refused at 89.0% (404 of 454). A dry rerun
from its cache compared 462 venues: 411 best at 0, 41 best or tied a whole day
off, 10 an hour off, r 0.939 at 0 against 0.854 at +1 and 0.843 at ±24. A
venue whose days look alike fits a day off nearly as well, and on months-old
stored curves some tip over: the 38 best a whole day off fitted rotation 0
worse by a median of 0.36 points (90th percentile 1.49). The same count would
have refused PA's reference run (189 of 216 at 0, the rest tied with a whole
day).

Review dropped four looser versions before anything was committed:
- Counting every whole-day best passes a city with some venues really a day
  off.
- A one-point tolerance alone passes a day error on venues whose days differ
  by a single spike, since rotation 0 still fits those within a point.
- A contrast floor with the share taken over the voters alone, or measured
  over a partial week, lets the venues that can speak decide for the rest.
- Two 90% floors (enough voters, then enough voters lined up) passed 19% of
  venues exactly a day off: the two allowances added up.

Read with no drift, a voter really a day off misses the one point by its own
day contrast (3 or more), because its best fits exactly and rotation 0 by that
contrast. Only drift can admit one: drift that brings rotation 0 within a point
of the true rotation hides that venue's error, and no tolerance can tell the
two apart. So the gate's power against a partial day error is measured, not
bounded:
- On NYC: 452 of 462 (97.8%) by hour. The 462 venues' days differ by a median
  of 7.9 (10th percentile 5.2), 461 hold whole weeks on both sides, 459 vote on
  the day, and 441 of the 462 (95.5%) line up by day.
- With a one-day error planted on NYC's own harvested weeks (+24 or -24, ten
  spreads each), 11.7% of venues still line up by day, and the gate refused
  every trial with 8% or more of the venues a day off, 15 of 20 at 7%, 3 of 20
  at 6% and none at 5% or less.
- A city that is all a day off is refused by the pooled tests.

The 90% floor is unchanged; the 1-point tolerance and the 3-point floor were
chosen after seeing NYC's numbers, from the distributions above. The proof
prints "By hour: ... By day: ..." under its table.
`--cache-dir=<dir>` keeps every filter answer (key stripped) and answers a
repeated question from disk, unbilled and outside `--result-budget`, so a run
that is refused, budget-stopped or killed never wastes what it fetched: rerun
the same scope with the same directory. `--result-budget` (default 60,000)
stops before a page could pass it and keeps every venue's week whole; a
request that may have been billed without an answer (a timeout, a 5xx, a
dropped body) reserves a page against it.

**The first all-city runs, 2026-11-18** (20 km, all seven days, `--new-only`):
denver + seattle + part of chicago 9,129 new venues and 1,533,528 weekly rows
(1,166 requests, 89,909 results, gate 96.7% of 1,446 venues at rotation 0);
the rest of chicago + most of la 8,821 venues and 1,481,928 rows (gate 97.6% of
4,116); la's remainder was cut short when the machine ran low on memory and
its process was stopped mid-write, so a rerun with the same `--cache-dir`
finishes it unbilled. BestTime held about 3,800 to 14,800 venues per market
against the 600 to 1,100 the corpus held. The filter took about 180,000 results
that month without refusing, so on this package it is unmetered in practice.
`repairBestTimeDiscoveredVenues.js` (report only) afterwards: 0 BestTime ids on
more than one row.

### Spending the rest of a month's admissions, after a harvest

The admissions reset on the 1st (UTC) and do not carry over. Once a market's
harvest has landed, what is left of the month goes to the active venues that
still have no weekly curve, most reviewed first:

```bash
# from backend/. N = the month's unspent admissions (the dashboard's number).
node scripts/ml/collectWeekly.js --city=philly --skip-collected --without-weekly --order=reviews --limit=N --max-new=N
```

`--without-weekly` is what makes this safe after a harvest. A venue the
harvest matched by place id or as a near-duplicate has its curves and no
BestTime id, so `--skip-collected` alone would select it and pay an admission
for a week the corpus already holds. `--order=reviews` puts the places BestTime
is likeliest to find first; a 404 still spends the lookup.

Under `--order=reviews` and `--order=served`, a venue whose last lookup by
name got no answer (a 503, a 429, a timeout) goes after the rest, oldest
failure first, so a limited run moves on instead of asking the same venue
first every time; it is still offered, and an answer since then (a 404, say)
puts it back in its place. `--order=stalest` already did this.

Duplicates in the never-asked list (a Places row beside a harvested row of the
same venue that holds an id) are asked as they come. A lookup that finds a
venue BestTime already has does not count against the month (the counter read
0/100 after such hits on 2026-10-06), so a duplicate costs one free call. A
filter that leaves them out by name and distance was tried and dropped: no
address rule told a mall's two branches, two terminals or two floors apart
from one venue's two rows reliably, and a wrong match would never ask a real
venue at all.

After the September harvests that selection was empty in both markets: every
active venue had an id, a curve or an attempt, and addDemandVenues had nothing
new in the area. What remains is the venues that answered 404 before and still
have no curve (283 lehigh, 225 philly that night). The retry command is:

```bash
node scripts/ml/collectWeekly.js --city=lehigh --skip-collected --retry-404 --without-weekly --order=reviews --limit=N --max-new=N
```

Measured that night, it is close to worthless: 1 found in 21 of the most
reviewed lehigh 404s (Whitehall Plaza), and every miss carried the same reason,
"Venue found, but could not forecast this venue ... too new, or does not have
enough visitor volume". The collector now logs which of BestTime's known
answers a failure was, as a fixed label beside the status; it never logs the
body's own text, because the key rides in the query string. That answer is
BestTime's data, not our address, so no rewrite fixes it.
A retry skips anything attempted in the last 30 days (`--retry-404-after-days`,
0 for the old behaviour): without that, the second pass re-selected the nine
venues the first had just been refused on. The besttime.app counter read
0 / 100 after all of it, so whether these lookups spend admissions at all is
not settled; read the dashboard before assuming either way.

### What every run proves and prints before anything is written

- **The axis.** The curves are read from `day_raw_whole` and mapped through
  collectWeekly's 6 AM transform. For every venue the corpus holds by BestTime
  id, the curve the run would write is compared with the weekly rows already
  stored for it (collectWeekly wrote those from forecasts) at every rotation of
  the 168-hour week, and the table is printed. The first philly dry run: at
  rotation 0, 5,184 cells, MAE 0.06, 99.6% exact, 99.7% within five points, r
  0.999, 189 of 216 venues best at 0 (the rest tied with a whole-day rotation);
  at +/-6, 42% within five and r 0.19. **`--commit` refuses** unless at least
  20 venues can be compared, rotation 0 is the best, at least 90% of cells are
  within five points there, and at least 75% of venues agree best there; a dry
  run that would be refused exits nonzero. Lehigh's own dry run shows whether
  it holds 20 comparable venues; if it does not, the gate refuses it, and that
  is the answer, not a threshold to lower.
- **The peak hour** of each category on the venue clock (bars peak in the
  evening, cafes around noon). The first run: restaurants mode 18h, bars 19h,
  cafes and dessert 12h, fast food 15h, parks 18h.
- **Place-id agreement** for the venues known by BestTime id (first run: 201 of
  219 carry the stored id, 18 are stored under a `bt_` pseudo id, none differ),
  and the heads of any place id refused as not Google-shaped (only `ChIJ...`
  and `GhIJ...` are accepted).
- **Near-duplicates**: a venue with no row by either id that sits within 40 m
  of an existing row with a similar name is filed under that row (no new row,
  no BestTime id stamped) or skipped when that row holds another BestTime id;
  two new listings of one venue keep the lower BestTime id (first run: 1 filed,
  2 skipped, 16 second listings).

### What a `--commit` writes

- Weekly rows through collectWeekly's slot transform and upsert key, labelled
  the way collectWeekly labels them: `collection_mode = 'weekly'`,
  `hour_axis = 'venue_local'`, `label_source` NULL, events_observed false with
  `'no_observation_date'`. A new row's `besttime_epoch` is NULL (the filter
  does not name the analysis); a refreshed row keeps the epoch it stores. A
  rerun refreshes in place, newest wins, which is why the archive comes first.
- A new `ml_venues` row only for a venue with a Google-shaped place id that the
  corpus holds under neither id nor as a near-duplicate, inside the radius. New
  rows are `is_active = false`, `besttime_status = 'harvested'`: the hourly live
  sweep reads active rows with a BestTime id and refuses above 2,500 of them.
- A known venue matched by place id or as a near-duplicate gets its curves and
  no BestTime id: a stamped id would put it in the hourly sweep, and whether a
  live call on a venue first forecast by another account spends an admission
  is not documented.

### What changes once it lands, and what does not

Once its baseline is built each harvested venue has a served curve and a
model-backed score for its own hours. That is the deploy; a full week's commit
means several hundred thousand `ml_venue_baselines` rows to write (when, below).
Since 2026-11-18 a harvested venue's stamp does not make the hourly run
rebuild (each city's commit had cost the next hourly sweep: a rebuild of that
size ran 7 to 43 minutes, past the next :07), so that rebuild is the daily one
at 09:00 UTC, or any hourly one a non-harvested write makes due, or
`buildBaselines.js` by hand. Since 2026-11-19 the hourly run's rebuild is the
targeted one (buildBaselines.js, THE TARGETED REBUILD): before the sweep, up
to four minutes, it averages only venues whose stamp is newer than their own
baseline, a few thousand per due run, the rest at the next one. A big
harvest's curves can take days that way, so after a harvest, and before
promoting harvested venues, run `node scripts/ml/buildBaselines.js --targeted`
by hand: it averages every venue left, in short transactions the collectors
can interleave with. Promoting moves no row, so nothing else is needed.

Since 2026-11-21 the hourly run's rebuilds leave harvested venues out
entirely (`includeHarvested: false`): their curves had grown the curve table
to 27 million rows, nine tenths of it theirs, and the collector's hourly
recent-deviation rebuild, which reads the whole table, ran past its cap.
`node scripts/ml/setAsideHarvestedCurves.js --commit` swapped the table for a
copy without them and kept the old one whole as
`ml_venue_baselines_set_aside`. So the step before promoting is now:
`node scripts/ml/setAsideHarvestedCurves.js --restore` (each place the live
table has no curve for gets its set-aside curve back, whole), then
`node scripts/ml/buildBaselines.js --targeted` by hand (it includes harvested
venues, and averages those harvested after the set-aside), then the status
change.

What does not change is anybody else's score. `log_neighbor_count` and
`neighbor_baseline_same_hour` are inputs of the shipped model, and
`services/mlPredictor.js` leaves `besttime_status = 'harvested'` out of the
neighbour box (both statements), so no existing venue's features move. The
training export leaves them out the same way:

```bash
node scripts/ml/train/export_training_data.js                        # harvested venues EXCLUDED (the default)
node scripts/ml/train/export_training_data.js --include-harvested    # a retrain that measures them
```

Each export prints how many harvested venues and rows its choice covered. A
model trained with `--include-harvested` saw them as neighbours while serving
does not, so it ships only together with the status change that lets serving
see them too, in the same deploy window:

```sql
UPDATE ml_venues SET besttime_status = 'harvest_measured' WHERE besttime_status = 'harvested';
```

After that the default export includes them as well, and the rollback below
must name `'harvest_measured'`.

`addDemandVenues.js` lists the harvested rows real users served, voted on or
checked into as PROMOTION CANDIDATES, apart from the venues it stages.
Promoting one is a hand-made `UPDATE ml_venues SET is_active = true WHERE id IN
(...)`, which puts it in the hourly live sweep; do a few on purpose, never the
list.

### Rollback

```sql
DELETE FROM ml_venues WHERE besttime_status = 'harvested';
```

That removes every row the harvest added. Their weekly rows go with them:
`ml_training_data.venue_id` references `ml_venues(id)` `ON DELETE CASCADE`
(migration 006), and nothing else holds a foreign key to `ml_venues`. Their
`ml_venue_baselines` rows are keyed by place id with no foreign key, so they
stay served until a full baseline refresh removes every `collected` slot left
without weekly rows (the hourly run's targeted one never looks at a place
with no `ml_venues` row). Deleting harvested venues does not move the stamp the
hourly run reads (2026-11-18, above), and a deletion is the one change the
targeted rebuild cannot see (2026-11-19), so run the full one,
`node scripts/ml/buildBaselines.js`, at once. On production it holds the
corpus lock 20 minutes or more and every collector write waits, so start it
right after an hourly sweep ends (about :03). Check first that none was promoted
(`SELECT id, name FROM ml_venues WHERE besttime_status = 'harvested' AND
is_active`), because a promoted row goes too. Not undone by the DELETE: the
weekly rows the harvest refreshed on venues the corpus already held (known by
BestTime id, by place id or as a near-duplicate). Those are the rows of
existing venues with `collection_mode = 'weekly' AND collected_at >= <the
noted start>`, and their previous values are in the archive taken first.

It exits nonzero on an abort, on a dry run with nothing to write or that the
axis proof would refuse, and on a `--commit` that wrote nothing or failed a
write.

**Monthly.** BestTime deletes a stored forecast after 31 days, and the filter
only returns venues whose forecast still exists. Harvest both markets in the
first week of every calendar month (dry run, then `--commit`, one market at a
time). Our own venues' forecasts are renewed only by a forecast call by id,
`collectWeekly.js --city=... --only-found` (unlimited on the package); run it
inside the same 31 days or they drop out of the filter too, and with them the
venues the axis proof compares against.

**Settled by the first dry run:** the filter answers `day_raw_whole` (never
`day_raw`, which is therefore not read) and a place id under one of the field
names the script reads, so new venues can be added. `own_venues_only=False` is
sent in BestTime's True/False spelling. The 500 cap is the account's limit, not
the documentation's (which allows `limit` up to 10,000); `--result-cap` and
`--page-size` change it, and `venues_n` is read as a box total only when it is
larger than the page. If BestTime ever answers 400, `--no-place-id` runs
without the place-id flag (refresh only) and `--all-types` without the types
list.

### Venues only a Venue Search finds (2026-11-19)

The filter lists only venues BestTime already holds a forecast for, so a venue
nobody has forecast never reaches the harvest. BestTime's Venue Search (5,000
normal units a month on the package, one unit per 20 results, `fast=false`;
the default is the fast search at five units) looks venues up and forecasts
them, and `scripts/ml/harvestVenueSearch.js` files what a search run saved:

```bash
node scripts/ml/harvestVenueSearch.js --dir=<search run dir>            # dry run
node scripts/ml/harvestVenueSearch.js --dir=<search run dir> --commit   # writes, once the axis proof passes
```

It makes no request itself. A search answer has no Google place id, but a
BestTime venue id is one, hex-encoded backwards: it decoded to the stored place
id on all 119,266 corpus rows that store a real one. Planning, the weekly rows
and the new rows' labels are the filter harvest's `--new-only` ones, with one
difference: a venue BestTime types BEER (pubs and beer halls beside beer shops)
or OTHER, which the filter's type map leaves out, takes its category from the
Google types BestTime lists beside it (`searchCategory`: addDemandVenues' map,
Google's primary type first, never a shop's or a stadium's, nor a venue whose
primary type is a shop, a BEER venue never a cafe). On the 2026-11-20 run that filed 688 of 842 such venues, 468 of them
bars and 88 restaurants. Everything above about `'harvested'` venues
(inactive, out of the neighbour box and the default export, the rollback)
applies unchanged. The axis proof compares only against stored rows no search
produced: forecast-stamped cells, and venues the filter harvest created before
the searches began and never updated since (the script's header gives the rule
and why). Its first proof compared 1,329 venues: best at rotation 0, 99.9% of
cells exact.

### When the subscription ends (2026-11-24)

The package ends on the November export day, and Stripe ends it the moment it
is cancelled, not at the end of the paid month. So the order is: stop anything
still asking BestTime, cancel, then run the export. What stops with it, and
what does not:

- **Live readings stop.** Once BestTime refuses the key, the collector treats
  the refusal as fatal (`classifyHttpFailure`: a 401, 402 or 403 ends the run),
  so each hourly run aborts and writes nothing. The nowcast reads the
  last few hours' readings, so it stops applying within hours of the last one,
  and serving refuses an offset older than seven days (`DEVIATION_MAX_AGE_MS`).
  The model keeps answering from the stored curves. Pause the cron, or unset
  its key, once the export is done, so it does not fail every hour.
- **Nothing on a request path calls BestTime.** The only other caller is the
  money hub's read of the key, which will then report a refused key.
- **The stored curves stay.** Every weekly row the corpus holds stays usable;
  what ends is a refresh by id, a new admission and the venue filter.
- **Filter answers kept before the end.** The harvests' own answers
  (`--cache-dir`) and, for cities no harvest covered, the same questions asked
  city by city, are kept outside the database in the harvest's cache format.
  They are forecasts, never observations. The holdout cities' answers are among
  them and must never reach anything a model trains on.
  `harvestVenueFilter.js --cache-dir` cannot import them once the key is gone,
  because it checks the key before its first question, so an import needs a
  path of its own.
- **The cost line.** `services/costModel.js` lists the package as a monthly
  cost; end it the day the subscription ends.

## The BESTTIME cron service: what it is and how it breaks (audited 2026-09-01)

> **The cadence in this section is historical. Corrected 2026-09-06.** It runs
> HOURLY now, cron `7 * * * *`, verified against the Railway service config on
> that date, with the start command carrying
> `--holdout-city=miami --holdout-utc-hours=15,23`. Everything below was
> written for the nightly slot and is kept as the record of it, so read
> "nightly" as "at the time of the audit" wherever it appears. The change had a
> cost nobody noticed for days: `services/collectionHeartbeat.js` kept a
> healthy-row floor of 200 that had been sized for one nightly run, against a
> measured 3,779 rows per window under the hourly one, so a collector down to
> 6% of its yield still reported healthy. Fixed the same day, along with a
> second floor on how many distinct hours the rows landed across, because a
> cron that stops firing keeps a passing row count for most of a day.

The nightly pull runs on Railway service BESTTIME (project trustworthy-spirit,
`node scripts/ml/collectRealtime.js`, cron `0 2 * * *`, restart NEVER). An
audit hours before its first real run found two faults that would have wasted
the whole five months quietly, both fixed the same evening:

1. **It was pinned five commits behind main.** Its last deploy carried the
   240-calls-a-minute pacing that had already earned two key blocks that day,
   without the 60-second 503 cooldown or the event-provenance columns. A
   nightly run on that build aborts in about twenty seconds against a throttle
   wall and writes nothing.
2. **It never auto-deployed, which is why.** Its root directory was
   `/backend` with a leading slash where the main service uses `backend`, and
   the path never matched, so it sat on an August build through two weeks of
   backend pushes. Corrected to `backend`. If a future collector fix does not
   appear in the service's deploy list, check this first.

What the audit cleared, so nobody re-investigates it: the 2,500 credit
ceiling does not bind (the PA selection is 1,408 venues, and the corpus
ceiling is about 2,010 even fully admitted), so the start command needs no
arguments; a full run takes 47 to 60 minutes at one call a second, and
Railway imposes no execution timeout, only skipping an occurrence while one
is still running; `PGSSLMODE` is correctly absent because the internal
DATABASE_URL carries no sslmode and pg keeps its permissive default; and
production really does have the migration 045 provenance columns, so the
insert cannot throw on them.

### The open-hours filter (2026-09-03), and what it does and does not buy

`collectRealtime.js` no longer calls a venue that its own weekly forecast curve
says is shut at that venue's local hour. "Open" means the venue's weekly curve
(the `venue_local` rows, migration 023) rises above zero somewhere in H-2..H+2
on any day of the week, and only a venue whose weekly rows cover all 24 hours
may be judged at all. A venue with no weekly rows, a venue with a partial curve,
and a run whose lookup fails are all called anyway. Nothing about a written row
changes — `hour`, `hour_axis`, `label_source`, provenance and the ON CONFLICT
key are untouched — and `--no-open-hours` stands the filter down for a run.

The window is `+/-2` because it was measured, not chosen: over all 1,198 live
readings in the corpus, a same-day-of-week rule would have dropped 29 of them,
week-wide with no padding 18, `+/-1` seven, and `+/-2` none.

What it buys, measured against production on 2026-09-03 for the 1,414-venue PA
selection: at the then-current `0 2 * * *` slot (22:00 local) only about 15% of
the calls go away, because at 10 PM almost everything is open. The saving is in
the hours that slot never reached: 50% of the sweep goes away at 04:00 UTC, 78%
at 08:00 UTC, 69% at 10:00 UTC and 49% at 12:00 UTC. Adding a morning occurrence
in that window costs roughly a quarter of a sweep rather than a whole one, which
is the point of it. Over a full 24 hours the average sweep is 993 calls instead
of 1,414, so 70% of the old cost.

That last figure stopped being a projection on 2026-09-06. The cron is hourly
now, so every one of those cheap hours is being used, and the measured result is
the one this paragraph predicted: 3,779 rows landed in the trailing 26 hours
spread across all 26 of them, per-hour mean 140, against roughly 1,400 rows a
day under the nightly slot. The open-hours filter is what makes that affordable,
and the corpus rate it produced is what exposed the stale heartbeat floor.

Two residuals worth knowing rather than fixing tonight. A refusal (over the
ceiling, or zero venues selected) exits 0, so Railway reports SUCCESS and
only the collection heartbeat would notice. And the clock and weather are
read once per city before the loop, so every row in a run carries the same
hour and temperature, which is consistent and legal but means five months of
observations all sit at one hour of the night.

## The five-month commitment and the capture-everything rule (2026-09-01)

The commitment made the day collection restarted: keep BestTime about five months
(September through January, roughly $595 at Package-100, plus $45 SportsDB)
and make sure every row lands with every feature it can carry, because the
Ticketmaster autopsy proved uncaptured context is unrecoverable. The audit
that followed found rows already carry venue-local time (hour, axis, day,
month, season, observed date, collection timestamp), full weather including
condition codes, holiday and school-break and special-night calendars, venue
attributes, label provenance with a refusal guard, and vendor forecasts.
The one hole was events: the realtime collector measured nearby events but
never stamped migration 045's provenance, and the event service returned
the same empty answer for an outage as for a genuinely quiet night. Both
fixed at the source: fetchers return null when they cannot answer (missing
key included, and SEATGEEK_CLIENT_ID is unset everywhere today, which had
been silently voting "answered empty"), getNearestEvent carries observed
and reason, the realtime collector stamps both columns, and weekly rows
stamp false with no_observation_date, the migration's own vocabulary for a
typical week. Standing chore for the five months: re-run
collectSportsSchedules.js monthly, because the NBA and NHL 2026-27
schedules were only partially published at first pull and reschedules
drift. Since 2026-09-26 the hourly collector does this daily for the
current seasons (see "The game schedule refreshes from the hourly
collector").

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

## SportsDB feature scope, expanded (2026-08-29)

The options are to be exhausted before any of this gets built. The sequencing
decision: **BestTime first.** Nothing below starts until that is sorted, so this
section is a plan awaiting approval, not a queue.

The one-liner above (item 7, item 4) undersold what this actually is. Full
breakdown:

**The features, strongest to weakest:**
1. Game-night flag, broadened past the original scope. "Home game nights"
   was too narrow: sports bars pack for road games on TV too, sometimes
   harder than for a mediocre home matchup. The real feature is "is this
   team playing at all tonight," home or away. Philadelphia carries five
   major pro teams (Eagles, Sixers, Phillies, Flyers, Union), so on most
   nights across a full year something is live — more signal than the
   home-only version this section used to describe.
2. Distance decay, not a binary. The lift is sharpest next to the arena and
   fades with distance, so this is a continuous feature, not on/off.
3. Beyond `is_sports_bar`. Restaurants near the stadium see pre-game and
   post-game traffic too; the original scope limited the proximity effect
   to bars alone.
4. Lehigh corridor. Our other real sub-corpus is college-town PA. Campus
   bars spike on football/basketball game days the same mechanism as pro
   teams. NCAA depth on the Single Developer tier is unverified until we're
   actually pulling data.
5. Free stadium coordinates. SportsDB's own venue records carry arena
   lat/lng, so the proximity feature does not need a hand-curated stadium
   list separately from item 8 in the enrichment list above.

**The sequencing that matters most:** SportsDB carries historical schedules,
not just future ones, so the game-night flag can be backfilled onto the
EXISTING frozen corpus's rows and ablated against the same harness GATE-B
already uses — zero new BestTime credits, no waiting for a season, a real
MAE number in days. If it's zero lift, cancel the $9/mo immediately, per
item 4 above. Only if it's real does the live daily-refresh collector and
the serving-path wiring get built. Building the live pipeline before running
this free test would be spending engineering time to find out something a
one-off backfill script answers for nothing.

**Two product uses, approved 2026-08-29, sequenced after the
ablation proves the feature real, not before:**
- An explainability badge: "Busier than usual, Eagles play tonight" next to
  the crowd score. Near-free once the schedule pull exists, and it directly
  serves the whole point of the calibration workstream: making the one
  number legible, not just accurate.
- Birdie or Roost mentioning game nights conversationally while planning. A
  nice-to-have, not urgent — last in line.

**MEASURED 2026-08-30, the free ablation ran and the answer is NO on this
corpus.** Full pipeline: 540 games pulled (five pro teams plus Lehigh and
Lafayette football, verified live), six-column feature family in
prepare_features (market-gated at 60km), one feature build, two fits with
the shipped hyperparameters, evaluated on the PA forward slice past the
house prequential cutoff (22,533 rows, 7,544 on game nights), GATE-B's own
date-block bootstrap as judge, qmap disarmed for both sides. Result:
within-10 dead flat (CI -0.25 to +0.19pp), MAE +0.250 WORSE with sports and
the CI (+0.152 to +0.357) says the worsening is real; on game nights
specifically MAE is a full point worse; the trees ranked the six columns
85th to 95th of 101 used features with one never used; the no-harm check on
the geo holdout passed (32.000 to 31.960). Verdict line, verbatim: "no lift
distinguishable from day noise."

**The verdict was challenged, and the challenge was RIGHT about the
world (measured 2026-08-30, an hour after the ablation).** A direct
label-level probe, no model in the way, weekday-hour matched: PA game
nights run +7.1 points busier than the same weekday and hour without a
game, +8.9 in the evenings. The effect is real and sits in our own labels.
The reconciliation: the ablation measured whether a model trained on the
~19 days of games before the cutoff could USE the flag, and it could not,
it mislearned it. A real effect tested negative because the fit window was
data-starved, which upgrades the October retest from courtesy to expected
win and adds one more reason the BestTime resume matters (a fall corpus is
a full Eagles and college season). Probe honesty notes: the near-arena
band is unmeasurable today (213 of 30,420 PA rows sit within 3km of the
stadium complex), and sports_home_dist_km is cap-valued on non-game days
by construction, so the +7.1 is the DIFFUSE market-wide effect, TV bars
included, not the stadium-proximity effect, which remains unmeasured.

**The honest caveat, recorded so October can re-decide:** the fit side held
only ~19 days of in-market game signal (the cutoff is 2026-03-28 and the
Phillies season began 03-26), so the trees learned game nights from a thin
late-winter slice and were scored on a Phillies-dominated spring window.
The corpus that could measure this feature properly, a fall window with
Eagles and college football plus fresh live labels, does not exist yet and
only starts existing once BestTime collection resumes. Per the
pre-registered rule (item 4 of the plan: cancelled if it earns nothing):
recommend CANCELLING the $9/mo at renewal. The 540 games through Apr 2027
are already pulled and stay in ml_sports_events either way; the collector
and features stay in the tree, market-gated to zeros unless the CSV is
present; re-subscribing for a October re-test against fall live data is one
click and the same key. The explainability badge and the Birdie mention do
NOT ship, per their own gate.

**Also fixed by running this pipeline, worth more than the ablation cost:**
the first real prepare_features run since GATE-B was armed crashed at the
holdout dump because observed_date was never added to the projection's keep
list on 2026-08-28, meaning GATE-B's CI arms sat on a line that could never
execute; and the train pickle now carries observed_date too, which any
future within-market forward eval needs.

**Explicitly ruled out:** player-level signals (injuries, star-power buzz)
are too granular for this tier and this product; not worth chasing. This is
one orthogonal feature, not a substitute for BestTime's actual crowd
observations. Schedules shift (rain delays, TV-driven time changes), so past
the free historical test, a live feature needs a daily refresh, not a
one-time pull.
