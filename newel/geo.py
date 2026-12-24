"""Positions on the sea as kilometers north and east of a starting point."""

import numpy as np

KM_PER_DEGREE = 111.2


def wrap(lon):
    """Longitude, or a difference of longitudes, in -180 to 180."""
    return (np.asarray(lon, float) + 180) % 360 - 180


def cos_deg(a):
    return np.cos(np.radians(a))


def to_km(lat, lon, lat0, lon0):
    """(north, east) in km from the start. Safe across the 180 degree line."""
    return (np.asarray(lat, float) - lat0) * KM_PER_DEGREE, wrap(np.asarray(lon, float) - lon0) * (
        KM_PER_DEGREE * cos_deg(lat0)
    )


def to_degrees(north, east, lat0, lon0):
    return lat0 + np.asarray(north, float) / KM_PER_DEGREE, wrap(
        lon0 + np.asarray(east, float) / (KM_PER_DEGREE * cos_deg(lat0))
    )


def bearing(north, east):
    """Compass bearing in degrees, 0 to 360, of a displacement."""
    return np.degrees(np.arctan2(east, north)) % 360
