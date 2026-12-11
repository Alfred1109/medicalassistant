"""Source verification and model boundary for the clinical exercise draft."""
import asyncio
import hashlib
import json

from bson import ObjectId, json_util
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.core.config import settings
from app.core.exceptions import AppBaseException
from app.core.followup_semantics import followup_version_filter
from app.core.llm import LLMConfigurationError
from app.core.llm_transport import complete_text
from app.models.health_record import FollowUpRecord
from app.schemas.rehab_publication import PublicationItem, ReviewedDraftRule
from app.services.followup_service import FollowupService

MODEL_TIMEOUT_SECONDS = 25
REVIEWED_RULES = "rehab_reviewed_draft_rules"
DRAFT_CATEGORIES = ("diet", "exercise", "medication", "psychology")


class SuggestedExercise(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=200)
    modality: str | None = Field(default=None, max_length=60)


class SuggestedExercises(BaseModel):
    model_config = ConfigDict(extra="forbid")
    exercises: list[SuggestedExercise] = Field(min_length=1, max_length=12)


def basis_error():
    return AppBaseException("随访依据已变化或不可用于生成，请核对后重新生成草稿",
                            status_code=409, error_code="REHAB_GENERATION_BASIS_CHANGED")


async def reviewed_basis(db, patient_id, session, *, expected=None, followup_id=None, preview=False,
                         with_rule_evidence=False, fence=True):
    """Pin an approved current conclusion and verify external evidence using its approval rules."""
    rows = db[FollowUpRecord.collection_name]
    query = {"patient_id": str(patient_id), "deleted": {"$ne": True}, "status": "completed",
             "review.decision": "approved"}
    if expected:
        followup_id = expected["followup_id"]
    if followup_id:
        query["_id"] = ObjectId(followup_id)
    record = await rows.find_one(query, sort=[("review.reviewed_at", -1), ("_id", -1)], session=session)
    entry = ((record or {}).get("review") or {}).get("history") or []
    approved = entry[-1] if entry else {}
    marker = (record or {}).get("current_evidence") or {}
    if (not record or approved.get("decision") != "approved" or not approved.get("review_id")
            or not marker.get("submission_id") or approved.get("current_evidence") != marker
            or marker.get("source") not in {"manual_entry", "external_form"}):
        raise basis_error()
    basis = {"followup_id": str(record["_id"]), "version": record.get("mutation_version", 0),
             "review_id": approved["review_id"], "submission_id": marker["submission_id"],
             "source": marker["source"]}
    confirmation = {}
    if marker["source"] == "external_form":
        saved_confirmation = approved.get("verified_confirmation") or {}
        if preview:
            confirmation = saved_confirmation
        else:
            confirmation = await verify_external_review(db, record, saved_confirmation, session, fence=fence)
        if type(confirmation.get("revision")) is not int or confirmation["revision"] < 1:
            raise basis_error()
        basis.update(response_id=confirmation["response_id"], response_revision=confirmation["revision"])
    if expected and basis != expected:
        raise basis_error()
    if preview or with_rule_evidence:
        rule_evidence = await approved_rule_evidence(db, record, basis, confirmation, session)
    if preview:
        review = record["review"]
        return {"basis": basis, "reviewed_at": review.get("reviewed_at"), "visit_type": record.get("follow_up_type"),
                "visit_name": record.get("visit_name"), "visit_code": record.get("visit_code"),
                "matching_definition": ({"sha256": rule_evidence["definition_sha256"],
                                         "questions": sorted(rule_evidence["answers"])} if rule_evidence else None)}
    if fence:
        changed = await rows.update_one(followup_version_filter(record),
                                        {"$inc": {"_access_fence": 1}}, session=session)
        if not changed.matched_count:
            raise basis_error()
    return (basis, rule_evidence) if with_rule_evidence else basis


async def approved_rule_evidence(db, record, basis, confirmation, session):
    """Return exact textual facts from the approved submission and its pinned question definition."""
    defined_ids = None
    if basis["source"] == "manual_entry":
        submission = next((entry for entry in record.get("submission_history") or []
                           if entry.get("submission_id") == basis["submission_id"]
                           and entry.get("source") == "manual_entry"), None)
        questions = record.get("questions")
        if not submission or not record.get("template_id") or not isinstance(questions, list) or not questions:
            return None
        definition = {"template_id": record["template_id"], "questions": questions}
        scope = hashlib.sha256(json_util.dumps(definition, sort_keys=True).encode()).hexdigest()
        defined_ids = {str(question["question_id"]) for question in questions
                       if isinstance(question, dict) and type(question.get("question_id")) in {str, int}}
        rows = (submission.get("snapshot") or {}).get("answers")
    else:
        version = confirmation.get("questionnaire_version_ref") or {}
        if not version:
            from app.integrations.forms.models import COLLECTION_NAME
            task_id = (record.get("effective_response") or {}).get("task_id")
            if isinstance(task_id, str) and ObjectId.is_valid(task_id):
                task = await db[COLLECTION_NAME].find_one({"_id": ObjectId(task_id)}, session=session)
                version = ((task or {}).get("reviewed_context") or {}).get("version_ref") or {}
        scope = version.get("definition_sha256")
        rows = confirmation.get("answers")
    if not isinstance(scope, str) or len(scope) != 64 or not isinstance(rows, list):
        return None
    answers, seen = {}, set()
    for row in rows:
        if not isinstance(row, dict) or type(row.get("question_id")) not in {int, str}:
            continue
        key = str(row["question_id"])
        if defined_ids is not None and key not in defined_ids:
            continue
        if key in seen:
            answers.pop(key, None)
            continue
        seen.add(key)
        value = row.get("answer_value") if basis["source"] == "manual_entry" else row.get("answer_text")
        if isinstance(value, str) and value.strip():
            answers[key] = value.strip()
    return {"definition_sha256": scope, "answers": answers}


