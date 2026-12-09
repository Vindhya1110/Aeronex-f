"""The city Aeronex is deployed in: zones, fixed sites, bus routes, the hardware node and the website's map defaults.

One city is ACTIVE per running system, chosen with the environment variable AIRDNA_CITY (default "hyderabad"; the demo launcher has `--city mumbai`).
Everything that used to be hard-wired to Hyderabad (zone list, simulated fleet, ML zone codes, the website's Live AQI areas, weather reference point,
bus-route destination, alert default zone, node IDs) reads it from here, so changing the city changes all of them together.

What is NOT in this file: the simulator's hidden ground truth (per-zone emission profiles and scripted episodes). That stays inside the simulator
package (simulator/profiles.py, simulator/scenario.py) so the worker can never import it.

All coordinates are hand-placed ROUGH landmark positions (good to a few hundred metres): enough for nearest-zone lookup, the simulation and the map. They
are not surveyed site positions and not official corridor definitions. Verify before any real deployment.
"""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from typing import Any

IST_NOTE = "Asia/Kolkata"


@dataclass(frozen=True)
class City:
    key: str
    name: str
    state: str
    center: tuple[float, float]
    zoom: int
    zones: tuple[dict, ...]                 # zone definitions (see shared/zones.py): zone_id, name, path, radius_km, source_context, source_tags, ml_index
    web_zones: tuple[dict, ...]             # the website's Live AQI areas: name, lat, lon (Open-Meteo reference points; the first one is also the weather card)
    fixed_sites: tuple[tuple, ...]          # (device_id, zone_id, index of the zone path vertex, (dlat, dlon) offset)
    bus_sites: tuple[tuple, ...]            # (device_id, route code, start fraction along the route)
    routes: tuple[dict, ...]                # simulator bus routes: code, name, waypoints
    hardware: dict                          # the real prototype node: zone_id, gateway_id (…_90), upload_id (…_91), node_id, lat, lon
    destination: dict                       # the website's bus-route simulation: destination + three feeder routes
    default_zone: str
    climate: dict = field(default_factory=dict)   # monthly mean temperature / humidity, station pressure, altitude (simulator only)
    ml_note: str = ""

    def web(self) -> dict[str, Any]:
        """What the browser needs (served as /city.js and /v1/public/config)."""
        return {
            "key": self.key, "name": self.name, "state": self.state, "center": list(self.center), "zoom": self.zoom,
            "zones": [dict(z) for z in self.web_zones],
            "node": {"id": self.hardware["node_id"], "lat": self.hardware["lat"], "lon": self.hardware["lon"], "upload_id": self.hardware["upload_id"],
                     "gateway_id": self.hardware["gateway_id"]},
            "default_zone": self.default_zone,
            "destination": self.destination,
            "counts": {"zones": len(self.zones), "fixed_nodes": len(self.fixed_sites), "bus_nodes": len(self.bus_sites)},
            "ref_name": self.web_zones[0]["name"],
        }


def _zone(zone_id, name, path, radius_km, context, tags, ml_index):
    return {"zone_id": zone_id, "name": name, "path": tuple(path), "radius_km": radius_km, "source_context": context, "source_tags": tuple(tags), "ml_index": ml_index}


