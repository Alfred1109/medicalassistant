import shutil
import stat
import time
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from types import SimpleNamespace

import pytest

pytest.importorskip("phe")

from app.federated import artifacts, he, protocol, vault


@pytest.fixture(scope="module")
def paillier_keys():
    return he.keypair()


@pytest.fixture
def task(tmp_path, monkeypatch, paillier_keys):
    monkeypatch.setattr(he, "keypair", lambda: paillier_keys)
    authority_public, authority_private = artifacts.signing_keypair()
    first_public, first_private = artifacts.signing_keypair()
    second_public, second_private = artifacts.signing_keypair()
    centers = {"first": first_public, "second": second_public}
    path = tmp_path / "vault.sqlite3"
    custodian = vault.initialize(path, authority_public)
    expires = int(time.time()) + 600

    def manifest(task_id, rounds=3, **options):
        return protocol.make_manifest(
            task_id, ["x"], "target", centers, custodian, 2, rounds, 0.5, expires, authority_private,
            **options,
        )

    data = tmp_path / "center.csv"
    data.write_text("x,target\n-1,0\n1,1\n", encoding="utf-8")
    holdout = tmp_path / "holdout.csv"
    holdout.write_text("x,target\n-0.5,0\n0.5,1\n", encoding="utf-8")

    def bundle(spec, previous=None, *, evaluate=False, first_source=None):
        source = holdout if evaluate else data
        local_update = protocol.evaluate if evaluate else protocol.contribute
        first = local_update(spec, authority_public, previous, "first", first_private, first_source or source)
        second = local_update(spec, authority_public, previous, "second", second_private, source)
        return protocol.combine(spec, authority_public, previous, [first, second])

    return SimpleNamespace(path=path, custodian=custodian, manifest=manifest, bundle=bundle, expires=expires,
                           training_data=data, holdout_data=holdout)


def test_vault_releases_verified_aggregate_and_retries_after_reopen(task):
    manifest = task.manifest("trial")
    bundle = task.bundle(manifest)
    empty_snapshot = task.path.with_name("empty-snapshot.sqlite3")
    shutil.copy2(task.path, empty_snapshot)
    result = vault.release(task.path, manifest, None, bundle)
    body = artifacts.verify(task.custodian["signing"], result)
    assert set(body) == {"kind", "context", "weights", "n", "correct"}
    assert body["weights"] == [0, 0.25]
    assert (body["n"], body["correct"]) == (4, 2)
    assert body["context"] == bundle["context"]
    assert vault.public_info(task.path) == task.custodian
    assert stat.S_IMODE(task.path.stat().st_mode) == 0o600
    assert vault.release(task.path, manifest, None, bundle) == result

    other = task.manifest("separate-trial")
    with pytest.raises(ValueError, match="sealed to a different task"):
        vault.release(task.path, other, None, {})
    with pytest.raises(ValueError, match="different bundle"):
        vault.release(task.path, manifest, None, task.bundle(manifest))

    next_bundle = task.bundle(manifest, result)
    with pytest.raises(ValueError, match="predecessor does not match"):
        vault.release(empty_snapshot, manifest, result, next_bundle)
    next_result = vault.release(task.path, manifest, result, next_bundle)
    assert artifacts.verify(task.custodian["signing"], next_result)["correct"] == 4
    assert vault.release(task.path, manifest, None, bundle) == result


def test_tampered_or_partial_aggregate_never_reaches_decrypt(task, monkeypatch):
    manifest = task.manifest("trial")
    bundle = task.bundle(manifest)

    def reject_decryption(*args, **kwargs):
        pytest.fail("unverified ciphertext reached decryption")

    monkeypatch.setattr(he, "decrypt_vector", reject_decryption)
    single_vector = bundle["contributions"][0]["body"]["vector"]
    with pytest.raises(ValueError, match="does not match the verified"):
        vault.release(task.path, manifest, None, {**bundle, "aggregate": single_vector})
    with pytest.raises(ValueError, match="exactly once"):
        vault.release(task.path, manifest, None, {**bundle, "contributions": bundle["contributions"][:1]})


