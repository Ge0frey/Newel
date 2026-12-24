"""Times as whole hours since 1970, the unit every array here is indexed by, and as ISO text."""

import datetime as dt

UTC = dt.UTC


def now():
    return dt.datetime.now(UTC)


def iso(hours):
    """2026-12-24T06:00Z for an hour count, which may be fractional."""
    return dt.datetime.fromtimestamp(round(hours * 60) * 60, UTC).strftime("%Y-%m-%dT%H:%MZ")


def hours(text):
    return dt.datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp() / 3600


def day(hours_):
    return dt.datetime.fromtimestamp(hours_ * 3600, UTC).date().isoformat()
