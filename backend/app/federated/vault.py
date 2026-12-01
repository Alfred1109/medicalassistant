"""Private custodian database and exactly-once aggregate release."""

import json
import os
import sqlite3
import stat
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

from . import artifacts, he, math_core, protocol


def _vault_path(path):
    target = Path(path).absolute()
    parent = target.parent.stat()
    if not stat.S_ISDIR(parent.st_mode) or parent.st_uid != os.geteuid() or parent.st_mode & 0o022:
        raise ValueError("vault directory must be owned by the operator and protected against other writers")
    return target


@contextmanager
def _connect(path):
    target = _vault_path(path)
    info = target.lstat()
    if (not stat.S_ISREG(info.st_mode) or stat.S_IMODE(info.st_mode) != 0o600
            or info.st_uid != os.geteuid()):
        raise ValueError("vault must be an operator-owned private regular file (0600)")
    try:
        connection = sqlite3.connect(target.as_uri() + "?mode=rw", uri=True, isolation_level=None, timeout=30)
        try:
            connection.row_factory = sqlite3.Row
            connection.execute("PRAGMA synchronous = FULL")
            yield connection
        finally:
            connection.close()
    except sqlite3.Error:
        raise ValueError("custodian vault database operation failed") from None


@contextmanager
def _transaction(path):
    with _connect(path) as connection:
        connection.execute("BEGIN IMMEDIATE")
        try:
            yield connection
            connection.commit()
        except BaseException:
            connection.rollback()
            raise


