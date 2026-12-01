"""Signed task, model lineage and fixed-cohort encrypted logistic regression."""
import re
import time

from . import artifacts, he, math_core


TASK = "federated-logistic-v1"
RESULT = "federated-result-v1"
UPDATE = "federated-update-v1"
EVALUATION = "federated-evaluation-v1"
EVALUATION_UPDATE = "federated-evaluation-update-v1"
SCALE = 1_000_000
MAX_CENTERS = 32


def _identifier(value):
    return isinstance(value, str) and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}", value)


def _integer(value, low, high):
    return type(value) is int and low <= value <= high


def _validate_spec(s, *, historical=False):
    if set(s) != {"kind", "task_id", "features", "label", "centers", "custodian", "min_rows",
                  "rounds", "rate", "scale", "expires_at", "allow_evaluation"} or s["kind"] != TASK or not _identifier(s["task_id"]):
        raise ValueError("invalid training manifest")
    features, label = s["features"], s["label"]
    if not isinstance(features, list) or not 1 <= len(features) <= math_core.MAX_FEATURES:
        raise ValueError("invalid feature count")
    columns = [*features, label]
    if any(not isinstance(c, str) or not c.strip() or c.strip() != c or len(c) > 80 for c in columns):
        raise ValueError("invalid column name")
    if len(set(columns)) != len(columns):
        raise ValueError("feature and label names must be distinct")
    centers, custodian = s["centers"], s["custodian"]
    if not isinstance(centers, dict) or not 2 <= len(centers) <= MAX_CENTERS or not all(map(_identifier, centers)):
        raise ValueError("task requires 2 to 32 named centers")
    if not isinstance(custodian, dict) or set(custodian) != {"signing", "encryption"}:
        raise ValueError("invalid custodian identity")
    keys = [*centers.values(), custodian["signing"]]
    for key in keys:
        artifacts.validate_public_key(key)
    if len(set(keys)) != len(keys):
        raise ValueError("each participant and the custodian require distinct signing keys")
    he.validate_public(custodian["encryption"])
    if (not _integer(s["min_rows"], 2, math_core.MAX_ROWS) or not _integer(s["rounds"], 1, 100)
            or type(s["rate"]) not in (float, int) or not 0 < s["rate"] <= 10 or type(s["scale"]) is not int
            or s["scale"] != SCALE or type(s["allow_evaluation"]) is not bool):
        raise ValueError("invalid training or minimum cohort parameters")
    if type(s["expires_at"]) is not int or s["expires_at"] <= 0:
        raise ValueError("invalid training authorization expiration")
    if not historical and s["expires_at"] <= time.time():
        raise ValueError("training authorization has expired")


def make_manifest(task_id, features, label, centers, custodian, min_rows, rounds, rate, expires_at, authority_private, *, allow_evaluation=False):
    spec = dict(kind=TASK, task_id=task_id, features=features, label=label, centers=centers,
                custodian=custodian, min_rows=min_rows, rounds=rounds, rate=rate, scale=SCALE, expires_at=expires_at,
                allow_evaluation=allow_evaluation)
    _validate_spec(spec)
    envelope = artifacts.sign(authority_private, spec)
    # Check that the authority cannot also impersonate a voting center or custodian.
    _distinct_authority(spec, artifacts.public_from_private(authority_private))
    return envelope


def _distinct_authority(spec, authority):
    if authority in spec["centers"].values() or authority == spec["custodian"]["signing"]:
        raise ValueError("authority must have an independent signing identity")


def checked_round(manifest, authority_public, previous):
    spec = artifacts.verify(authority_public, manifest)
    _validate_spec(spec)
    _distinct_authority(spec, authority_public)
    manifest_hash = artifacts.digest(manifest)
    number = 1
    parent = None
    weights = [0.0] * (len(spec["features"]) + 1)
    if previous is not None:
        result = artifacts.verify(spec["custodian"]["signing"], previous)
        if set(result) != {"kind", "context", "weights", "n", "correct"} or result["kind"] != RESULT:
            raise ValueError("expected a signed model release")
        context = result["context"]
        if (not isinstance(context, dict) or set(context) != {"manifest", "round", "parent"}
                or context["manifest"] != manifest_hash or not _integer(context["round"], 1, spec["rounds"])):
            raise ValueError("model does not belong to this task")
        number = context["round"] + 1
        if number > spec["rounds"] and not spec["allow_evaluation"]:
            raise ValueError("all authorized rounds have completed")
        parent = artifacts.digest(previous)
        weights = result["weights"]
        if (not isinstance(weights, list) or len(weights) != len(spec["features"]) + 1
                or any(type(v) not in (float, int) or not -math_core.MAX_ABS_WEIGHT <= v <= math_core.MAX_ABS_WEIGHT
                       for v in weights)):
            raise ValueError("invalid released model")
    return spec, {"manifest": manifest_hash, "round": number, "parent": parent}, weights


