"""Run one research federation role at a time using signed JSON artifacts."""

import argparse
import hmac
import json
import sqlite3
import sys
from datetime import datetime, timedelta
from pathlib import Path

from app.federated import artifacts, protocol, vault


def _utc_seconds(value):
    try:
        date = datetime.fromisoformat(value)
        if date.utcoffset() == timedelta(0):
            return int(date.timestamp())
    except (ValueError, OverflowError):
        pass
    raise argparse.ArgumentTypeError("use a UTC timestamp such as 2030-01-01T00:00:00Z")


def _parse_args(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)

    def command(name, description, *, files=(), previous=False, output=False):
        child = commands.add_parser(name, help=description)
        for option in files:
            child.add_argument(f"--{option}", type=Path, required=True)
        if previous:
            child.add_argument("--previous", type=Path, help="Signed release from the previous round")
        if output:
            child.add_argument("--out", type=Path, required=True)
        return child

    command("identity", "Create an Ed25519 signing identity", files=("key",))
    command("public", "Export a signing identity's public key", files=("key",), output=True)
    command("vault-init", "Create an aggregate decryption vault", files=("vault", "authority"), output=True)
    command("vault-public", "Export the vault's public information", files=("vault",), output=True)
    authorize = command("authorize", "Sign a research task manifest", files=("key", "custodian"), output=True)
    authorize.add_argument("--task", required=True)
    authorize.add_argument("--features", nargs="+", metavar="NAME", required=True)
    authorize.add_argument("--label", required=True)
    authorize.add_argument("--center", action="append", metavar="ID=PUBFILE", required=True)
    authorize.add_argument("--min-rows", type=int, required=True)
    authorize.add_argument("--rounds", type=int, required=True)
    authorize.add_argument("--rate", type=float, required=True)
    authorize.add_argument("--expires-at", type=_utc_seconds, required=True)
    authorize.add_argument("--allow-evaluation", action="store_true", help="Authorize one held-out evaluation round")
    command("fingerprint", "Print the signed task manifest SHA-256", files=("manifest",))
    for name, description in (
        ("train", "Compute and encrypt one center's training statistics"),
        ("evaluate", "Evaluate the final model on one center's held-out data"),
    ):
        node = command(
            name, description, files=("key", "authority", "manifest", "data"),
            previous=True, output=True,
        )
        node.add_argument("--center", required=True)
        node.add_argument(
            "--approve-manifest", metavar="SHA256", required=True,
            help="Locally approved manifest fingerprint",
        )
    aggregate = command(
        "aggregate", "Combine all signed center contributions in ciphertext",
        files=("manifest", "authority"), previous=True, output=True,
    )
    aggregate.add_argument("--inputs", type=Path, nargs="+", metavar="PATH", required=True)
    command(
        "release", "Decrypt and sign the complete round",
        files=("vault", "manifest", "bundle"), previous=True, output=True,
    )
    verify = command("verify-results", "Verify an archived model and evaluation chain", files=("authority", "manifest"))
    verify.add_argument("--receipts", type=Path, nargs="+", metavar="PATH", required=True)
    command("revoke", "Revoke the vault", files=("vault",))
    return parser.parse_args(argv)


def _identity(path):
    value = artifacts.read_json(path, private=True)
    if type(value) is not dict or set(value) != {"public", "private"}:
        raise ValueError("invalid signing identity")
    proof = artifacts.sign(value["private"], {"purpose": "federated identity check"})
    artifacts.verify(value["public"], proof)
    return value


def _public(path):
    value = artifacts.read_json(path)
    if type(value) is not dict or set(value) != {"public"} or not isinstance(value["public"], str):
        raise ValueError("invalid public signing key file")
    return value["public"]


def _center_public_keys(options):
    if not 2 <= len(options) <= protocol.MAX_CENTERS:
        raise ValueError(f"specify between 2 and {protocol.MAX_CENTERS} centers")
    centers = {}
    for option in options:
        identifier, separator, path = option.partition("=")
        if not separator or not identifier or not path or identifier in centers:
            raise ValueError("each --center must specify a distinct ID=PUBFILE")
        centers[identifier] = _public(path)
    return centers


def _dispatch(args):
    match args.command:
        case "identity":
            public, private = artifacts.signing_keypair()
            artifacts.write_json(args.key, {"public": public, "private": private}, private=True)
            return
        case "public":
            output = {"public": _identity(args.key)["public"]}
        case "vault-init":
            output = vault.initialize(args.vault, _public(args.authority))
        case "vault-public":
            output = vault.public_info(args.vault)
        case "authorize":
            output = protocol.make_manifest(
                args.task, args.features, args.label, _center_public_keys(args.center),
                artifacts.read_json(args.custodian), args.min_rows, args.rounds, args.rate,
                args.expires_at, _identity(args.key)["private"], allow_evaluation=args.allow_evaluation,
            )
        case "fingerprint":
            print(artifacts.digest(artifacts.read_json(args.manifest)))
            return
        case "train" | "evaluate":
            manifest = artifacts.read_json(args.manifest)
            if not args.approve_manifest.isascii() or not hmac.compare_digest(
                artifacts.digest(manifest), args.approve_manifest,
            ):
                raise ValueError("local approval does not match the signed manifest fingerprint")
            operation = protocol.contribute if args.command == "train" else protocol.evaluate
            output = operation(
                manifest, _public(args.authority), _previous(args.previous), args.center,
                _identity(args.key)["private"], args.data,
            )
        case "aggregate":
            if not 2 <= len(args.inputs) <= protocol.MAX_CENTERS:
                raise ValueError(f"provide between 2 and {protocol.MAX_CENTERS} contribution files")
            output = protocol.combine(
                artifacts.read_json(args.manifest), _public(args.authority), _previous(args.previous),
                [artifacts.read_json(path) for path in args.inputs],
            )
        case "release":
            output = vault.release(
                args.vault, artifacts.read_json(args.manifest), _previous(args.previous),
                artifacts.read_json(args.bundle),
            )
        case "verify-results":
            summary = protocol.verify_results(
                artifacts.read_json(args.manifest), _public(args.authority),
                (artifacts.read_json(path) for path in args.receipts),
            )
            print(json.dumps(summary, sort_keys=True))
            return
        case "revoke":
            vault.revoke(args.vault)
            return
    try:
        public_output = args.command in ("public", "vault-init", "vault-public")
        artifacts.write_json(args.out, output, private=not public_output)
    except FileExistsError:
        # A round already committed to the vault can be exported again.
        if args.command != "release" or artifacts.read_json(args.out) != output:
            raise


def _previous(path):
    return artifacts.read_json(path) if path is not None else None


def main(argv=None):
    args = _parse_args(argv)
    try:
        _dispatch(args)
    except FileExistsError:
        print("federated: output already exists", file=sys.stderr)
        return 1
    except OSError as error:
        print(f"federated: file operation failed ({error.strerror or 'I/O error'})", file=sys.stderr)
        return 1
    except sqlite3.Error:
        print("federated: vault database operation failed", file=sys.stderr)
        return 1
    except ValueError as error:
        print(f"federated: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
