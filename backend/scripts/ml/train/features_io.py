"""Where a feature pickle keeps its matrix X: inside, or in a .npy file beside it.

A very large X does not fit in memory next to the copies a fit makes, so prepare_features.py
can write it to its own file and record the name, shape and checksum in the pickle.
load_features returns the same dict either way.

Checks:  python test_features_io.py
"""
import hashlib
import os
import pickle
from pathlib import Path

import numpy as np

X_FILE_KEY = 'X_file'
X_SHAPE_KEY = 'X_shape'
X_SHA_KEY = 'X_sha256'

# BestTime filled some of its "live" answers from its own forecast, and those weeks are listed
# in services/labelQuarantine.json. Every pickle records which version of that list its labels
# were checked against, and load_features refuses one without a current stamp.
LABEL_TRUST_KEY = 'label_trust_stamp'
QUARANTINE_FILE = Path(__file__).resolve().parents[3] / 'services' / 'labelQuarantine.json'
QUARANTINE_ENV = 'FLOCK_ALLOW_QUARANTINED_LABELS'
REPETITION_ENV = 'FLOCK_ALLOW_REPEATING_LABELS'


class LabelTrustError(ValueError):
    """A pickle or replay whose labels did not meet the current check."""


def quarantine_sha256(path=QUARANTINE_FILE) -> str:
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def label_trust_stamp(record: dict, path=QUARANTINE_FILE) -> dict:
    """The stamp for a pickle, from check_label_trust's own record."""
    checked = ((record or {}).get('quarantine') or {}).get('quarantine_sha256')
    return {
        'quarantine_sha256': checked or quarantine_sha256(path),
        'quarantine_policy': ((record or {}).get('quarantine') or {}).get('policy'),
        'repetition_policy': ((record or {}).get('repetition') or {}).get('policy'),
    }


def _true(env, name) -> bool:
    return str(env.get(name, '')).strip().lower() == 'true'


def require_label_trust(data: dict, pickle_path, env=None, path=QUARANTINE_FILE) -> None:
    """Refuse a pickle whose labels did not meet the current check."""
    env = os.environ if env is None else env
    stamp = data.get(LABEL_TRUST_KEY)
    analysis = _true(env, QUARANTINE_ENV)
    if not isinstance(stamp, dict):
        if analysis:
            return
        raise LabelTrustError(
            f'{pickle_path} carries no label-trust stamp: it was prepared before the label quarantine '
            '(2026-11-27) and may hold readings the provider generated. Prepare it again from a fresh '
            f'export, or set {QUARANTINE_ENV}=true for an analysis that knows what it is reading.')
    if stamp.get('quarantine_sha256') != quarantine_sha256(path) and not analysis:
        raise LabelTrustError(
            f'{pickle_path} was checked against another version of labelQuarantine.json. Prepare it '
            f'again, or set {QUARANTINE_ENV}=true for an analysis.')
    if stamp.get('quarantine_policy') == 'admitted_for_analysis' and not analysis:
        raise LabelTrustError(
            f'{pickle_path} was prepared with quarantined readings admitted ({QUARANTINE_ENV}=true); '
            'set the same override to load it, and never ship what it trains.')
    if stamp.get('repetition_policy') == 'admitted_for_analysis' and not _true(env, REPETITION_ENV):
        raise LabelTrustError(
            f'{pickle_path} was prepared with repeating labels admitted ({REPETITION_ENV}=true); '
            'set the same override to load it, and never ship what it trains.')


def x_file_for(pickle_path) -> Path:
    """features_train.pkl -> features_train.X.npy, in the same folder."""
    p = Path(pickle_path)
    return p.with_name(p.stem + '.X.npy')


def open_x_memmap(pickle_path, n_rows: int, n_features: int):
    """A writable map for X beside the pickle. Returns (path, array); call finish_x when every
    row is written.
    """
    path = x_file_for(pickle_path)
    arr = np.lib.format.open_memmap(path, mode='w+', dtype=np.float32,
                                    shape=(int(n_rows), int(n_features)), fortran_order=True)
    return path, arr


def sha256_file(path, chunk: int = 1 << 24) -> str:
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        while True:
            block = f.read(chunk)
            if not block:
                break
            h.update(block)
    return h.hexdigest()


