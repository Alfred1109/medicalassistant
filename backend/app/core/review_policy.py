"""Pure review rules. Persistence and transport error mapping belong to callers."""
from copy import deepcopy

REVIEW_ACTION = "review"


def required_note(note):
    text = (note or "").strip()
    if not text:
        raise ValueError("REVIEW_NOTE_REQUIRED")
    return text


def matches_version(expected, current):
    return type(expected) is int and type(current) is int and current >= 0 and expected == current


def review_event(actor_id, note, accepted, at, extra=None):
    """review_history 事件基座（action/actor_id/note/accepted 四键三处同源），
    域专属字段（clinical 的 content_revision/snapshot）经 extra 追加。"""
    event = {"action": REVIEW_ACTION, "at": at, "actor_id": actor_id,
             "note": note, "accepted": accepted}
    if extra:
        event.update(extra)
    return event


def append_review_history(row, event):
    """既有历史深拷贝后追加事件（不改动 row 内嵌列表的原对象）。"""
    return deepcopy(row.get("review_history") or []) + [event]


def review_changes(row, *, expected_version, accepted, note, actor_id, now,
                   snapshot_of=None, history_event=None, extra_set=None):
    values = {"review_status": "reviewed" if accepted else "rejected",
              "review_note": note, "reviewer_id": actor_id, "reviewed_at": now,
              "mutation_version": expected_version + 1, "updated_at": now}
    if snapshot_of is not None:
        snapshot = snapshot_of(row)
        values["reviewed_snapshot"] = snapshot if accepted else None
    if history_event is not None:
        values["review_history"] = history_event
    if extra_set:
        values.update(extra_set)
    return values


def export_gate(row, snapshot):
    """导出门闩判定：review_status == reviewed 且 reviewed_snapshot 与当前
    内容快照一致（内容在审核后被改动即关闭导出）。ICF 报告的 exportable
    投影与 _require_exportable、clinical 的 _reviewed_findings 门闩共用本判定。"""
    return (row.get("review_status") == "reviewed"
            and row.get("reviewed_snapshot") == snapshot)
