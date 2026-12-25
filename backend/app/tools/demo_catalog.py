"""Loopback demo directory. No credentials, fill sessions or outbound transport."""
from hashlib import sha256

from app.integrations.forms.client import FormPlatformError

SOURCE = {"system": "form-platform-11344", "environment": "pilot"}
NAMES = ("赵六", "李四", "王五", "张三", "陈七", "林八")
FORMS = (("initial_assessment", "初评 · 活动需求", "最希望记录哪项活动？"),
         ("followup", "随访 · 日常活动", "这周记录了哪些活动？"),
         ("reassessment", "复评 · 活动回顾", "哪些记录还需要核对？"))


async def populate_directory(db):
    rows = [{"_id": "project", "project_id": 1, "name": "本地模拟 · 肾脏康复", "status": "active", "source": SOURCE},
            {"_id": "center", "center_id": 1, "project_id": 1, "name": "模拟中心", "center_code": "DEMO", "status": "active"}]
    from app.tools.seed_demo import DEMO_USERS
    for index, (name, _, _, role) in enumerate(DEMO_USERS[1:3], 1):
        rows.append({"_id": f"person-staff-{index}", "project_id": 1, "source": SOURCE,
                     "kind": "member", "person_key": f"user:{index}", "display_name": name,
                     "source_user_id": index, "source_roles": [role]})
    for index, name in enumerate(NAMES, 1):
        rows.append({"_id": f"person-{index}", "project_id": 1, "source": SOURCE,
                     "kind": "subject", "person_key": f"patient:{index}", "display_name": name,
                     "subject_id": index, "center_id": 1, "subject_code": f"DEMO-{index}",
                     "subject_status": "enrolled", "source_patient_id": index})
    for index, (_, title, question) in enumerate(FORMS, 1):
        rows.append({"_id": f"form-{index}", "project_id": 1, "form_id": index,
                     "title": "模拟 · " + title, "status": "active", "current_version": {
                         "form_id": index, "family_id": index, "version": 1, "version_state": "current",
                         "definition_sha256": sha256(question.encode()).hexdigest()}})
    await db.demo_directory.insert_many(rows)


class DemoCatalog:
    source_origin = "https://rehab-demo.invalid"

    def __init__(self, db):
        self.rows = db.demo_directory

    async def _page(self, kind, limit, cursor, **match):
        if cursor and (not cursor.isdecimal() or len(cursor) > 6):
            raise FormPlatformError("Invalid cursor")
        offset = int(cursor or 0)
        rows = await self.rows.find({"_id": {"$regex": "^" + kind}, **match}, {"_id": 0}).sort(
            "_id", 1).skip(offset).limit(limit + 1).to_list(limit + 1)
        more = len(rows) > limit
        return {"data": rows[:limit], "page": {"limit": limit, "has_more": more,
                "next_cursor": str(offset + limit) if more else None}}

    async def list_projects(self, *, limit, cursor):
        return await self._page("project", limit, cursor)

    async def list_centers(self, project_id, *, limit, cursor):
        return await self._page("center", limit, cursor, project_id=project_id)

    async def list_people(self, project_id, *, limit, cursor):
        return await self._page("person", limit, cursor, project_id=project_id)

    async def list_subjects(self, project_id, *, center_id, status, limit, cursor):
        filters = {}
        if center_id:
            filters["center_id"] = center_id
        if status:
            filters["subject_status"] = status
        page = await self._page("person", limit, cursor, project_id=project_id, **filters)
        page["data"] = [dict(subject_id=row["subject_id"], project_id=project_id, center_id=row["center_id"],
                             code=row["subject_code"], status=row["subject_status"]) for row in page["data"]]
        return page

    async def list_forms(self, project_id, *, status, limit, cursor):
        return await self._page("form", limit, cursor, project_id=project_id, **({"status": status} if status else {}))

    async def get_patient_reference(self, project_id, center_id, subject_id):
        row = await self.rows.find_one({"_id": f"person-{subject_id}", "project_id": project_id, "center_id": center_id})
        if not row:
            raise FormPlatformError("Unknown demo subject")
        return dict(source=SOURCE, project_id=project_id, center_id=center_id, subject_id=subject_id,
                    patient_id=row["source_patient_id"], patient_archive_id=subject_id)

    async def get_form_definition(self, form_id, *, version=None):
        form = await self.rows.find_one({"_id": f"form-{form_id}"}, {"_id": 0})
        if not form or version not in (None, 1):
            raise FormPlatformError("Unknown demo form")
        return dict(source=SOURCE, form=form, version=form["current_version"])
