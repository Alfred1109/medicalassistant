import json
import os
import time
from stat import S_IMODE

import pytest

pytest.importorskip("phe", reason="install requirements-federated.txt to run the federation CLI")
pytest.importorskip("cryptography", reason="install requirements-federated.txt to run the federation CLI")

from app.federated import artifacts, protocol
from scripts.federated import main


def test_identity_export_preserves_key_and_rejects_unsafe_files(tmp_path, capsys):
    identity = tmp_path / "signing.json"
    public_file = tmp_path / "public.json"
    assert main(["identity", "--key", str(identity)]) == 0
    assert S_IMODE(identity.stat().st_mode) == 0o600
    keys = artifacts.read_json(identity, private=True)
    assert main(["identity", "--key", str(identity)]) == 1
    assert artifacts.read_json(identity, private=True) == keys
    assert main(["public", "--key", str(identity), "--out", str(public_file)]) == 0
    assert artifacts.read_json(public_file) == {"public": keys["public"]}
    assert keys["private"] not in capsys.readouterr().err

    link = tmp_path / "link.json"
    link.symlink_to(identity)
    blocked = tmp_path / "blocked.json"
    assert main(["public", "--key", str(link), "--out", str(blocked)]) == 1
    os.chmod(identity, 0o640)
    assert main(["public", "--key", str(identity), "--out", str(blocked)]) == 1
    assert not blocked.exists()
    assert keys["private"] not in capsys.readouterr().err


@pytest.mark.parametrize("command", ["train", "evaluate"])
def test_center_checks_local_approval_before_opening_inputs(tmp_path, capsys, command):
    manifest = tmp_path / "manifest.json"
    artifact = {"body": {"task": "local-test"}, "signature": "test-signature"}
    artifacts.write_json(manifest, artifact)
    assert main(["fingerprint", "--manifest", str(manifest)]) == 0
    assert capsys.readouterr().out.strip() == artifacts.digest(artifact)
    missing = str(tmp_path / "missing")
    assert main([
        command, "--manifest", str(manifest), "--approve-manifest", "0" * 64,
        "--key", missing, "--authority", missing, "--data", missing,
        "--center", "alpha", "--out", missing,
    ]) == 1
    assert "local approval" in capsys.readouterr().err


@pytest.fixture
def archived_results():
    authority_public, authority_private = artifacts.signing_keypair()
    signing_public, signing_private = artifacts.signing_keypair()
    centers = {name: artifacts.signing_keypair()[0] for name in ("first", "second")}
    custodian = {"signing": signing_public, "encryption": {"n": str((1 << 3071) + 1)}}

    def build(allow_evaluation):
        manifest = protocol.make_manifest(
            "archived-test", ["x"], "target", centers, custodian, 2, 2, 0.5,
            int(time.time()) + 60, authority_private, allow_evaluation=allow_evaluation,
        )
        manifest_hash = artifacts.digest(manifest)
        chain = []
        for number in range(1, 4):
            parent = artifacts.digest(chain[-1]) if chain else None
            body = {"kind": protocol.RESULT, "context": {"manifest": manifest_hash, "round": number, "parent": parent},
                    "weights": [0.0, number / 10], "n": 4, "correct": 3}
            if number == 3:
                body.update(kind=protocol.EVALUATION, n=6, correct=5)
                body.pop("weights")
            chain.append(artifacts.sign(signing_private, body))
        return manifest, chain

    return authority_public, signing_private, build


def test_verify_results_cli_accepts_expired_history_and_reports_verified_prefix(tmp_path, monkeypatch, capsys, archived_results):
    authority_public, _, build = archived_results
    manifest, chain = build(True)
    monkeypatch.setattr(protocol.time, "time", lambda: manifest["body"]["expires_at"] + 3600)
    manifest_file = tmp_path / "manifest.json"
    authority_file = tmp_path / "authority.json"
    artifacts.write_json(manifest_file, manifest)
    artifacts.write_json(authority_file, {"public": authority_public})
    receipt_files = [tmp_path / f"receipt-{index}.json" for index in range(len(chain))]
    for path, receipt in zip(receipt_files, chain):
        artifacts.write_json(path, receipt)
    command = ["verify-results", "--manifest", str(manifest_file), "--authority", str(authority_file), "--receipts"]
    assert main([*command, *(str(path) for path in receipt_files[:2])]) == 0
    assert json.loads(capsys.readouterr().out) == {
        "task_id": "archived-test", "kind": protocol.RESULT, "round": 2,
        "complete": False, "n": 4, "correct": 3,
    }
    assert main([*command, *(str(path) for path in receipt_files)]) == 0
    assert json.loads(capsys.readouterr().out) == {
        "task_id": "archived-test", "kind": protocol.EVALUATION, "round": 3,
        "complete": True, "n": 6, "correct": 5,
    }
    assert main([*command, *(str(path) for path in receipt_files[1:])]) == 1
    capture = capsys.readouterr()
    assert "predecessor" in capture.err
    assert not capture.out


def test_verify_results_rejects_tampering_invalid_signed_models_and_unauthorized_evaluation(archived_results):
    authority_public, signing_private, build = archived_results
    manifest, chain = build(True)
    bad_parent = {**chain[1]["body"], "context": {**chain[1]["body"]["context"], "parent": "0" * 64}}
    signed_bad = {
        "predecessor": bad_parent,
        "counts": {**chain[1]["body"], "correct": 5},
        "sample count changed": {**chain[1]["body"], "n": 5},
        "model": {**chain[1]["body"], "weights": [0.25]},
        "kind": {**chain[1]["body"], "kind": protocol.EVALUATION},
    }
    for message, body in signed_bad.items():
        with pytest.raises(ValueError, match=message):
            protocol.verify_results(manifest, authority_public, [chain[0], artifacts.sign(signing_private, body)])
    tampered = {**chain[1], "body": {**chain[1]["body"], "correct": 0}}
    with pytest.raises(ValueError, match="signature verification failed"):
        protocol.verify_results(manifest, authority_public, [chain[0], tampered])
    _, wrong_key = artifacts.signing_keypair()
    with pytest.raises(ValueError, match="signature verification failed"):
        protocol.verify_results(manifest, artifacts.public_from_private(wrong_key), chain)
    with pytest.raises(ValueError, match="exceeds authorized rounds"):
        protocol.verify_results(manifest, authority_public, [*chain, chain[-1]])

    no_evaluation, training_only = build(False)
    assert protocol.verify_results(no_evaluation, authority_public, training_only[:2])["complete"]
    with pytest.raises(ValueError, match="exceeds authorized rounds"):
        protocol.verify_results(no_evaluation, authority_public, training_only)
