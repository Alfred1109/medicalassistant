"""Local logistic statistics and the shared federated update."""

import csv
import math
from hashlib import sha256
from pathlib import Path
from struct import Struct


MAX_ROWS = 100_000
MAX_FEATURES = 64
MAX_SCALE = 1_000_000_000
MAX_ABS_WEIGHT = 1_000_000


def _validate_scale(scale: int) -> None:
    if type(scale) is not int or not 1 <= scale <= MAX_SCALE:
        raise ValueError(f"scale must be an integer between 1 and {MAX_SCALE}")


def _validate_weights(weights: list[float]) -> None:
    if not 2 <= len(weights) <= MAX_FEATURES + 1:
        raise ValueError("weights must include the intercept and one or more feature weights")
    if any(
        type(weight) not in (float, int) or not -MAX_ABS_WEIGHT <= weight <= MAX_ABS_WEIGHT
        for weight in weights
    ):
        raise ValueError("weights contain an invalid or out-of-range value")


def local_statistics(
    csv_path: str | Path,
    features: list[str],
    label: str,
    weights: list[float],
    scale: int,
    min_rows: int,
    *,
    row_hasher=None,
) -> tuple[int, list[int]]:
    """Return row count and [intercept gradient, feature gradients..., correct count].

    Each gradient is a sum, quantized once per center. The classification count
    evaluates the model supplied for this round on the same input rows.
    When supplied, the hasher receives sorted row digests. The row digest
    encodes features and label as big-endian IEEE 754 doubles in the approved order.
    Sorting keeps the commitment stable across CSV row permutations and preserves duplicates.
    """
    _validate_scale(scale)
    _validate_weights(weights)
    if type(min_rows) is not int or not 1 <= min_rows <= MAX_ROWS:
        raise ValueError(f"minimum rows must be between 1 and {MAX_ROWS}")
    columns = [*features, label]
    if (len(columns) != len(weights) or any(
        not isinstance(column, str) or not column.strip() for column in columns
    ) or len(columns) != len(set(columns))):
        raise ValueError("schema must name distinct feature and label columns matching the weights")

    gradients = [0.0] * len(weights)
    correct = count = 0
    intercept, *coefficients = weights
    row_format = Struct(f">{len(columns)}d") if row_hasher is not None else None
    row_digests = []
    try:
        with open(csv_path, encoding="utf-8-sig", newline="") as source:
            reader = csv.reader(source, strict=True)
            header = next(reader, [])
            if len(set(header)) != len(header) or any(column not in header for column in columns):
                raise ValueError("CSV headers must uniquely include all required columns")
            *feature_indices, label_index = [header.index(column) for column in columns]
            for row in reader:
                if not row:
                    continue
                count += 1
                if count > MAX_ROWS:
                    raise ValueError(f"CSV exceeds the {MAX_ROWS} row limit")
                if len(row) != len(header):
                    raise ValueError(f"CSV data row {count} does not match its header width")
                try:
                    values = [float(row[index]) for index in feature_indices]
                    target = float(row[label_index])
                except ValueError:
                    raise ValueError(f"CSV data row {count} contains a non-numeric value") from None
                if any(not -1.0 <= value <= 1.0 for value in values) or target not in (0.0, 1.0):
                    raise ValueError(f"CSV data row {count} requires features in [-1, 1] and a binary label")
                if row_format is not None:
                    canonical_row = row_format.pack(*(value or 0.0 for value in (*values, target)))
                    row_digests.append(sha256(canonical_row).digest())
                score = intercept + math.fsum(weight * value for weight, value in zip(coefficients, values))
                exp_value = math.exp(-abs(score))
                probability = 1.0 / (1.0 + exp_value) if score >= 0 else exp_value / (1.0 + exp_value)
                residual = probability - target
                gradients[0] += residual
                for index, value in enumerate(values, start=1):
                    gradients[index] += residual * value
                correct += int((score >= 0) == bool(target))
    except (csv.Error, UnicodeError):
        raise ValueError("CSV has invalid syntax or encoding") from None
    if count < min_rows:
        raise ValueError("CSV has fewer rows than the required minimum")
    if row_hasher is not None:
        for row_digest in sorted(row_digests):
            row_hasher.update(row_digest)
    return count, [*(round(gradient * scale) for gradient in gradients), correct]


def next_weights(
    weights: list[float],
    n: int,
    vector: list[int],
    scale: int,
    learning_rate: float,
) -> list[float]:
    """Apply one gradient descent step to decrypted totals from all centers."""
    _validate_scale(scale)
    _validate_weights(weights)
    if type(n) is not int or n <= 0:
        raise ValueError("aggregate row count must be a positive integer")
    if len(vector) != len(weights) + 1 or any(type(value) is not int for value in vector):
        raise ValueError("aggregate statistics must contain one integer per gradient plus the correct count")
    *gradients, correct = vector
    if not 0 <= correct <= n or any(abs(value) > n * scale for value in gradients):
        raise ValueError("aggregate statistics are out of range")
    if type(learning_rate) not in (float, int) or not 0 < learning_rate <= MAX_ABS_WEIGHT:
        raise ValueError("learning rate must be positive and within range")
    updated = [
        weight - learning_rate * (gradient / n / scale)
        for weight, gradient in zip(weights, gradients)
    ]
    _validate_weights(updated)
    return updated