def initialize(path, authority_public: str) -> dict:
    """Create a new vault with a pinned authorization key and private keypair."""
    artifacts.validate_public_key(authority_public)
    target = _vault_path(path)
    signing_public, signing_private = artifacts.signing_keypair()
    encryption_public, encryption_private = he.keypair()
    public = {"signing": signing_public, "encryption": encryption_public}
    secrets = {"signing": signing_private, "encryption": encryption_private}
    with tempfile.TemporaryDirectory(prefix=".federated-vault-", dir=target.parent) as temporary:
        database = Path(temporary) / "vault.sqlite3"
        fd = os.open(database, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        try:
            os.fchmod(fd, 0o600)
        finally:
            os.close(fd)
        with _transaction(database) as connection:
            connection.execute("""
                CREATE TABLE vault (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    authority TEXT NOT NULL,
                    public TEXT NOT NULL,
                    secrets TEXT NOT NULL,
                    manifest TEXT,
                    revoked INTEGER NOT NULL DEFAULT 0
                )
            """)
            connection.execute("""
                CREATE TABLE releases (
                    round INTEGER PRIMARY KEY,
                    bundle TEXT NOT NULL,
                    result_hash TEXT NOT NULL,
                    result TEXT NOT NULL,
                    datasets TEXT NOT NULL
                )
            """)
            connection.execute(
                "INSERT INTO vault (id, authority, public, secrets) VALUES (1, ?, ?, ?)",
                (authority_public, json.dumps(public), json.dumps(secrets)),
            )
        os.link(database, target)
    directory = os.open(target.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)
    return public


def _state(connection):
    row = connection.execute("SELECT * FROM vault WHERE id = 1").fetchone()
    if row is None:
        raise ValueError("custodian vault is not initialized")
    return row


def public_info(path) -> dict:
    with _connect(path) as connection:
        return json.loads(_state(connection)["public"])


def revoke(path) -> None:
    with _transaction(path) as connection:
        _state(connection)
        connection.execute("UPDATE vault SET revoked = 1 WHERE id = 1")


def _require_current(spec):
    if time.time() >= spec["expires_at"]:
        raise ValueError("federated task has expired")


def _check_datasets(connection, datasets, *, evaluation):
    row = connection.execute("SELECT datasets FROM releases WHERE round = 1").fetchone()
    if row is None:
        raise ValueError("first-round dataset commitments are missing")
    trained = json.loads(row["datasets"])
    if not isinstance(trained, dict) or set(trained) != set(datasets):
        raise ValueError("first-round dataset commitments are invalid")
    if evaluation:
        if any(dataset == trained[center] for center, dataset in datasets.items()):
            raise ValueError("evaluation dataset must differ from each center's training dataset")
    elif datasets != trained:
        raise ValueError("training dataset changed since the first round")


def release(path, manifest, previous: dict | None, bundle) -> dict:
    """Sign a single result per round after independently rebuilding the ciphertext."""
    with _transaction(path) as connection:
        state = _state(connection)
        if state["revoked"]:
            raise ValueError("custodian vault is revoked")

        spec, context, weights = protocol.checked_round(manifest, state["authority"], previous)
        _require_current(spec)
        if spec["custodian"] != json.loads(state["public"]):
            raise ValueError("task custodian does not match this vault")
        manifest_hash = context["manifest"]
        if state["manifest"] is not None and state["manifest"] != manifest_hash:
            raise ValueError("custodian vault is sealed to a different task")

        number = context["round"]
        if number > 1:
            parent = connection.execute(
                "SELECT result_hash FROM releases WHERE round = ?", (number - 1,)
            ).fetchone()
            if parent is None or parent["result_hash"] != context["parent"]:
                raise ValueError("round predecessor does not match the vault receipt")

        bundle_hash = artifacts.digest(bundle)
        existing = connection.execute("SELECT bundle, result, datasets FROM releases WHERE round = ?", (number,)).fetchone()
        if existing is not None:
            if existing["bundle"] != bundle_hash:
                raise ValueError("round already released with a different bundle")
            _require_current(spec)
            return json.loads(existing["result"])

        if not isinstance(bundle, dict) or "contributions" not in bundle:
            raise ValueError("invalid federated aggregate bundle")
        checked = protocol.combine(manifest, state["authority"], previous, bundle["contributions"])
        if artifacts.digest(checked) != bundle_hash:
            raise ValueError("aggregate does not match the verified contributions")
        datasets = {update["body"]["center"]: update["body"]["dataset"] for update in checked["contributions"]}
        evaluation = number == spec["rounds"] + 1
        if number > 1:
            _check_datasets(connection, datasets, evaluation=evaluation)
        secrets = json.loads(state["secrets"])
        total, *vector = he.decrypt_vector(secrets["encryption"], checked["aggregate"])
        count = len(spec["centers"])
        if not count * spec["min_rows"] <= total <= count * math_core.MAX_ROWS:
            raise ValueError("aggregate row count is outside task bounds")
        if not evaluation and previous is not None and total != previous["body"]["n"]:
            raise ValueError("training sample count changed between rounds")
        if evaluation:
            if len(vector) != 1 or not 0 <= vector[0] <= total:
                raise ValueError("aggregate evaluation is outside task bounds")
            body = {"kind": protocol.EVALUATION, "context": context, "n": total, "correct": vector[0]}
        else:
            updated = math_core.next_weights(weights, total, vector, spec["scale"], spec["rate"])
            body = {"kind": protocol.RESULT, "context": context, "weights": updated,
                    "n": total, "correct": vector[-1]}
        result = artifacts.sign(secrets["signing"], body)
        connection.execute("UPDATE vault SET manifest = ? WHERE id = 1", (manifest_hash,))
        connection.execute(
            "INSERT INTO releases (round, bundle, result_hash, result, datasets) VALUES (?, ?, ?, ?, ?)",
            (number, bundle_hash, artifacts.digest(result), json.dumps(result), json.dumps(datasets)),
        )
        _require_current(spec)
        return result


def exchange_proof(path, manifest, op, payload):
    """Authenticate only custodian relay operations using this task's pinned authority."""
    if op not in {"state", "bundle", "receipt"}:
        raise ValueError("invalid custodian exchange operation")
    with _connect(path) as connection:
        row = _state(connection)
        spec = artifacts.verify(row["authority"], manifest)
        key = artifacts.digest(manifest)
        if (row["revoked"] or row["manifest"] not in (None, key)
                or spec.get("custodian") != json.loads(row["public"])):
            raise ValueError("unavailable vault for this task")
        _require_current(spec)
        return artifacts.sign(json.loads(row["secrets"])["signing"],
                              protocol.exchange_proof_body(key, "custodian", op, payload, int(time.time())))
