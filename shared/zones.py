"""Zone definitions (seed data) for the ACTIVE city (shared/cities.py; Hyderabad unless AIRDNA_CITY says otherwise).

Hyderabad: the first four are the priority corridors named in the GHMC / NCAP action plan; the last two are monitoring-station areas commonly
reported among the city's higher-AQI locations. Mumbai: six areas chosen by kind (business district, two arterial corridors, central market
corridor, South Mumbai terminals, an industrial/traffic junction and the Mahul-Chembur industrial belt).

NOTE: coordinates are hand-placed ROUGH landmark positions (good to a few
hundred metres), good enough for nearest-zone lookup and simulation. Verify
against the official corridor definitions before any real deployment.

A zone is a polyline (`path`) plus a `radius_km` buffer. A point-like zone has
one vertex; a corridor has several. Distance to a zone = distance to its
nearest segment, so GPS fixes anywhere along a long corridor resolve to it.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Optional

from .cities import ACTIVE
from .geo import haversine_km, point_segment_km


@dataclass(frozen=True)
class Zone:
    zone_id: str                       # short code, also used inside device IDs
    name: str
    path: tuple[tuple[float, float], ...]   # (lat, lon) vertices
    radius_km: float                   # buffer around the path that belongs to the zone
    source_context: str                # free text, used by the source-hypothesis heuristic
    source_tags: tuple[str, ...] = field(default_factory=tuple)  # machine-readable subset
    ml_index: int = -1                 # integer code the ML models use for this zone (see ml/features.py)

    @property
    def centroid(self) -> tuple[float, float]:
        lats = [p[0] for p in self.path]
        lons = [p[1] for p in self.path]
        return (sum(lats) / len(lats), sum(lons) / len(lons))

    @property
    def bbox(self) -> tuple[float, float, float, float]:
        """(min_lat, min_lon, max_lat, max_lon), padded by ~radius."""
        pad = self.radius_km / 111.0
        lats = [p[0] for p in self.path]
        lons = [p[1] for p in self.path]
        return (min(lats) - pad, min(lons) - pad, max(lats) + pad, max(lons) + pad)

    def distance_km(self, lat: float, lon: float) -> float:
        if len(self.path) == 1:
            return haversine_km(lat, lon, *self.path[0])
        return min(
            point_segment_km(lat, lon, a, b) for a, b in zip(self.path, self.path[1:])
        )

    def contains(self, lat: float, lon: float) -> bool:
        return self.distance_km(lat, lon) <= self.radius_km


ZONES: tuple[Zone, ...] = tuple(
    Zone(zone_id=z["zone_id"], name=z["name"], path=z["path"], radius_km=z["radius_km"], source_context=z["source_context"],
         source_tags=z["source_tags"], ml_index=z["ml_index"])
    for z in ACTIVE.zones
)

ZONES_BY_ID = {z.zone_id: z for z in ZONES}


def get_zone(zone_id: str) -> Optional[Zone]:
    return ZONES_BY_ID.get(zone_id)


def nearest_zone(lat: float, lon: float, max_km: Optional[float] = None) -> Optional[Zone]:
    """Zone whose path is closest to (lat, lon).

    Returns None if the point is farther than the zone's own radius (default) or
    than `max_km` (if given), so out-of-city points are not silently assigned.
    """
    best, best_d = None, float("inf")
    for z in ZONES:
        d = z.distance_km(lat, lon)
        if d < best_d:
            best, best_d = z, d
    if best is None:
        return None
    limit = max_km if max_km is not None else best.radius_km
    return best if best_d <= limit else None


def zone_code_from_device_id(device_id: str) -> Optional[str]:
    """ZONE_HITEC_01 -> 'HITEC' (fixed nodes only; bus nodes have a route code instead)."""
    parts = device_id.split("_")
    return parts[1] if len(parts) == 3 and parts[0] == "ZONE" else None
