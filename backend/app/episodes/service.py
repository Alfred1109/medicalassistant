"""Episode assignments are explicit and versioned; clinical records stay at source."""
from bson import ObjectId
from app.episodes.coordination import latest_run
from app.episodes.domain import plan_overview
from app.episodes.context import approved, digest, task_digest, facts, patient_context
from app.episodes.scope import closed, evidence_filter
from app.services.rehab_draft_generation import reviewed_basis
from app.services.rehab_publication_service import RehabPublicationService, error, now_utc, utc_iso


class Episodes:
    def __init__(self, db):
        self.db = db
        self.publication = RehabPublicationService(db)

    async def authorized(self, plan_id, actor, session, *, fence=False):
        plan, link, _ = await self.authorized_patient(plan_id, actor, session, fence=fence)
        return plan, link

    async def authorized_patient(self, plan_id, actor, session, *, fence=False):
        self.publication._clinical_writer(actor)
        plan = await self.publication._plan(plan_id, session)
        patient = await self.publication._authorize(plan, actor, session, write=True, fence=fence)
        if plan.get("deleted"):
            raise error("EPISODE_PLAN_DELETED", "方案已删除", 404)
        link = await self.db.episode_plans.find_one({"_id": plan["_id"]}, session=session)
        if (link and (link["patient_id"] != str(plan["patient_id"]) or
                      link["episode_id"] != plan.get("episode_id"))) or (not link and plan.get("episode_id")):
            raise error("EPISODE_LINK_INVALID", "疗程关联异常，请核对档案")
        return plan, link, patient

    async def read(self, plan_id, actor, skip=0):
        async def read(session):
            plan, link = await self.authorized(plan_id, actor, session)
            patient_id = str(plan["patient_id"])
            context = await patient_context(self.db, patient_id, session)
            cursor = self.db.followup_records.find(approved(patient_id), {
                "review.reviewed_at": 1, "mutation_version": 1, "visit_name": 1,
                "follow_up_type": 1, "previous_visit_id": 1}, session=session)
            rows = await cursor.sort([("review.reviewed_at", -1), ("_id", -1)]).skip(skip).to_list(51)
            visits = [{"id": str(r["_id"]), "version": r.get("mutation_version", 0),
                       "title": r.get("visit_name") or r.get("follow_up_type") or "随访评估",
                       "reviewed_at": utc_iso(r["review"]["reviewed_at"]) if r.get("review", {}).get("reviewed_at") else None}
                      for r in rows[:50]]
            courses = await self.db.rehab_episodes.find({"patient_id": patient_id},
                session=session).sort("_id", -1).to_list(None)
            result = {"context": context, "plan_id": plan_id, "visits": visits, "more": len(rows) > 50,
                      "courses": [{"id": str(c["_id"]), "title": c["title"], "concluded": bool(c.get("closure")), "created_at": utc_iso(c["at"])}
                                  for c in courses],
                      "closed": closed(plan),
                      "assignment": None, "requires_binding": False}
            if not skip:
                latest = await latest_run(self.db, plan_id, actor, session)
                if latest and not latest.get("choice") and latest.get("role") == actor.role:
                    result["pending_analysis"] = {"run": str(latest["_id"]), "at": utc_iso(latest["at"])}
            result["decisions"] = [{"note": event["choice"]["note"], "decision": event["choice"]["decision"],
                                    "at": utc_iso(event["decided_at"]), "source": event["source"]}
                                   async for event in self.db.care_agent_runs.find(
                                       {"plan_id": plan_id, "actor_id": str(actor.id), "choice": {"$exists": True}},
                                       session=session).sort("decided_at", -1).limit(5)]
            if not link:
                result["requires_binding"] = await evidence_filter(self.db, plan, session) == []
                return result
            result["assignment"] = {key: link[key] for key in (
                "episode_id", "revision", "goal", "evidence", "monitoring", "outcome", "conclusion")}
            result["facts"] = await facts(self.db, plan, link, session)
            result["overview"] = plan_overview(result["facts"])
            result["reviews"] = [{"at": utc_iso(row["at"]), "note": row["note"],
                                  "current": row.get("task_digest") == task_digest(result["facts"])}
                                 async for row in self.db.episode_reviews.find(
                                     {"plan_id": plan_id, "episode_id": link["episode_id"]},
                                     session=session).sort("at", -1).limit(5)]
            result["course"] = await self.course_state(link, session)
            result["related"] = [{"plan_id": str(row["_id"]), "goal": row["goal"], "outcome": row["outcome"]}
                                 async for row in self.db.episode_plans.find(
                                     {"episode_id": link["episode_id"], "patient_id": patient_id}, session=session)]
            return result
        return await self.publication._run(read)

    async def save(self, plan_id, actor, payload):
        if actor.role != "doctor":
            raise error("EPISODE_DOCTOR_REQUIRED", "仅负责医生可确认疗程与评价", 403)
        pub = self.publication
        key, fingerprint = pub._operation(plan_id, actor, "episode", payload)

        async def save(session):
            plan, link = await self.authorized(plan_id, actor, session, fence=True)
            previous = await pub._prior(key, fingerprint, session)
            if previous:
                return previous["result"]
            if (link["revision"] if link else 0) != payload.revision:
                raise error("EPISODE_CHANGED", "疗程已变化，请刷新后核对")
            pub.require_open_for_completion(plan)
            if closed(plan):
                raise error("EPISODE_STOPPED", "方案已停止")
            patient_id = str(plan["patient_id"])
            stamp = now_utc()
            if payload.episode_id:
                course = await self.db.rehab_episodes.find_one(
                    {"_id": ObjectId(payload.episode_id), "patient_id": patient_id}, session=session)
                if not course:
                    raise error("EPISODE_INVALID", "请选择本患者的疗程")
                if course.get("closure"):
                    raise error("COURSE_CLOSED", "该疗程已结案，请另建疗程")
                await self.db.rehab_episodes.update_one({"_id": course["_id"]},
                    {"$inc": {"membership_revision": 1}}, session=session)
                episode_id = payload.episode_id
            else:
                doc = {"patient_id": patient_id, "title": payload.goal.target,
                       "at": stamp, "created_by": str(actor.id)}
                episode_id = str((await self.db.rehab_episodes.insert_one(doc, session=session)).inserted_id)
            for ref in payload.evidence:
                basis = await reviewed_basis(self.db, patient_id, session, followup_id=ref.id)
                if basis["version"] != ref.version:
                    raise error("EPISODE_STALE", "评估已变化，请刷新并重新核对")
            assignment = payload.model_dump(mode="json", exclude={"request_id"})
            assignment.update(episode_id=episode_id, revision=payload.revision + 1, patient_id=patient_id,
                              confirmed_by=str(actor.id), confirmed_at=stamp)
            await pub._touch_plan(plan, session, changes={"episode_id": episode_id})
            await self.db.episode_plans.replace_one({"_id": plan["_id"]}, assignment, upsert=True, session=session)
            result = {"episode_id": episode_id, "revision": assignment["revision"]}
            await pub._record_operation(key, fingerprint, "episode", plan_id, actor, result, session)
            await self.db.episode_history.insert_one({**assignment, "plan_id": plan_id}, session=session)
            return result
        return await pub._run(save)

    async def course_state(self, link, session, *, verify=False):
        pid, eid = link["patient_id"], link["episode_id"]
        course = await self.db.rehab_episodes.find_one(
            {"_id": ObjectId(eid), "patient_id": pid}, session=session)
        if not course:
            raise error("COURSE_NOT_FOUND", "疗程不存在，请检查关联")
        rows = []
        async for member in self.db.episode_plans.find(
                {"episode_id": eid, "patient_id": pid}, session=session).sort("_id", 1):
            plan = await self.publication._plan(str(member["_id"]), session)
            if str(plan["patient_id"]) != pid or plan.get("episode_id") != eid or plan.get("deleted"):
                raise error("COURSE_MEMBER_INVALID", "疗程关联已变化")
            completion = plan.get("completion") or {}
            evidence = completion.get("reassessment")
            if verify and evidence:
                await reviewed_basis(self.db, pid, session, plan=plan, expected=evidence)
            rows.append({"plan_id": str(plan["_id"]), "name": plan.get("name"),
                         "revision": member["revision"], "target": member["goal"]["target"],
                         "outcome": member["outcome"], "status": plan.get("status"),
                         "reassessment": evidence and {"id": evidence["followup_id"], "version": evidence["version"]},
                         "completed_at": utc_iso(completion["completed_at"]) if evidence else None})
        # A cancelled sibling is terminal, but cannot count as a completed reassessment.
        ready = any(row["reassessment"] for row in rows) and all(
            row["status"] in ("cancelled", "canceled", "archived") or
            (row["status"] == "completed" and row["reassessment"]) for row in rows)
        return {"members": rows, "digest": digest(rows), "ready": ready and not course.get("closure"),
                "closure": course.get("closure")}

    async def conclude(self, plan_id, actor, payload):
        if actor.role != "doctor":
            raise error("COURSE_DOCTOR_REQUIRED", "仅负责医生可签认疗程结局", 403)
        pub = self.publication
        key, fingerprint = pub._operation(plan_id, actor, "course_close", payload)

        async def finish(session):
            _, link = await self.authorized(plan_id, actor, session, fence=True)
            prior = await pub._prior(key, fingerprint, session)
            if prior:
                return prior["result"]
            if not link or link["episode_id"] != payload.episode_id:
                raise error("COURSE_CHANGED", "疗程已变化")
            state = await self.course_state(link, session, verify=True)
            if not state["ready"] or state["digest"] != payload.digest:
                raise error("COURSE_NOT_READY", "请刷新并核对各方案的末次复评及结案状态")
            result = {"outcome": payload.outcome, "conclusion": payload.conclusion,
                      "by": str(actor.id), "at": utc_iso(now_utc()), "digest": payload.digest}
            await self.db.rehab_episodes.update_one({"_id": ObjectId(payload.episode_id)},
                {"$set": {"closure": result, "final_members": state["members"]}}, session=session)
            await self.db.episode_plans.update_many(
                {"patient_id": link["patient_id"], "episode_id": payload.episode_id},
                {"$set": {"monitoring": "cancelled", "pending": []}, "$unset": {"owner": ""}}, session=session)
            await pub._record_operation(key, fingerprint, "course_close", plan_id, actor, result, session)
            return result
        return await pub._run(finish)
