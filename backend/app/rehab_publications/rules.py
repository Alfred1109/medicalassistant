"""Pure constants, error helpers, and patient-safe projection rules for rehab publications."""

from copy import deepcopy
from datetime import datetime, timezone

from pydantic import ValidationError

from app.core.exceptions import AppBaseException
from app.schemas.rehab_publication import PublicationContent, PublicationItem

REHAB_PUBLISH_FENCE = "rehab_publish"
WORKFLOW = "patient_publication"
OPERATIONS = "rehab_publication_operations"


def error(code, message, status=409, details=None):
    return AppBaseException(message, status_code=status, error_code=code, details=details)


def now_utc():
    stamp = datetime.now(timezone.utc).replace(tzinfo=None)
    return stamp.replace(microsecond=(stamp.microsecond // 1000) * 1000)


def utc_iso(value):
    if not isinstance(value, datetime):
        raise error("REHAB_PUBLICATION_INVALID", "已发布方案时间结构异常", 503)
    return value.replace(tzinfo=timezone.utc).isoformat() if value.tzinfo is None else value.astimezone(timezone.utc).isoformat()


def public_content(snapshot):
    if not isinstance(snapshot, dict):
        raise error("REHAB_PUBLICATION_INVALID", "康复方案内容结构异常", 503)
    keys = ("name", "description", "goal", "start_date", "end_date", "frequency", "patient_instructions")
    result = {key: deepcopy(snapshot[key]) for key in keys if key in snapshot}
    for key in ("start_date", "end_date"):
        if result.get(key) is not None:
            result[key] = utc_iso(result[key])
    try:
        return PublicationContent.model_validate(result).model_dump(mode="json", exclude_none=True)
    except ValidationError:
        raise error("REHAB_PUBLICATION_INVALID", "康复方案内容结构异常", 503) from None


def public_item(item):
    # Validation is also a projection: no raw metadata, history or account data.
    keys = PublicationItem.model_fields
    try:
        value = PublicationItem.model_validate({key: value for key, value in item.items() if key in keys})
        if not value.item_id:
            raise ValueError("missing item identity")
        return value.model_dump(exclude_none=True)
    except (ValidationError, ValueError, AttributeError):
        raise error("REHAB_PUBLICATION_INVALID", "康复处方内容结构异常", 503) from None
