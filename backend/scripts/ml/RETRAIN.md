# Training the crowd model

How to train, test and ship a version of Starling, Flock's crowd model.

The version being served is 3.0.0-starling, from 28 November 2026: 103 features
and 2,000 trees, each up to 10 splits deep. The artifact's own
`model_metadata.json` has the last word on its figures.

One rule holds for every score here: **measure on live readings the server would
answer with the model**, which means `is_realtime = 1` and a weekly baseline above
0. Weekly rows carry a change of exactly zero, so a score over all rows always
looks good and says nothing.

## What you need

- PostgreSQL with the `ml_*` tables. Migration 006 creates them and
  `runCollection.js` fills them.
- Node, and Python with `train/requirements.txt`.
- `backend/.env` pointing at that database. Both export scripts only read, and
  nothing after them touches the database.

Without a model on disk the backend logs `Model files not found` and the rule
engine answers every request.

## The commands, in order

```bash
# Start in backend/scripts/ml.

# 0. Keep the model being replaced. The gates compare against it, and nothing can
#    bring its pickles back later. Copy the pickles only while train/ still holds
#    that model's own: after a run that did not ship, train/ holds the other run's.
mkdir -p models/incumbent
cp models/crowd_model.onnx models/model_metadata.json models/incumbent/
cp train/best_model.pkl train/features_holdout.pkl models/incumbent/
#    If models/ holds crowd_model.onnx.gz instead, copy that.

# 1. Clear what the last run left, so a failure halfway cannot reuse it.
cd train
rm -f training_data.csv holdout_data.csv training_data.csv.partial holdout_data.csv.partial \
      features_train.pkl features_holdout.pkl best_model.pkl band_gate_report.json

# 2. Export. Refresh the game schedule first (collectSportsSchedules.js), or recent
#    games train as nights without one.
node export_training_data.js
head -1 training_data.csv | tr ',' '\n' | grep -c .     # must print 48
node exportSportsEvents.js

# 3. Features. The newest 14 days of live readings are held out for the band gate.
FLOCK_CALENDAR_POLICY=drop FLOCK_WEEKLY_ANCHOR_WEIGHT=auto python prepare_features.py
python test_fold_category_baselines.py && python test_time_holdout.py

# 4. Train. On a CPU with a fixed thread count the result is the same every time.
#    On a GPU it is not.
FLOCK_TRAIN_DEVICE=cpu FLOCK_TRAIN_THREADS=12 FLOCK_MAX_DEPTH=10 FLOCK_N_ESTIMATORS=2000 python train_model.py
python evaluate_model.py

# 5. Point gate. The score map stays off: it was fitted to 2.6.0-starling.
CROWD_QMAP_ENABLED=false python quick_eval.py

# 6. Write the ONNX files.
MODEL_VERSION=1.0.0-yourname python export_model.py

# 7. Band gate. The two --*-serve options say how each side answers users.
#    Production served curve_offset + nowcast from 2026-09-26 to 2026-11-01, and
#    that rule is the one to beat.
node bandEval.js --gate --incumbent-serve=curve_offset+nowcast --candidate-serve=model+nowcast --qmap=false --out=band_gate_report.json

# 8. Test the artifact the way production reads it, then read the verdict.
cd ../../..
node --test --test-timeout=120000
node -e "const g=require('./scripts/ml/models/model_metadata.json').ship_gate;
         console.log(g.overall_pass, g.gate_basis, g.point_gate_pass, g.band_gate_status)"
```

Never start in the middle: the scripts trust the files the step before them wrote.
If training stops, the feature pickles are still there, so run `train_model.py`
again.

`run_training.sh` runs the same scripts with every switch at its default. It is
good for a trial and not for a release.

`evaluate_model.py` prints the average busyness for each hour. Look at it. If the
peak is not in the evening, the clock is wrong somewhere, and the point gate cannot
see that, because the baseline it compares with is wrong in the same way.

## Shipping

`ship_gate.overall_pass` has to be true. That takes both gates: `gate_basis` is
`holdout_realtime_served`, `point_gate_pass` is true and `band_gate_status` is
`pass`. When `overall_pass` is not true, the server logs the reason and serves the
rule engine instead.