def finish_x(pickle_path, arr) -> dict:
    """Flush the map and return the keys that stand in for X in the pickle.

    On Windows the file stays locked until every reference to `arr` is gone.
    """
    arr.flush()
    path = x_file_for(pickle_path)
    shape = [int(arr.shape[0]), int(arr.shape[1])]
    return {X_FILE_KEY: path.name, X_SHAPE_KEY: shape, X_SHA_KEY: sha256_file(path)}


def gated_label_trust_problems(gated_meta: dict, path=QUARANTINE_FILE) -> list:
    """Why a verdict may not be carried onto a final refit: the labels it was measured on did
    not meet the current check.
    """
    trust = ((gated_meta or {}).get('corpus_contract') or {}).get('label_trust')
    if not isinstance(trust, dict) or not trust:
        return ['the gated run carries no label_trust record: it was prepared before the label quarantine '
                '(2026-11-27) and its verdict may rest on readings the provider generated']
    q, r = trust.get('quarantine') or {}, trust.get('repetition') or {}
    out = []
    if q.get('quarantine_sha256') != quarantine_sha256(path):
        out.append('the gated run was checked against another version of labelQuarantine.json')
    if q.get('policy') == 'admitted_for_analysis':
        out.append('the gated run admitted quarantined labels (FLOCK_ALLOW_QUARANTINED_LABELS=true)')
    if r.get('policy') == 'admitted_for_analysis':
        out.append('the gated run admitted repeating labels (FLOCK_ALLOW_REPEATING_LABELS=true)')
    return out


REPLAY_STAMP_SUFFIX = '.label-trust.json'


def require_replay_stamp(replay_path, env=None, path=QUARANTINE_FILE) -> None:
    """The same rule for a rows file from bandEval.js (services/labelQuarantine.js
    requireReplayStamp).
    """
    import json
    env = os.environ if env is None else env
    if _true(env, QUARANTINE_ENV):
        return
    stamp_path = Path(str(replay_path) + REPLAY_STAMP_SUFFIX)
    try:
        stamp = json.loads(stamp_path.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        raise LabelTrustError(
            f'{replay_path} has no readable {stamp_path.name} beside it: it was scored before the label '
            'quarantine (2026-11-27) and may score readings the provider generated. Score it again with '
            f'bandEval.js --rows-out, or set {QUARANTINE_ENV}=true for an analysis.')
    if not isinstance(stamp, dict) or stamp.get('quarantine_sha256') != quarantine_sha256(path):
        raise LabelTrustError(f'{replay_path} was scored under another version of labelQuarantine.json. '
                         'Score it again with bandEval.js --rows-out.')
    if stamp.get('replay_sha256') != quarantine_sha256(replay_path):
        raise LabelTrustError(f'{replay_path} is not the replay its stamp certifies (its SHA-256 differs). '
                         'Score it again with bandEval.js --rows-out.')


def load_features(pickle_path, mmap: bool = True, verify: bool = False, require_trust: bool = True) -> dict:
    """The pickle's dict, with data['X'] always there.

    An X in its own file is mapped read-only, or loaded when mmap=False. verify=True also
    compares its checksum, which reads the whole file.
    """
    with open(pickle_path, 'rb') as f:
        data = pickle.load(f)
    # require_trust=False is for tests that build a pickle by hand.
    if require_trust:
        require_label_trust(data, pickle_path)
    if X_FILE_KEY not in data:
        return data
    if 'X' in data:
        raise ValueError(f'{pickle_path} holds X inline AND names {data[X_FILE_KEY]}; one or the other.')
    path = Path(pickle_path).with_name(data[X_FILE_KEY])
    if not path.exists():
        raise FileNotFoundError(f'{pickle_path} keeps X in {path.name}, which is not beside it.')
    if verify:
        got = sha256_file(path)
        if got != data[X_SHA_KEY]:
            raise ValueError(f'{path.name} SHA-256 {got} is not the {data[X_SHA_KEY]} the pickle records.')
    X = np.load(path, mmap_mode='r' if mmap else None)
    if list(X.shape) != list(data[X_SHAPE_KEY]):
        raise ValueError(f'{path.name} has shape {list(X.shape)}, the pickle records {data[X_SHAPE_KEY]}.')
    if X.dtype != np.float32 or not X.flags.f_contiguous:
        raise ValueError(f'{path.name} must be float32 in Fortran order (got {X.dtype}, '
                         f'f_contiguous={X.flags.f_contiguous}).')
    out = dict(data)
    out['X'] = X
    return out


def x_is_external(data: dict) -> bool:
    return isinstance(data.get('X'), np.memmap) or X_FILE_KEY in data