# ------------------------------------------------------------------------------------------------------------------------------ Hyderabad
HYDERABAD = City(
    key="hyderabad", name="Hyderabad", state="Telangana", center=(17.43, 78.44), zoom=11,
    zones=(
        _zone("PGPT", "Punjagutta-Patancheru corridor", ((17.4258, 78.4513), (17.4375, 78.4483), (17.4948, 78.3996), (17.4969, 78.3586), (17.5333, 78.2646)), 1.5,
              "traffic corridor: heavy mixed vehicular traffic (buses, trucks, two-wheelers) on a long arterial, with metro/flyover construction sections",
              ("traffic", "construction"), 4),
        _zone("CHNAM", "Charminar-Nampally corridor", ((17.3616, 78.4747), (17.3688, 78.4735), (17.3735, 78.4745), (17.3917, 78.4690)), 0.9,
              "dense old-city traffic corridor: congested narrow roads, markets, street-level combustion (vehicles, roadside cooking)",
              ("traffic", "dense_market"), 0),
        _zone("HITEC", "Hitec City", ((17.4435, 78.3772), (17.4486, 78.3908)), 2.0,
              "IT-corridor traffic plus ongoing high-rise and road construction (dust-prone), commuter rush-hour peaks", ("traffic", "construction"), 1),
        _zone("MGBSEC", "MGBS-Secunderabad corridor", ((17.3786, 78.4803), (17.3850, 78.4860), (17.4120, 78.4960), (17.4337, 78.5013)), 1.2,
              "traffic corridor with major bus terminals (diesel bus idling) and heavy through-traffic", ("traffic",), 3),
        _zone("SANATH", "Sanathnagar", ((17.4565, 78.4430),), 2.0,
              "industrial estate adjoining a busy road junction: industrial emissions mixed with traffic", ("industrial", "traffic"), 5),
        _zone("IDAPASH", "IDA Pashamylaram", ((17.5330, 78.1910),), 3.0,
              "industrial development area (pharma/chemical/manufacturing units, boilers, open burning episodes); little residential traffic", ("industrial",), 2),
    ),
    web_zones=(
        {"name": "HITEC City - Madhapur", "lat": 17.4435, "lon": 78.3772}, {"name": "Gachibowli - Financial District", "lat": 17.4401, "lon": 78.3489},
        {"name": "Kukatpally - KPHB", "lat": 17.4948, "lon": 78.3996}, {"name": "Secunderabad", "lat": 17.4399, "lon": 78.4983},
        {"name": "Banjara Hills - Jubilee Hills", "lat": 17.4126, "lon": 78.4482}, {"name": "Charminar - Old City", "lat": 17.3616, "lon": 78.4747},
    ),
    fixed_sites=(
        ("ZONE_PGPT_01", "PGPT", 1, (0.0002, -0.0001)), ("ZONE_PGPT_02", "PGPT", 3, (-0.0001, 0.0002)), ("ZONE_CHNAM_01", "CHNAM", 1, (0.0001, 0.0001)),
        ("ZONE_HITEC_01", "HITEC", 0, (0.0002, 0.0002)), ("ZONE_MGBSEC_01", "MGBSEC", 2, (0.0001, -0.0002)), ("ZONE_SANATH_01", "SANATH", 0, (0.0002, 0.0001)),
        ("ZONE_IDAPASH_01", "IDAPASH", 0, (-0.0002, 0.0001)),
    ),
    bus_sites=(("BUS_CHNAM_01", "CHNAM", 0.1), ("BUS_CHNAM_02", "CHNAM", 0.6), ("BUS_MGBSEC_01", "MGBSEC", 0.3), ("BUS_PGHTC_01", "PGHTC", 0.5)),
    routes=(
        {"code": "CHNAM", "name": "Charminar - Nampally (via Madina, Afzalgunj)", "waypoints": ((17.3616, 78.4747), (17.3688, 78.4735), (17.3735, 78.4745), (17.3917, 78.4690))},
        {"code": "MGBSEC", "name": "MGBS - Secunderabad (via Koti, Musheerabad)", "waypoints": ((17.3786, 78.4803), (17.3850, 78.4860), (17.4120, 78.4960), (17.4337, 78.5013))},
        {"code": "PGHTC", "name": "Punjagutta - Hitec City (via Jubilee Hills)", "waypoints": ((17.4258, 78.4513), (17.4318, 78.4070), (17.4435, 78.3772))},
    ),
    hardware={"zone_id": "HITEC", "gateway_id": "ZONE_HITEC_90", "upload_id": "ZONE_HITEC_91", "node_id": "ZONE_HITEC_01", "lat": 17.4485, "lon": 78.3832},
    destination={
        "name": "JNTU Hyderabad", "lat": 17.4937, "lon": 78.3914, "map_center": [17.40, 78.40], "map_zoom": 11,
        "routes": [
            {"id": "A", "name": "Gachibowli to JNTU", "color": "#38bdf8", "from": {"name": "Gachibowli", "lat": 17.4401, "lon": 78.3489}, "via": [{"lat": 17.4435, "lon": 78.3772}], "speed": 24, "cong": [[0.30, 700, 0.8], [0.62, 900, 0.6]]},
            {"id": "B", "name": "RGI Airport to JNTU", "color": "#f59e0b", "from": {"name": "RGI Airport", "lat": 17.2403, "lon": 78.4294}, "via": [], "speed": 34, "cong": [[0.15, 1500, 0.5], [0.85, 900, 0.9]]},
            {"id": "C", "name": "Miyapur to JNTU", "color": "#a78bfa", "from": {"name": "Miyapur", "lat": 17.4969, "lon": 78.3573}, "via": [], "speed": 22, "cong": [[0.50, 500, 1.0]]},
        ],
    },
    default_zone="HITEC",
    climate={"temp": {1: 22, 2: 25, 3: 29, 4: 32, 5: 34, 6: 30, 7: 27, 8: 26, 9: 27, 10: 26, 11: 23, 12: 21},
             "rh": {1: 55, 2: 45, 3: 38, 4: 38, 5: 40, 6: 65, 7: 76, 8: 78, 9: 75, 10: 68, 11: 60, 12: 57}, "pressure_hpa": 952.0, "altitude_m": 541.0},
    ml_note="The trained models, exposure and source-insight seeds were built on the (simulated) Hyderabad zones.",
)