Commit `model_metadata.json` with the graph: `crowd_model.onnx`, or
`crowd_model.onnx.gz` once the plain file is over about 50 MB, because GitHub
refuses files over 100 MB. Never commit both. The server reads the plain file when
it is there and unpacks the other when it is not.

Some settings in `services/mlPredictor.js` name the version they were measured on
and do nothing for another one:

- `REAL_READINGS_MEASURED`: the share within 15 points on real readings, which is
  the confidence the app shows.
- `NO_CURVE_FALLBACK_FITTED_ON`: the version whose category table answers for a
  venue without a curve. Measure the new table with `noCurveFallbackEval.js` first.
  If it does not beat the rule engine, leave the constant alone.
- `ZERO_CURVE_ALSO_SERVES`: the versions that answer at hours where the curve is 0.

To go back, revert the commit that shipped the artifact.

## What stops a run

`prepare_features.py` stops instead of guessing:

| It stops when | Because |
|---|---|
| the CSV lacks one of the exporter's 48 columns | an older file would train without saying what is missing |
| a live reading falls in a week listed in `services/labelQuarantine.json` | the provider made those numbers from its own forecast |
| half or more of a week's readings equal the same venue and hour a week earlier | that is a forecast too; real readings repeat in 13% to 18% of pairs |
| `label_source` holds an unknown value, or does not fit the columns beside it | the row would train at the wrong weight |
| a weather description or an event type is unknown, or a row lacks its month or its coordinates | filling it in would be making up data |
| fewer than 50,000 live rows are left to train on | the model would learn almost only from weekly rows |
| a feature is the same on every row and `EXPECTED_SPARSE_FEATURES` does not say why | no tree can split on it, so nothing else would show that it is broken |
| a feature still has an empty cell | each feature has its own fill, and 0 is not neutral |
| the holdout lacks a feature | the two files were not made the same way |

Older live rows that do not say whether they are live or a forecast are left out of
both files.

## Switches

Set them on the one command they belong to. A change from a default is logged and
recorded in `model_metadata.json`.

| Switch | Default | What it does |
|---|---|---|
| `FLOCK_CALENDAR_POLICY` | `require` | `drop` removes the month and season features. Until the live readings span several seasons, a month only says when a row was collected |
| `FLOCK_WEEKLY_ANCHOR_WEIGHT` | `0.05` | the weight of a weekly row. `auto` gives live rows 80% of the loss and never goes above 0.05 |
| `FLOCK_RUN_LENGTH_WEIGHTS` | `on` | a run of equal readings in consecutive hours counts once, because the provider's value often stays the same for hours |
| `FLOCK_LIVE_FEATURES` | `on` | `off` drops the five features made from a venue's own recent readings |
| `FLOCK_SPORTS_FEATURES` | on when `sports_events.csv` exists | `0` drops the six game features |
| `FLOCK_LIVE_MASK_COPIES` | `off` | see "Masked copies of the live rows" |
| `FLOCK_TIME_HOLDOUT_DAYS` | `14` | how many of the newest live days the band gate gets. `FLOCK_TIME_HOLDOUT_FROM=YYYY-MM-DD` names the first one instead |
| `FLOCK_PREP_STREAM` | by size | `1` prepares the features in slices, as happens above 15 million rows |
| `FLOCK_FINAL_REFIT` | unset | see "The final refit" |
| `FLOCK_TRAIN_DEVICE`, `FLOCK_TRAIN_THREADS` | `auto`, all cores | where and how wide to train |
| `FLOCK_MAX_DEPTH`, `FLOCK_N_ESTIMATORS` | `8`, `800` | the size of the model |

These let an analysis run continue past a check. None of them belongs in a model
that ships: `FLOCK_WEATHER_POLICY=drop`, `FLOCK_DEAD_SLOT_POLICY=warn`,
`FLOCK_MIN_REALTIME_ROWS`, `FLOCK_ALLOW_QUARANTINED_LABELS`,
`FLOCK_ALLOW_REPEATING_LABELS`, `ML_ALLOW_UNKNOWN_PROVENANCE`,
`ML_ALLOW_NO_INCUMBENT`, `ML_ALLOW_APPROXIMATE_INCUMBENT`, `ML_ALLOW_NO_BAND_GATE`
and `ML_SHIP_GATE_OVERRIDE`.

## The ship gate

### Point gate (`quick_eval.py`)

It scores the model on the three cities no version trains on (Miami, Tokyo and
Barcelona), on their live readings with a baseline above 0. All four have to hold:

