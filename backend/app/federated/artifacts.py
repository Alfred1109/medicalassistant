"""Canonical JSON, authenticated envelopes and atomic artifact publication."""

import base64
import binascii
import hashlib
import hmac
import json
import math
import os
import stat
import tempfile
from pathlib import Path

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey


MAX_ARTIFACT_BYTES = 8 * 1024 * 1024


def _json_bytes(value):
    def check_keys(item):
        if isinstance(item, dict):
            if any(not isinstance(key, str) for key in item):
                raise ValueError("artifact object keys must be strings")
            for child in item.values():
                check_keys(child)
        elif isinstance(item, (list, tuple)):
            for child in item:
                check_keys(child)

    try:
        check_keys(value)
        encoded = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True,
                             allow_nan=False).encode("ascii")
    except (TypeError, ValueError, RecursionError):
        raise ValueError("artifact must contain valid finite JSON") from None
    if len(encoded) > MAX_ARTIFACT_BYTES:
        raise ValueError("artifact exceeds size limit")
    return encoded


def digest(value) -> str:
    return hashlib.sha256(_json_bytes(value)).hexdigest()


def _encode(raw):
    return base64.b64encode(raw).decode("ascii")


def _decode(encoded, length):
    if not isinstance(encoded, str) or len(encoded) != 4 * ((length + 2) // 3):
        raise ValueError("invalid artifact key or signature")
    try:
        raw = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError):
        raise ValueError("invalid artifact key or signature") from None
    if len(raw) != length or _encode(raw) != encoded:
        raise ValueError("invalid artifact key or signature")
    return raw


def signing_keypair() -> tuple[str, str]:
    private = Ed25519PrivateKey.generate()
    public_bytes = private.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    private_bytes = private.private_bytes(serialization.Encoding.Raw, serialization.PrivateFormat.Raw,
                                          serialization.NoEncryption())
    return _encode(public_bytes), _encode(private_bytes)


def validate_public_key(public: str) -> None:
    Ed25519PublicKey.from_public_bytes(_decode(public, 32))


def public_from_private(private: str) -> str:
    key = Ed25519PrivateKey.from_private_bytes(_decode(private, 32))
    return _encode(key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw))


def dataset_hasher(private: str, manifest_hash: str, center_id: str) -> hmac.HMAC:
    """Commit to the approved rows using a key local to this center and task."""
    if (not isinstance(manifest_hash, str) or len(manifest_hash) != 64
            or any(character not in "0123456789abcdef" for character in manifest_hash)
            or not isinstance(center_id, str) or not 1 <= len(center_id) <= 80):
        raise ValueError("invalid dataset commitment scope")
    scope = _json_bytes({"manifest_sha256": manifest_hash, "center_id": center_id})
    key = hmac.digest(_decode(private, 32), b"rehabman/federated/dataset-key/v1\x00" + scope, "sha256")
    return hmac.new(key, b"rehabman/federated/dataset-rows/v1\x00", "sha256")


def sign(private: str, body: dict) -> dict:
    if not isinstance(body, dict):
        raise ValueError("artifact body must be an object")
    key = Ed25519PrivateKey.from_private_bytes(_decode(private, 32))
    payload = _json_bytes(body)
    return {"body": json.loads(payload), "signature": _encode(key.sign(payload))}


def verify(public: str, envelope) -> dict:
    if (not isinstance(envelope, dict) or set(envelope) != {"body", "signature"}
            or not isinstance(envelope["body"], dict)):
        raise ValueError("invalid signed artifact")
    key = Ed25519PublicKey.from_public_bytes(_decode(public, 32))
    signature = _decode(envelope["signature"], 64)
    payload = _json_bytes(envelope["body"])
    try:
        key.verify(signature, payload)
    except InvalidSignature:
        raise ValueError("artifact signature verification failed") from None
    return json.loads(payload)


def _unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate artifact object key")
        result[key] = value
    return result


def _finite_number(value):
    number = float(value)
    if not math.isfinite(number):
        raise ValueError("artifact numbers must be finite")
    return number


def read_json(path, *, private=False):
    flags = os.O_RDONLY | os.O_NONBLOCK
    if private:
        flags |= os.O_NOFOLLOW
    fd = os.open(path, flags)
    with os.fdopen(fd, "rb") as source:
        info = os.fstat(source.fileno())
        if not stat.S_ISREG(info.st_mode):
            raise ValueError("artifact must be a regular file")
        if private and (info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) & ~0o600):
            raise ValueError("signing key requires an owner-only regular file")
        if info.st_size > MAX_ARTIFACT_BYTES:
            raise ValueError("artifact exceeds size limit")
        data = source.read(MAX_ARTIFACT_BYTES + 1)
    if len(data) > MAX_ARTIFACT_BYTES:
        raise ValueError("artifact exceeds size limit")
    try:
        return json.loads(data.decode("utf-8"), object_pairs_hook=_unique_object,
                          parse_float=_finite_number, parse_constant=_finite_number)
    except (UnicodeError, json.JSONDecodeError, RecursionError):
        raise ValueError("artifact must contain valid UTF-8 JSON") from None


def write_json(path, value, private: bool = False):
    """Publish a complete artifact once, even when writers race."""
    target = Path(path)
    data = _json_bytes(value)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=target.parent, prefix=".federated-", delete=False) as stream:
            temporary = stream.name
            stream.write(data)
            stream.flush()
            if not private:
                os.fchmod(stream.fileno(), 0o644)
            os.fsync(stream.fileno())
        os.link(temporary, target)
    finally:
        if temporary is not None:
            os.unlink(temporary)
    directory = os.open(target.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)
