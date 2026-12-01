"""Signed rule versions and reproducible, manually reconciled clinical reports."""
import hashlib
from datetime import datetime, timedelta, timezone

from bson import ObjectId

from app.core.patient_identity import resolve_unique_account
from app.db.transactions import run_transaction_with_dedup_retry
from app.schemas.health_data_threshold import AlertCreate
from app.services.clinical_quality_exports import export_csv, export_html
from app.services.clinical_quality_metrics import compute_metrics
from app.services.clinical_quality_scope import (
    check_account, failure, object_id, patient_scope, permitted_centers,
)
from app.services.health_alert_service import HealthAlertService
from app.services.notification_service import NotificationService

MAX_RECORDS = 10_000


def _time():
    instant = datetime.now(timezone.utc).replace(tzinfo=None)
    return instant.replace(microsecond=instant.microsecond // 1000 * 1000)


def _key(kind, actor_id, operation_id):
    data = f"{kind}\0{actor_id}\0{operation_id}".encode()
    return ObjectId(hashlib.sha256(data).hexdigest()[:24])


def _json(row, *, exclude=()):
    return {"id": str(row["_id"]), **{k: value for k, value in row.items()
            if k not in {"_id", *exclude} and not k.startswith("_")}}


def _rule(row):
    result = _json(row)
    signed = {entry["center_id"] for entry in row["signatures"]}
    result["status"] = ("retired" if row.get("retirement") else
                        "signed" if signed == set(row["center_ids"]) else "draft")
    return result


def _report(row):
    return _json(row, exclude={"roster", "audit", "operation_id"})


def _window(start, end):
    if start.utcoffset() is None or end.utcoffset() is None:
        raise failure("QUALITY_DATE_TIMEZONE_REQUIRED", "报告日期必须包含时区")
    if end <= start or end - start > timedelta(days=366):
        raise failure("QUALITY_WINDOW_INVALID", "请选择不超过 366 天的有效报告时间范围")
    return tuple(value.astimezone(timezone.utc).replace(tzinfo=None) for value in (start, end))


async def _atomic(db, callback):
    return await run_transaction_with_dedup_retry(
        db, callback, error_code="CLINICAL_QUALITY_TRANSACTION_UNAVAILABLE",
        error_message="报告事务状态无法确认，请用相同请求重试")


async def _read_rows(collection, scope, date_field, start, end, criteria, fields, session):
    query = {"patient_id": {"$in": list(scope)}, date_field: {"$gte": start, "$lt": end},
             "$expr": {"$and": [{"$eq": [{"$type": "$patient_id"}, "string"]},
                                {"$eq": [{"$type": "$" + date_field}, "date"]}]}}
    rows = await collection.find({**query, **criteria}, {field: 1 for field in fields}, session=session).sort(
        [(date_field, 1), ("_id", 1)]).limit(MAX_RECORDS + 1).to_list(length=MAX_RECORDS + 1)
    if len(rows) > MAX_RECORDS:
        raise failure("QUALITY_RECORD_LIMIT", "来源记录超出一次报告上限，请缩短报告周期")
    return rows


async def _date_quality(collection, scope, date_field, criteria, session):
    rows = await collection.aggregate([
        {"$match": {"patient_id": {"$in": list(scope)}, **criteria,
                    "$expr": {"$eq": [{"$type": "$patient_id"}, "string"]}}},
        {"$group": {"_id": {"$type": "$" + date_field}, "count": {"$sum": 1}}},
    ], session=session).to_list(length=None)
    missing = sum(row["count"] for row in rows if row["_id"] in {"missing", "null"})
    return {"missing": missing,
            "invalid": sum(row["count"] for row in rows if row["_id"] not in {"missing", "null", "date"})}


class ClinicalQualityService:
    def __init__(self, db):
        self.db = db
        self.rules = db.clinical_quality_rules
        self.reports = db.clinical_quality_reports
        self.grants = db.clinical_quality_center_authorizations
        self.events = db.clinical_quality_authorization_events

    async def _fence_center_authority(self, actor_id, project_id, centers, session):
        changed = await self.grants.update_many({
            "account_id": actor_id, "project_id": project_id, "center_id": {"$in": centers}, "active": True,
        }, {"$inc": {"_use_version": 1}}, session=session)
        if changed.matched_count != len(centers):
            raise failure("QUALITY_CENTER_SCOPE_FORBIDDEN", "中心权限已变化，请重新核对", 403)

    async def authorizations(self, actor, project_id):
        actor_id = await check_account(self.db, actor)
        query = {"project_id": project_id} if actor.role == "admin" else {"project_id": project_id, "account_id": actor_id}
        rows = await self.grants.find(query).sort([("center_id", 1), ("account_id", 1)]).limit(500).to_list(length=500)
        return [_json(row) for row in rows]

    async def set_authorization(self, actor, payload):
        async def operation(session):
            actor_id = await check_account(self.db, actor, session=session)
            if actor.role != "admin":
                raise failure("QUALITY_ADMIN_REQUIRED", "中心权限由管理员登记", 403)
            values = payload.model_dump(exclude={"operation_id"})
            account = await resolve_unique_account(self.db, payload.account_id, session=session)
            if (not account or account.get("role") not in {"doctor", "health_manager"}
                    or (payload.active and account.get("is_active") is not True)):
                raise failure("QUALITY_MEDICAL_ACCOUNT_REQUIRED", "请选择有唯一身份的医护账号")
            values["account_id"] = account_id = str(account["_id"])
            receipt_id = _key("center_authorization", actor_id, payload.operation_id)
            previous = await self.events.find_one({"_id": receipt_id}, session=session)
            if previous:
                if previous["values"] != values:
                    raise failure("QUALITY_OPERATION_CONFLICT", "请求编号已用于其他操作", 409)
                return previous["result"]
            now = _time()
            key = f"{payload.project_id}:{payload.center_id}:{account_id}"
            document = {"_id": key, **values, "updated_at": now, "updated_by": actor_id}
            await self.grants.replace_one({"_id": key}, document, upsert=True, session=session)
            result = _json(document)
            await self.events.insert_one({"_id": receipt_id, "values": values, "result": result}, session=session)
            return result
        return await _atomic(self.db, operation)

    async def list_rules(self, actor, project_id):
        actor_id = await check_account(self.db, actor)
        query = {"project_id": project_id}
        if actor.role != "admin":
            centers = await permitted_centers(self.db, actor_id, project_id)
            query["center_ids"] = {"$in": sorted(centers)}
        rows = self.rules.find(query).sort([("created_at", -1), ("_id", -1)]).limit(100)
        return [_rule(row) async for row in rows]

    async def create_rule(self, actor, payload):
        async def operation(session):
            actor_id = await check_account(self.db, actor, session=session)
            centers = await permitted_centers(self.db, actor_id, payload.project_id, session=session)
            if actor.role != "admin" and (actor.role != "doctor" or not set(payload.center_ids) <= centers):
                raise failure("QUALITY_RULE_ACCESS_REQUIRED", "规则需由具备全部所选中心权限的医生或管理员起草", 403)
            identifier = _key("rule", actor_id, payload.operation_id)
            spec = payload.model_dump(exclude={"operation_id"})
            row = await self.rules.find_one({"_id": identifier}, session=session)
            if row:
                if {key: row[key] for key in spec} != spec:
                    raise failure("QUALITY_OPERATION_CONFLICT", "请求编号已用于其他规则版本", 409)
                return _rule(row)
            if actor.role != "admin":
                await self._fence_center_authority(actor_id, payload.project_id, payload.center_ids, session)
            row = {"_id": identifier, **spec, "created_at": _time(), "created_by": actor_id,
                   "signatures": [], "retirement": None}
            await self.rules.insert_one(row, session=session)
            return _rule(row)
        return await _atomic(self.db, operation)

    async def sign(self, actor, rule_id, center_id, note):
        async def operation(session):
            actor_id = await check_account(self.db, actor, session=session)
            row = await self._get(self.rules, rule_id, session=session)
            centers = await permitted_centers(self.db, actor_id, row["project_id"], session=session)
            if (actor.role != "doctor" or center_id not in centers or center_id not in row["center_ids"]
                    or row["created_by"] == actor_id):
                raise failure("QUALITY_SIGNER_REQUIRED", "须由具有该中心权限的另一名医生签认", 403)
            if row["retirement"]:
                raise failure("QUALITY_RULE_RETIRED", "此规则版本已停用", 409)
            previous = next((item for item in row["signatures"] if item["center_id"] == center_id), None)
            if previous:
                if previous["signed_by"] == actor_id and previous["note"] == note:
                    return _rule(row)
                raise failure("QUALITY_ALREADY_SIGNED", "这个中心已签认此版本", 409)
            await self._fence_center_authority(actor_id, row["project_id"], [center_id], session)
            entry = {"center_id": center_id, "signed_by": actor_id, "signed_at": _time(), "note": note}
            await self.rules.update_one({"_id": row["_id"]}, {"$push": {"signatures": entry}}, session=session)
            return _rule({**row, "signatures": [*row["signatures"], entry]})
        return await _atomic(self.db, operation)

    async def retire(self, actor, rule_id, note):
        async def operation(session):
            actor_id = await check_account(self.db, actor, session=session)
            if actor.role != "admin":
                raise failure("QUALITY_ADMIN_REQUIRED", "规则停用须由管理员登记", 403)
            row = await self._get(self.rules, rule_id, session=session)
            if row["retirement"]:
                return _rule(row)
            retirement = {"retired_by": actor_id, "retired_at": _time(), "note": note}
            await self.rules.update_one({"_id": row["_id"]}, {"$set": {"retirement": retirement}}, session=session)
            return _rule({**row, "retirement": retirement})
        return await _atomic(self.db, operation)

    async def _get(self, collection, identifier, *, session=None):
        row = await collection.find_one({"_id": object_id(identifier)}, session=session)
        if row is None:
            raise failure("QUALITY_RECORD_NOT_FOUND", "记录不存在或不可访问", 404)
        return row

    async def _scope(self, actor, actor_id, project_id, centers, *, session=None, required=None):
        if actor.role != "admin":
            authorized = await permitted_centers(self.db, actor_id, project_id, session=session)
            if not set(centers) <= authorized:
                raise failure("QUALITY_CENTER_SCOPE_FORBIDDEN", "至少一个中心超出当前账号的授权", 403)
        roster = await patient_scope(
            self.db, actor, project_id, centers, session=session, required=required)
        if required is not None and roster != required:
            raise failure("QUALITY_REPORT_SCOPE_CHANGED", "报告中的患者归属或访问授权已发生变化", 403)
        return roster

    async def generate(self, actor, payload):
        start, end = _window(payload.start, payload.end)

        async def operation(session):
            actor_id = await check_account(self.db, actor, session=session)
            rule = await self._get(self.rules, payload.rule_id, session=session)
            if not set(payload.center_ids) <= set(rule["center_ids"]):
                raise failure("QUALITY_RULE_SCOPE_MISMATCH", "选定中心超出规则适用范围", 403)
            project_id = rule["project_id"]
            scope = {"project_id": project_id, "center_ids": payload.center_ids, "start": start, "end": end}
            if payload.patient_id:
                if len(payload.center_ids) != 1:
                    raise failure("QUALITY_PATIENT_SCOPE_NEEDS_CENTER", "单患者报告只可选择一个中心")
                scope["patient_id"] = payload.patient_id
            identifier = _key("report", actor_id, payload.operation_id)
            existing = await self.reports.find_one({"_id": identifier}, session=session)
            if existing:
                if existing["scope"] != scope or existing["rule"]["id"] != payload.rule_id:
                    raise failure("QUALITY_OPERATION_CONFLICT", "请求编号已用于其他报告", 409)
                await self._authorize_report(actor, actor_id, existing, session=session)
                return _report(existing)
            if _rule(rule)["status"] != "signed":
                raise failure("QUALITY_RULE_NOT_SIGNED", "校验规则须经各适用中心签认，且仍有效", 409)
            if actor.role != "admin":
                await self._fence_center_authority(actor_id, project_id, payload.center_ids, session)
            selected = {payload.patient_id: payload.center_ids[0]} if payload.patient_id else None
            roster = await self._scope(actor, actor_id, project_id, payload.center_ids,
                                       session=session, required=selected)
            if set(roster.values()) != set(payload.center_ids):
                raise failure("QUALITY_NO_VERIFIED_SCOPE", "至少一个中心在当前范围内没有可核验的患者", 422)
            # Serialize new reports with retirement of the chosen rule.
            await self.rules.update_one({"_id": rule["_id"]}, {"$inc": {"_use_version": 1}}, session=session)
            assessments = (await _read_rows(
                self.db.icf_assessments, roster, "assessed_at", start, end, {"review_status": "reviewed"},
                ("items", "assessed_at", "patient_id", "mutation_version"), session) if rule["icf"] else [])
            followups = (await _read_rows(
                self.db.followup_records, roster, "scheduled_date", start, end, {"deleted": {"$ne": True}},
                ("status", "scheduled_date", "patient_id", "mutation_version"), session) if rule["followup"] else [])
            quality = {}
            if rule["icf"]:
                quality["icf_assessments"] = await _date_quality(
                    self.db.icf_assessments, roster, "assessed_at", {"review_status": "reviewed"}, session)
            if rule["followup"]:
                quality["followup_records"] = await _date_quality(
                    self.db.followup_records, roster, "scheduled_date", {"deleted": {"$ne": True}}, session)
            metrics, audit = compute_metrics(rule, roster, assessments, followups)
            centers = []
            for center in payload.center_ids:
                center_patients = {identifier for identifier, value in roster.items() if value == center}
                center_metrics, _ = compute_metrics(
                    rule, center_patients, [row for row in assessments if row["patient_id"] in center_patients],
                    [row for row in followups if row["patient_id"] in center_patients])
                centers.append({"center_id": center, "patient_count": len(center_patients), "metrics": center_metrics})
            row = {"_id": identifier, "scope": scope, "rule": _rule(rule), "roster": list(roster.items()),
                   "patient_count": len(roster), "created_by": actor_id, "generated_at": _time(),
                   "metrics": metrics, "centers": centers, "date_quality": quality, "audit": audit,
                   "comparison_history": [], "status": "pending_comparison"}
            await self.reports.insert_one(row, session=session)
            return _report(row)
        return await _atomic(self.db, operation)

    async def _authorize_report(self, actor, actor_id, report, *, session=None):
        scope = report["scope"]
        await self._scope(actor, actor_id, scope["project_id"], scope["center_ids"],
                          session=session, required=dict(report["roster"]))

    async def list_reports(self, actor, project_id, skip, limit):
        actor_id = await check_account(self.db, actor)
        query = {"scope.project_id": project_id}
        if actor.role != "admin":
            centers = await permitted_centers(self.db, actor_id, project_id)
            query["scope.center_ids"] = {"$not": {"$elemMatch": {"$nin": sorted(centers)}}}
        # Headers contain request identifiers, not clinical aggregates. Opening an item rechecks its original roster.
        fields = {"scope.project_id": 1, "scope.center_ids": 1, "scope.start": 1, "scope.end": 1,
                  "generated_at": 1, "status": 1, "rule.title": 1}
        cursor = self.reports.find(query, fields).sort([("generated_at", -1), ("_id", -1)]).skip(skip).limit(limit)
        return [_json(row) async for row in cursor]

    async def report(self, actor, report_id, *, include_export=False, printable=False):
        async def operation(session):
            actor_id = await check_account(self.db, actor, session=session)
            row = await self._get(self.reports, report_id, session=session)
            await self._authorize_report(actor, actor_id, row, session=session)
            if not include_export:
                return _report(row)
            if row["status"] != "reconciled":
                raise failure("QUALITY_REPORT_NOT_RECONCILED", "人工复算一致后可导出正式质控报告", 409)
            return export_html(row) if printable else export_csv(row)
        return await _atomic(self.db, operation)

    async def compare(self, actor, report_id, payload):
        async def operation(session):
            actor_id = await check_account(self.db, actor, session=session)
            if actor.role != "doctor":
                raise failure("QUALITY_REVIEWER_REQUIRED", "须由获授权医生登记独立复算结果", 403)
            row = await self._get(self.reports, report_id, session=session)
            scope = row["scope"]
            await self._scope(actor, actor_id, scope["project_id"], scope["center_ids"],
                              session=session, required=dict(row["roster"]))
            values = sorted((count.model_dump() for count in payload.counts), key=lambda value: value["metric"])
            prior = next((entry for entry in row["comparison_history"]
                          if entry["operation_id"] == payload.operation_id and entry["actor_id"] == actor_id), None)
            if prior:
                if prior["reference"] != payload.evidence_reference or prior["counts"] != values:
                    raise failure("QUALITY_OPERATION_CONFLICT", "请求编号已用于其他复算记录", 409)
                return _report(row)
            if len(row["comparison_history"]) >= 100:
                raise failure("QUALITY_COMPARISON_LIMIT", "此报告已有 100 次复算，请重新生成报告追查差异", 409)
            if row["status"] == "reconciled":
                raise failure("QUALITY_REPORT_ALREADY_RECONCILED", "报告已完成复算，原记录不可修改", 409)
            expected = sorted(({key: item[key] for key in ("metric", "numerator", "denominator")}
                               for item in row["metrics"]), key=lambda value: value["metric"])
            if [value["metric"] for value in values] != [value["metric"] for value in expected]:
                raise failure("QUALITY_COMPARISON_INCOMPLETE", "每项报告指标都须提供一组独立复算结果")
            matched = values == expected
            await self._fence_center_authority(actor_id, scope["project_id"], scope["center_ids"], session)
            entry = {"operation_id": payload.operation_id, "actor_id": actor_id, "at": _time(),
                     "reference": payload.evidence_reference, "counts": values, "matched": matched}
            status = "reconciled" if matched else "discrepancy"
            await self.reports.update_one({"_id": row["_id"]}, {"$set": {"status": status},
                                           "$push": {"comparison_history": entry}}, session=session)
            return _report({**row, "status": status, "comparison_history": [*row["comparison_history"], entry]})
        return await _atomic(self.db, operation)

    async def notify_findings(self, actor, report_id, note):
        async def operation(session):
            actor_id = await check_account(self.db, actor, session=session)
            if actor.role != "doctor":
                raise failure("QUALITY_REVIEWER_REQUIRED", "患者质控提醒须由获授权医生确认", 403)
            report = await self._get(self.reports, report_id, session=session)
            await self._authorize_report(actor, actor_id, report, session=session)
            scope = report["scope"]
            identifier = scope.get("patient_id")
            if not identifier:
                raise failure("QUALITY_ALERT_REQUIRES_PATIENT", "请从已复算的单患者报告发出提醒", 409)
            if report["status"] != "reconciled":
                raise failure("QUALITY_REPORT_NOT_RECONCILED", "患者质控提醒须等待人工复算一致", 409)
            if report.get("alert_dispatch"):
                return report["alert_dispatch"], []
            rule = await self._get(self.rules, report["rule"]["id"], session=session)
            if _rule(rule)["status"] != "signed":
                raise failure("QUALITY_RULE_NOT_SIGNED", "原报告规则已停用，无法发出提醒", 409)
            await self._fence_center_authority(actor_id, scope["project_id"], scope["center_ids"], session)
            await self.rules.update_one({"_id": rule["_id"]}, {"$inc": {"_use_version": 1}}, session=session)
            alert_service = HealthAlertService(self.db)
            now = _time()
            alerts, notifications = [], []
            for item in report["metrics"]:
                if item["state"] != "breach":
                    continue
                metric = item["metric"]
                identity = f'{identifier}\0{metric}\0{rule["_id"]}\0{scope["start"]}\0{scope["end"]}'
                alert_id = _key("quality_alert", "system", identity)
                created = await alert_service.write_quality_alert(AlertCreate(
                    health_data_id=report_id, patient_id=identifier, data_type="icf_metric", value=item["value"],
                    alert_level="warning", recorded_at=now.replace(tzinfo=timezone.utc),
                    metadata={"metric_key": metric, "metric_name": item["label"],
                              "rule_id": str(rule["_id"]), "report_id": report_id,
                              "message": f'{item["label"]} {item["numerator"]}/{item["denominator"]} 超出签认口径',
                              "source": "signed_clinical_quality"}),
                    alert_id, session=session)
                if created:
                    alerts.append({"metric_key": metric, "alert_id": str(alert_id)})
                    notifications.extend(created)
            receipt = {"actor_id": actor_id, "at": now, "note": note, "triggered": alerts,
                       "notified_count": len(notifications)}
            await self.reports.update_one({"_id": report["_id"]}, {"$set": {"alert_dispatch": receipt}}, session=session)
            return receipt, notifications

        receipt, notifications = await _atomic(self.db, operation)
        for identifier in notifications:
            await NotificationService.deliver_notification(self.db, identifier)
        return receipt