1. Against the venue's weekly curve: average miss at least 5 points smaller, or R² at
   least 0.10 higher.
2. The average miss is not larger than the curve's.
3. The share within 10 points is at least the old model's, on the same rows.
4. The average miss is not larger than the old model's, on the same rows.

When the old model's saved holdout has other rows, 3 and 4 are left to the band
gate, which replays both models on the same readings. A missing old model fails.

There is a second way past 1 and 2, called GATE-B, for a model that gives up some
average error to be close more often. It needs at least 5 points more within 10
points (and the 95% interval above 2.5), an average miss at most 3.5 larger (the
interval below 4.0), no loss within 20 points, and the score map it was measured
with.

### Band gate (`bandEval.js --gate`)

It replays both models through the serving code on the held-out days, on live
readings in Philadelphia, the Lehigh Valley, Los Angeles, Seattle, Chicago and
Denver. Readings from other cities are scored and reported without counting. A band
is one of the five crowd levels the app shows.

| Check | What it needs |
|---|---|
| sample | at least 1,000 readings over at least 5 dates |
| unseen | the old model stopped learning before the first held-out day |
| the old model | more within one band, and the 95% interval above -1 point |
| within 10 points | the interval of the difference to the old model above -1 point |
| the weekly curve | more within one band, the interval above 0, and an average band error no larger |
| the rule engine | no fewer within one band |
| every city with 300 or more readings | within 2 points of the old model |
| average miss | at most 1 point larger than the old model's |

The report also gives the score of the best constant answer. On 7,920 readings from
early September 2026, a forecast that always said "Not Busy" was within one band
75.8% of the time, so never quote that share without the exact-band share beside it.

### Check the readings before the gate

From 23 October 2026 the provider's live endpoint answered with numbers generated
from its own weekly forecast. 2.8.0-starling passed every check above on such
readings, so that pass says how well it copies the provider and nothing about real
crowds. Before a window is used, look at four things:

1. How many readings equal the same venue, weekday and hour a week earlier. Real
   readings: 13% to 18%. Generated ones: 89% to 99%.
2. How closely the readings follow the forecast stored beside them, per city and
   hour. The correlation was at most 0.57 for real readings and at least 0.75 for
   generated ones.
3. Whether any reading is above zero where the forecast is zero. Real readings
   always have some.
4. Whether any reading reaches 90 in a city and hour with 100 or more readings. Real
   ones always did.

Score one more comparison too: the venue's own newest earlier reading for the same
weekday and hour. A model that does not beat it has learned nothing that was not
already stored.

3.0.0-starling could not take the band gate, because the only recent readings were
generated ones. It was compared with 2.8.0 on 9,893 real readings in Miami, which
neither had trained on: 27.6% within 10 points against 26.3%, with the same average
miss (25.7 and 25.8). The rule written down before that test asked for a clearly
smaller average miss, so it was not met, and the gate record in the metadata says
so. It was fitted with the objective `reg:absoluteerror`; `train_model.py` uses
XGBoost's default, squared error.

## Choosing the size

The size was chosen on held-out training cities before 2.8.0 was trained. The rule:
take the smallest setting within 0.5% of the best average miss on served rows, as
long as it beats the old setting (8 deep, 800 trees) by at least 2% and is no worse
on all rows. Depth 10 with 2,000 trees is that setting.

| Average miss on served rows | 800 trees | 1,600 | 2,000 | 3,000 | 5,000 |
|---|---|---|---|---|---|
| depth 8 | 4.7941 | 4.7541 | 4.7461 | 4.7344 | 4.7216 |
| depth 10 | 4.7218 | 4.7001 | 4.6967 | 4.6938 | 4.6962 |
| depth 12 | 4.6891 | 4.6826 | 4.6815 | 4.6850 | 4.7015 |

Set the two size switches on the `train_model.py` command alone. The side
experiments refuse them and keep the old size.

## The final refit

The checked model never trains on the three held-out cities or on the newest 14
days. Once it has passed, the same recipe can be fitted on everything:

