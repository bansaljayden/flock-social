"""Carry a passed release check onto that run's final refit.

The checked model never trains on its holdouts: three whole cities and the newest live days.
Once it passes, the same recipe is fitted on everything, and that model has nothing left to
be scored on. So it takes over the first model's verdict, after this script has proved that
both used the same recipe.

Order: prepare_features.py (FLOCK_FINAL_REFIT=<checked model_metadata.json>), train_model.py,
evaluate_model.py, final_refit_gate.py, export_model.py (with its own MODEL_VERSION). Never
quick_eval.py: its holdout cities are training rows here.

Run:  python final_refit_gate.py
"""
import copy
import hashlib
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import features_io  # noqa: E402  (the label quarantine's check on a gated verdict)

MODELS_DIR = Path(__file__).parent.parent / 'models'
META = MODELS_DIR / 'model_metadata.json'

# What has to be identical. The weights, the unknown-provenance rows and the masked copies are
# records with their own checks below.
POLICY_KEYS = ('weather_policy', 'calendar_policy', 'dead_slot_policy', 'run_length_policy',
               'live_feature_policy', 'sports_features', 'dropped_features')


def weight_policy_problems(refit_rec, gated_rec) -> list:
    """The weight recipe, from sample_weight_policy.

    A fixed weight has to match. Under 'auto' the weight is solved from the frame, so there
    the target share has to match instead. A missing record is a problem, never a match.
    """
    missing = [name for name, rec in (('the refit', refit_rec), ('the gated metadata', gated_rec))
               if not isinstance(rec, dict)]
    if missing:
        return [f'sample_weight_policy is missing from {" and ".join(missing)}: '
                'the anchor-weight recipe cannot be checked']
    out = []

    def same(field, r, g):
        if r is None or g is None:
            out.append(f'sample_weight_policy.{field} is not recorded (refit {r!r}, gated {g!r})')
            return False
        if r != g:
            out.append(f'sample_weight_policy.{field} differs: refit {r!r} vs gated {g!r}')
            return False
        return True

    if same('policy', refit_rec.get('policy'), gated_rec.get('policy')):
        if gated_rec['policy'] == 'auto':
            same('target_realtime_share', refit_rec.get('target_realtime_share'),
                 gated_rec.get('target_realtime_share'))
        else:
            same('weight', refit_rec.get('weight'), gated_rec.get('weight'))

    def run_policy(rec):
        rl = rec.get('live_run_length')
        return rl.get('policy') if isinstance(rl, dict) else None

    same('live_run_length.policy', run_policy(refit_rec), run_policy(gated_rec))
    return out


def unknown_provenance_problems(refit_contract: dict, gated_contract: dict) -> list:
    """Whether the older live rows of unknown provenance trained. The policy has to match; the
    counts may differ. A missing record is a problem.
    """
    def policy(contract):
        rec = contract.get('unknown_provenance')
        train = rec.get('train') if isinstance(rec, dict) else None
        return train.get('policy') if isinstance(train, dict) else None

    r, g = policy(refit_contract), policy(gated_contract)
    if r is None or g is None:
        return [f'corpus_contract.unknown_provenance.train.policy is not recorded (refit {r!r}, gated {g!r})']
    if r != g:
        return [f'corpus_contract.unknown_provenance.train.policy differs: refit {r!r} vs gated {g!r}']
    return []


def live_mask_copies_problems(refit_contract: dict, gated_contract: dict) -> list:
    """Whether masked copies of the live rows trained. The record is only written when they did,
    so a missing one means 'off'. The counts may differ.
    """
    def policy(contract):
        if 'live_mask_copies' not in contract:
            return 'off'
        rec = contract['live_mask_copies']
        return rec.get('policy') if isinstance(rec, dict) else None

    r, g = policy(refit_contract), policy(gated_contract)
    if r not in ('on', 'off') or g not in ('on', 'off'):
        return [f'corpus_contract.live_mask_copies.policy is not recorded as on or off (refit {r!r}, gated {g!r})']
    if r != g:
        return [f'corpus_contract.live_mask_copies.policy differs: refit {r!r} vs gated {g!r}']
    return []


