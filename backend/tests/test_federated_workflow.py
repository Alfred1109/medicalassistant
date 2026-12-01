"""Exercise the federation CLI in independent processes on one local host."""

import csv
import json
import math
import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from time import perf_counter

import pytest

pytest.importorskip("phe", reason="install requirements-federated.txt to run the encrypted workflow")
pytest.importorskip("cryptography", reason="install requirements-federated.txt to run the signed workflow")

from app.federated import artifacts

BACKEND = Path(__file__).resolve().parents[1]
RATE = 0.7


def run_role(cwd, *args, failure=False):
    result = subprocess.run(
        [sys.executable, "-m", "scripts.federated", *(str(arg) for arg in args)],
        cwd=cwd, env={**os.environ, "PYTHONPATH": str(BACKEND)}, capture_output=True,
        text=True, timeout=60,
    )
    if failure:
        assert result.returncode == 1, result.stderr or result.stdout
        assert result.stderr.startswith("federated: "), result.stderr
        if isinstance(failure, str):
            assert failure in result.stderr, result.stderr
    else:
        assert result.returncode == 0, result.stderr
    return result.stdout.strip()


def write_csv(path, rows):
    with path.open("w", encoding="utf-8", newline="") as file:
        writer = csv.writer(file)
        writer.writerow(["feature_x", "feature_y", "target"])
        writer.writerows(rows)


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))


def centralized_step(rows, weights):
    scores = [weights[0] + weights[1] * x + weights[2] * y for x, y, _ in rows]
    residuals = [1 / (1 + math.exp(-score)) - label for score, (_, _, label) in zip(scores, rows)]
    design = [(1, x, y) for x, y, _ in rows]
    gradients = [math.fsum(residual * features[i] for residual, features in zip(residuals, design))
                 for i in range(len(weights))]
    correct = sum((score >= 0) == bool(label) for score, (_, _, label) in zip(scores, rows))
    return [weight - RATE * gradient / len(rows) for weight, gradient in zip(weights, gradients)], correct


