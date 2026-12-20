#!/usr/bin/env bash
# From the production export to the two-head model's verdict.
#
#   bash run_two_head.sh                       export, prepare, train, evaluate
#   SKIP_EXPORT=1 bash run_two_head.sh         reuse the CSVs already in train/
#   SKIP_PREPARE=1 bash run_two_head.sh        reuse the prepared features
#
# The export only reads the database. Preparing features rewrites the shipped model's metadata,
# so that file is backed up first and put back. The rest writes to models/candidate/ only.
set -euo pipefail
cd "$(dirname "$0")"

export FLOCK_TRAIN_DEVICE="${FLOCK_TRAIN_DEVICE:-cpu}"
export FLOCK_TRAIN_THREADS="${FLOCK_TRAIN_THREADS:-12}"
export FLOCK_CORPUS_LABEL="${FLOCK_CORPUS_LABEL:-POST-MERGE}"
export FLOCK_TWO_HEAD_CV="${FLOCK_TWO_HEAD_CV:-loco}"
export MODEL_VERSION="${MODEL_VERSION:-2.7.0-two-head-candidate}"

MODELS=../models
CANDIDATE=$MODELS/candidate
SHIPPED_META=$MODELS/model_metadata.json
BACKUP=$CANDIDATE/shipped_metadata.backup.json
STAGED=$CANDIDATE/prepared_metadata.json
mkdir -p "$CANDIDATE"

restore_shipped() {
  if [ -f "$BACKUP" ]; then
    cp "$BACKUP" "$SHIPPED_META"
    echo "[run_two_head] restored the shipped model_metadata.json"
  fi
}

if [ "${SKIP_EXPORT:-0}" != "1" ]; then
  echo "[run_two_head] 1/4 export (read-only) -> training_data.csv, holdout_data.csv"
  node export_training_data.js
else
  echo "[run_two_head] 1/4 export skipped (SKIP_EXPORT=1)"
fi

if [ "${SKIP_PREPARE:-0}" != "1" ]; then
  echo "[run_two_head] 2/4 prepare_features (the shipped metadata is backed up and restored)"
  cp "$SHIPPED_META" "$BACKUP"
  trap restore_shipped EXIT
  python prepare_features.py
  cp "$SHIPPED_META" "$STAGED"
  restore_shipped
  trap - EXIT
  echo "[run_two_head] prepared maps staged at $STAGED"
else
  echo "[run_two_head] 2/4 prepare skipped (SKIP_PREPARE=1)"
fi

echo "[run_two_head] 3/4 train_two_head -> $CANDIDATE (cv=$FLOCK_TWO_HEAD_CV, $FLOCK_TRAIN_DEVICE x$FLOCK_TRAIN_THREADS)"
python train_two_head.py

echo "[run_two_head] 4/4 eval_two_head, corpus $FLOCK_CORPUS_LABEL"
python eval_two_head.py