def test_racing_alternative_bundles_publish_exactly_one_result(task):
    manifest = task.manifest("trial")
    competing = [task.bundle(manifest), task.bundle(manifest)]
    barrier = Barrier(2)

    def do_release(bundle):
        barrier.wait(timeout=5)
        try:
            return vault.release(task.path, manifest, None, bundle)
        except ValueError as error:
            assert "different bundle" in str(error)
            return None

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(do_release, competing))

    assert sum(result is not None for result in results) == 1
    winner = next(index for index, result in enumerate(results) if result is not None)
    assert vault.release(task.path, manifest, None, competing[winner]) == results[winner]


def test_final_holdout_releases_counts_without_a_new_model(task):
    manifest = task.manifest("with-holdout", rounds=1, allow_evaluation=True)
    training = vault.release(task.path, manifest, None, task.bundle(manifest))
    pending = task.bundle(manifest, training, evaluate=True)
    result = vault.release(task.path, manifest, training, pending)
    body = artifacts.verify(task.custodian["signing"], result)
    assert body == {"kind": protocol.EVALUATION, "context": pending["context"], "n": 4, "correct": 4}
    assert vault.release(task.path, manifest, training, pending) == result
    with pytest.raises(ValueError):
        task.bundle(manifest, result)


@pytest.mark.parametrize("evaluation", [False, True])
def test_changed_training_or_reused_evaluation_data_does_not_reach_decryption(task, monkeypatch, evaluation):
    manifest = task.manifest("trial", rounds=1 if evaluation else 2, allow_evaluation=evaluation)
    training = vault.release(task.path, manifest, None, task.bundle(manifest))
    wrong_data = task.training_data if evaluation else task.holdout_data
    bundle = task.bundle(manifest, training, evaluate=evaluation, first_source=wrong_data)

    def reject_decryption(*args, **kwargs):
        pytest.fail("an aggregate with incompatible dataset commitments reached decryption")

    monkeypatch.setattr(he, "decrypt_vector", reject_decryption)
    message = "evaluation dataset must differ" if evaluation else "training dataset changed"
    with pytest.raises(ValueError, match=message):
        vault.release(task.path, manifest, training, bundle)


def test_expiration_during_decryption_rolls_back_and_revocation_blocks_retry(task, monkeypatch):
    manifest = task.manifest("trial")
    bundle = task.bundle(manifest)
    observed = SimpleNamespace(now=task.expires - 1)
    original_decrypt = he.decrypt_vector

    def slow_decryption(*args):
        result = original_decrypt(*args)
        observed.now += 1
        return result

    with monkeypatch.context() as patch:
        patch.setattr(vault, "time", SimpleNamespace(time=lambda: observed.now))
        patch.setattr(he, "decrypt_vector", slow_decryption)
        with pytest.raises(ValueError, match="expired"):
            vault.release(task.path, manifest, None, bundle)
    another = task.manifest("after-rollback")
    next_bundle = task.bundle(another)
    vault.release(task.path, another, None, next_bundle)
    vault.revoke(task.path)
    with pytest.raises(ValueError, match="revoked"):
        vault.release(task.path, another, None, next_bundle)


def test_vault_rejects_existing_or_insecure_path(task):
    public, _ = artifacts.signing_keypair()
    with pytest.raises(FileExistsError):
        vault.initialize(task.path, public)
    alias = task.path.with_name("alias.sqlite3")
    alias.symlink_to(task.path)
    with pytest.raises(ValueError, match="private regular file"):
        vault.public_info(alias)
    task.path.chmod(0o644)
    with pytest.raises(ValueError, match="private regular file"):
        vault.public_info(task.path)


def test_round_cannot_publish_changed_total_for_fixed_training_cohort(task, monkeypatch):
    manifest = task.manifest("fixed-count", rounds=2)
    first = vault.release(task.path, manifest, None, task.bundle(manifest))
    second_bundle = task.bundle(manifest, first)
    decrypt = he.decrypt_vector

    def inconsistent_count(*args):
        n, *stats = decrypt(*args)
        return [n + 1, *stats]

    with monkeypatch.context() as patch:
        patch.setattr(he, "decrypt_vector", inconsistent_count)
        with pytest.raises(ValueError, match="sample count changed"):
            vault.release(task.path, manifest, first, second_bundle)
    assert vault.release(task.path, manifest, first, second_bundle)["body"]["n"] == first["body"]["n"]