```bash
# From train/, after a run that passed, with that run's own switches.
mkdir -p ../models/candidate
cp ../models/model_metadata.json ../models/candidate/gated_metadata.json
FLOCK_FINAL_REFIT=../models/candidate/gated_metadata.json FLOCK_CALENDAR_POLICY=drop FLOCK_WEEKLY_ANCHOR_WEIGHT=auto python prepare_features.py
FLOCK_TRAIN_DEVICE=cpu FLOCK_TRAIN_THREADS=12 FLOCK_MAX_DEPTH=10 FLOCK_N_ESTIMATORS=2000 python train_model.py
python evaluate_model.py
python final_refit_gate.py
MODEL_VERSION=1.0.1-yourname python export_model.py
```

Nothing is left to score that model on, so `final_refit_gate.py` carries the first
verdict over, and only after checking that both runs used the same recipe. Do not
run `quick_eval.py` on it: its held-out cities are training rows by then.

## Masked copies of the live rows

When a venue has no recent reading, the server sends the live features their missing
values, and a model trained on live rows has hardly ever seen that.
`FLOCK_LIVE_MASK_COPIES=on` adds copies of the live rows in that state: one with the
newest reading masked, and one with the trailing offset masked as well. The label
and the weight stay the source row's. Every score is still taken on the original
rows, and a final refit has to use the same setting.

It was tried once, and that result is exploratory, chosen on the November verdict's
own days, which held generated readings. Within 10 points went from 84.5% to 87.1%
with no reading, and from 87.1% to 88.7% with only an older offset, at a cost of
0.13 points while readings came in. On real readings the model it led to was no
better. A model trained with it is gated like any other.

## Category baselines: the per-fold refit

`category_baseline` and `refined_category_baseline` are means of the label. If they
are fitted on the whole training frame, a city that cross-validation holds out has
already helped to build the cells its own rows are scored against, and the reported
error looks better than it is. The ship gate is not affected, because its holdout
cities are in neither map.

`train_model.FoldCategoryBaselines` rebuilds both maps from each fold's own training
cities, using the `category_cell_stats` that `prepare_features.py` puts in
`features_train.pkl`. The shipped model is still fitted on the whole frame.

The cheaper fix does not work. A leave-one-city-out map computed once lets a tree
read the held-out city's own level back off the feature, which is eight times worse
than the leak it removes. Measured over three synthetic draws:

| How the maps are fitted | reported average miss below the honest one | reported share within 10 points above it |
|---|---|---|
| on the whole frame | 0.21 – 0.42 | 1.4 – 2.1 points |
| leave one city out, computed once | **1.52 – 3.05** | **10.4 – 20.5 points** |
| K-fold blocks, K = 2, 3 or 5 | −0.05 – 0.80 | 0.9 – 5.0 points |
| again for each fold, from its own rows | 0 | 0 |

Holding out no city must give back the shipped columns exactly.
`verify_reproduces_shipped` checks that before the first fold is fitted, and
`train/test_fold_category_baselines.py` checks it on a synthetic corpus. An older
`features_train.pkl` without the statistics is refused.

## Replaying the server

`bandEval.js` without `--gate` reports on any model and any export. For every live
reading it rebuilds what the server would have answered, with the server's own code,
and it never opens a database connection.

```bash
# from backend/
node scripts/ml/train/bandEval.js --train=scripts/ml/train/training_data.csv \
     --holdout=scripts/ml/train/holdout_data.csv --model=scripts/ml/models \
     --out=band_report.json --rows-out=band_rows.csv
```

It uses the weather, the events and the venue details stored with each reading,
which can differ from what the server would have looked up at that moment.

When you score an ONNX file with a script of your own, put the columns in the order
of `feature_names` in its metadata. A pickle from another run can have the same
number of columns in another order. Nothing fails then, and every number is wrong.

## Holidays and special nights

`generate_holidays.py` writes `holidays.json`: public holidays for 31 calendars
from 2025 to 2028, and dated special nights with the direction of their effect per
country. Serving and training read the same calendar. Live readings also store
`observed_date`, `is_holiday_eve` and `special_night`. Weekly rows have no date, so
they cannot teach the model what a holiday eve does. The 2028 lunar dates are
estimates.

## The clock in `hour`

The provider's day runs from 06:00 to 05:59, so its array slot 18 is the venue's
midnight. `collectWeekly.js` converts with `bestTimeSlotToLocal()`:
`(slot + 6) % 24`, with the weekday moved forward for slots 18 to 23. Migration
`023_backfill_ml_weekly_local_hours.sql` did the same to the rows stored before
2026-08-15, and a CHECK constraint refuses a weekly row that does not state its
`hour_axis`.

