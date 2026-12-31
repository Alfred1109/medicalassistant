"""Idempotent enrichment script for tags and institution service packages.

Safety guarantees:
- NEVER modifies or deletes users whose email ends with `@source-import.invalid`.
- Uses natural keys (`name`+`category` for tags, `organization_id`+`name` for packages)
  so running multiple times produces zero duplicates.
- Defaults to --dry-run; pass --apply to write changes.
"""
import argparse
import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid5, NAMESPACE_URL

from bson import ObjectId
from pymongo import MongoClient

STANDARD_TAGS = [
    {"name": "脑卒中康复", "category": "病种方向", "color": "primary"},
    {"name": "骨科术后", "category": "病种方向", "color": "info"},
    {"name": "心肺康复", "category": "病种方向", "color": "info"},
    {"name": "老年肌少症", "category": "病种方向", "color": "secondary"},
    {"name": "高跌倒风险", "category": "风险等级", "color": "error"},
    {"name": "重点随访", "category": "风险等级", "color": "warning"},
    {"name": "依从性良好", "category": "依从性", "color": "success"},
    {"name": "试点随访项目", "category": "项目来源", "color": "primary"},
]

STANDARD_PACKAGES = [
    {
        "name": "基础随访服务包",
        "description": "面向常规院外随访患者，提供基础随访跟踪、患者宣教与康复助手答疑。",
        "entitlements": ["follow_up", "education", "ai_assistant"],
        "duration_days": 30,
        "target_tags": ["依从性良好", "试点随访项目"],
        "service_notes": "每月 1 次随访提醒，AI 康复助手不限次答疑。",
    },
    {
        "name": "标准康复指导包",
        "description": "覆盖个性化康复方案、阶段评估、图文医患沟通与阶段康复报告。",
        "entitlements": ["follow_up", "rehabilitation", "education", "assessment", "ai_assistant", "communication", "report"],
        "duration_days": 90,
        "target_tags": ["脑卒中康复", "骨科术后", "重点随访"],
        "service_notes": "含入组评估与 90 天复评各 1 次，工作日 24h 内医护回复。",
    },
    {
        "name": "强化督导照护包",
        "description": "面向高风险或重点管理患者，包含全项康复权益、设备数据监测与优先随访。",
        "entitlements": ["follow_up", "rehabilitation", "education", "monitoring", "assessment", "ai_assistant", "communication", "report"],
        "duration_days": 180,
        "target_tags": ["高跌倒风险", "心肺康复", "老年肌少症"],
        "service_notes": "每月 2 次随访督导，设备监测与异常提醒全程覆盖。",
    },
]


def _load_env(env_file: str | None) -> dict[str, str]:
    values = dict(os.environ)
    if env_file and Path(env_file).is_file():
        for line in Path(env_file).read_text(encoding="utf-8").splitlines():
            s = line.strip()
            if not s or s.startswith("#") or "=" not in s:
                continue
            k, v = s.split("=", 1)
            values.setdefault(k.strip(), v.strip().strip("'\""))
    return values


def _now():
    stamp = datetime.now(timezone.utc)
    return stamp.replace(microsecond=stamp.microsecond // 1000 * 1000)


def _pkg_id(org_id: str, request_id: str) -> ObjectId:
    digest = hashlib.sha256(json.dumps([org_id, request_id], separators=(",", ":")).encode()).hexdigest()
    return ObjectId(digest[:24])


def main():
    parser = argparse.ArgumentParser(description="Safely enrich tags and service packages without touching imported project patients.")
    parser.add_argument("--env-file", default=None, help="Optional env file path for MongoDB URI/DB name.")
    parser.add_argument("--apply", action="store_true", help="Actually write changes (default is dry-run).")
    args = parser.parse_args()

    env = _load_env(args.env_file)
    uri = env.get("MONGODB_URL") or env.get("MONGODB_URI") or "mongodb://127.0.0.1:27017"
    dbname = env.get("MONGODB_DB_NAME") or env.get("DATABASE_NAME") or "rehab_assistant"

    client = MongoClient(uri, serverSelectionTimeoutMS=5000)
    db = client[dbname]
    now = _now()
    mode = "APPLY" if args.apply else "DRY-RUN"
    print(f"[{mode}] db={dbname}")

    # 1. Tags (idempotent by name + category)
    tags_added = 0
    for tag in STANDARD_TAGS:
        existing = db.tags.find_one({"name": tag["name"], "category": tag["category"]})
        if existing:
            print(f"  [tag skip] {tag['category']} / {tag['name']}")
            continue
        tags_added += 1
        print(f"  [tag add ] {tag['category']} / {tag['name']} (color={tag['color']})")
        if args.apply:
            db.tags.insert_one({
                "_id": ObjectId(),
                "name": tag["name"],
                "category": tag["category"],
                "color": tag["color"],
                "created_at": now,
            })

    # 2. Organization service packages (first active org)
    org = db.organizations.find_one({"active": {"$ne": False}}, sort=[("name", 1), ("_id", 1)])
    pkgs_added = 0
    if not org:
        print("  [pkg warn] No active organization found; skipping packages.")
    else:
        org_id = str(org["_id"])
        admin = db.users.find_one({"role": "admin", "is_active": {"$ne": False}})
        admin_id = str(admin["_id"]) if admin else "system-seed"
        print(f"  [org] {org.get('name')} ({org_id})")
        for pkg in STANDARD_PACKAGES:
            existing = db.service_package_definitions.find_one({"organization_id": org_id, "name": pkg["name"]})
            if existing:
                print(f"  [pkg skip] {pkg['name']}")
                continue
            pkgs_added += 1
            request_id = str(uuid5(NAMESPACE_URL, f"rehabman-enrich-pkg:{org_id}:{pkg['name']}"))
            print(f"  [pkg add ] {pkg['name']} ({pkg['duration_days']}d, {len(pkg['entitlements'])} entitlements)")
            if args.apply:
                db.service_package_definitions.insert_one({
                    "_id": _pkg_id(org_id, request_id),
                    "organization_id": org_id,
                    "request_id": request_id,
                    "approved_at": now,
                    "approved_by": admin_id,
                    **pkg,
                })

    # 3. Sample tags on non-imported demo patient(s) ONLY
    demo_patients = list(db.users.find({
        "role": "patient",
        "email": {"$not": {"$regex": r"@source-import\.invalid$", "$options": "i"}},
    }, {"_id": 1, "email": 1, "tags": 1}))
    demo_tagged = 0
    for patient in demo_patients:
        current = list(patient.get("tags") or [])
        if current:
            print(f"  [demo patient skip] {patient.get('email')} already has tags={current}")
            continue
        sample = ["脑卒中康复", "重点随访", "试点随访项目"]
        demo_tagged += 1
        print(f"  [demo patient tag ] {patient.get('email')} -> {sample}")
        if args.apply:
            db.users.update_one(
                {"_id": patient["_id"], "role": "patient"},
                {"$set": {"tags": sample, "updated_at": now}},
            )

    print(f"[{mode} DONE] tags_added={tags_added}, pkgs_added={pkgs_added}, demo_patients_tagged={demo_tagged}, imported_patients_touched=0")


if __name__ == "__main__":
    main()
