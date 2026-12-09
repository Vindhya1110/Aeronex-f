"""Alerts for residents (public) and authorities (official): engine rules, API access, demo endpoint, reports."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select

from backend.alerting import evaluate
from backend.models import Alert, DerivedMeasurement
from shared.advice import BAND_ADVICE, CAUSE_ADVICE, OFFICIAL_ACTIONS, cause_of, category_of, public_advice
from tests.test_auth import add_user, bearer
from tests.test_worker_pipeline import fed, worker_for  # noqa: F401  (fixtures)

T0 = datetime(2026, 12, 10, 4, 0, tzinfo=timezone.utc)
TRAFFIC_LABEL = "probable traffic/combustion signature"
SMOKE_LABEL = "probable smoke/combustion signature"


def aqi(v):
    return {"aqi": v, "category": category_of(v)}


def src(label, conf=0.7, mq9=0.4):
    return {"label": label, "confidence": conf, "features": {"pm25_ugm3": 120.0, "pm10_ugm3": 170.0, "rush_hour_ist": True, "n_samples": 30, "n_devices": 2,
                                                             "mq_rise_over_own_baseline": {"mq9_adc": mq9, "mq2_adc": 0.05, "mq135_adc": 0.04}, "scores": {TRAFFIC_LABEL: 0.62}}}


def run(client, minutes, a, s, origin="simulated"):
    with client.app.state.session_factory() as db:
        out = evaluate(db, "HITEC", "Hitec City", T0 + timedelta(minutes=minutes), a, s, origin)
        db.commit()
        return [(x.audience, x.kind, x.severity, x.cause) for x in out]


# ---------------------------------------------------------------------------- advice content
def test_every_band_has_mask_guidance_and_poor_or_worse_names_an_n95():
    for name in ("Poor", "Very Poor", "Severe"):
        assert "N95" in BAND_ADVICE[name]["mask"] and BAND_ADVICE[name]["steps"]
    assert "N95" not in BAND_ADVICE["Good"]["mask"]
    assert any("mask" in s.lower() for s in public_advice("Very Poor", "smoke")["steps"] + [public_advice("Very Poor", "smoke")["mask"]])


def test_cause_needs_enough_confidence_else_unknown():
    assert cause_of(TRAFFIC_LABEL, 0.8) == "traffic" and cause_of(TRAFFIC_LABEL, 0.2) == "unknown"
    assert cause_of("insufficient evidence", 0.9) == "unknown" and cause_of(None, None) == "unknown"
    assert set(CAUSE_ADVICE) == set(OFFICIAL_ACTIONS) == {"traffic", "dust", "smoke", "unknown"}


# ---------------------------------------------------------------------------- engine rules
def test_poor_air_with_a_traffic_signature_alerts_residents_and_authorities(client):
    got = run(client, 0, aqi(250), src(TRAFFIC_LABEL))
    assert ("public", "air_quality", "warning", "traffic") in got
    assert ("official", "traffic", "warning", "traffic") in got and ("official", "air_quality", "warning", "traffic") in got
    with client.app.state.session_factory() as db:
        pub = db.scalars(select(Alert).where(Alert.audience == "public")).one()
    assert "Likely cause" in pub.message and "N95" in pub.message and pub.origin == "simulated"
    assert pub.advice and any("diesel" in x.lower() or "traffic" in x.lower() or "rush" in x.lower() for x in pub.advice)


def test_good_or_satisfactory_air_raises_nothing_and_moderate_alerts_only_for_traffic(client):
    assert run(client, 0, aqi(40), src(TRAFFIC_LABEL)) == [] and run(client, 5, aqi(90), src(SMOKE_LABEL)) == []
    assert run(client, 10, aqi(150), src(SMOKE_LABEL)) == []                      # moderate, not traffic: no alert
    assert run(client, 15, aqi(150), src(TRAFFIC_LABEL)) == [("official", "traffic", "advisory", "traffic")]   # authorities hear about traffic early; residents do not yet


def test_unclear_cause_is_reported_as_not_determined_not_guessed(client):
    got = run(client, 0, aqi(320), src("insufficient evidence", 0.3))
    assert ("public", "air_quality", "critical", "unknown") in got
    with client.app.state.session_factory() as db:
        pub = db.scalars(select(Alert).where(Alert.audience == "public")).one()
    assert "not yet clear" in pub.message and pub.confidence is None


def test_cooldown_escalation_reminder_and_cleared_note(client):
    assert run(client, 0, aqi(250), src(SMOKE_LABEL))                               # first high reading alerts
    assert run(client, 10, aqi(255), src(SMOKE_LABEL)) == []                        # still high, 10 min later: quiet
    esc = run(client, 20, aqi(330), src(SMOKE_LABEL))                               # worse category: alert again at once
    assert ("public", "air_quality", "critical", "smoke") in esc
    assert run(client, 40, aqi(335), src(SMOKE_LABEL)) == []
    assert ("public", "air_quality", "critical", "smoke") in run(client, 150, aqi(335), src(SMOKE_LABEL))    # reminder after two hours
    cleared = run(client, 180, aqi(120), src("insufficient evidence", 0.5))
    assert cleared == [("public", "air_quality", "advisory", None)]
    assert run(client, 190, aqi(110), src("insufficient evidence", 0.5)) == []      # only once


def test_demo_alerts_do_not_disturb_real_cooldowns(client, auth):
    add_user(client, "boss", "admin")
    assert client.post("/v1/alerts/demo", json={"scenario": "smoke", "audience": "both"}, headers=bearer(client, "boss")).status_code == 201
    assert run(client, 0, aqi(250), src(SMOKE_LABEL))                               # a real alert still fires right after a demo one


# ---------------------------------------------------------------------------- API
def test_public_feed_is_open_newest_first_and_incremental(client):
    run(client, 0, aqi(250), src(SMOKE_LABEL)); run(client, 20, aqi(330), src(SMOKE_LABEL))
    r = client.get("/v1/public/alerts").json()
    assert [a["id"] for a in r["alerts"]] == sorted((a["id"] for a in r["alerts"]), reverse=True) and r["origin"] == "unspecified"
    assert all("evidence" not in a for a in r["alerts"]) and all(a["note"] for a in r["alerts"])       # residents never get operational evidence
    newest = r["latest_id"]
    assert client.get("/v1/public/alerts", params={"since_id": newest}).json()["alerts"] == []
    run(client, 150, aqi(335), src(SMOKE_LABEL))
    assert len(client.get("/v1/public/alerts", params={"since_id": newest}).json()["alerts"]) == 1


def test_official_feed_and_tools_need_an_official_login_even_when_the_read_api_is_open(client):
    paths = ["/v1/officials/alerts", "/v1/officials/overview", "/v1/officials/causes", "/v1/officials/report", "/v1/officials/report.csv"]
    assert all(client.get(p).status_code == 401 for p in paths)
    add_user(client, "citizen", "user"); add_user(client, "boss", "admin")
    assert all(client.get(p, headers=bearer(client, "citizen")).status_code == 403 for p in paths)
    assert all(client.get(p, headers=bearer(client, "boss")).status_code == 200 for p in paths)
    client.cookies.clear()                                                            # logins above set a session cookie on this client
    assert client.post("/v1/alerts/demo", json={}).status_code == 401
    h = bearer(client, "citizen"); client.cookies.clear()
    assert client.post("/v1/alerts/demo", json={}, headers=h).status_code == 403


def test_official_alerts_carry_evidence_and_actions(client):
    add_user(client, "boss", "admin")
    run(client, 0, aqi(250), src(TRAFFIC_LABEL))
    a = next(x for x in client.get("/v1/officials/alerts", headers=bearer(client, "boss")).json()["alerts"] if x["kind"] == "traffic")
    assert a["advice"] and a["evidence"]["verify_first"] and a["evidence"]["mq_rise_over_own_baseline"]["mq9_adc"] == 0.4
    assert "signal" in " ".join(a["advice"]).lower()                                  # adaptive traffic control wording
    assert "decision" in a["evidence"]["note"].lower() or "hypothesis" in a["evidence"]["note"].lower()


def test_demo_alert_is_labelled_and_validated(client):
    add_user(client, "boss", "admin"); h = bearer(client, "boss")
    r = client.post("/v1/alerts/demo", json={"scenario": "traffic", "audience": "both", "zone_id": "HITEC"}, headers=h)
    assert r.status_code == 201 and len(r.json()["created"]) == 2
    pub = client.get("/v1/public/alerts").json()["alerts"][0]
    assert pub["demo"] and pub["origin"] == "demo" and pub["title"].startswith("DEMO")
    assert client.post("/v1/alerts/demo", json={"scenario": "nope"}, headers=h).status_code == 422
    assert client.post("/v1/alerts/demo", json={"zone_id": "XXXX"}, headers=h).status_code == 422
    assert client.post("/v1/alerts/demo", json={"audience": "everyone"}, headers=h).status_code == 422


def test_cors_allows_a_wrapped_mobile_app_origin_and_not_random_sites(client):
    ok = client.options("/v1/public/alerts", headers={"Origin": "capacitor://localhost", "Access-Control-Request-Method": "GET"})
    assert ok.headers.get("access-control-allow-origin") == "capacitor://localhost"
    bad = client.options("/v1/public/alerts", headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "GET"})
    assert "access-control-allow-origin" not in bad.headers


# ---------------------------------------------------------------------------- worker integration + reports
def test_worker_raises_alerts_matching_the_zone_categories_and_is_idempotent(fed):
    worker_for(fed).run_pass()
    with fed.app.state.session_factory() as db:
        cats = {d.zone_id: d.aqi_category for d in db.scalars(select(DerivedMeasurement).where(DerivedMeasurement.aqi.is_not(None)))}
        n1 = list(db.scalars(select(Alert)))
    high = {z for z, c in cats.items() if c in ("Poor", "Very Poor", "Severe")}
    assert {a.zone_id for a in n1 if a.audience == "public"} == high
    assert all(a.origin == "unspecified" for a in n1)
    worker_for(fed).run_pass()                                                       # unchanged data: no duplicates
    with fed.app.state.session_factory() as db:
        assert len(list(db.scalars(select(Alert)))) == len(n1)


def test_overview_causes_and_report_are_consistent(fed):
    worker_for(fed).run_pass()
    add_user(fed, "boss", "admin"); h = bearer(fed, "boss")
    ov = fed.get("/v1/officials/overview", headers=h).json()
    assert len(ov["zones"]) == 6 and all("plan" in z and z["traffic"]["level"] in ("normal", "elevated", "high") for z in ov["zones"] if z.get("aqi") is not None)
    causes = fed.get("/v1/officials/causes", headers=h).json()
    for z in causes["zones"]:
        if z["n_windows"]:
            assert abs(sum(z["cause_shares"].values()) - 1.0) < 0.01
    assert {c["key"] for c in causes["causes"]} >= {"traffic", "dust", "smoke"} and causes["graded_response"]
    rep = fed.get("/v1/officials/report", headers=h).json()
    assert len(rep["zones"]) == 6 and rep["city"]["zones"] == 6 and "SIMULATED" not in rep["origin_note"]   # origin unspecified in tests
    csv_text = fed.get("/v1/officials/report.csv", headers=h).text
    assert csv_text.splitlines()[1].startswith("zone_id,name,current_aqi") and len(csv_text.splitlines()) == 8
    assert fed.get("/v1/officials/report.csv", params={"part": "alerts"}, headers=h).status_code == 200
    assert fed.get("/v1/officials/report.csv", params={"part": "bogus"}, headers=h).status_code == 422


def test_public_status_names_cause_and_precautions_for_high_zones(fed):
    worker_for(fed).run_pass()
    st = fed.get("/v1/public/status").json()
    assert len(st["zones"]) == 6 and st["note"]
    for z in st["zones"]:
        assert z["advice"]["mask"] and z["cause"]["key"] in ("traffic", "dust", "smoke", "unknown")
        if z["category"] in ("Poor", "Very Poor", "Severe"):
            assert "N95" in z["advice"]["mask"]
    g = fed.get("/v1/public/guidance").json()
    assert {c["key"] for c in g["causes"]} >= {"traffic", "dust", "smoke"} and g["bands"]
