"""Run an authorized center or custodian against the HTTPS research coordinator."""
import argparse
import hmac
import json
import ssl
import time
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit

from app.federated import artifacts as a, protocol as p, vault
from app.federated.math_core import local_statistics
from scripts.federated import _identity, _public


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def runner(args):
    origin = urlsplit(args.api)
    if (origin.scheme != "https" or not origin.hostname or origin.username or origin.password
            or origin.query or origin.fragment):
        raise ValueError("use the trusted HTTPS API base URL")
    opener = urllib.request.build_opener(NoRedirect(), urllib.request.HTTPSHandler(
        context=ssl.create_default_context(cafile=args.ca)))
    manifest = a.read_json(args.manifest)
    task = a.digest(manifest)
    if args.role == "center":
        if not args.approve_manifest or not hmac.compare_digest(task, args.approve_manifest):
            raise ValueError("manifest differs from local approval")
        if not args.key or not args.authority or not args.data or not args.center:
            raise ValueError("center requires identity, authority, data and center ID")
        authority, identity = _public(args.authority), _identity(args.key)
        spec, _, _ = p.checked_round(manifest, authority, None)
        if spec["centers"].get(args.center) != identity["public"]:
            raise ValueError("center identity differs from task")
        if spec["allow_evaluation"] and not args.holdout:
            raise ValueError("a separate held-out CSV is required")
        role = "node:" + args.center
    elif not args.vault:
        raise ValueError("custodian requires --vault")

    def call(op, payload=None):
        payload = {} if payload is None else payload
        proof = (a.sign(identity["private"], p.exchange_proof_body(task, role, op, payload, int(time.time())))
                 if args.role == "center" else vault.exchange_proof(args.vault, manifest, op, payload))
        req = urllib.request.Request(f"{args.api.rstrip('/')}/research/exchange/{task}/{op}",
                                     data=json.dumps(dict(proof=proof, payload=payload)).encode(),
                                     headers={"Content-Type": "application/json"})
        with opener.open(req, timeout=30) as response:
            raw = response.read(a.MAX_ARTIFACT_BYTES + 1)
            if len(raw) > a.MAX_ARTIFACT_BYTES:
                raise ValueError("response exceeds artifact limit")
            return json.loads(raw)

    def step():
        state = call("state")
        if state["status"] != "running":
            if (state["status"] == "review" and args.role == "center" and args.site_limitations
                    and args.center not in state["sites"]):
                model, final = state["model"], state["previous"]
                checked, context, weights = p.checked_round(manifest, authority, model)
                last = a.verify(checked["custodian"]["signing"], final)
                if (last.get("kind") != p.EVALUATION or last.get("context") != context
                        or not checked["allow_evaluation"]):
                    raise ValueError("unexpected held-out evaluation receipt")
                dataset = a.dataset_hasher(identity["private"], task, args.center)
                n, stats = local_statistics(args.holdout, spec["features"], spec["label"], weights,
                                            spec["scale"], spec["min_rows"], row_hasher=dataset)
                body = dict(kind="research-site-report-v1", task=task, center=args.center, result=a.digest(final),
                            dataset=dataset.hexdigest(), n=n, correct=stats[-1], limitations=args.site_limitations)
                call("site", a.sign(identity["private"], body))
            return True
        previous = state["previous"]
        if args.role == "center" and not state["received"]:
            evaluating = state["round"] > spec["rounds"]
            operation = p.evaluate if evaluating else p.contribute
            update = operation(manifest, authority, previous, args.center, identity["private"],
                               args.holdout if evaluating else args.data)
            call("update", update)
        if args.role == "custodian":
            ready = call("bundle")
            if "bundle" in ready:
                result = vault.release(args.vault, manifest, previous, ready["bundle"])
                call("receipt", result)
        return False

    deadline = time.monotonic() + args.wait_seconds
    while True:
        try:
            if step() or args.wait_seconds == 0:
                return
        except urllib.error.HTTPError as exc:
            if exc.code != 409 and exc.code < 500:
                raise ValueError(f"exchange rejected request (HTTP {exc.code})") from None
            if not args.wait_seconds:
                raise ValueError(f"exchange incomplete (HTTP {exc.code})") from None
        except (urllib.error.URLError, TimeoutError):
            if not args.wait_seconds:
                raise
        if time.monotonic() >= deadline:
            raise ValueError("exchange did not complete before deadline; rerun to resume")
        time.sleep(min(2, max(0, deadline - time.monotonic())))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("role", choices=["center", "custodian"])
    parser.add_argument("--api", required=True)
    parser.add_argument("--manifest", type=Path, required=True)
    for name in ("key", "authority", "data", "holdout", "vault", "ca"):
        parser.add_argument("--" + name, type=Path)
    parser.add_argument("--center")
    parser.add_argument("--approve-manifest")
    parser.add_argument("--site-limitations", help="Explicitly share local held-out counts and limitations with reviewers")
    parser.add_argument("--wait-seconds", type=int, default=0, help="Polling deadline; zero executes one step")
    args = parser.parse_args()
    if not 0 <= args.wait_seconds <= 86400 or (args.site_limitations is not None
                                                and not 1 <= len(args.site_limitations.strip()) <= 600):
        parser.error("invalid polling deadline or limitations")
    try:
        runner(args)
    except (OSError, ValueError) as exc:
        parser.exit(1, f"research node: {exc}\n")


if __name__ == "__main__":
    main()
