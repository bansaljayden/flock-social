#!/bin/bash
# The full training pipeline, with every switch at its default.
# A release run uses the commands in ../RETRAIN.md instead: those set the policies and compare
# against what production serves.

set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

echo "================================================"
echo "  Flock AI Crowd Forecasting — Training Pipeline"
echo "================================================"
echo ""

echo "[1/8] Exporting training data from database..."
node export_training_data.js
echo ""

echo "[2/8] Preparing features..."
python prepare_features.py
echo ""

# Cheap, and first on purpose: it catches a cross-validation score that describes a different
# model from the one being saved.
echo "[3/8] Per-fold category baseline contract..."
python test_fold_category_baselines.py
echo ""

echo "[4/8] Training models (XGBoost, LightGBM, Random Forest)..."
python train_model.py
echo ""

echo "[5/8] Evaluating model..."
python evaluate_model.py
echo ""

# The server refuses a model whose ship_gate does not pass. Runs after evaluate_model.py.
echo "[6/8] Ship gate (realtime-only holdout)..."
python quick_eval.py
echo ""

echo "[7/8] Exporting to ONNX..."
python export_model.py
echo ""

# Replays the new model and the incumbent through the serving code on live readings kept out of
# training, and sets overall_pass.
echo "[8/8] Band gate (live time holdout, within one band)..."
node bandEval.js --gate --out=band_gate_report.json
echo ""

echo "================================================"
echo "  Training Pipeline Complete!"
echo "================================================"

python -c "
import json
with open('../models/model_metadata.json') as f:
    m = json.load(f)
print(f'  Model: {m.get(\"best_model\", \"?\")}')
print(f'  Features: {m.get(\"feature_count\", \"?\")}')
print(f'  Training rows: {m.get(\"training_rows\", \"?\")}')
e = m.get('evaluation', {})
if e:
    # quick_eval.py writes 'training_loco_cv' where evaluate_model.py writes 'validation'.
    train_key = 'training_loco_cv' if 'training_loco_cv' in e else 'validation'
    v = e.get(train_key, {})
    h = e.get('holdout', {})
    if v:
        label = 'LOCO CV' if train_key == 'training_loco_cv' else 'Val'
        print(f'  {label} MAE: {v.get(\"mae\", \"?\")}')
        print(f'  {label} R²: {v.get(\"r2\", \"?\")}')
        print(f'  {label} within 10pts: {v.get(\"within_10\", \"?\")}%')
    if h:
        print(f'  Holdout MAE: {h.get(\"mae\", \"?\")}')
        print(f'  Holdout R²: {h.get(\"r2\", \"?\")}')
        print(f'  Holdout within 10pts: {h.get(\"within_10\", \"?\")}%')
inc = m.get('incumbent_comparison')
if inc:
    verdict = inc.get('verdict') or ('BEATS INCUMBENT' if inc.get('challenger_wins') else 'DOES NOT BEAT INCUMBENT')
    print(f'  vs INCUMBENT: {verdict}')
    print(f'    challenger MAE {inc.get(\"challenger_mae\", \"?\")} vs incumbent MAE {inc.get(\"incumbent_mae\", \"?\")} on {inc.get(\"comparable_rows\", \"?\")} shared rows')
else:
    print('  vs INCUMBENT: not computed')
g = m.get('ship_gate')
if g:
    print(f'  SHIP GATE: {\"PASS\" if g.get(\"overall_pass\") else \"FAIL\"} ({g.get(\"gate_basis\", \"?\")}) — the backend refuses to load a FAIL artifact')
    print(f'    point gate: {g.get(\"point_gate_pass\", \"?\")}  band gate: {g.get(\"band_gate_status\", \"?\")}')
    bg = g.get('band_gate') or {}
    for name in ('candidate', 'incumbent', 'naive_curve', 'rule_engine'):
        if bg.get(name):
            print(f'    {name}: within one band {bg[name].get(\"within_one_band\")}%  band exact {bg[name].get(\"band_exact\")}%  band MAE {bg[name].get(\"band_mae\")}')
else:
    print('  SHIP GATE: not computed — mlPredictor.init() FAILS CLOSED on a missing gate and will serve the rule engine')
print(f'  Version: {m.get(\"model_version\", \"?\")} (set MODEL_VERSION before export_model.py for a release tag)')
"
echo ""
