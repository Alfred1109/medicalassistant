#!/usr/bin/env python3
"""Run independent Rehabman test suites together and keep their logs separate."""

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import os
from pathlib import Path
import subprocess
import tempfile
import time


ROOT = Path(__file__).resolve().parents[1]
SUITES = ("frontend", "backend", "miniprogram", "runtime")


def run_suite(name, workers, serial, log_dir):
    env = os.environ.copy()
    env.setdefault("DEBUG", "false")
    if serial:
        env["REHAB_SERIAL_BROWSER_SCENARIOS"] = "1"
    python = str(ROOT / "backend" / ".venv" / "bin" / "python")
    cwd = ROOT
    if name in ("frontend", "miniprogram"):
        cwd = ROOT / ("frontend" if name == "frontend" else "miniprogram-f300")
        files = sorted(str(file.relative_to(cwd)) for file in (cwd / "tests").glob("*.test.cjs"))
        command = ["node", "--test", f"--test-concurrency={1 if serial else workers}", *files]
    elif name == "backend":
        cwd = ROOT / "backend"
        command = [python, "-m", "pytest", "-q"]
        # Real service fixtures are opt-in and may share a service instance.
        service_fixtures = any(value and key.startswith("REHAB_TEST_") for key, value in env.items())
        if not serial and workers > 1 and not service_fixtures:
            command += ["-n", str(workers), "--dist", "loadfile"]
        command += ["tests"]
    else:
        command = [python, "-m", "unittest", "discover", "-s", "scripts", "-p", "test_*.py"]

    log = log_dir / f"{name}.log"
    started = time.monotonic()
    with log.open("w", encoding="utf-8") as output:
        try:
            result = subprocess.run(command, cwd=cwd, env=env, stdout=output, stderr=subprocess.STDOUT)
            code = result.returncode
        except OSError as error:
            output.write(f"{error}\n")
            code = 1
    return name, code, time.monotonic() - started, log


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("suites", nargs="*", metavar="SUITE", help=", ".join(SUITES))
    parser.add_argument("--workers", type=int, default=4, help="maximum file workers per suite")
    parser.add_argument("--serial", action="store_true", help="run suites and test files one at a time")
    args = parser.parse_args()
    suites = tuple(dict.fromkeys(args.suites or SUITES))
    if args.workers < 1 or any(suite not in SUITES for suite in suites):
        parser.error("use known suites and a positive worker count")

    output = ROOT / "output" / "tests"
    output.mkdir(parents=True, exist_ok=True)
    log_dir = Path(tempfile.mkdtemp(prefix="batch-", dir=output))
    print(f"Logs: {log_dir}", flush=True)
    started = time.monotonic()
    failed = False
    with ThreadPoolExecutor(max_workers=1 if args.serial else len(suites)) as pool:
        pending = [pool.submit(run_suite, suite, args.workers, args.serial, log_dir) for suite in suites]
        for result in as_completed(pending):
            name, code, elapsed, log = result.result()
            failed |= code != 0
            print(f"{name}: {'passed' if code == 0 else f'exit {code}'} in {elapsed:.1f}s ({log.name})", flush=True)
    print(f"Total: {time.monotonic() - started:.1f}s", flush=True)
    return int(failed)


if __name__ == "__main__":
    raise SystemExit(main())
