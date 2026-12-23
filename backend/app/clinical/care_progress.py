"""Read-only presentation priorities. A patient task never implies plan membership."""


def patient_tasks(followups):
    """Within a priority, preserve the snapshot's scheduled date and ID order."""
    rows = [row for row in followups if not row["void"]]
    reviews = [row for row in rows if row["status"] == "in_review"]
    assigned = [row for row in reviews if row.get("responsible")]
    attention = [row for row in rows if row["display_state"] == "overdue"
                 or row["status"] in {"missed", "lost"}]
    pending = [row for row in rows if row["status"] in {
        "scheduled", "rescheduled", "awaiting_fill", "pending_schedule", "pending"}]
    next_task = next(({"kind": kind, "id": group[0]["id"]}
                      for kind, group in (("review", assigned), ("attention", attention),
                                          ("review_details", reviews),
                                          ("scheduled", pending)) if group), None)
    return {"review_count": len(reviews), "next": next_task}


def plan_stage(plan):
    if plan["void"]:
        return "void"
    if plan["status"] in {"draft", "active"}:
        return "active" if plan["published"] else "draft"
    if plan["published"] and plan["status"] == "completed":
        return "completed"
    return "unknown"