- Figures from models trained before that date are on a mixed clock. Score the old
  model again on the same holdout instead of quoting them.
- `__tests__/dinnerPeakAccuracy.test.js` PART 3 pins that the category peaks in
  `model_metadata.json` are in venue-local time. If it fails after an export, the
  export came from an uncorrected corpus: check `ml_training_data.hour_axis`.

`buildBaselines.js` rebuilds the weekly baselines and refuses a weekly row that does
not state its clock. Run it before an export.

## The unique key on `ml_training_data`

Migration `024_ml_training_data_unique_slot.sql` gives each venue slot one row.
Before it, collecting a venue again added a second copy of its week, and 16.1% of
the cells in one export held more than one row.

```
ml_training_data_weekly_slot_uniq    (venue_id, day_of_week, hour)
    WHERE collection_mode = 'weekly' AND hour_axis = 'venue_local'
ml_training_data_realtime_slot_uniq  (venue_id, day_of_week, hour, observed_date)
    WHERE collection_mode = 'realtime' AND observed_date IS NOT NULL
```

- Where duplicates existed, the corrected clock won, then the newest snapshot. They
  were not averaged: a weekly row is one estimate read several times.
- The weekly index covers only the corrected clock, because migration 023 moves rows
  through each other's slots and has to stay re-runnable.
- Undated realtime rows have no key. They are separate observations whose dates
  cannot be recovered.
- A weekly re-collection updates the stored row. A realtime reading never overwrites
  an earlier one.
- Both collectors refuse to run when the index is missing.

`month` and `season` on older rows come from `collected_at` in UTC. On a weekly row
they mean the month the snapshot was taken.

## Venue Filter harvest

`harvestVenueFilter.js` and `harvestVenueSearch.js` filed weekly curves for venues
the provider already held a forecast for. The subscription behind them ended in
November 2026, so neither can run again. The rows they wrote are forecasts, never
observations.

A harvested venue has `besttime_status = 'harvested'` and `is_active = false`.
Serving leaves these venues out of the neighbour box, and the training export leaves
them out the same way:

```bash
node scripts/ml/train/export_training_data.js                        # harvested venues left out (the default)
node scripts/ml/train/export_training_data.js --include-harvested    # a retrain that measures them
```

A model trained with `--include-harvested` saw them as neighbours while serving does
not, so it ships only together with the status change that lets serving see them too:

```sql
UPDATE ml_venues SET besttime_status = 'harvest_measured' WHERE besttime_status = 'harvested';
```

Their curves were moved out of the live table into `ml_venue_baselines_set_aside`.
`setAsideHarvestedCurves.js --restore` puts them back, and
`buildBaselines.js --targeted` then averages the rest.

To remove the harvest, check first that none of its venues was made active, then:

```sql
DELETE FROM ml_venues WHERE besttime_status = 'harvested';
```

Their weekly rows go with them (`ON DELETE CASCADE`, migration 006). Their
`ml_venue_baselines` rows stay until a full `buildBaselines.js` run, which the
targeted rebuild does not replace.

## Past events cannot be backfilled

Ticketmaster's Discovery API returned no events for any past window, while the same
query for a future window returned 77. Event columns can only be collected as the
events happen.

## Crowd reports are not training labels yet

`mlFeedbackLabels.test.js` keeps reports from app users out of the labels until three
things are true: the mapping from a 1 to 3 report to a busyness percentage is
measured, its weight is set in the same change, and the hour keys of old rows are
checked. The mapping can be measured from reports paired with a live reading of the
same venue in the same hour. A wrong mapping trains worse than no rows.

## Game nights

On Pennsylvania rows matched by weekday and hour, game nights run 7.1 points busier
than the same hour without a game, and 8.9 points busier in the evening. That is the
effect across the whole market. The effect close to the stadiums is not measured: 213
of 30,420 rows sit within 3 km of them.

A model trained with the six `sports_*` columns did not gain from them on that
corpus: within 10 points was flat (95% interval -0.25 to +0.19 points) and the
average miss was 0.250 larger (+0.152 to +0.357) over 22,533 rows. The fit side held
about 19 days of games, too few to learn from. `sports_ablation.py` runs the
comparison.
