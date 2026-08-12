# Crowd model: retrain runbook + the continuous-learning loop

Updated 2026-08-12 (v2.3 work). Read `ml_overfitting_fixes` doctrine first
(memory) — high R² alone means NOTHING on this problem; the weekly rows are a
tautology and the realtime slice is the only honest gate.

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

```bash
cd backend/scripts/ml/train
python prepare_features.py   # CSVs -> features_train.pkl / features_holdout.pkl
python train_model.py        # LOCO CV + RandomizedSearchCV -> best_model.pkl
python quick_eval.py         # SHIP GATE: realtime-only holdout metrics
python export_model.py       # -> ../models/crowd_model.onnx + metadata
cd ../../.. && node --test   # backend still green
# commit crowd_model.onnx + model_metadata.json -> push -> Railway serves it
```

Ship gate (do not ship on overall metrics): realtime-only holdout MAE must
beat both the previous model (v2.2.1: 33.5) and the popular-times baseline
(40.5), and overall holdout must not regress materially (v2.2.1: MAE 5.16,
R² 0.75). If training dies, feature pickles persist — rerun train_model.py.


## Holiday / holiday-eve features

The data has `is_holiday` (stamped at collection) but NO date column, and
weekly rows are dateless by nature ("typical Tuesday"), so holiday-EVE
effects (Thanksgiving Eve, NYE, day-before-federal-holiday — the actual bar
nights) cannot be learned from the current dataset retroactively.

Go-forward plumbing (do when the prod DB is reachable / next collection):
1. Generate `backend/scripts/ml/holidays.json` from the Python `holidays`
   package: every training-city country + US, years 2025-2028, plus a
   hand-curated `party_nights` list (Thanksgiving Eve, NYE, NYD-eve, Halloween,
   St. Patrick's, Cinco de Mayo, July 3rd, and per-country equivalents).
   ONE file consumed by BOTH Python training and Node inference = parity.
2. Collection scripts + venue_feedback export: stamp `observed_date`,
   `is_holiday_eve`, `is_party_night` on every new realtime row.
3. mlPredictor.buildFeatureVector: compute the same fields from `new Date()`
   + holidays.json, but ONLY when the loaded model's metadata.feature_names
   includes them (backward compatible with older models).
4. First retrain after a season of eve-labeled data can actually learn the
   effects. Until then, eves ride on is_holiday + day-of-week signal.



## Next levers after v2.3 (in order)

1. Feedback-rows-as-labels export (closes the loop for real).
2. In-fold category_baseline recomputation (small leak, needs CV refactor).
3. Ensemble XGBoost + LightGBM (+0.02-0.05 R² typical).
4. Absolute prediction head (second model for no-baseline venues) so the
   rule-engine fallback dies entirely.
5. Populate/verify `ml_venue_baselines` coverage in prod; set
   TICKETMASTER_API_KEY on Railway (event features currently zero).
