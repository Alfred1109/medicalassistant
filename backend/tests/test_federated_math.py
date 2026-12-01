import hashlib
import struct

import pytest

from app.federated.math_core import MAX_ROWS, local_statistics, next_weights


def test_combined_update_matches_pooled_logistic_step(tmp_path):
    center_a = tmp_path / "center-a.csv"
    center_b = tmp_path / "center-b.csv"
    pooled = tmp_path / "pooled.csv"
    center_a.write_text("feature,target\n-1,0\n")
    center_b.write_text("target,feature\n1,1\n0,-0.5\n1,0.5\n")
    pooled.write_text("feature,target\n-1,0\n1,1\n-0.5,0\n0.5,1\n")
    scale = 100_000
    weights = [0.0, 0.0]

    def statistics(path, weights):
        return local_statistics(path, ["feature"], "target", weights, scale, 1)

    count_a, vector_a = statistics(center_a, weights)
    count_b, vector_b = statistics(center_b, weights)
    total = [a + b for a, b in zip(vector_a, vector_b)]
    assert (count_a + count_b, total) == statistics(pooled, weights)
    assert total == [0, -150_000, 2]
    new_weights = next_weights(weights, count_a + count_b, total, scale, 0.5)
    assert new_weights == pytest.approx([0.0, 0.1875])
    assert statistics(pooled, new_weights)[1][-1] == 4


def test_sigmoid_accepts_finite_extreme_logits(tmp_path):
    source = tmp_path / "center.csv"
    source.write_text("feature,target\n1,0\n-1,1\n")
    assert local_statistics(source, ["feature"], "target", [0.0, 100_000.0], 10, 2) == (2, [0, 20, 0])


def test_dataset_commitment_uses_validated_values_in_approved_order(tmp_path):
    source = tmp_path / "center.csv"
    original = "ignored,target,b,a\nrecord-1,-0,0.5,-0.0\nrecord-2,1,-1,1.0\n"
    source.write_text(original)
    hasher = hashlib.sha256()
    first_row = hashlib.sha256(struct.pack(">3d", 0.0, 0.5, 0.0)).digest()
    second_row = hashlib.sha256(struct.pack(">3d", 1.0, -1.0, 1.0)).digest()
    expected = hashlib.sha256(b"".join(sorted([first_row, second_row])))
    counts = local_statistics(source, ["a", "b"], "target", [0.0] * 3, 100, 1, row_hasher=hasher)
    assert hasher.digest() == expected.digest()
    source.write_text("a,b,target\n1,-1,1.0\n0,5e-1,0\n")
    reformatted = hashlib.sha256()
    assert local_statistics(source, ["a", "b"], "target", [0.0] * 3, 100, 1, row_hasher=reformatted) == counts
    assert reformatted.digest() == expected.digest()
    source.write_text(original.replace("0.5", "0.25"))
    changed = hashlib.sha256()
    local_statistics(source, ["a", "b"], "target", [0.0] * 3, 100, 1, row_hasher=changed)
    assert changed.digest() != expected.digest()


def test_dataset_commitment_retains_duplicate_counts(tmp_path):
    source = tmp_path / "center.csv"

    def commitment(rows):
        source.write_text(f"feature,target\n{rows}")
        hasher = hashlib.sha256()
        local_statistics(source, ["feature"], "target", [0.0, 0.0], 100, 1, row_hasher=hasher)
        return hasher.digest()

    first = commitment("0,0\n1,1\n0,0\n")
    assert first == commitment("0,0\n0,0\n1,1\n")
    assert first != commitment("0,0\n1,1\n1,1\n")


@pytest.mark.parametrize(
    "content",
    [
        "",
        "feature,target\n",
        "feature,feature,target\n0,0,1\n",
        "feature,unknown\n0,1\n",
        "feature,target\n,1\n",
        "feature,target\n0,\n",
        "feature,target\n0,0,1\n",
        "feature,target\n0\n",
        'feature,target\n"0,1\n',
        "feature,target\nNaN,1\n",
        "feature,target\nInfinity,1\n",
        "feature,target\n1.01,1\n",
        "feature,target\n0,0.5\n",
        "feature,target\n0,NaN\n",
    ],
)
def test_invalid_input_never_emits_statistics(tmp_path, content):
    source = tmp_path / "center.csv"
    source.write_text(content)
    with pytest.raises(ValueError):
        local_statistics(source, ["feature"], "target", [0.0, 0.0], 100, 1)


def test_enforces_center_sample_bounds(tmp_path):
    source = tmp_path / "center.csv"
    source.write_text("feature,target\n0,1\n")
    with pytest.raises(ValueError, match="required minimum"):
        local_statistics(source, ["feature"], "target", [0.0, 0.0], 100, 2)
    source.write_text("feature,target\n" + "0,1\n" * (MAX_ROWS + 1))
    with pytest.raises(ValueError, match="row limit"):
        local_statistics(source, ["feature"], "target", [0.0, 0.0], 100, 1)


@pytest.mark.parametrize(
    "weights, n, vector, scale, learning_rate",
    [
        ([0.0, float("nan")], 2, [0, 0, 0], 10, 1),
        ([0.0, 0.0], 0, [0, 0, 0], 10, 1),
        ([0.0, 0.0], 2, [0, 0], 10, 1),
        ([0.0, 0.0], 2, [0, 0.0, 0], 10, 1),
        ([0.0, 0.0], 2, [0, 21, 0], 10, 1),
        ([0.0, 0.0], 2, [0, 0, 3], 10, 1),
        ([0.0, 0.0], 2, [0, 0, 0], 0, 1),
        ([0.0, 0.0], 2, [0, 0, 0], 10, -1),
        ([0.0, 0.0], 2, [0, 0, 0], 10, float("inf")),
        ([1_000_000.0, 0.0], 2, [-20, 0, 0], 10, 1),
    ],
)
def test_rejects_invalid_or_overflowing_update(weights, n, vector, scale, learning_rate):
    with pytest.raises(ValueError):
        next_weights(weights, n, vector, scale, learning_rate)
