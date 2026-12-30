"""Structured clinical drafts and immutable patient-visible versions.

The existing version/item collections own prescription content. Legacy raw
plans and exercises are never silently promoted into patient instructions.
"""
import hashlib
from copy import deepcopy
from datetime import datetime, timezone

from bson import ObjectId, json_util
from pymongo.errors import DuplicateKeyError
from pydantic import ValidationError

from app.episodes.scope import constrain, tracking_summary
from app.core.exceptions import AppBaseException
from app.core.fences import AccountFenceStore, PatientFenceStore, dual_bump, legacy_document_fence
from app.core.clinical_scope import clinical_scope
from app.core.patient_access import (PatientAccessError, is_domain_state_unavailable,
                                     patient_assignment_field, patient_domain_context)
from app.core.patient_identity import resolve_unique_account
from app.integrations.forms import patient_self
from app.models.health_record import FollowUpRecord

# 栅栏名域化（T67 缺陷 1）：康复发布域的并发授权栅栏不与质控等域共用泛化名
# "access"——同名栅栏会让同一账号（account_fences 复合键）与同一患者文档
# （clinical_patients._fence_{name} 字段）的跨域计数互相污染 CAS 复核。
# 取 "rehab_publish"：该栅栏守护的是发布域的草稿/发布/撤回写授权（账号态 +
# 患者归属态两次复核），命名直指被守护的写域。
REHAB_PUBLISH_FENCE = "rehab_publish"
from app.services import rehab_training_tasks as training
from app.db.transactions import run_transaction
from app.schemas.rehab_publication import GenerateComprehensiveDraft, PublicationContent, PublicationItem, SavePublicationDraft
from app.services.rehab_clinical_config import load_contraindication_rules, load_signature_declaration
from app.services.rehab_draft_generation import (
    DRAFT_CATEGORIES, REVIEWED_RULES, fence_reviewed_rules, matching_reviewed_rules, reviewed_basis, suggest_exercises,
)
from app.services.rehab_contraindication_service import (
    build_patient_context, evaluate_contraindications, findings_summary, split_findings,
)

WORKFLOW = "patient_publication"
OPERATIONS = "rehab_publication_operations"


def error(code, message, status=409, details=None):
    return AppBaseException(message, status_code=status, error_code=code, details=details)


async def run_rehab_transaction(db, callback):
    return await run_transaction(db, callback,
        error_code="REHAB_TRANSACTION_UNAVAILABLE",
        error_message="康复事务未能确认提交，请使用相同请求重试")


