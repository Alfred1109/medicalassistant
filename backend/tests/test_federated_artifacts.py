import os
import stat
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest

from app.federated import artifacts


def test_signed_artifact_uses_canonical_body_and_verifies_with_public_key():
    public, private = artifacts.signing_keypair()
    original = {"研究": ["测试"], "round": 1}
    envelope = artifacts.sign(private, original)
    assert envelope == artifacts.sign(private, {"round": 1, "研究": ["测试"]})
    assert artifacts.digest(original) == artifacts.digest({"round": 1, "研究": ["测试"]})
    assert artifacts.verify(public, envelope) == original
    original["研究"].append("changed")
    assert artifacts.verify(public, envelope)["研究"] == ["测试"]

    unrelated, _ = artifacts.signing_keypair()
    with pytest.raises(ValueError, match="signature verification failed"):
        artifacts.verify(unrelated, envelope)
    with pytest.raises(ValueError, match="signature verification failed"):
        artifacts.verify(public, {**envelope, "body": original})
    with pytest.raises(ValueError, match="invalid signed artifact"):
        artifacts.verify(public, {**envelope, "unexpected": True})
    with pytest.raises(ValueError, match="invalid artifact key or signature"):
        artifacts.verify(public, {**envelope, "signature": envelope["signature"][:-1] + "*"})


def test_dataset_commitment_uses_center_secret_and_manifest_scope():
    _, private = artifacts.signing_keypair()
    _, another_private = artifacts.signing_keypair()

    def commitment(signing_key, manifest, center):
        hasher = artifacts.dataset_hasher(signing_key, manifest, center)
        hasher.update(b"same validated rows")
        return hasher.hexdigest()

    expected = commitment(private, "0" * 64, "center-a")
    assert commitment(private, "0" * 64, "center-a") == expected
    assert commitment(private, "1" * 64, "center-a") != expected
    assert commitment(private, "0" * 64, "center-b") != expected
    assert commitment(another_private, "0" * 64, "center-a") != expected
    with pytest.raises(ValueError, match="invalid dataset commitment scope"):
        commitment(private, "z" * 64, "center-a")


@pytest.mark.parametrize("file_bytes", [
    b'{"body":{"round":1,"round":2}}', b'{"number":NaN}', b'{"number":1e9999}', b'{"word":"\xff"}',
])
def test_read_json_rejects_duplicate_keys_nonfinite_numbers_and_invalid_utf8(tmp_path, file_bytes):
    path = tmp_path / "bad.json"
    path.write_bytes(file_bytes)
    with pytest.raises(ValueError):
        artifacts.read_json(path)


def test_canonical_json_rejects_ambiguous_keys_and_nonfinite_numbers():
    for invalid in ({1: "number key"}, {"nested": [{0: "", "0": ""}]}, {"value": float("inf")}):
        with pytest.raises(ValueError):
            artifacts.digest(invalid)


def test_size_limit_and_non_regular_paths_are_rejected(tmp_path, monkeypatch):
    monkeypatch.setattr(artifacts, "MAX_ARTIFACT_BYTES", 32)
    path = tmp_path / "artifact.json"
    with pytest.raises(ValueError, match="size limit"):
        artifacts.write_json(path, {"value": "oversized" * 8})
    assert not path.exists()
    path.write_bytes(b" " * 33)
    with pytest.raises(ValueError, match="size limit"):
        artifacts.read_json(path)

    fifo = tmp_path / "input.fifo"
    os.mkfifo(fifo)
    with pytest.raises(ValueError, match="regular file"):
        artifacts.read_json(fifo)


def test_atomic_publication_lets_only_one_racing_writer_create_private_file(tmp_path):
    path = tmp_path / "private-key.json"
    barrier = Barrier(2)

    def publish(index):
        barrier.wait(timeout=5)
        try:
            artifacts.write_json(path, {"writer": index}, private=True)
        except FileExistsError:
            return None
        return index

    with ThreadPoolExecutor(max_workers=2) as pool:
        winners = [index for index in pool.map(publish, [1, 2]) if index is not None]

    assert len(winners) == 1
    assert artifacts.read_json(path) == {"writer": winners[0]}
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert list(tmp_path.iterdir()) == [path]
