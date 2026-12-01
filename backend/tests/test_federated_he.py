import pytest

pytest.importorskip("phe")

from app.federated import he


@pytest.fixture(scope="module")
def keys():
    return he.keypair()


def test_paillier_aggregates_signed_integers_with_fresh_randomness(keys):
    public, private = keys
    assert set(public) == {"n"}
    assert int(public["n"]).bit_length() >= 3072
    first = he.encrypt_vector(public, [-25, 0, 17])
    second = he.encrypt_vector(public, [15, 0, 9])
    assert first[1] != second[1]
    ciphertexts = he.aggregate(public, [first, second])
    assert he.aggregate(public, [second, first]) == ciphertexts
    modulus_squared = int(public["n"]) ** 2
    assert ciphertexts == [str(int(a) * int(b) % modulus_squared) for a, b in zip(first, second)]
    assert he.decrypt_vector(private, ciphertexts) == [-10, 0, 26]


@pytest.mark.parametrize("value", [None, 123, {}, "0", "001", "-1", "1e9", "１", "9" * 2500])
def test_rejects_noncanonical_ciphertexts(keys, value):
    public, _ = keys
    with pytest.raises(ValueError):
        he.aggregate(public, [[value]])


def test_rejects_out_of_group_ciphertexts_and_incompatible_vectors(keys):
    public, _ = keys
    modulus = int(public["n"])
    for malformed in (str(modulus), str(modulus ** 2)):
        with pytest.raises(ValueError, match="multiplicative group"):
            he.validate_ciphertexts(public, [malformed])
    with pytest.raises(ValueError, match="same length"):
        he.aggregate(public, [["1", "1"], ["1"]])
    with pytest.raises(ValueError, match="number"):
        he.aggregate(public, [])


def test_rejects_weak_keys_and_invalid_plaintext(keys):
    public, private = keys
    with pytest.raises(ValueError):
        he.validate_public({"n": "127"})
    with pytest.raises(ValueError):
        he.validate_public(private)
    with pytest.raises(ValueError, match="private factors"):
        he.decrypt_vector({**private, "p": private["q"]}, ["1"])
    for malformed in (True, -0.5, int(public["n"])):
        with pytest.raises(ValueError, match="signed range"):
            he.encrypt_vector(public, [malformed])


def test_detects_aggregate_overflow_in_reserved_signed_range(keys):
    public, private = keys
    max_signed = int(public["n"]) // 3 - 1
    partial = he.encrypt_vector(public, [max_signed])
    with pytest.raises(OverflowError):
        he.decrypt_vector(private, he.aggregate(public, [partial, partial]))
