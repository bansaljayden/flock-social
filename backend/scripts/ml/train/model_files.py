"""Which file holds the model, and how to read it.

A models folder has crowd_model.onnx, or only crowd_model.onnx.gz when the plain file is over
GitHub's 100 MB limit. The plain one wins when both are there, as in services/mlPredictor.js.
"""
from __future__ import annotations

import gzip
import hashlib
import io
from pathlib import Path

ONNX_NAME = 'crowd_model.onnx'
GZ_NAME = ONNX_NAME + '.gz'


def gzip_bytes(raw: bytes) -> bytes:
    """The same input always gives the same bytes."""
    buf = io.BytesIO()
    with gzip.GzipFile(filename='', mode='wb', fileobj=buf, compresslevel=9, mtime=0) as f:
        f.write(raw)
    return buf.getvalue()


def gunzip_bytes(data: bytes) -> bytes:
    """gzip checks the length and checksum itself."""
    return gzip.decompress(data)


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def onnx_file(models_dir) -> Path | None:
    """The plain file, else the .gz, else None."""
    d = Path(models_dir)
    for name in (ONNX_NAME, GZ_NAME):
        if (d / name).exists():
            return d / name
    return None


def has_onnx(models_dir) -> bool:
    return onnx_file(models_dir) is not None


def session_source(path):
    """What onnxruntime takes: the path of a plain file, or the unpacked bytes."""
    p = Path(path)
    if p.suffix == '.gz':
        return gunzip_bytes(p.read_bytes())
    return str(p)