def now_utc():
    stamp = datetime.now(timezone.utc).replace(tzinfo=None)
    return stamp.replace(microsecond=(stamp.microsecond // 1000) * 1000)


def utc_iso(value):
    if not isinstance(value, datetime):
        raise error("REHAB_PUBLICATION_INVALID", "已发布方案时间结构异常", 503)
    return value.replace(tzinfo=timezone.utc).isoformat() if value.tzinfo is None else value.astimezone(timezone.utc).isoformat()


def public_content(snapshot):
    if not isinstance(snapshot, dict):
        raise error("REHAB_PUBLICATION_INVALID", "康复方案内容结构异常", 503)
    keys = ("name", "description", "goal", "start_date", "end_date", "frequency", "patient_instructions")
    result = {key: deepcopy(snapshot[key]) for key in keys if key in snapshot}
    for key in ("start_date", "end_date"):
        if result.get(key) is not None:
            result[key] = utc_iso(result[key])
    try:
        return PublicationContent.model_validate(result).model_dump(mode="json", exclude_none=True)
    except ValidationError:
        raise error("REHAB_PUBLICATION_INVALID", "康复方案内容结构异常", 503) from None


def public_item(item):
    # Validation is also a projection: no raw metadata, history or account data.
    keys = PublicationItem.model_fields
    try:
        value = PublicationItem.model_validate({key: value for key, value in item.items() if key in keys})
        if not value.item_id:
            raise ValueError("missing item identity")
        return value.model_dump(exclude_none=True)
    except (ValidationError, ValueError, AttributeError):
        raise error("REHAB_PUBLICATION_INVALID", "康复处方内容结构异常", 503) from None


class RehabPublicationService:
    def __init__(self, db):
        self.db = db
        self.plans = db.rehab_plans
        self.versions = db.rehab_plan_versions
        self.items = db.rehab_prescription_items
        self.operations = db[OPERATIONS]

    async def quality_process_snapshot(self, patient_ids, **options):
        """Read current publication facts without exposing draft content."""
        from app.services.quality_process_queries import monitoring_pipeline
        rows = await self.plans.aggregate(monitoring_pipeline("rehab_plan", patient_ids,
            versions_collection=self.versions.name, **options)).to_list(length=1)
        return rows[0] if rows else {}

    @staticmethod
    def _clinical_writer(actor):
        if actor.role not in {"doctor", "health_manager"}:
            raise error("REHAB_CLINICIAN_REQUIRED", "需要医护确认权限", 403)

    async def ensure_storage(self):
        hello = await self.db.client.admin.command("hello")
        if not hello.get("setName"):
            raise error("REHAB_TRANSACTIONS_REQUIRED", "康复发布需要 MongoDB 副本集事务", 503)
        await self.versions.create_index([("plan_id", 1), ("version_no", 1)], unique=True,
                                        name="rehab_plan_version_number_unique")
        await self.items.create_index([("version_id", 1), ("item_id", 1)], unique=True,
                                     name="rehab_version_item_unique")

    async def _account(self, identifier, session):
        # 账号层（两种域模式下账号均仍在 users 集合）按字面读取认证主体自身；
        # 患者实体校验不经过此处（见 _authorize 域分派）：legacy 账号与患者
        # 实体同文档，canonical 二者拆分（临床实体在 clinical_patients，
        # 账号↔实体关系由 patient_account_links 显式承载）。
        # （R1-A3 收敛：唯一账号解析迁 core/patient_identity.resolve_unique_account
        # ——统一为 identity_key 归组口径。原 raw 双字面 $in 实现对 canonical
        # ObjectId 字符串的候选集与归组口径结果一致；理论差异仅在非 canonical
        # 形态的合法 ObjectId 字符串（如大写 hex）下归组口径多出一个 canonical
        # 字符串候选，见报告行为变化清单。同键多文档返回 None 由调用方
        # REHAB_ACCOUNT_UNAVAILABLE 防护兜住。）
        return await resolve_unique_account(self.db, identifier, session=session)

    async def _access_fence(self, document, session):
        # LEGACY-SHAPE: legacy 载体——users 账号文档 _access_fence 计数（账号与
        # 患者实体同文档，一次 $inc 同时覆盖两种语义）。canonical 分支已拆分为
        # 双载体（见 _fence_writes 的 dual_bump）。
        # 迁移窗口约束（cutover plan §3.3）：切换时存量栅栏计数不迁移（仅 CAS
        # 复核用，无业务含义），canonical 双载体从当前值重新起算；但切换窗口内
        # 本旧载体必须停止递增，否则回拨 legacy 后旧计数失效。
        # （R1-A2 收敛：骨架迁 fences.legacy_document_fence——本调用点无 CAS
        # 复核，账号文档由 _account 在同事务内核实，行为逐字不变。）
        await legacy_document_fence(self.db.users, document, "_access_fence",
            session=session, error_code="REHAB_ACCESS_FENCE_INVALID",
            error_message="账号并发状态异常")

    async def _patient_document(self, context, plan):
        """患者实体读取下沉内核（域分派）；本域只保留错误码映射与可用性精化。

        内核负责域载体选择（legacy: users / canonical: clinical_patients）、
        ObjectId/string 双字面兼容、身份歧义 503 防护与 canonical 的
        status=active 判定；本域把「患者不存在」映射为本域错误码
        REHAB_PATIENT_UNAVAILABLE（404），域状态不可用（503）原样透传。
        """
        try:
            patient = await context.load_patient_doc(str(plan.get("patient_id", "")))
        except PatientAccessError as failure:
            if is_domain_state_unavailable(failure):
                raise
            raise error("REHAB_PATIENT_UNAVAILABLE", "患者档案不可用", 404) from None
        # LEGACY-SHAPE: legacy 用户文档的可用性载体是 is_active（canonical
        # 文档无该字段，其可用性已由内核按 status=active 统一判定）。
        # domain-dispatch: 迁移完成后可删
        if not context.is_canonical and patient.get("is_active") is not True:
            raise error("REHAB_PATIENT_UNAVAILABLE", "患者档案不可用", 404)
        return patient

    async def _authorize(self, plan, actor, session, *, write=False, fence=False, context=None):
        # 域分派下沉内核（core/patient_access.patient_domain_context）：域模式
        # 一次读取，患者实体读取与本人身份核验复用同一上下文；服务层只保留
        # 本域业务差异（角色归属策略、栅栏载体、错误码族）。
        # 状态读取失败/未知状态时内核自然传播 503 fail-closed。
        if context is None:
            context = await patient_domain_context(self.db, session=session)
        account = await self._account(str(actor.id), session)
        if not account or account.get("is_active") is not True or account.get("role") != actor.role:
            raise error("REHAB_ACCOUNT_UNAVAILABLE", "当前账号不可用", 403)
        patient = await self._patient_document(context, plan)
        if actor.role == "patient":
            # 本人核验下沉内核：legacy 同文档身份 / canonical verified 链接解析
            # （无链接患者无法访问，属预期形态，绝不回退同 ID 假设）。
            try:
                await context.resolve_self_patient_entity(actor, context.entity_id(patient))
            except PatientAccessError as failure:
                if is_domain_state_unavailable(failure):
                    raise
                raise error("REHAB_PATIENT_FORBIDDEN", "无权访问该患者的康复方案", 403) from None
            if write:
                raise error("REHAB_PATIENT_FORBIDDEN", "无权访问该患者的康复方案", 403)
        elif actor.role in {"doctor", "health_manager"}:
            # 归属字段与 legacy 同构（迁移保留原归属列表与 ID 字面量）；
            # canonical 可用性语义已由内核的 status=active 判定内建。
            assigned = patient.get(patient_assignment_field(actor.role))
            if not isinstance(assigned, list) or str(account["_id"]) not in {str(value) for value in assigned}:
                raise error("REHAB_PATIENT_NOT_ASSIGNED", "当前未分配管理该患者", 403)
            scope = await clinical_scope(self.db, context.entity_id(patient), patient, account,
                                         actor.role, session=session)
            if not scope["clinical_access"]:
                raise error(scope["reason_code"], scope["message"], 403)
        elif actor.role != "admin" or write:
            raise error("REHAB_CLINICIAN_REQUIRED", "需要医护确认权限", 403)
        if fence:
            await self._fence_writes(context, account, patient, session)
        return patient

    async def _fence_writes(self, context, account, patient, session):
        # DOMAIN-BRANCH: 栅栏载体按域分派（迁移完成、canonical 全量后，
        # legacy 双跳载体分支可整体删除）。
        # domain-dispatch: 迁移完成后可删
        if context.is_canonical:
            # canonical 双载体（cutover plan §3.2/3.3）：账号态 → account_fences
            # 独立集合计数；患者归属态 → clinical_patients 文档
            # _fence_rehab_publish 字段（栅栏名域化，T67 缺陷 1：不与质控等
            # 域共用泛化名，避免同账号/同患者文档跨域计数互相污染 CAS 复核）。
            # 迁移窗口约束：存量计数不迁移（仅 CAS 复核用），双载体从
            # 空白起算，且旧载体（users._access_fence）在切换窗口内停止递增。
            # 两次复核必须在同一事务内（session 透传），任一跳失败整体
            # 回滚；并发归属撤写与患者载体 $inc 写冲突触发事务重试，重试后
            # 重新读取授权快照即拒绝。账号侧载体与 users 文档分离（§3.2
            # 「账号撤权写入与栅栏递增互不干扰」）：users 停用不与本次事务
            # 写集冲突，进行中的快照授权写照常提交，停用对其后续写入立即
            # 生效；撤权路径参与账号载体计数后可进一步对账关闭该窗口。
            await dual_bump(
                (AccountFenceStore(self.db), str(account["_id"]), REHAB_PUBLISH_FENCE),
                (PatientFenceStore(self.db), context.entity_id(patient), REHAB_PUBLISH_FENCE),
                session=session)
            return
        # LEGACY-SHAPE: legacy 载体——账号与患者实体同文档，一次 $inc 同时覆盖
        # 两种语义；账号与患者同文档时只递增一次（去重是 legacy 形态约束）。
        await self._access_fence(account, session)
        if account["_id"] != patient["_id"]:
            await self._access_fence(patient, session)

    async def _plan(self, plan_id, session):
        if not ObjectId.is_valid(plan_id):
            raise error("REHAB_PLAN_NOT_FOUND", "康复方案不存在", 404)
        plan = await self.plans.find_one({"_id": ObjectId(plan_id)}, session=session)
        if not plan or not plan.get("patient_id"):
            raise error("REHAB_PLAN_NOT_FOUND", "康复方案不存在", 404)
        return plan

    async def _touch_plan(self, plan, session, *, changes=None, extra_query=None,
                          conflict_code="REHAB_PLAN_CONFLICT",
                          conflict_message="康复方案已变化，请重新读取"):
        """_publication_fence 载体函数（R1-A2 收敛：发布域唯一实现，原
        rehab_feedback.submit 的内联 guard+find_one_and_update 复用本载体）。

        extra_query：调用方的并发防护条件折入定位查询（患者反馈提交路径以
        published_version_id/status/deleted 锚定「读取时的发布快照仍有效」），
        CAS 语义不变：matched != 1 即方案已变化，拒绝写。conflict_code/
        conflict_message 参数化：反馈域保留自己的 409 码
        （REHAB_FEEDBACK_VERSION_CHANGED），503 栅栏形态码统一为
        REHAB_PUBLICATION_INVALID（前端未消费旧 REHAB_FEEDBACK_INVALID_FENCE，
        见报告行为变化清单）。
        """
        guard = plan.get("_publication_fence", 0)
        if type(guard) is not int or guard < 0:
            raise error("REHAB_PUBLICATION_INVALID", "康复方案并发状态异常", 503)
        update = {"$inc": {"_publication_fence": 1}}
        if changes:
            update["$set"] = changes
        query = {"_id": plan["_id"]}
        if extra_query:
            query.update(extra_query)
        result = await self.plans.update_one(query, update, session=session)
        if result.matched_count != 1:
            raise error(conflict_code, conflict_message)

    def _operation(self, plan_id, actor, kind, payload):
        identity = [plan_id, str(actor.id), payload.request_id]
        key = hashlib.sha256(json_util.dumps(identity).encode()).hexdigest()
        body = payload.model_dump(mode="json")
        for item in body.get("items") or []:
            if isinstance(item, dict) and item.get("training_slots") is None:
                item.pop("training_slots", None)
        if kind == "publish" and body.get("training_replacement_confirmed") is None:
            body.pop("training_replacement_confirmed", None)
        if kind == "publish" and body.get("medication_reconciled") is None:
            # Preserve the operation identity used by existing publication clients.
            body.pop("medication_reconciled", None)
        fingerprint = hashlib.sha256(json_util.dumps([kind, body], sort_keys=True).encode()).hexdigest()
        return key, fingerprint

    async def _prior(self, key, fingerprint, session):
        previous = await self.operations.find_one({"_id": key}, session=session)
        if previous and previous["fingerprint"] != fingerprint:
            raise error("REHAB_IDEMPOTENCY_CONFLICT", "相同请求标识不能提交不同内容")
        return previous

    async def _record_operation(self, key, fingerprint, kind, plan_id, actor, result, session):
        await self.operations.insert_one({"_id": key, "fingerprint": fingerprint, "kind": kind,
            "plan_id": plan_id, "actor_id": str(actor.id), "at": now_utc(), "result": result}, session=session)

    async def _run(self, callback):
        for attempt in range(3):
            try:
                return await run_rehab_transaction(self.db, callback)
            except AppBaseException as exc:
                if not isinstance(exc.__cause__, DuplicateKeyError) or attempt == 2:
                    raise

    async def _draft_response(self, plan, session):
        identifier = plan.get("active_draft_version_id")
        draft = None
        if identifier:
            if not isinstance(identifier, str) or not ObjectId.is_valid(identifier):
                raise error("REHAB_DRAFT_INVALID", "康复草稿引用异常", 503)
            version = await self.versions.find_one({"_id": ObjectId(identifier), "plan_id": str(plan["_id"]),
                "workflow": WORKFLOW, "status": "draft"}, session=session)
            if not version:
                raise error("REHAB_DRAFT_INVALID", "康复草稿引用异常", 503)
            entries = await self.items.find({"version_id": identifier, "plan_id": str(plan["_id"])} , session=session).sort("position", 1).to_list(length=201)
            draft = {"id": identifier, "revision": version["draft_revision"], "version_no": version["version_no"],
                     "content": public_content(version["snapshot"]), "items": [public_item(item) for item in entries],
                     "contraindication_findings": version.get("contraindication_findings"),
                     "generation_basis": version.get("generation_basis"),
                     "comprehensive_generation": version.get("comprehensive_generation")}
        published = None
        signature = None
        published_generation = None
        published_source_review_required = False
        if plan.get("published_version_id") and plan.get("status") not in {"cancelled", "canceled", "archived"}:
            version = await self._published(plan, session)
            published = self._patient_projection(plan, version)
            await training.attach(self.db, plan, published, session)
            signature = self._signature_projection(version)
            published_generation = version.get("comprehensive_generation")
            if version.get("generation_basis"):
                try:
                    await reviewed_basis(self.db, plan["patient_id"], session, plan=plan, expected=version["generation_basis"],
                                         fence=False)
                except AppBaseException as exc:
                    if exc.error_code != "REHAB_GENERATION_BASIS_CHANGED":
                        raise
                    published_source_review_required = True
        return {"plan_id": str(plan["_id"]), "draft": draft, "published": published,
                "published_version_id": plan.get("published_version_id"),
                "published_generation": published_generation,
                "published_source_review_required": published_source_review_required,
                "signature": signature,
                "completion_reassessment_id": (plan.get("completion") or {}).get("reassessment", {}).get("followup_id"),
                "completion_signed_by": (plan.get("completion") or {}).get("completed_by"),
                "publication_revision": plan.get("publication_revision", 0),
                "has_publication_history": plan.get("has_publication_history") is True}

    async def draft(self, plan_id, actor):
        async def read(session):
            plan = await self._plan(plan_id, session)
            if actor.role == "patient":
                raise error("REHAB_CLINICIAN_REQUIRED", "患者不能读取医护草稿", 403)
            await self._authorize(plan, actor, session)
            response = await self._draft_response(plan, session)
            if plan.get("episode_id") and actor.role in {"doctor", "health_manager"}:
                response["tracking"] = await tracking_summary(self.db, plan, session)
            return response
        return await run_rehab_transaction(self.db, read)

    async def _contraindication_findings(self, patient, items, patient_id, session):
        """对处方项执行禁忌规则引擎（规则口径可被 rehab_clinical_rules 覆盖）。"""
        context = build_patient_context(patient)
        rules = await load_contraindication_rules(self.db)
        head = await self.db.clinical_charts.find_one({"_id": str(patient_id)}, session=session)
        confirmed = (head or {}).get("confirmed_facts") or {}
        context["allergies"].extend(confirmed.get("allergens", []))
        context["diagnoses"].extend(confirmed.get("diagnoses", []))
        context["diagnosis_text"] = " ".join(context["diagnoses"]).lower()
        rules = list(rules)
        if confirmed.get("prohibited"):
            rules.append({"rule_id": "doctor-confirmed-restriction", "level": "block",
                          "when_item": {"text_includes_any": confirmed["prohibited"]},
                          "message": "「{item_name}」命中医生确认的禁用关键词，请核对病历",
                          "source": "clinical_fact_versions", "status": "confirmed"})
        treatments = [item for item in items if item.get("intervention_type") != "questionnaire"]
        findings = split_findings(evaluate_contraindications(context, treatments, rules))
        if confirmed:
            findings["fact_version"] = confirmed["version"]
        return findings

    async def _questionnaire_links(self, plan, items, session):
        task_ids = {item["questionnaire_task_id"] for item in items
                    if item.get("intervention_type") == "questionnaire"}
        return await patient_self.training_task_links(
            self.db, plan["patient_id"], task_ids, plan_id=str(plan["_id"]), session=session)

    async def generation_basis(self, plan_id, actor):
        self._clinical_writer(actor)

        async def read(session):
            plan = await self._plan(plan_id, session)
            await self._authorize(plan, actor, session, write=True)
            return await reviewed_basis(self.db, plan["patient_id"], session, plan=plan, preview=True)

        return await run_rehab_transaction(self.db, read)

    async def generate_draft(self, plan_id, actor, payload):
        self._clinical_writer(actor)
        comprehensive = isinstance(payload, GenerateComprehensiveDraft)
        if comprehensive:
            self._generation_rule_doctor(actor)
        await self.ensure_storage()
        kind = "generate_comprehensive_draft" if comprehensive else "generate_draft"
        operation = self._operation(plan_id, actor, kind, payload)

        async def prepare(session):
            plan = await self._plan(plan_id, session)
            await self._authorize(plan, actor, session, write=True, fence=True)
            if await self._prior(*operation, session):
                return None, None, await self._draft_response(plan, session)
            self.require_open_for_completion(plan)
            draft = (await self._draft_response(plan, session))["draft"]
            if (plan.get("active_draft_version_id") != payload.expected_draft_id
                    or (draft and draft["revision"] != payload.expected_draft_revision)):
                raise error("REHAB_DRAFT_CONFLICT", "康复草稿已变化，请重新读取")
            if draft and draft["items"]:
                if not draft.get("generation_basis"):
                    raise error("REHAB_MANUAL_DRAFT_PRESENT", "当前草稿已有手工干预，请保留并继续编辑", 422)
                if not payload.replace_generated:
                    raise error("REHAB_DRAFT_REPLACEMENT_REQUIRED", "请明确确认替换当前干预项", 422)
            if plan.get("status") in {"cancelled", "canceled", "archived"}:
                raise error("REHAB_PUBLICATION_STOPPED", "已取消或归档的方案不能生成草稿")
            basis = await reviewed_basis(self.db, plan["patient_id"], session, plan=plan,
                                         expected=payload.basis.model_dump(exclude_none=True),
                                         with_rule_evidence=comprehensive)
            if comprehensive:
                basis, evidence = basis
                items, references = await matching_reviewed_rules(self.db, actor, basis, evidence, session)
                if not items:
                    raise error("REHAB_GENERATION_RULES_UNAVAILABLE",
                        "已审阅随访暂无匹配的签认规则。请核对来源及匹配条件，或手工起草四类干预。", 422)
                categories = {item.intervention_type for item in items}
                generation = {"rules": references, "missing_categories": [name for name in DRAFT_CATEGORIES
                              if name not in categories], "definition_sha256": evidence["definition_sha256"]}
                return basis, (items, generation), None
            return basis, None, None

        basis, from_rules, prior = await self._run(prepare)
        if prior is not None:
            return prior
        if from_rules is not None:
            recommendations, generation = from_rules
        else:
            recommendations = await suggest_exercises(payload.reviewed_summary, basis["source"])
            generation = None
        save_payload = SavePublicationDraft(request_id=payload.request_id,
            expected_draft_id=payload.expected_draft_id, expected_draft_revision=payload.expected_draft_revision,
            content=payload.content, items=recommendations)
        return await self._save_draft(plan_id, actor, save_payload, basis=basis, operation=operation,
                                      comprehensive_generation=generation)

    @staticmethod
    def _generation_rule_doctor(actor):
        if actor.role != "doctor":
            raise error("REHAB_GENERATION_DOCTOR_REQUIRED", "请由医生签认或使用综合草案规则", 403)

    async def generation_rules(self, actor, *, skip=0, limit=50):
        self._generation_rule_doctor(actor)
        query = {"signed_by": str(actor.id), "active": True}
        rules = self.db[REVIEWED_RULES]
        rows = await rules.find(query).sort("_id", -1).skip(skip).limit(limit).to_list(length=limit)
        return {"items": [{"id": str(row["_id"]), "signed_at": utc_iso(row["signed_at"]), **row["rule"]}
                          for row in rows], "total": await rules.count_documents(query)}

    async def sign_generation_rule(self, actor, payload):
        self._generation_rule_doctor(actor)
        rule = payload.model_dump(exclude_none=True)
        author = str(actor.id)
        identity = ObjectId(hashlib.sha256(json_util.dumps([author, rule], sort_keys=True).encode()).hexdigest()[:24])
        stamp = now_utc()
        async def sign(session):
            account = await self._account(author, session)
            if not account or account.get("is_active") is not True or account.get("role") != "doctor":
                raise error("REHAB_GENERATION_DOCTOR_REQUIRED", "请由医生签认综合草案规则", 403)
            context = await patient_domain_context(self.db, session=session)
            if context.is_canonical:
                await AccountFenceStore(self.db).bump(str(account["_id"]), REHAB_PUBLISH_FENCE, session=session)
            else:
                await self._access_fence(account, session)
            rules = self.db[REVIEWED_RULES]
            await rules.update_one({"_id": identity}, {"$setOnInsert": {
                "signed_by": author, "signed_at": stamp, "rule": rule, "active": True}}, upsert=True, session=session)
            saved = await rules.find_one({"_id": identity, "signed_by": author, "rule": rule}, session=session)
            if not saved or not saved.get("active"):
                raise error("REHAB_GENERATION_RULE_INACTIVE", "同一规则已停用，请核对临床来源并签认新版本")
            return {"id": str(identity), "signed_at": utc_iso(saved["signed_at"]), **rule}
        return await self._run(sign)

    async def retire_generation_rule(self, actor, rule_id):
        self._generation_rule_doctor(actor)
        if not ObjectId.is_valid(rule_id):
            raise error("REHAB_GENERATION_RULE_NOT_FOUND", "没有找到签认规则", 404)
        result = await self.db[REVIEWED_RULES].update_one(
            {"_id": ObjectId(rule_id), "signed_by": str(actor.id), "active": True},
            {"$set": {"active": False, "retired_at": now_utc()}})
        if result.matched_count != 1:
            raise error("REHAB_GENERATION_RULE_NOT_FOUND", "没有找到可停用的签认规则", 404)
        return {"id": rule_id, "active": False}

    async def save_draft(self, plan_id, actor, payload):
        self._clinical_writer(actor)
        await self.ensure_storage()
        return await self._save_draft(plan_id, actor, payload)

    async def _save_draft(self, plan_id, actor, payload, *, basis=None, operation=None, comprehensive_generation=None):
        kind = "generate_comprehensive_draft" if comprehensive_generation is not None else (
            "generate_draft" if basis is not None else "save_draft")
        key, fingerprint = operation or self._operation(plan_id, actor, kind, payload)
        async def save(session):
            plan = await self._plan(plan_id, session)
            patient = await self._authorize(plan, actor, session, write=True, fence=True)
            if await self._prior(key, fingerprint, session):
                return await self._draft_response(plan, session)
            self.require_open_for_completion(plan)
            identifier = plan.get("active_draft_version_id")
            if identifier != payload.expected_draft_id:
                raise error("REHAB_DRAFT_CONFLICT", "康复草稿已变化，请重新读取")
            existing = None
            if identifier:
                existing = await self.versions.find_one({"_id": ObjectId(identifier), "plan_id": plan_id,
                    "workflow": WORKFLOW, "status": "draft", "draft_revision": payload.expected_draft_revision}, session=session)
                if not existing:
                    raise error("REHAB_DRAFT_CONFLICT", "康复草稿已变化，请重新读取")
            if basis is not None:
                if plan.get("status") in {"cancelled", "canceled", "archived"}:
                    raise error("REHAB_PUBLICATION_STOPPED", "已取消或归档的方案不能生成草稿")
                verified = await reviewed_basis(self.db, plan["patient_id"], session, plan=plan, expected=basis,
                                                with_rule_evidence=comprehensive_generation is not None)
                if comprehensive_generation is not None:
                    _, evidence = verified
                    await fence_reviewed_rules(self.db, actor, basis, comprehensive_generation, evidence, session)
            previous_items = await self.items.find({"version_id": identifier, "plan_id": plan_id}, session=session).to_list(length=201) if identifier else []
            inherited_generation = {}
            if not identifier and plan.get("published_version_id"):
                # A new draft is an explicit edit of the current immutable
                # publication. Stable item IDs may cross versions, but only
                # items in that current publication can be carried forward.
                published = await self._published(plan, session)
                previous_items = published["items_snapshot"]
                if published.get("generation_basis") and any(item.item_id for item in payload.items):
                    inherited_generation = {key: published[key] for key in
                                            ("generation_basis", "comprehensive_generation") if key in published}
            known = {row["item_id"] for row in previous_items}
            if any(item.item_id and item.item_id not in known for item in payload.items):
                raise error("REHAB_ITEM_MISMATCH", "处方项不属于当前草稿", 422)
            draft_items = [item.model_dump(exclude_none=True) for item in payload.items]
            if getattr(actor, "role", None) != "doctor":
                training.require_doctor(actor, previous_items + draft_items)
                def signed_slots(rows):
                    return {row.get("item_id"): (row.get("medication_fields") or {}).get("daily_dose_times")
                            for row in rows if (row.get("medication_fields") or {}).get("daily_dose_times")}

                if signed_slots(previous_items) != signed_slots(draft_items):
                    raise error("REHAB_DOCTOR_REQUIRED", "逐次用药时点须由医生填写和修改", 403)
            questionnaire_links = await self._questionnaire_links(plan, draft_items, session)
            previous_links = {row["item_id"]: row.get("questionnaire_task_id") for row in previous_items}
            for item in draft_items:
                task_id = item.get("questionnaire_task_id")
                if not task_id or previous_links.get(item.get("item_id")) == task_id:
                    continue
                task = questionnaire_links.get(task_id)
                if (not task or (task.get("operator") or {}).get("user_id") != str(actor.id)
                        or patient_self.patient_task_status(task) not in patient_self.DRAFT_TRAINING_TASK_STATES):
                    raise error("REHAB_QUESTIONNAIRE_TASK_MISMATCH", "请选择本人为该患者分配的可用问卷任务", 422)
            stamp = now_utc()
            # 禁忌规则预检（T72）：草稿阶段只做提示预览，block 不阻断草稿保存，
            # 阻断在发布事务内执行（见 publish）。findings 随草稿版本落库，
            # 医护每次读取草稿都能看到当前口径下的命中结果。
            findings = await self._contraindication_findings(patient, draft_items, plan["patient_id"], session)
            findings["checked_at"] = stamp
            generation = ({"generation_basis": basis, "comprehensive_generation": comprehensive_generation}
                          if basis is not None else inherited_generation)
            if existing:
                revision = existing["draft_revision"] + 1
                await self.versions.update_one({"_id": existing["_id"]}, {"$set": {
                    "snapshot": payload.content.model_dump(), "draft_revision": revision,
                    "contraindication_findings": findings, "updated_at": stamp, **generation}}, session=session)
            else:
                last = await self.versions.find_one({"plan_id": plan_id}, sort=[("version_no", -1)], session=session)
                number = last.get("version_no", 0) + 1 if last else 1
                identifier = str(ObjectId())
                revision = 0
                await self.versions.insert_one({"_id": ObjectId(identifier), "plan_id": plan_id,
                    "patient_id": str(plan["patient_id"]), "workflow": WORKFLOW, "status": "draft",
                    "version_no": number, "draft_revision": revision, "snapshot": payload.content.model_dump(),
                    "contraindication_findings": findings, **generation,
                    "created_by": str(actor.id), "created_at": stamp, "updated_at": stamp}, session=session)
            await self.items.delete_many({"plan_id": plan_id, "version_id": identifier}, session=session)
            docs = []
            for position, entry in enumerate(draft_items):
                entry["item_id"] = entry.get("item_id") or str(ObjectId())
                docs.append({**entry, "plan_id": plan_id, "version_id": identifier,
                    "patient_id": str(plan["patient_id"]), "position": position,
                    "created_by": str(actor.id), "created_at": stamp})
            if docs:
                await self.items.insert_many(docs, session=session)
            await self.versions.update_one({"_id": ObjectId(identifier)}, {"$set": {"item_ids": [row["item_id"] for row in docs]}}, session=session)
            await self._touch_plan(plan, session, changes={"active_draft_version_id": identifier})
            plan["active_draft_version_id"] = identifier
            result = await self._draft_response(plan, session)
            await self._record_operation(key, fingerprint, kind, plan_id, actor,
                                         {"draft_id": identifier, "revision": revision}, session)
            return result
        return await self._run(save)

    def _patient_projection(self, plan, version):
        result = {"id": str(plan["_id"]), "version_id": str(version["_id"]),
                "publication_revision": version["publication_revision"],
                "published_at": utc_iso(version["published_at"]),
                "content": public_content(version["snapshot"]),
                "items": [public_item(item) for item in version["items_snapshot"]]}
        completion = plan.get("completion")
        if completion and completion["publication_id"] == result["version_id"]:
            result["completion"] = {"completed_at": utc_iso(completion["completed_at"]),
                                    "note": completion["note"]}
        return result

    def _signature_projection(self, version):
        """医护侧签署记录投影（患者投影不含签署内容，患者读取语义不变）。"""
        signature = version.get("signature")
        if not isinstance(signature, dict):
            return None
        projected = {key: signature[key] for key in ("signed_by", "signed_by_role", "declaration", "medication_reconciled",
            "declaration_status", "confirmation_note", "snapshot_hash") if key in signature}
        if signature.get("signed_at") is not None:
            projected["signed_at"] = utc_iso(signature["signed_at"])
        return projected or None

    @staticmethod
    def _published_filter(plan):
        if plan.get("status") in {"cancelled", "canceled", "archived"}:
            raise error("REHAB_PUBLICATION_NOT_FOUND", "该康复方案已停止展示", 404)
        identifier = plan.get("published_version_id")
        if not identifier or not ObjectId.is_valid(identifier):
            raise error("REHAB_PUBLICATION_NOT_FOUND", "尚无可查看的已发布康复方案", 404)
        return {"_id": ObjectId(identifier), "plan_id": str(plan["_id"]),
                "patient_id": str(plan["patient_id"]), "workflow": WORKFLOW, "status": "published"}

    async def _published(self, plan, session):
        version = await self.versions.find_one(self._published_filter(plan), session=session)
        if not version:
            raise error("REHAB_PUBLICATION_NOT_FOUND", "已发布康复方案不可用", 404)
        return version

    async def _patient_page(self, rows, session):
        if not rows:
            return []
        # Keep plan/version pairs together: two swapped links must fail closed,
        # even if both versions belong to this patient and appear on this page.
        links = [self._published_filter(row) for row in rows]
        versions = self.versions.find({"$or": links}, {
            "plan_id": 1, "publication_revision": 1, "published_at": 1,
            "snapshot": 1, "items_snapshot": 1,
        }, session=session)
        by_link = {(v["plan_id"], v["_id"]): v async for v in versions}
        result = []
        for row, link in zip(rows, links):
            version = by_link.get((link["plan_id"], link["_id"]))
            if not version:
                raise error("REHAB_PUBLICATION_NOT_FOUND", "已发布康复方案不可用", 404)
            result.append(self._patient_projection(row, version))
        return result

    async def patient_detail(self, plan_id, actor):
        async def read(session):
            plan = await self._plan(plan_id, session)
            await self._authorize(plan, actor, session)
            result = self._patient_projection(plan, await self._published(plan, session))
            await training.attach(self.db, plan, result, session)
            links = await self._questionnaire_links(plan, result["items"], session)
            known_statuses = patient_self.VISIBLE_TASK_STATES | patient_self.TRAINING_TASK_STATES
            for item in result["items"]:
                if item["intervention_type"] == "questionnaire":
                    task = links.get(item["questionnaire_task_id"])
                    status = patient_self.patient_task_status(task) if task else None
                    item["questionnaire_status"] = status if isinstance(status, str) and status in known_statuses else "unavailable"
            return result
        return await run_rehab_transaction(self.db, read)

    async def visible_patient_plans(self, actor, session):
        if actor.role != "patient":
            raise error("REHAB_PATIENT_REQUIRED", "需要患者本人账号", 403)
        # 域分派下沉内核：本人实体解析一次读取域模式（canonical 经
        # resolve_self 的 verified 链接解析，legacy 保持同文档身份），
        # 随后的授权复核复用同一上下文（同一请求内只读一次域状态）。
        context = await patient_domain_context(self.db, session=session)
        try:
            patient_id = await context.resolve_self_patient_entity(actor)
        except PatientAccessError as failure:
            if is_domain_state_unavailable(failure):
                raise
            raise error("REHAB_PATIENT_FORBIDDEN", "无权访问该患者的康复方案", 403) from None
        await self._authorize({"patient_id": patient_id}, actor, session, context=context)
        return {"patient_id": patient_id, "published_version_id": {"$type": "string"},
                "status": {"$nin": ["cancelled", "canceled", "archived"]}}

    async def training_todos(self, actor):
        async def read(session):
            query = await self.visible_patient_plans(actor, session)
            query.update({"deleted": {"$ne": True}, "completion": {"$exists": False}})
            plans = {str(p["_id"]): p async for p in self.plans.find(query, session=session)}
            if not plans:
                return []
            day = training.today()
            versions = self.versions.find({"$or": [self._published_filter(p) for p in plans.values()],
                                           "items_snapshot.training_slots": {"$regex": "^" + day}},
                                          session=session)
            todos = []
            async for version in versions:
                plan = plans[version["plan_id"]]
                detail = self._patient_projection(plan, version)
                await training.attach(self.db, plan, detail, session, day)
                progress = detail["training_today"]
                pending = next((row for row in progress["items"] if row["status"] == "pending"), None)
                if pending:
                    todos.append({"id": "scheduled-training:" + detail["id"], "type": "scheduled_training",
                                  "title": f"今日训练 · {progress['submitted']}/{progress['total']}",
                                  "description": pending["slot"][11:] + " · " + pending["name"],
                                  "plan_id": detail["id"], "status": "pending",
                                  "created_at": detail["published_at"],
                                  "href": f"/app/rehab-plans/{detail['id']}#patient-feedback"})
            return sorted(todos, key=lambda task: task["description"])
        return await run_rehab_transaction(self.db, read)

    async def patient_list(self, actor, *, skip=0, limit=20, intervention=None):
        async def read(session):
            query = await self.visible_patient_plans(actor, session)
            if intervention:
                # Filter on the signed snapshot (not a newer draft) before pagination.
                versions = self.versions.find({
                    "patient_id": query["patient_id"], "workflow": WORKFLOW, "status": "published",
                    "items_snapshot.intervention_type": intervention,
                }, {"_id": 1}, session=session)
                query["published_version_id"] = {"$in": [str(row["_id"]) async for row in versions]}
                query["status"]["$nin"].append("completed")
            # Page across the two ordered sets, not just within each fetched page.
            counts = await self.plans.aggregate([
                {"$match": query},
                {"$group": {"_id": None, "total": {"$sum": 1},
                    "completed": {"$sum": {"$cond": [{"$eq": ["$status", "completed"]}, 1, 0]}},
                    "active": {"$sum": {"$cond": [{"$in": ["$status", ["active", "draft"]]}, 1, 0]}}}},
            ], session=session).to_list(length=1)
            totals = counts[0] if counts else {"total": 0, "completed": 0, "active": 0}
            total, completed, active = totals["total"], totals["completed"], totals["active"]
            completed_query = {**query, "status": "completed"}
            current = total - completed
            order = [("published_at", -1), ("_id", -1)]
            fields = {"patient_id": 1, "status": 1, "published_version_id": 1, "completion": 1}
            rows = []
            if skip < current:
                current_query = {**query, "status": {"$nin": [*query["status"]["$nin"], "completed"]}}
                rows = await self.plans.find(current_query, fields, session=session).sort(order).skip(skip).limit(limit).to_list(length=limit)
            if len(rows) < limit and completed:
                remaining = limit - len(rows)
                history = self.plans.find(completed_query, fields, session=session).sort(order).skip(max(0, skip - current))
                rows.extend(await history.limit(remaining).to_list(length=remaining))
            values = await self._patient_page(rows, session)
            return {"items": values, "total": total, "status_counts": {"active": active, "completed": completed},
                    "skip": skip, "limit": limit}
        return await run_rehab_transaction(self.db, read)

    def _signature(self, actor, stamp, snapshot, items, payload, declaration, basis=None, comprehensive=None, *, dose_times=False):
        """签署记录：签署人、时间、签署声明、所签版本的内容快照哈希。

        快照哈希覆盖版本 snapshot 与 items_snapshot，绑定「签署的内容版本」；
        声明文案来自可配置口径（rehab_clinical_config），第一版签署行为由
        publish 请求自带的 confirmed/confirmation_note（与可选的
        declaration_acknowledged）承载。
        """
        signed = {"snapshot": snapshot, "items": items}
        if basis is not None:
            signed["generation_basis"] = basis
        if comprehensive is not None:
            signed["comprehensive_generation"] = comprehensive
        if comprehensive is not None or dose_times:
            signed["medication_reconciled"] = payload.medication_reconciled is True
        digest = hashlib.sha256(json_util.dumps(signed, sort_keys=True).encode()).hexdigest()
        return {"signed_by": str(actor.id), "signed_by_role": actor.role, "signed_at": stamp,
                "declaration": declaration["declaration"], "declaration_status": declaration["status"],
                "declaration_acknowledged": payload.declaration_acknowledged is True,
                **({"medication_reconciled": signed["medication_reconciled"]} if "medication_reconciled" in signed else {}),
                "confirmation_note": payload.confirmation_note, "snapshot_hash": digest}

    async def publish(self, plan_id, actor, payload):
        self._clinical_writer(actor)
        await self.ensure_storage()
        key, fingerprint = self._operation(plan_id, actor, "publish", payload)
        async def publish(session):
            plan = await self._plan(plan_id, session)
            patient = await self._authorize(plan, actor, session, write=True, fence=True)
            if plan.get("status") in {"cancelled", "canceled", "archived"}:
                raise error("REHAB_PUBLICATION_STOPPED", "已取消或归档的方案不能发布", 409)
            prior = await self._prior(key, fingerprint, session)
            if prior:
                version = await self.versions.find_one({"_id": ObjectId(prior["result"]["version_id"]), "plan_id": plan_id}, session=session)
                return self._patient_projection(plan, version)
            self.require_open_for_completion(plan)
            if plan.get("published_version_id") != payload.expected_publication_id or plan.get("active_draft_version_id") != payload.draft_id:
                raise error("REHAB_PUBLICATION_CONFLICT", "草稿或已发布版本已变化，请重新读取")
            version = await self.versions.find_one({"_id": ObjectId(payload.draft_id), "plan_id": plan_id,
                "workflow": WORKFLOW, "status": "draft", "draft_revision": payload.expected_draft_revision}, session=session)
            if not version:
                raise error("REHAB_DRAFT_CONFLICT", "康复草稿已变化，请重新读取")
            entries = await self.items.find({"version_id": payload.draft_id, "plan_id": plan_id}, session=session).sort("position", 1).to_list(length=201)
            if not entries or len(entries) > 200:
                raise error("REHAB_ITEMS_REQUIRED", "发布前请明确填写至少一项干预内容", 422)
            snapshot_items = [public_item(item) for item in entries]
            if plan.get("published_version_id"):
                current = await self._published(plan, session)
                training.require_doctor(actor, current["items_snapshot"])
                if training.scheduled(current["items_snapshot"]) and not payload.training_replacement_confirmed:
                    raise error("REHAB_TRAINING_REPLACEMENT_REQUIRED", "请单独核对旧版的训练安排，确认可以替换未提交场次", 422)
            await training.validate_release(self, plan, actor, version["snapshot"], snapshot_items, session)
            dose_times = any((item.get("medication_fields") or {}).get("daily_dose_times") for item in snapshot_items)
            if dose_times and getattr(actor, "role", None) != "doctor":
                raise error("REHAB_DOCTOR_REQUIRED", "逐次用药时点须由医生签发", 403)
            if dose_times and payload.medication_reconciled is not True:
                raise error("REHAB_MEDICATION_RECONCILIATION_REQUIRED", "签署前请核对当前处方、过敏史和用药执行安排", 422)
            basis = version.get("generation_basis")
            comprehensive = version.get("comprehensive_generation")
            if basis is not None:
                if payload.declaration_acknowledged is not True:
                    raise error("REHAB_GENERATION_SIGNATURE_REQUIRED", "请明确确认签署声明", 422)
                result = await reviewed_basis(self.db, plan["patient_id"], session, plan=plan, expected=basis,
                                              with_rule_evidence=comprehensive is not None)
                if comprehensive is not None:
                    self._generation_rule_doctor(actor)
                    _, evidence = result
                    await fence_reviewed_rules(self.db, actor, basis, comprehensive, evidence, session)
                    if (any(item["intervention_type"] == "medication" for item in snapshot_items)
                            and payload.medication_reconciled is not True):
                        raise error("REHAB_MEDICATION_RECONCILIATION_REQUIRED",
                                    "签署前请核对当前处方、过敏史和用药执行安排", 422)
                for item in snapshot_items:
                    if item["intervention_type"] != "exercise":
                        continue
                    schedule = item.get("schedule") or {}
                    if not (schedule.get("duration_minutes")
                            or (schedule.get("sets") and (schedule.get("reps") or schedule.get("repetitions")))):
                        raise error("REHAB_GENERATION_DOSE_REQUIRED", "请为每项运动明确填写时长或组数和次数后再签署", 422)
            questionnaire_links = await self._questionnaire_links(plan, snapshot_items, session)
            if any(item.get("questionnaire_task_id") not in questionnaire_links
                   or patient_self.patient_task_status(questionnaire_links[item["questionnaire_task_id"]])
                        not in patient_self.DRAFT_TRAINING_TASK_STATES
                   for item in snapshot_items if item["intervention_type"] == "questionnaire"):
                raise error("REHAB_QUESTIONNAIRE_TASK_UNAVAILABLE", "训练问卷任务已失效，请更换后发布", 409)
            # 禁忌规则阻断（T72）：发布事务内按当前生效规则口径对快照项复检；
            # block 命中即阻断发布（第一版不做覆盖，覆盖流程建议见任务报告）。
            findings = await self._contraindication_findings(patient, snapshot_items, plan["patient_id"], session)
            if findings.get("fact_version") != (version.get("contraindication_findings") or {}).get("fact_version"):
                raise error("REHAB_FACTS_CHANGED", "医生确认的临床事实已变化，请重新核对并保存草稿")
            if findings["blocks"]:
                raise error("REHAB_CONTRAINDICATION_BLOCK", "存在禁忌阻断项，发布被拒绝：" +
                    findings_summary(findings["blocks"]), 422,
                    details={"findings": findings["blocks"], "warnings": findings["warnings"]})
            stamp = now_utc()
            revision = plan.get("publication_revision", 0)
            if type(revision) is not int or revision < 0:
                raise error("REHAB_PUBLICATION_INVALID", "发布修订号异常", 503)
            revision += 1
            declaration = await load_signature_declaration(self.db)
            signature = self._signature(actor, stamp, version["snapshot"], snapshot_items, payload, declaration,
                                        basis, comprehensive, dose_times=dose_times)
            findings["checked_at"] = stamp
            pending_tasks = [task["_id"] for task in questionnaire_links.values()
                             if patient_self.patient_task_status(task) == patient_self.PLAN_DRAFT_TASK_STATE]
            if pending_tasks:
                result = await self.db[patient_self.models.COLLECTION_NAME].update_many({
                    "_id": {"$in": pending_tasks}, "rehab_plan_id": plan_id,
                    "patient_self.status": patient_self.PLAN_DRAFT_TASK_STATE,
                }, {"$set": {"patient_self.status": "assigned", "patient_self.updated_at": stamp},
                    "$inc": {"mutation_version": 1}}, session=session)
                if result.modified_count != len(pending_tasks):
                    raise error("REHAB_QUESTIONNAIRE_TASK_UNAVAILABLE", "训练问卷任务已变化，请重新读取", 409)
            await self.versions.update_one({"_id": version["_id"]}, {"$set": {
                "status": "published", "items_snapshot": snapshot_items,
                **({"training_replacement_confirmed": True} if payload.training_replacement_confirmed else {}),
                "published_by": str(actor.id), "published_at": stamp, "publication_revision": revision,
                "confirmation_note": payload.confirmation_note, "signature": signature,
                "contraindication_findings": findings, "updated_at": stamp}}, session=session)
            await self._touch_plan(plan, session, changes={"published_version_id": payload.draft_id,
                "active_draft_version_id": None, "has_publication_history": True,
                "publication_revision": revision, "published_at": stamp,
                **({"status": "active"} if plan.get("status") == "draft" else {})})
            version.update(status="published", items_snapshot=snapshot_items, published_at=stamp, publication_revision=revision)
            await self._record_operation(key, fingerprint, "publish", plan_id, actor,
                                         {"version_id": payload.draft_id, "signature": signature,
                                          "contraindication_findings": findings}, session)
            return self._patient_projection(plan, version)
        return await self._run(publish)

    async def withdraw(self, plan_id, actor, payload):
        self._clinical_writer(actor)
        await self.ensure_storage()
        key, fingerprint = self._operation(plan_id, actor, "withdraw", payload)
        async def withdraw(session):
            plan = await self._plan(plan_id, session)
            await self._authorize(plan, actor, session, write=True, fence=True)
            prior = await self._prior(key, fingerprint, session)
            if prior:
                return prior["result"]
            self.require_open_for_completion(plan)
            if plan.get("published_version_id") != payload.expected_publication_id:
                raise error("REHAB_PUBLICATION_CONFLICT", "已发布版本已变化，请重新读取")
            version = await self._published(plan, session)
            training.require_doctor(actor, version["items_snapshot"])
            stamp = now_utc()
            await self.versions.update_one({"_id": version["_id"]}, {"$set": {
                "status": "withdrawn", "withdrawn_by": str(actor.id), "withdrawn_at": stamp,
                "withdrawal_reason": payload.reason, "withdrawal_action": payload.action}}, session=session)
            changes = {"published_version_id": None,
                "publication_revision": plan.get("publication_revision", 0) + 1}
            if payload.action != "withdraw":
                changes["status"] = "cancelled" if payload.action == "cancel" else "archived"
            await self._touch_plan(plan, session, changes=changes)
            result = {"plan_id": plan_id, "withdrawn_version_id": str(version["_id"]),
                      "status": "withdrawn", "action": payload.action}
            await self._record_operation(key, fingerprint, "withdraw", plan_id, actor, result, session)
            return result
        return await self._run(withdraw)

    @staticmethod
    def require_open_for_completion(plan):
        if plan.get("completion"):
            raise error("REHAB_PLAN_ALREADY_COMPLETED", "该方案已完成康复，历史记录仍可查看")

    async def _is_reassessment(self, record, session):
        parent_id = record.get("previous_visit_id")
        if not ObjectId.is_valid(parent_id):
            return False
        parent = await self.db[FollowUpRecord.collection_name].find_one({
            "_id": ObjectId(parent_id), "patient_id": record["patient_id"],
            "next_visit_id": str(record["_id"]), "deleted": {"$ne": True},
            "re_evaluate_operation": {"$type": "string"},
        }, session=session)
        return parent is not None

    async def completion_reassessments(self, plan_id, actor):
        if actor.role != "doctor":
            raise error("REHAB_COMPLETION_DOCTOR_REQUIRED", "只允许负责该患者的医生签认结案", 403)

        async def read(session):
            plan = await self._plan(plan_id, session)
            await self._authorize(plan, actor, session, write=True)
            self.require_open_for_completion(plan)
            return await self.reassessment_candidates(plan, session)

        return await self._run(read)

    async def reassessment_candidates(self, plan, session):
        """Same candidate filter for an authorized plan and the doctor's sign-off."""
        version = await self._published(plan, session)
        query = {"patient_id": str(plan["patient_id"]), "deleted": {"$ne": True},
            "status": "completed", "review.decision": "approved",
            "review.reviewed_at": {"$gte": version["published_at"]},
            "previous_visit_id": {"$type": "string"}}
        await constrain(self.db, plan, query, session)
        records = await self.db[FollowUpRecord.collection_name].find(query, session=session).sort(
            [("review.reviewed_at", -1), ("_id", -1)]).limit(100).to_list(length=100)
        return {"items": [{"id": str(row["_id"]), "version": row.get("mutation_version", 0),
            "title": row.get("visit_name") or row.get("follow_up_type") or "复评随访",
            "reviewed_at": utc_iso(row["review"]["reviewed_at"])}
            for row in records if await self._is_reassessment(row, session)]}

    async def complete(self, plan_id, actor, payload):
        if actor.role != "doctor":
            raise error("REHAB_COMPLETION_DOCTOR_REQUIRED", "只允许负责该患者的医生签认结案", 403)
        key, fingerprint = self._operation(plan_id, actor, "complete", payload)

        async def write(session):
            plan = await self._plan(plan_id, session)
            await self._authorize(plan, actor, session, write=True, fence=True)
            prior = await self._prior(key, fingerprint, session)
            if prior:
                return prior["result"]
            self.require_open_for_completion(plan)
            if (plan.get("status") not in {"active", "draft"}
                    or plan.get("published_version_id") != payload.expected_publication_id):
                raise error("REHAB_PUBLICATION_CONFLICT", "请选择当前进行中的已发布方案")
            version = await self._published(plan, session)
            record = await self.db[FollowUpRecord.collection_name].find_one({
                "_id": ObjectId(payload.reassessment_id), "patient_id": str(plan["patient_id"]),
                "deleted": {"$ne": True}, "status": "completed", "review.decision": "approved",
                "review.reviewed_at": {"$gte": version["published_at"]},
                "mutation_version": payload.expected_reassessment_version,
            }, session=session)
            if not record or not await self._is_reassessment(record, session):
                raise error("REHAB_COMPLETION_REASSESSMENT_REQUIRED", "请选择此方案发布后已审阅通过的同患者复评")
            try:
                evidence = await reviewed_basis(self.db, plan["patient_id"], session, plan=plan,
                                                followup_id=payload.reassessment_id)
            except AppBaseException as exc:
                if exc.error_code != "REHAB_GENERATION_BASIS_CHANGED":
                    raise
                raise error("REHAB_COMPLETION_REASSESSMENT_REQUIRED",
                            "复评依据已变化，请复核后重新结案") from exc
            cycle_filter = {"plan_id": plan_id}
            cycles = self.db.rehab_training_cycles
            if await cycles.find_one({**cycle_filter, "status": {"$ne": "accepted"}}, session=session):
                raise error("REHAB_COMPLETION_CYCLES_PENDING", "请先验收方案中尚未验收的训练周期")
            if (any(item.get("intervention_type") == "exercise" for item in version["items_snapshot"])
                    and not await cycles.find_one({**cycle_filter, "status": "accepted"}, session=session)):
                raise error("REHAB_COMPLETION_CYCLES_REQUIRED", "请先完成本方案的训练周期验收")
            from app.services.rehab_feedback_service import RehabFeedbackService
            if await RehabFeedbackService(self.db).has_unverified_training(plan_id, session):
                raise error("REHAB_COMPLETION_REVIEWS_PENDING", "请先核验尚未处理的训练反馈")
            stamp = now_utc()
            completion = {"publication_id": payload.expected_publication_id, "reassessment": evidence,
                          "completed_by": str(actor.id), "completed_at": stamp, "note": payload.note}
            await self._touch_plan(plan, session, changes={"status": "completed", "completion": completion,
                                                           "updated_at": stamp})
            result = {"plan_id": plan_id, "status": "completed", "completed_at": utc_iso(stamp),
                      "note": payload.note}
            await self._record_operation(key, fingerprint, "complete", plan_id, actor, result, session)
            return result

        return await self._run(write)

    async def signature_declaration(self, actor):
        """发布签署声明文案（医护只读；口径可配置，默认文案待临床确认）。"""
        self._clinical_writer(actor)
        return await load_signature_declaration(self.db)

    async def contraindication_rules(self, actor):
        """生效中的禁忌规则元数据（医护只读，不含患者数据）。"""
        self._clinical_writer(actor)
        rules = await load_contraindication_rules(self.db)
        return [{"rule_id": rule.get("rule_id"), "level": rule.get("level"), "scope": rule.get("scope"),
                 "description": rule.get("description"), "status": rule.get("status"),
                 "source": rule.get("source")} for rule in rules]
