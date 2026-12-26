"""Resolve a feedback event to its frozen prescription without trusting mutable type hints."""


def snapshot_feedback_type(*, exercise_only=False):
    """For review queues also keep the matched names. Counts need only the type."""
    stages = [
        {"$set": {"version_oid": {"$convert": {
            "input": "$version_id", "to": "objectId", "onError": None, "onNull": None}}}},
        {"$lookup": {"from": "rehab_plan_versions", "localField": "version_oid", "foreignField": "_id",
            "let": {"plan_id": "$plan_id", "patient": "$patient_id", "item_id": "$prescription_item_id"},
            "pipeline": [
                {"$match": {"workflow": "patient_publication", "status": {"$in": ["published", "withdrawn"]},
                    "$expr": {"$and": [{"$eq": ["$plan_id", "$$plan_id"]},
                                       {"$eq": ["$patient_id", "$$patient"]}]}}},
                {"$project": {"snapshot.name": 1, "item": {"$filter": {
                    "input": {"$cond": [{"$isArray": "$items_snapshot"}, "$items_snapshot", []]},
                    "as": "row", "cond": {"$eq": ["$$row.item_id", "$$item_id"]}}}}},
                {"$match": {"item": {"$size": 1}}},
                {"$unwind": "$item"},
                {"$project": {"snapshot.name": 1, "item.name": 1, "item.intervention_type": 1}},
            ], "as": "version"}},
        {"$set": {"_feedback_type": {"$arrayElemAt": ["$version.item.intervention_type", 0]}}},
    ]
    if exercise_only:
        stages.extend([{"$match": {"_feedback_type": "exercise"}}, {"$unwind": "$version"}])
    else:
        stages.append({"$unset": ["version_oid", "version"]})
    return stages
