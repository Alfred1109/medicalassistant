"""UTC timestamp formatting for JSON/API boundaries.

MongoDB commonly returns naive datetimes for values stored in UTC. Treat those
as UTC at the boundary and emit an explicit ``Z`` so clients never interpret
them as local wall time.
"""
from datetime import datetime, timezone


def as_utc(value):
    """Normalize stored and offset-aware datetimes to MongoDB's naive UTC representation."""
    if not isinstance(value, datetime):
        return None
    return value.astimezone(timezone.utc).replace(tzinfo=None) if value.tzinfo else value


def format_utc_timestamp(value: datetime) -> str:
    """Serialize a UTC datetime as RFC 3339 with an explicit UTC designator."""
    normalized = value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)
    return normalized.isoformat().replace("+00:00", "Z")
