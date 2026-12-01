"""Integer Paillier encoding and additive aggregation for WP7."""

from math import gcd, isqrt
from secrets import randbelow

from phe.paillier import EncodedNumber, PaillierPrivateKey, PaillierPublicKey, generate_paillier_keypair
from phe.util import is_prime

MIN_KEY_BITS = 3072
MAX_KEY_BITS = 4096
MAX_KEY_DIGITS = 1234
MAX_CIPHERTEXT_DIGITS = 2467
MAX_VECTOR_LENGTH = 256
MAX_PARTICIPANTS = 128


def _decimal(value, max_digits, label):
    if (not isinstance(value, str) or not 1 <= len(value) <= max_digits
            or not value.isascii() or not value.isdecimal() or value.startswith("0")):
        raise ValueError(f"Invalid {label}")
    return int(value)


def _public_key(public):
    if not isinstance(public, dict) or set(public) != {"n"}:
        raise ValueError("Invalid Paillier public key")
    modulus = _decimal(public["n"], MAX_KEY_DIGITS, "Paillier modulus")
    if (not MIN_KEY_BITS <= modulus.bit_length() <= MAX_KEY_BITS
            or modulus % 2 == 0 or isqrt(modulus) ** 2 == modulus):
        raise ValueError("Invalid Paillier modulus")
    return PaillierPublicKey(modulus)


def _private_key(private):
    if not isinstance(private, dict) or set(private) != {"n", "p", "q"}:
        raise ValueError("Invalid Paillier private key")
    public = _public_key({"n": private["n"]})
    p = _decimal(private["p"], MAX_KEY_DIGITS, "Paillier private factor")
    q = _decimal(private["q"], MAX_KEY_DIGITS, "Paillier private factor")
    factor_bits = public.n.bit_length() // 2
    if (p == q or p * q != public.n or gcd(p, q) != 1
            or any(abs(factor.bit_length() - factor_bits) > 1 for factor in (p, q))
            or not is_prime(p) or not is_prime(q)):
        raise ValueError("Invalid Paillier private factors")
    return PaillierPrivateKey(public, p, q)


def _decode_ciphertexts(key, ciphertexts):
    if not isinstance(ciphertexts, list) or not 1 <= len(ciphertexts) <= MAX_VECTOR_LENGTH:
        raise ValueError("Invalid ciphertext vector length")
    values = []
    for text in ciphertexts:
        value = _decimal(text, MAX_CIPHERTEXT_DIGITS, "Paillier ciphertext")
        if value >= key.nsquare or gcd(value, key.n) != 1:
            raise ValueError("Paillier ciphertext is outside the multiplicative group")
        values.append(value)
    return values


def keypair() -> tuple[dict[str, str], dict[str, str]]:
    public, private = generate_paillier_keypair(n_length=MIN_KEY_BITS)
    return {"n": str(public.n)}, {"n": str(public.n), "p": str(private.p), "q": str(private.q)}


def validate_public(public) -> None:
    _public_key(public)


def validate_ciphertexts(public, ciphertexts) -> None:
    _decode_ciphertexts(_public_key(public), ciphertexts)


def encrypt_vector(public, vector: list[int]) -> list[str]:
    """Encrypt already-scaled integers. Every wire value has exponent zero."""
    key = _public_key(public)
    if not isinstance(vector, list) or not 1 <= len(vector) <= MAX_VECTOR_LENGTH:
        raise ValueError("Invalid plaintext vector length")
    if any(type(value) is not int or abs(value) > key.max_int for value in vector):
        raise ValueError("Plaintext must be an integer in the Paillier signed range")
    ciphertexts = []
    for value in vector:
        # Paillier randomness is a fresh member of the multiplicative group for each value.
        randomizer = 2 + randbelow(key.n - 2)
        while gcd(randomizer, key.n) != 1:
            randomizer = 2 + randbelow(key.n - 2)
        ciphertexts.append(str(key.raw_encrypt(value % key.n, r_value=randomizer)))
    return ciphertexts


def aggregate(public, vectors: list[list[str]]) -> list[str]:
    """Multiply ciphertexts modulo n² so a custodian can verify the exact result."""
    key = _public_key(public)
    if not isinstance(vectors, list) or not 1 <= len(vectors) <= MAX_PARTICIPANTS:
        raise ValueError("Invalid number of ciphertext vectors")
    total = _decode_ciphertexts(key, vectors[0])
    for vector in vectors[1:]:
        values = _decode_ciphertexts(key, vector)
        if len(values) != len(total):
            raise ValueError("Ciphertext vectors must have the same length")
        total = [left * right % key.nsquare for left, right in zip(total, values, strict=True)]
    return [str(value) for value in total]


def decrypt_vector(private, ciphertexts: list[str]) -> list[int]:
    """Custodian primitive for a previously verified aggregate."""
    key = _private_key(private)
    values = _decode_ciphertexts(key.public_key, ciphertexts)
    return [EncodedNumber(key.public_key, key.raw_decrypt(value), 0).decode() for value in values]