def test_signed_multiround_federation_cli(tmp_path, record_testsuite_property):
    authority, coordinator, custodian, east, west = [
        tmp_path / role for role in ("authority", "coordinator", "custodian", "east", "west")
    ]
    for directory in (authority, coordinator, custodian, east, west):
        directory.mkdir(mode=0o700)
    for directory in (authority, east, west):
        run_role(directory, "identity", "--key", "secret.json")
        run_role(directory, "public", "--key", "secret.json", "--out", "public.json")
        assert (directory / "secret.json").stat().st_mode & 0o077 == 0
    authority_public = authority / "public.json"
    manifest = authority / "manifest.json"
    public = custodian / "public.json"
    run_role(custodian, "vault-init", "--vault", "vault.sqlite", "--authority", authority_public,
             "--out", public)
    assert (custodian / "vault.sqlite").stat().st_mode & 0o077 == 0
    expires = (datetime.now(UTC) + timedelta(days=1)).isoformat()
    def authorize(task, custodian_public, rounds, *, allow_evaluation=False):
        evaluation = ["--allow-evaluation"] if allow_evaluation else []
        run_role(authority, "authorize", "--key", "secret.json", "--task", task.stem,
                 "--features", "feature_x", "feature_y", "--label", "target",
                 "--center", f"east={east / 'public.json'}", "--center", f"west={west / 'public.json'}",
                 "--custodian", custodian_public, "--min-rows", "10", "--rounds", rounds, "--rate", RATE,
                 "--expires-at", expires, "--out", task, *evaluation)

    authorize(manifest, public, 2, allow_evaluation=True)
    fingerprint = run_role(authority, "fingerprint", "--manifest", manifest)
    assert len(fingerprint) == 64

    # Different site sizes and class balances catch accidental equal-site weighting.
    east_rows = [(x, 0.25 if i % 2 else -0.25, int(x > 0)) for i, x in enumerate([-0.8, 0.5, 0.9] * 6)]
    west_rows = [(x, -0.25 if i % 2 else 0.25, int(x > 0)) for i, x in enumerate([-1, -0.6, 0.7] * 8)]
    write_csv(east / "local.csv", east_rows)
    write_csv(west / "local.csv", west_rows)
    write_csv(east / "small.csv", east_rows[:3])
    write_csv(east / "changed.csv", [(-0.85, -0.25, 0), *east_rows[1:]])
    east_holdout = [(-0.45, 0.15, 0), (0.2, -0.15, 1), (0.55, 0.15, 0)] * 4
    west_holdout = [(-0.75, -0.15, 0), (0.65, 0.15, 1)] * 7
    write_csv(east / "holdout.csv", east_holdout)
    write_csv(west / "holdout.csv", west_holdout)
    all_rows = east_rows + west_rows

    def contribute(site, output, previous=None, *, data="local.csv", approval=fingerprint, task=manifest,
                   command="train", failure=False):
        path = site / output
        prior = ["--previous", previous] if previous is not None else []
        run_role(site, command, "--key", "secret.json", "--authority", authority_public,
                 "--manifest", task, "--center", site.name, "--data", data,
                 "--approve-manifest", approval, "--out", path, *prior, failure=failure)
        assert path.exists() != failure
        return path

    def evaluate(site, output, previous, *, failure=False):
        return contribute(site, output, previous, data="holdout.csv", command="evaluate", failure=failure)

    def combine(inputs, output, previous=None, *, task=manifest, failure=False):
        path = coordinator / output
        prior = ["--previous", previous] if previous is not None else []
        run_role(coordinator, "aggregate", "--manifest", task, "--authority", authority_public,
                 "--inputs", *inputs, "--out", path, *prior, failure=failure)
        assert path.exists() != failure
        return path

    def release(bundle, output, previous=None, *, task=manifest, vault="vault.sqlite", failure=False):
        path = custodian / output
        prior = ["--previous", previous] if previous is not None else []
        run_role(custodian, "release", "--vault", vault, "--manifest", task,
                 "--bundle", bundle, "--out", path, *prior, failure=failure)
        assert path.exists() != failure
        return path

    contribute(east, "wrong-approval.json", approval="0" * 64, failure=True)
    contribute(east, "subminimum.json", data="small.csv", failure=True)
    started = perf_counter()
    east_first = contribute(east, "round1.json")
    combine([east_first], "offline.json", failure=True)
    combine([east_first, east_first], "duplicate-center.json", failure=True)
    west_first = contribute(west, "round1.json")
    bundle = combine([east_first, west_first], "round1.json")
    update = load(east_first)["body"]
    assert set(update) == {"kind", "context", "center", "vector", "dataset"}
    assert len(update["dataset"]) == 64
    assert len(update["vector"]) == 5
    assert all(isinstance(ciphertext, str) and ciphertext.isdecimal() for ciphertext in update["vector"])
    tampered = load(east_first)
    signature = tampered["signature"]
    tampered["signature"] = ("B" if signature[0] == "A" else "A") + signature[1:]
    tampered_path = coordinator / "tampered.json"
    tampered_path.write_text(json.dumps(tampered), encoding="utf-8")
    combine([tampered_path, west_first], "tampered-output.json", failure=True)
    impostor_path = coordinator / "impostor.json"
    false_update = artifacts.sign(load(west / "secret.json")["private"], load(east_first)["body"])
    impostor_path.write_text(json.dumps(false_update), encoding="utf-8")
    combine([impostor_path, west_first], "impostor-output.json", failure=True)
    false_bundle = load(bundle)
    assert set(false_bundle) == {"context", "contributions", "aggregate"}
    false_bundle["aggregate"][0] = "1"
    false_bundle_path = coordinator / "changed-aggregate.json"
    false_bundle_path.write_text(json.dumps(false_bundle), encoding="utf-8")
    release(false_bundle_path, "invalid-aggregate.json", failure=True)
    with ThreadPoolExecutor(max_workers=2) as roles:
        first_release = roles.submit(release, bundle, "round1.json")
        second_release = roles.submit(release, bundle, "round1-concurrent.json")
        first = first_release.result()
        assert load(second_release.result()) == load(first)
    assert load(release(bundle, "round1-recovered.json")) == load(first)
    assert release(bundle, "round1.json") == first

    # Fresh randomness creates a different authorized bundle for the already committed round.
    east_fork = contribute(east, "round1-fork.json")
    fork = combine([east_fork, west_first], "fork.json")
    assert load(fork) != load(bundle)
    release(fork, "fork-release.json", failure=True)

    evaluate(east, "premature-evaluation.json", first, failure="wrong phase")
    east_second = contribute(east, "round2.json", first)
    west_second = contribute(west, "round2.json", first)
    assert load(east_second)["body"]["dataset"] == update["dataset"]
    combine([east_first, west_second], "replay.json", first, failure=True)
    changed_update = contribute(east, "changed-round2.json", first, data="changed.csv")
    assert load(changed_update)["body"]["dataset"] != update["dataset"]
    changed_bundle = combine([changed_update, west_second], "changed-round2.json", first)
    release(changed_bundle, "changed-round2.json", first, failure="training dataset changed")
    second_bundle = combine([west_second, east_second], "round2.json", first)
    second = release(second_bundle, "round2.json", first)
    elapsed = perf_counter() - started

    expected_weights = [0.0, 0.0, 0.0]
    results = []
    for round_number, round_file in enumerate((first, second), start=1):
        expected_weights, correct = centralized_step(all_rows, expected_weights)
        result = load(round_file)["body"]
        assert result["kind"] == "federated-result-v1"
        assert result["context"]["round"] == round_number
        assert result["n"] == len(all_rows)
        assert result["correct"] == correct
        assert result["weights"] == pytest.approx(expected_weights, abs=2e-7, rel=0)
        max_error = max(abs(a - b) for a, b in zip(result["weights"], expected_weights, strict=True))
        results.append({"round": round_number, "weights": result["weights"], "rows": result["n"],
                        "correct": result["correct"], "max_abs_weight_error": max_error})

    record_testsuite_property("federated_elapsed_seconds", round(elapsed, 3))
    record_testsuite_property("federated_plaintext_comparison", json.dumps(results))

    evaluate_start = perf_counter()
    east_evaluation = evaluate(east, "heldout.json", second)
    west_evaluation = evaluate(west, "heldout.json", second)
    assert len(load(east_evaluation)["body"]["vector"]) == 2
    reused = contribute(east, "reused-training.json", second, command="evaluate")
    assert load(reused)["body"]["dataset"] == update["dataset"]
    reused_bundle = combine([reused, west_evaluation], "reused-training.json", second)
    release(reused_bundle, "reused-training.json", second, failure="evaluation dataset must differ")
    evaluation_bundle = combine([east_evaluation, west_evaluation], "heldout.json", second)
    final_eval = load(release(evaluation_bundle, "heldout.json", second))["body"]
    all_holdout = east_holdout + west_holdout
    _, expected_correct = centralized_step(all_holdout, expected_weights)
    assert final_eval["kind"] == "federated-evaluation-v1"
    assert final_eval["context"]["round"] == 3
    assert final_eval["context"]["parent"] == artifacts.digest(load(second))
    assert set(final_eval) == {"kind", "context", "n", "correct"}
    assert (final_eval["n"], final_eval["correct"]) == (len(all_holdout), expected_correct) == (26, 22)
    record_testsuite_property("federated_heldout_evaluation", json.dumps({
        "rows": final_eval["n"], "correct": final_eval["correct"],
        "elapsed_seconds": round(perf_counter() - evaluate_start, 3),
    }))

    east_evaluation_fork = evaluate(east, "heldout-fork.json", second)
    evaluation_fork = combine([east_evaluation_fork, west_evaluation], "heldout-fork.json", second)
    release(evaluation_fork, "heldout-fork.json", second, failure=True)
    evaluate(east, "second-evaluation.json", custodian / "heldout.json", failure=True)
    run_role(custodian, "revoke", "--vault", "vault.sqlite")
    release(evaluation_bundle, "revoked.json", second, failure=True)

    disabled_public = custodian / "disabled-public.json"
    disabled_vault = "disabled.sqlite"
    run_role(custodian, "vault-init", "--vault", disabled_vault, "--authority", authority_public,
             "--out", disabled_public)
    disabled_task = authority / "training_only.json"
    authorize(disabled_task, disabled_public, 1)
    approval = run_role(authority, "fingerprint", "--manifest", disabled_task)
    updates = [contribute(site, "training-only.json", task=disabled_task, approval=approval) for site in (east, west)]
    disabled_bundle = combine(updates, "training-only.json", task=disabled_task)
    final_model = release(disabled_bundle, "training-only.json", task=disabled_task, vault=disabled_vault)
    contribute(east, "disabled-evaluation.json", final_model, command="evaluate", data="holdout.csv",
               task=disabled_task, approval=approval, failure="all authorized rounds have completed")
