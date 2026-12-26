"""Evaluate the narrow, conditional counting pipeline in the in-memory API suites."""


def count_groups(pipeline, docs, match, get_path):
    scope, group = pipeline
    selected = [row for row in docs if match(row, scope["$match"])]
    if not selected:
        return []
    counts = {}
    for key, expr in group["$group"].items():
        if key == "_id":
            continue
        if expr["$sum"] == 1:
            counts[key] = len(selected)
        else:
            predicate, yes, no = expr["$sum"]["$cond"]
            if "$in" in predicate:
                field, allowed = predicate["$in"]
            else:
                field, expected = predicate["$eq"]
                allowed = [expected]
            counts[key] = sum(yes if get_path(row, field[1:]) in allowed else no for row in selected)
    return [counts]
