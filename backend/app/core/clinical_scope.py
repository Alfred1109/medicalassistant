"""Source restrictions are additional to patient assignment, never a substitute."""
from datetime import datetime, timezone


def _center_id(value):
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        return None
    return value


async def _active_center_grants(db, patient_id, source_center_id, target_center_id, *, session=None):
    now = datetime.now(timezone.utc)
    valid = []
    cursor = db.center_grants.find({
        "patient_id": str(patient_id), "source_center_id": source_center_id,
        "target_center_id": target_center_id, "status": "active"},
        **({"session": session} if session is not None else {}))
    async for row in cursor:
        expires = row.get("expires_at")
        if isinstance(expires, datetime):
            expires = expires if expires.tzinfo else expires.replace(tzinfo=timezone.utc)
        if isinstance(expires, datetime) and expires > now:
            valid.append(row)
    return valid


def clinical_scope_from_grants(patient, viewer, role, active_grant_count=0):
    """Apply the common scope decision to an already counted set of active grants."""
    patient_project = patient.get("source_project_id")
    viewer_project = viewer.get("source_project_id")
    same_project = patient_project == viewer_project if patient_project and viewer_project else None
    patient_center = _center_id(patient.get("source_center_id"))
    viewer_center = _center_id(viewer.get("source_center_id"))
    reason_code = None
    share_granted = False
    message = "当前范围只包含这名患者已有的本地记录。"
    if role in {"doctor", "health_manager"}:
        if same_project is False:
            reason_code = "DIFFERENT_PROJECT"
            message = "当前账号与患者属于不同的来源项目，无法打开患者资料。"
        elif patient_center and viewer_center and patient_center != viewer_center:
            share_granted = active_grant_count == 1
            if not share_granted:
                reason_code = "CENTER_GRANT_REQUIRED"
                message = "跨中心访问需要一条未过期的显式授权。"
    return {
        "patient_project_id": patient_project, "viewer_project_id": viewer_project,
        "same_project": same_project, "clinical_access": reason_code is None,
        "share_granted": share_granted, "reason_code": reason_code, "message": message,
    }


async def clinical_scope(db, identifier, patient, viewer, role, *, session=None):
    patient_project, viewer_project = patient.get("source_project_id"), viewer.get("source_project_id")
    patient_center, viewer_center = _center_id(patient.get("source_center_id")), _center_id(viewer.get("source_center_id"))
    count = 0
    if (role in {"doctor", "health_manager"}
            and not (patient_project and viewer_project and patient_project != viewer_project)
            and patient_center and viewer_center and patient_center != viewer_center):
        count = len(await _active_center_grants(db, identifier, patient_center, viewer_center, session=session))
    return clinical_scope_from_grants(patient, viewer, role, count)
