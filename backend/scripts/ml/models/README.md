# Trained model artifacts

This directory is where the model graph and `model_metadata.json` live at
runtime. The graph is `crowd_model.onnx`, or `crowd_model.onnx.gz` for a model
too big to commit plain (next section). The shipped model is 3.0.0-starling,
tracked as `crowd_model.onnx.gz` since 2026-11-28 (2.8.0-starling, from
2026-11-26, before it). Both files are tracked in
the deployment source, because that is the one Railway builds from and there
is no other route by which a deploy could receive them. Neither is distributed
with the source distribution.

They are Flock's own artifacts, built from data Flock collected. The pipeline
that produces them is published in full:
data collection in `../` (`runCollection.js`, `collectWeekly.js`,
`collectRealtime.js`, `collectEvents.js`), feature engineering and training in
`../train/`, and the runbook in `../RETRAIN.md`.

## What the shipped model's own figures mean

3.0.0-starling is 2.8.0's recipe trained on real readings only (72,949 live
readings of Philadelphia and the Lehigh Valley from 2026-09-01 to 09-28, none
generated) with the objective `reg:absoluteerror`. Its metadata's own figures
are on its training readings, each city held out in turn (`realtime_served`
53.5% within 15), and over all rows (98.1%, mostly weekly snapshots whose
label is the curve itself); neither is published. On Miami's 9,893 real
readings at hours with a curve, which it never trained on, served with no
reading input as the app serves now, it is within 15 points 38.1% of the time
(27.6% within 10, MAE 25.7); that 38.1 is the confidence `services/mlPredictor.js`
publishes for its numbers (`REAL_READINGS_MEASURED`). Its gate record
(`ship_gate`) rests on that comparison, and says why the band gate was set
aside. What follows is 2.8.0-starling's account, kept as the record.

`model_metadata.json` reported how 2.8.0-starling scored on its training and
gate readings, and most of those readings are not measurements. From
2026-10-23 to 2026-11-25 the data provider's live endpoint answered with
numbers generated from its own weekly forecast: 89.3% of the 1,481,472 rows
behind the metadata's `realtime_served` figure (92.6% within 15 points) are of
that kind, and so is every reading of the gate's window, 2026-11-12..11-25. So
those figures say how closely the model reproduces the provider's numbers.

On real readings it never trained on, 9,912 in Miami from 2026-09-05 to 10-12
with no reading from the hour before, 2.8.0-starling is within 15 points 38.3%
of the time and within 10 points 27.0%. The stored weekly chart scores 38.5%
and 28.4% on the same readings, so the model runs level with it, with an
average miss about 3 points smaller (25.2 against 28.4). Those numbers had the
offsets of Miami's older real readings. Since the label quarantine of
2026-11-28 (`services/labelQuarantine.json`) no generated reading reaches
serving and none has come since 2026-11-25, so the app serves the model with
no reading input: on the 9,893 of those readings at hours with a curve it is
within 15 points 37.4% of the time (26.3% within 10, MAE 25.8). That 37.4 is
the confidence `services/mlPredictor.js` publishes for the model's numbers
(`REAL_READINGS_MEASURED`). `../MODEL-METRICS.md` has the rest.

## A model over 50 MB: commit `crowd_model.onnx.gz` instead

GitHub refuses any file over 100 MB, and this file's estimate for a 2,000-tree
depth-10 model was about 120-135 MB as a plain `.onnx`. So `export_model.py`
writes `crowd_model.onnx.gz` beside it on every export: the same graph,
gzipped at level 9 with mtime 0 and no file name in the header, so the same
graph always gives the same bytes (it decompresses in tens of milliseconds).
3.0.0-starling, the shipped model, came out at 48.1 MB plain (48,059,618
bytes) and 7.6 MB gzipped (7,561,076 bytes); 2.8.0-starling was 71.0 MB plain
(70,995,619 bytes) and 11.3 MB gzipped (11,261,627 bytes).
`model_metadata.json` records both files' fingerprints as `onnx_sha256`,
`onnx_bytes`, `onnx_gz_sha256` and `onnx_gz_bytes`. Neither 2.8.0-starling's
nor 3.0.0-starling's metadata carries these four keys, because both were
exported from the training folder copied before that code landed; 3.0.0's
`.gz` was written the same way by hand (level 9, mtime 0, no file name).

The rule every reader follows (`services/mlPredictor.js`, `../train/bandEval.js`,
and the Python readers through `../train/model_files.py`): **read
`crowd_model.onnx` when it exists, otherwise decompress `crowd_model.onnx.gz` in
memory.** A corrupt or truncated `.gz` is refused at load with the reason in the
log, and the rule engine serves.

When `crowd_model.onnx` is over about 50 MB, ship the `.gz` and not the plain
file. From the repository root:

```bash
git rm backend/scripts/ml/models/crowd_model.onnx     # untracks it and deletes the local copy
git add backend/scripts/ml/models/crowd_model.onnx.gz backend/scripts/ml/models/model_metadata.json
git commit -m "Ship <version> as crowd_model.onnx.gz"
git ls-files backend/scripts/ml/models/                # the .gz and the .json, no .onnx
```

Never commit both: with both tracked, the plain file wins and the `.gz` is dead
weight. The `.gz` is not ignored by `.gitignore`. To check a `.gz` against the
export that wrote it, `sha256sum crowd_model.onnx.gz` must print
`onnx_gz_sha256`, and `gunzip -c crowd_model.onnx.gz | sha256sum` must print
`onnx_sha256`. Under the limit, ship the plain `crowd_model.onnx` as before and
leave the `.gz` uncommitted.

## Running without a model

`backend/services/mlPredictor.js` checks for both files at boot (the graph as
`crowd_model.onnx` or `crowd_model.onnx.gz`). If either is missing it logs `Model files not found — using rule engine` and every prediction
is served by `crowdEngine.js`, tagged `predictionMethod: 'rule_engine'`. Nothing
crashes, and no prediction is presented as a model output when it isn't one.

The ML test suites in `backend/__tests__/` read these files directly, so they
fail on a clone that has no artifact. That is expected.

## Training your own

You need a PostgreSQL database with the `ml_*` tables populated (migration 006
creates them; `../runCollection.js` fills them) and Python with
`../train/requirements.txt` installed.

```bash
cd backend/scripts/ml/train
node export_training_data.js     # writes training_data.csv + holdout_data.csv
python prepare_features.py
python train_model.py            # leave-one-city-out CV -> best_model.pkl
python evaluate_model.py
python quick_eval.py             # ship gate; must run before the export
MODEL_VERSION=1.0.0-yourname python export_model.py
```

`export_model.py` writes `crowd_model.onnx`, `crowd_model.onnx.gz` and
`model_metadata.json` into this directory. `../RETRAIN.md` covers the whole thing properly, including preserving
an incumbent for comparison and what the ship gate refuses. Read it before you
start; the order of those steps matters and the runbook says why.

`mlPredictor.js` will refuse to promote an artifact whose metadata fails the ship
gate, whose feature list has no inference-side implementation, or whose ONNX input
shape disagrees with its metadata. In each case it says so and serves the rule
engine.
