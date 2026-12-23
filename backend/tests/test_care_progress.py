from app.clinical.care_progress import patient_tasks, plan_stage


def test_patient_priority_excludes_cancelled_and_preserves_order():
    rows = [{"id": str(i), "status": status, "responsible": True, "void": i == 0, "display_state": "recorded"}
            for i, status in enumerate(["in_review", "scheduled", "lost", "in_review", "in_review"])]
    assert patient_tasks(rows) == {"review_count": 2, "next": {"kind": "review", "id": "3"}}
    rows[3]["responsible"] = False
    assert patient_tasks(rows)["next"] == {"kind": "review", "id": "4"}
    assert patient_tasks(rows[3:4])["next"] == {"kind": "review_details", "id": "3"}
    assert patient_tasks(rows[:3])["next"] == {"kind": "attention", "id": "2"}
    assert patient_tasks(rows[:2])["next"] == {"kind": "scheduled", "id": "1"}
    assert patient_tasks(rows[:1]) == {"review_count": 0, "next": None}


def test_publication_and_status_both_matter():
    for status, published, expected in [
        ("draft", True, "active"), ("active", False, "draft"),
        ("completed", True, "completed"), ("completed", False, "unknown"),
        ("unexpected", True, "unknown"),
    ]:
        plan = {"status": status, "published": published, "void": False}
        assert plan_stage(plan) == expected
        assert plan_stage({**plan, "void": True}) == "void"


def test_stage_links_preserve_signal_order_and_deduplicate():
    from app.episodes.domain import pending_stages
    assert pending_stages(["review", "cycle", "missing", "facts", "due"]) == [
        "progress", "basis", "followup"]
    assert pending_stages(["stale", "missing"]) == ["basis"]


def test_plan_overview_groups_reasons_and_labels_complete_periods():
    from app.episodes.domain import plan_overview
    facts = {"signals": ["review", "cycle", "missing", "due", "publication"],
             "window_end_exclusive": "2026-01-08", "report_windows": [0, 3]}
    overview = plan_overview(facts)
    assert [s["stage"] for s in overview["steps"]] == ["progress", "basis", "followup", "publish"]
    assert [r["code"] for r in overview["steps"][0]["reasons"]] == ["review", "cycle"]
    assert overview["periods"] == [
        {"start": "2025-12-11", "through": "2025-12-24", "count": 0},
        {"start": "2025-12-25", "through": "2026-01-07", "count": 3}]
    assert not plan_overview({**facts, "signals": []})["steps"]
