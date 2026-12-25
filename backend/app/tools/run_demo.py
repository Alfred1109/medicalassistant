"""Start the normal local stack only for a completed, synthetic demo case."""
import argparse
import os
from pathlib import Path
import secrets
import sys

from pymongo import MongoClient

from app.tools.seed_demo import validate_target


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mongo-url", required=True)
    parser.add_argument("--database", required=True)
    parser.add_argument("--model", default="qwen3.8:27b-fast")
    args = parser.parse_args()
    validate_target(args.mongo_url, args.database)
    uri = args.mongo_url.rstrip("/") + "/?directConnection=true"
    with MongoClient(uri, serverSelectionTimeoutMS=4000) as client:
        manifest = client[args.database].demo_seed_manifest.find_one({
            "_id": "synthetic-demo-v1", "synthetic_only": True, "state": "ready",
            "case.plan_id": {"$type": "string"},
        })
        if not manifest:
            parser.error("Not a ready synthetic database. Initialize a new database with --with-case.")

    root = Path(__file__).resolve().parents[3]
    # Don't inherit production integration credentials, mail settings or proxies.
    env = {key: os.environ[key] for key in ("HOME", "PATH", "LANG", "TZ") if key in os.environ}
    env.update(
        REHAB_LOCAL_DEMO="1", DEBUG="false", AGENT_DISABLE_REASONING="true",
        MEDICALASSISTANT_PYTHON=sys.executable, MEDICALASSISTANT_HOST="127.0.0.1",
        MEDICALASSISTANT_BACKEND_PORT="5622", MEDICALASSISTANT_FRONTEND_PORT="5621",
        MONGODB_URL=uri, MONGODB_DB_NAME=args.database, SECRET_KEY=secrets.token_hex(32),
        LLM_API_BASE_URL="http://127.0.0.1:11434/v1", LLM_API_KEY="local-only",
        LLM_API_MODEL=args.model, DEFAULT_LLM_MODEL=args.model,
        VISION_API_BASE_URL="http://127.0.0.1:11434/v1", VISION_API_KEY="local-only", VISION_API_MODEL=args.model,
        REHAB_DEMO_JOURNEY="1" if manifest.get("journey") else "0",
        VITE_DEMO_JOURNEY="true" if manifest.get("journey") else "false",
        VITE_ENABLE_DEMO_LOGIN="true", VITE_API_PREFIX="/medical", VITE_API_URL="/medical/api",
        MEDICALASSISTANT_ROOT_PATH="/medical",
    )
    os.chdir(root)
    os.execve(sys.executable, [sys.executable, "scripts/runtime.py", "start"], env)


if __name__ == "__main__":
    main()