# ------------------------------------------------------------------------------------------------------------------------------ Mumbai
MUMBAI = City(
    key="mumbai", name="Mumbai", state="Maharashtra", center=(19.06, 72.87), zoom=11,
    zones=(
        _zone("BKC", "Bandra Kurla Complex", ((19.0690, 72.8690), (19.0640, 72.8650)), 2.0,
              "business-district traffic plus metro and high-rise construction (dust-prone), commuter rush-hour peaks", ("traffic", "construction"), 1),
        _zone("ANDHERI", "Andheri-Jogeshwari corridor", ((19.1197, 72.8464), (19.1357, 72.8494), (19.1550, 72.8499)), 1.5,
              "traffic corridor: heavy mixed vehicular traffic on a long arterial (Western Express Highway side), with metro construction sections", ("traffic", "construction"), 4),
        _zone("DADAR", "Dadar-Parel corridor", ((19.0178, 72.8478), (19.0070, 72.8420), (18.9980, 72.8370)), 1.0,
              "dense central-city traffic corridor: congested roads, markets, street-level combustion (vehicles, roadside cooking)", ("traffic", "dense_market"), 0),
        _zone("SOBO", "South Mumbai (CSMT-Fort-Colaba)", ((18.9398, 72.8355), (18.9322, 72.8347), (18.9220, 72.8347), (18.9067, 72.8147)), 1.2,
              "traffic corridor with major bus and rail terminals (diesel bus idling) and heavy through-traffic", ("traffic",), 3),
        _zone("MALAD", "Malad-Kandivali", ((19.1860, 72.8480),), 2.0,
              "industrial estates adjoining a busy road junction: industrial emissions mixed with traffic", ("industrial", "traffic"), 5),
        _zone("MAHUL", "Mahul-Chembur industrial belt", ((19.0020, 72.8970),), 3.0,
              "refinery and chemical-industry belt beside a large waste-dump site (burning episodes); little residential traffic", ("industrial",), 2),
    ),
    web_zones=(
        {"name": "BKC - Bandra Kurla Complex", "lat": 19.0655, "lon": 72.8693}, {"name": "Andheri - Jogeshwari", "lat": 19.1330, "lon": 72.8480},
        {"name": "Dadar - Parel", "lat": 19.0080, "lon": 72.8420}, {"name": "South Mumbai - Fort - Colaba", "lat": 18.9330, "lon": 72.8330},
        {"name": "Malad - Kandivali", "lat": 19.1860, "lon": 72.8480}, {"name": "Mahul - Chembur", "lat": 19.0020, "lon": 72.8970},
    ),
    fixed_sites=(
        ("ZONE_ANDHERI_01", "ANDHERI", 0, (0.0002, -0.0001)), ("ZONE_ANDHERI_02", "ANDHERI", 2, (-0.0001, 0.0002)), ("ZONE_DADAR_01", "DADAR", 1, (0.0001, 0.0001)),
        ("ZONE_BKC_01", "BKC", 0, (0.0002, 0.0002)), ("ZONE_SOBO_01", "SOBO", 2, (0.0001, -0.0002)), ("ZONE_MALAD_01", "MALAD", 0, (0.0002, 0.0001)),
        ("ZONE_MAHUL_01", "MAHUL", 0, (-0.0002, 0.0001)),
    ),
    bus_sites=(("BUS_DADAR_01", "DADAR", 0.1), ("BUS_DADAR_02", "DADAR", 0.6), ("BUS_SOBO_01", "SOBO", 0.3), ("BUS_ANBKC_01", "ANBKC", 0.5)),
    routes=(
        {"code": "DADAR", "name": "Dadar - Parel (via Elphinstone)", "waypoints": ((19.0178, 72.8478), (19.0070, 72.8420), (18.9980, 72.8370))},
        {"code": "SOBO", "name": "CSMT - Colaba (via Fort and Gateway)", "waypoints": ((18.9398, 72.8355), (18.9322, 72.8347), (18.9220, 72.8347), (18.9067, 72.8147))},
        {"code": "ANBKC", "name": "Andheri - BKC (via Santacruz and Kalina)", "waypoints": ((19.1197, 72.8464), (19.0830, 72.8650), (19.0655, 72.8693))},
    ),
    hardware={"zone_id": "BKC", "gateway_id": "ZONE_BKC_90", "upload_id": "ZONE_BKC_91", "node_id": "ZONE_BKC_01", "lat": 19.0675, "lon": 72.8705},
    destination={
        "name": "IIT Bombay (Powai)", "lat": 19.1334, "lon": 72.9133, "map_center": [19.08, 72.88], "map_zoom": 11,
        "routes": [
            {"id": "A", "name": "BKC to IIT Bombay", "color": "#38bdf8", "from": {"name": "BKC", "lat": 19.0655, "lon": 72.8693}, "via": [{"lat": 19.0728, "lon": 72.8826}], "speed": 22, "cong": [[0.30, 700, 0.8], [0.62, 900, 0.6]]},
            {"id": "B", "name": "CSMT to IIT Bombay", "color": "#f59e0b", "from": {"name": "CSMT", "lat": 18.9398, "lon": 72.8355}, "via": [{"lat": 19.0178, "lon": 72.8478}], "speed": 20, "cong": [[0.20, 1200, 0.7], [0.55, 900, 0.9]]},
            {"id": "C", "name": "Andheri to IIT Bombay", "color": "#a78bfa", "from": {"name": "Andheri", "lat": 19.1197, "lon": 72.8464}, "via": [], "speed": 24, "cong": [[0.45, 600, 1.0]]},
        ],
    },
    default_zone="BKC",
    climate={"temp": {1: 24, 2: 25, 3: 27, 4: 29, 5: 30, 6: 29, 7: 27, 8: 27, 9: 27, 10: 29, 11: 28, 12: 26},
             "rh": {1: 62, 2: 64, 3: 66, 4: 68, 5: 70, 6: 80, 7: 86, 8: 86, 9: 82, 10: 72, 11: 62, 12: 60}, "pressure_hpa": 1008.0, "altitude_m": 10.0},
    ml_note="The trained models use zone codes taken from the closest Hyderabad analogue of each Mumbai zone (same kind of area); they were trained on simulated "
            "Hyderabad data, never on Mumbai measurements. Exposure and source-insight seeds exist for Hyderabad only.",
)

CITIES: dict[str, City] = {c.key: c for c in (HYDERABAD, MUMBAI)}


def get_city(key: str | None = None) -> City:
    k = (key if key is not None else os.getenv("AIRDNA_CITY", "hyderabad")).strip().lower() or "hyderabad"
    if k not in CITIES:
        raise ValueError(f"unknown city {k!r}: choose one of {', '.join(sorted(CITIES))} (environment variable AIRDNA_CITY)")
    return CITIES[k]


ACTIVE: City = get_city()