def problems_with(refit: dict, gated: dict, gated_blob: bytes) -> list:
    """Every reason the verdict may not be carried over; empty when it may."""
    out = []
    rec = refit.get('final_refit')
    if not isinstance(rec, dict):
        return ['model_metadata.json is not a final refit (no final_refit record): '
                'prepare_features.py was not run with FLOCK_FINAL_REFIT']
    if hashlib.sha256(gated_blob).hexdigest() != rec.get('gated_metadata_sha256'):
        out.append('the gated metadata changed since the refit was prepared (sha256 differs)')
    if 'ship_gate' in refit:
        out.append('the refit already carries a ship_gate: quick_eval.py was run on it, and its '
                   'holdout cities are training rows here, so that verdict is in-sample')
    gate = gated.get('ship_gate')
    if not isinstance(gate, dict) or gate.get('overall_pass') is not True:
        out.append('the gated run did not pass its ship gate')
    elif gate.get('score_qmap_fitted_on'):
        out.append('the gated verdict was scored through a quantile map fitted on '
                   f'{gate["score_qmap_fitted_on"]}; the refit has its own version, so the server '
                   'would refuse it (mlPredictor.evaluateShipGate). Gate with CROWD_QMAP_ENABLED=false.')
    if gated.get('final_refit'):
        out.append('the gated metadata is itself a refit')
    if refit.get('feature_names') != gated.get('feature_names'):
        out.append('feature_names differ from the gated run')
    if refit.get('best_params') != gated.get('best_params'):
        out.append(f'best_params differ: refit {refit.get("best_params")} vs gated {gated.get("best_params")}')
    rc, gc = refit.get('corpus_contract') or {}, gated.get('corpus_contract') or {}
    for k in POLICY_KEYS:
        if rc.get(k) != gc.get(k):
            out.append(f'corpus_contract.{k} differs: refit {rc.get(k)!r} vs gated {gc.get(k)!r}')
    out.extend(unknown_provenance_problems(rc, gc))
    # Both runs have to have met the label check.
    out.extend(features_io.gated_label_trust_problems(gated))
    out.extend(p.replace('the gated run', 'the refit') for p in features_io.gated_label_trust_problems(refit))
    out.extend(live_mask_copies_problems(rc, gc))
    out.extend(weight_policy_problems(refit.get('sample_weight_policy'), gated.get('sample_weight_policy')))
    if 'training_metrics' not in refit:
        out.append('train_model.py has not run on the refit (no training_metrics)')
    gr, rr = gated.get('training_rows'), refit.get('training_rows')
    if isinstance(gr, int) and isinstance(rr, int) and rr <= gr:
        out.append(f'the refit trained on {rr} rows, not more than the gated run\'s {gr}: nothing was folded in')
    return out


def carry(refit: dict, gated: dict, gated_blob: bytes, now: str) -> dict:
    out = copy.deepcopy(refit)
    gate = copy.deepcopy(gated['ship_gate'])
    gate['final_refit'] = {
        'verdict_by_reference': True,
        'gated_metadata_sha256': hashlib.sha256(gated_blob).hexdigest(),
        'gated_model_version': gated.get('model_version'),
        'carried_on': now,
        'why': ('This artifact is the gated run refitted on everything, its holdout cities and '
                'newest live days included, with the gated features, parameters and policies '
                '(final_refit_gate.py checked each). Nothing is left to score it on, so the verdict '
                'is the gated run\'s; it is scored forward on the next 14 days after shipping.'),
    }
    out['ship_gate'] = gate
    out['final_refit'] = dict(out['final_refit'], gate_carried_on=now)
    return out


def main() -> int:
    refit = json.loads(META.read_text(encoding='utf-8'))
    rec = refit.get('final_refit') or {}
    gated_path = Path(rec.get('gated_metadata_path') or '')
    if not gated_path.is_file():
        print(f'REFUSED: the gated metadata {gated_path} is not on disk.')
        return 1
    blob = gated_path.read_bytes()
    gated = json.loads(blob.decode('utf-8'))
    found = problems_with(refit, gated, blob)
    if found:
        print('REFUSED: the gated verdict cannot be carried onto this refit:')
        for p in found:
            print('  -', p)
        return 1
    META.write_text(json.dumps(carry(refit, gated, blob, datetime.now(timezone.utc).isoformat()), indent=2),
                    encoding='utf-8')
    print(f'CARRIED: the ship gate of {gated.get("model_version") or gated_path} now stands on the refit '
          f'({refit.get("training_rows")} training rows against {gated.get("training_rows")}). '
          'Export with MODEL_VERSION set to the refit\'s own version.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
