"""The city layer: Hyderabad is the default, Mumbai is a second city, and everything that names an area follows the active one (shared/cities.py)."""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent


def run_in_city(city: str, code: str) -> dict:
    """Run python code in a fresh interpreter with AIRDNA_CITY set (the city is chosen once, at import time) and return the JSON it prints."""
    r = subprocess.run([sys.executable, "-c", code], cwd=ROOT, capture_output=True, text=True, env={**os.environ, "AIRDNA_CITY": city, "PYTHONPATH": str(ROOT)})
    assert r.returncode == 0, r.stderr[-2000:]
    return json.loads(r.stdout.strip().splitlines()[-1])


def test_the_default_city_is_hyderabad_and_its_zones_are_unchanged():
    from shared.zones import ZONES
    assert [z.zone_id for z in ZONES] == ["PGPT", "CHNAM", "HITEC", "MGBSEC", "SANATH", "IDAPASH"]
    assert ZONES[2].path == ((17.4435, 78.3772), (17.4486, 78.3908)) and ZONES[5].radius_km == 3.0


def test_the_checked_in_city_js_matches_the_default_city():
    from tools.make_city_js import render
    assert (ROOT / "site" / "city.js").read_text(encoding="utf-8") == render("hyderabad")      # regenerate with: python tools/make_city_js.py


def test_the_backend_serves_the_active_city_to_the_pages(client):
    r = client.get("/city.js")
    assert r.status_code == 200 and "javascript" in r.headers["content-type"] and r.text.startswith("window.AERONEX_CITY = ")
    city = json.loads(r.text[len("window.AERONEX_CITY = "):].rstrip().rstrip(";"))
    assert city["name"] == "Hyderabad" and city["node"]["upload_id"] == "ZONE_HITEC_91" and city["default_zone"] == "HITEC"
    assert client.get("/v1/public/config").json()["city"]["key"] == "hyderabad"


def test_unknown_cities_are_refused():
    from shared.cities import get_city
    with pytest.raises(ValueError, match="unknown city"):
        get_city("atlantis")


def test_mumbai_is_consistent_everywhere_it_names_an_area():
    out = run_in_city("mumbai", '''
import json, re
from shared.cities import ACTIVE
from shared.constants import DEVICE_ID_RE
from shared.zones import ZONES, ZONES_BY_ID, nearest_zone
from simulator.fleet import FIXED_SITES, BUS_SITES
from simulator.routes import ROUTE_SPECS
from simulator.profiles import PROFILES
from simulator.scenario import EPISODES, zone_of_device
from ml.features import ZONE_CODES
hw = ACTIVE.hardware
print(json.dumps({
  "city": ACTIVE.name,
  "zones": [z.zone_id for z in ZONES],
  "ids_valid": all(DEVICE_ID_RE.match(d) for d, *_ in list(FIXED_SITES) + list(BUS_SITES)) and all(DEVICE_ID_RE.match(hw[k]) for k in ("gateway_id", "upload_id", "node_id")),
  "fixed_zones_exist": all(z in ZONES_BY_ID for _, z, *_ in FIXED_SITES),
  "bus_routes_exist": all(r in ROUTE_SPECS for _, r, _f in BUS_SITES),
  "profiles": all(z.zone_id in PROFILES for z in ZONES),
  "episodes": [e.zone for e in EPISODES], "episodes_exist": all(e.zone in ZONES_BY_ID for e in EPISODES),
  "zone_of_device": zone_of_device("ZONE_DADAR_01"), "cross_zone_bus": zone_of_device("BUS_ANBKC_01"),
  "ml_codes": sorted(ZONE_CODES.values()),
  "node_zone": nearest_zone(hw["lat"], hw["lon"]).zone_id, "hw_zone": hw["zone_id"],
  "centres_in_mumbai": all(18.85 < z["lat"] < 19.3 and 72.7 < z["lon"] < 73.0 for z in ACTIVE.web_zones),
  "no_hyderabad_codes": not (set(ZONE_CODES) & {"HITEC", "PGPT", "CHNAM", "MGBSEC", "SANATH", "IDAPASH"}),
}))
''')
    assert out["city"] == "Mumbai" and out["zones"] == ["BKC", "ANDHERI", "DADAR", "SOBO", "MALAD", "MAHUL"]
    assert out["ids_valid"] and out["fixed_zones_exist"] and out["bus_routes_exist"] and out["profiles"] and out["episodes_exist"]
    assert out["episodes"] == ["DADAR", "MAHUL"] and out["zone_of_device"] == "DADAR" and out["cross_zone_bus"] is None
    assert out["ml_codes"] == [0, 1, 2, 3, 4, 5]                       # the models' six zone codes, each used once (closest Hyderabad analogue of each Mumbai zone)
    assert out["node_zone"] == out["hw_zone"] == "BKC" and out["centres_in_mumbai"] and out["no_hyderabad_codes"]


def test_a_mumbai_fleet_emits_valid_packets_inside_mumbai():
    out = run_in_city("mumbai", '''
import json
from datetime import datetime, timezone
from shared.schema import TelemetryPayload
from simulator.faults import FaultConfig
from simulator.fleet import Fleet
f = Fleet(7, datetime(2026, 12, 10, 4, tzinfo=timezone.utc), FaultConfig.none(), allow_route_download=False)
em = f.emit_due(datetime(2026, 12, 10, 4, 10, tzinfo=timezone.utc))
bad = 0; places = []
for _, e in em:
    TelemetryPayload.model_validate(e.wire)
    g = e.wire["gps"]
    if g.get("lat") is not None: places.append((g["lat"], g["lon"]))
print(json.dumps({"n": len(em), "devices": sorted({e.wire["device_id"] for _, e in em}),
                  "inside": all(18.8 < la < 19.3 and 72.7 < lo < 73.1 for la, lo in places), "have_pos": len(places),
                  "pressure": sorted({round(e.wire["env"]["pressure_hpa"] or 0, -1) for _, e in em if e.wire["env"].get("pressure_hpa")})[:3]}))
''')
    assert out["n"] > 50 and out["inside"] and out["have_pos"] > 20
    assert all(d.startswith(("ZONE_ANDHERI", "ZONE_DADAR", "ZONE_BKC", "ZONE_SOBO", "ZONE_MALAD", "ZONE_MAHUL", "BUS_DADAR", "BUS_SOBO", "BUS_ANBKC")) for d in out["devices"])
    assert min(out["pressure"]) > 990                                     # sea-level station pressure, not Hyderabad's ~952 hPa
