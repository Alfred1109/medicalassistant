"""Deterministic totals with row-level provenance for signed quality rules."""
from collections import defaultdict

from app.core.followup_semantics import FOLLOWUP_STATUSES, FOLLOWUP_STATUS_ALIASES


METRIC_NAMES = {
    "icf_attainment": "ICF 限定值达标率",
    "icf_improvement": "ICF 限定值改善达标率",
    "followup_completion": "随访完成率",
    "followup_overdue": "随访逾期率",
    "followup_lost": "随访失访率",
}


def compute_metrics(rule, roster, assessments, followups):
    """Both sources are sorted and bounded by the calling snapshot."""
    results = []
    audit = {"icf_assessments": [], "followup_records": []}

    def record(key, numerator, denominator, missing, threshold, *, maximum=False):
        value = numerator / denominator if denominator else None
        breached = (value > threshold if maximum else value < threshold) if value is not None else False
        results.append({"metric": key, "label": METRIC_NAMES[key], "numerator": numerator,
                        "denominator": denominator, "missing": missing, "threshold": threshold,
                        "comparison": "maximum" if maximum else "minimum", "value": value,
                        "state": "insufficient_data" if value is None else "breach" if breached else "within_threshold"})

    if criteria := rule["icf"]:
        evidence = defaultdict(list)
        codes = set(criteria["codes"])
        for row in assessments:
            observations = {}
            for item in row["items"] if isinstance(row.get("items"), list) else []:
                if not isinstance(item, dict) or not isinstance(item.get("code"), str) or item["code"] not in codes:
                    continue
                code = item["code"]
                value = item.get("qualifier")
                numeric = item.get("qualifier_kind") == "numeric" and type(value) is int and 0 <= value <= 4
                observations[code] = value if numeric and code not in observations else None
            for code, value in observations.items():
                evidence[(row["patient_id"], code)].append((row["assessed_at"], value))
            audit["icf_assessments"].append({
                "id": str(row["_id"]), "patient_id": row["patient_id"], "date": row["assessed_at"],
                "version": row.get("mutation_version", 0), "qualifiers": observations,
            })
        expected = len(roster) * len(codes)
        attained = comparable_target = improved = comparable_change = 0
        for key, series in evidence.items():
            first_time, first_value = series[0]
            last_time, last_value = series[-1]
            # When two assessments for the same code have the same latest timestamp,
            # the input cannot establish an unambiguous temporal order.
            if last_value is None or (len(series) > 1 and series[-2][0] == last_time):
                continue
            comparable_target += 1
            attained += int(last_value <= criteria["attainment_qualifier"])
            if first_value is not None and first_time != last_time and series[1][0] != first_time:
                comparable_change += 1
                improved += int(first_value - last_value >= criteria["improvement_points"])
        record("icf_attainment", attained, comparable_target, expected - comparable_target,
               criteria["attainment_rate"])
        record("icf_improvement", improved, comparable_change, expected - comparable_change,
               criteria["improvement_rate"])

    if criteria := rule["followup"]:
        counts = defaultdict(int)
        for row in followups:
            status = row.get("status")
            status = FOLLOWUP_STATUS_ALIASES.get(status, status) if isinstance(status, str) and status in FOLLOWUP_STATUSES else "unknown"
            counts[status] += 1
            audit["followup_records"].append({
                "id": str(row["_id"]), "patient_id": row["patient_id"], "date": row["scheduled_date"],
                "version": row.get("mutation_version", 0), "status": status,
            })
        denominator = len(followups) - counts["canceled"] - counts["unknown"]
        for key, status, threshold, maximum in (
            ("followup_completion", "completed", criteria["completion_rate"], False),
            ("followup_overdue", "overdue", criteria["overdue_rate"], True),
            ("followup_lost", "lost", criteria["lost_rate"], True),
        ):
            record(key, counts[status], denominator, counts["unknown"], threshold, maximum=maximum)
    return results, audit