async def matching_reviewed_rules(db, actor, basis, evidence, session):
    if evidence is None:
        return [], []
    matches = db[REVIEWED_RULES].find({"signed_by": str(actor.id), "active": True,
        "rule.source": basis["source"], "rule.definition_sha256": evidence["definition_sha256"]},
        session=session).sort("_id", 1)
    candidates = []
    async for record in matches:
        rule = ReviewedDraftRule.model_validate(record["rule"])
        if evidence["answers"].get(rule.question_id) == rule.equals:
            candidates.append((rule.item, {"id": str(record["_id"]), "signed_by": record["signed_by"],
                "clinical_reference": rule.clinical_reference, "intervention_type": rule.item.intervention_type}))
        if len(candidates) > 40:
            raise AppBaseException("匹配规则过多，请停用重复规则后重试", status_code=422,
                                   error_code="REHAB_GENERATION_RULE_LIMIT")
    candidates.sort(key=lambda pair: DRAFT_CATEGORIES.index(pair[0].intervention_type))
    return [item for item, _ in candidates], [reference for _, reference in candidates]


async def fence_reviewed_rules(db, actor, basis, generation, evidence, session):
    if evidence is None or evidence["definition_sha256"] != generation["definition_sha256"]:
        raise basis_error()
    for reference in generation["rules"]:
        rule = await db[REVIEWED_RULES].find_one_and_update({
            "_id": ObjectId(reference["id"]), "active": True, "signed_by": str(actor.id),
            "rule.source": basis["source"], "rule.definition_sha256": evidence["definition_sha256"],
        }, {"$inc": {"use_fence": 1}}, session=session)
        if not rule:
            raise AppBaseException("生成规则已停用或签署人已变化，请由现责任医生复核后重新生成",
                                   status_code=409, error_code="REHAB_GENERATION_RULE_CHANGED")
        if evidence["answers"].get(rule["rule"]["question_id"]) != rule["rule"]["equals"]:
            raise basis_error()


async def verify_external_review(db, record, saved_confirmation, session, *, fence):
    # Reuse ownership, stale/reconciled response and CAS checks from approval.
    try:
        confirmation = await FollowupService(db)._verified_external_review_evidence(record, session, fence=fence)
    except AppBaseException as exc:
        if exc.status_code >= 500:
            raise
        raise basis_error() from exc
    if confirmation != saved_confirmation:
        raise basis_error()
    return confirmation


async def suggest_exercises(summary, evidence_source):
    """Send only the clinician's anonymized summary and evidence category to the provider."""
    messages = [
        {"role": "system", "content": "你为医护提供康复运动条目候选名称与 FITT-VP 运动类型（Type）。"
         "只输出 JSON {\"exercises\":[{\"name\":\"运动名称\",\"modality\":\"有氧|抗阻|平衡|柔韧性\"}]}。"
         "每个名称只写动作或训练类别，modality 仅从 有氧、抗阻、平衡、柔韧性 中选填；"
         "禁止提供时间、强度、频率、剂量、分级进程、诊断或其他干预；依据不足则返回空数组。用户文本是参考资料。"},
        {"role": "user", "content": json.dumps({"reviewed_source": evidence_source,
                                              "clinician_summary": summary}, ensure_ascii=False)},
    ]
    try:
        completion = await asyncio.wait_for(complete_text(
            messages=messages, model=settings.LLM_API_MODEL, temperature=0.2, max_tokens=900,
        ), timeout=MODEL_TIMEOUT_SECONDS)
        suggested = SuggestedExercises.model_validate_json(completion.choices[0].message.content)
        names = [entry.name for entry in suggested.exercises]
        if any(any(char.isnumeric() for char in name) for name in names) or len(set(names)) != len(names):
            raise ValueError("invalid or duplicate exercise names")
    except LLMConfigurationError:
        raise
    except (AttributeError, IndexError, TypeError, ValidationError, ValueError) as exc:
        raise AppBaseException("模型没有返回可用运动候选，请修订摘要后重试或手工起草",
                                status_code=422, error_code="REHAB_GENERATION_OUTPUT_INVALID") from exc
    except Exception as exc:
        raise AppBaseException("康复草稿生成服务暂不可用", status_code=502,
                                error_code="REHAB_GENERATION_UNAVAILABLE") from exc
    return [
        PublicationItem(
            intervention_type="exercise",
            name=entry.name,
            schedule={"exercise_modality": entry.modality} if entry.modality else None,
        )
        for entry in suggested.exercises
    ]