def _local_update(manifest, authority_public, previous, center_id, sign_private, csv_path, *, evaluation):
    spec, context, weights = checked_round(manifest, authority_public, previous)
    if evaluation != (context["round"] > spec["rounds"]):
        raise ValueError("wrong phase for this training or evaluation command")
    if center_id not in spec["centers"]:
        raise ValueError("center is outside the approved cohort")
    # Verify ownership before opening the local dataset.
    artifacts.verify(spec["centers"][center_id], artifacts.sign(sign_private, {"center": center_id}))
    dataset = artifacts.dataset_hasher(sign_private, context["manifest"], center_id)
    n, statistics = math_core.local_statistics(csv_path, spec["features"], spec["label"],
                                               weights, spec["scale"], spec["min_rows"], row_hasher=dataset)
    values = [n, statistics[-1]] if evaluation else [n, *statistics]
    ciphertexts = he.encrypt_vector(spec["custodian"]["encryption"], values)
    return artifacts.sign(sign_private, dict(kind=EVALUATION_UPDATE if evaluation else UPDATE,
                                            center=center_id, context=context, vector=ciphertexts,
                                            dataset=dataset.hexdigest()))


def contribute(manifest, authority_public, previous, center_id, sign_private, csv_path):
    return _local_update(manifest, authority_public, previous, center_id, sign_private, csv_path, evaluation=False)


def evaluate(manifest, authority_public, previous, center_id, sign_private, csv_path):
    return _local_update(manifest, authority_public, previous, center_id, sign_private, csv_path, evaluation=True)


def combine(manifest, authority_public, previous, contributions):
    spec, context, _ = checked_round(manifest, authority_public, previous)
    centers = spec["centers"]
    if not isinstance(contributions, list) or len(contributions) != len(centers):
        raise ValueError("every approved center must submit exactly once")
    evaluation = context["round"] > spec["rounds"]
    kind = EVALUATION_UPDATE if evaluation else UPDATE
    width = 2 if evaluation else len(spec["features"]) + 3
    verified = {}
    for update in contributions:
        body = update.get("body") if isinstance(update, dict) else None
        center = body.get("center") if isinstance(body, dict) else None
        if not isinstance(center, str) or center not in centers or center in verified:
            raise ValueError("unknown or duplicate contributing center")
        body = artifacts.verify(centers[center], update)
        if (set(body) != {"kind", "center", "context", "vector", "dataset"} or body["kind"] != kind
                or not isinstance(body["dataset"], str) or not re.fullmatch(r"[0-9a-f]{64}", body["dataset"])
                or artifacts.digest(body["context"]) != artifacts.digest(context)
                or not isinstance(body["vector"], list) or len(body["vector"]) != width):
            raise ValueError("signed contribution has the wrong model, round or vector width")
        verified[center] = update
    ordered = [verified[c] for c in sorted(verified)]
    total = he.aggregate(spec["custodian"]["encryption"], [u["body"]["vector"] for u in ordered])
    return {"context": context, "contributions": ordered, "aggregate": total}


def verify_results(manifest, authority_public, receipts):
    """Verify a signed, contiguous chain from the first authorized round."""
    spec = artifacts.verify(authority_public, manifest)
    _validate_spec(spec, historical=True)
    _distinct_authority(spec, authority_public)
    manifest_hash = artifacts.digest(manifest)
    parent = None
    training_rows = None
    final_round = spec["rounds"] + int(spec["allow_evaluation"])
    min_rows = len(spec["centers"]) * spec["min_rows"]
    max_rows = len(spec["centers"]) * math_core.MAX_ROWS
    summary = None
    for number, receipt in enumerate(receipts, start=1):
        if number > final_round:
            raise ValueError("receipt chain exceeds authorized rounds")
        result = artifacts.verify(spec["custodian"]["signing"], receipt)
        evaluation = number > spec["rounds"]
        fields = {"kind", "context", "n", "correct"}
        if not evaluation:
            fields.add("weights")
        kind = EVALUATION if evaluation else RESULT
        if set(result) != fields or result["kind"] != kind:
            raise ValueError("receipt kind does not match the authorized round")
        context = {"manifest": manifest_hash, "round": number, "parent": parent}
        if artifacts.digest(result["context"]) != artifacts.digest(context):
            raise ValueError("receipt does not match its task, round or predecessor")
        n, correct = result["n"], result["correct"]
        if not _integer(n, min_rows, max_rows) or not _integer(correct, 0, n):
            raise ValueError("receipt counts are outside task bounds")
        if not evaluation:
            if training_rows is not None and n != training_rows:
                raise ValueError("training sample count changed between receipts")
            training_rows = n
            weights = result["weights"]
            if (not isinstance(weights, list) or len(weights) != len(spec["features"]) + 1
                    or any(type(value) not in (int, float)
                           or not -math_core.MAX_ABS_WEIGHT <= value <= math_core.MAX_ABS_WEIGHT
                           for value in weights)):
                raise ValueError("receipt model is outside task bounds")
        parent = artifacts.digest(receipt)
        summary = {"task_id": spec["task_id"], "kind": kind, "round": number,
                   "complete": number == final_round, "n": n, "correct": correct}
    if summary is None:
        raise ValueError("receipt chain must start at the first round")
    return summary


def exchange_proof_body(key, role, op, payload, timestamp):
    return dict(kind="research-exchange-v1", task=key, role=role, op=op, payload=artifacts.digest(payload), at=timestamp)
