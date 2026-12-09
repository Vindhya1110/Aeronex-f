"""Notifications, guidance, causes and reports for the two portals.

public   (open, no login)   GET /v1/public/alerts  /v1/public/status  /v1/public/guidance
official (admin session)     GET /v1/officials/alerts  /overview  /causes  /report  /report.csv      POST /v1/alerts/demo

Clients POLL with `since_id` (works in a browser, an installed web app and a wrapped mobile app alike); there is no push server.
Officials' endpoints always require an official (admin) login, even when the read API is otherwise open, because they expose
operational detail and the demo endpoint writes data.
"""
from __future__ import annotations

import csv
import io
from collections import Counter
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from shared.cities import ACTIVE
from shared.advice import (BAND_ADVICE, CAUSES, CATEGORIES, CATEGORY_RANK, CAUSE_NAMES, GRADED_RESPONSE, OFFICIAL_ACTIONS, SUPPORT_NOTE, TRAFFIC, UNKNOWN,
                           ALERT_FROM, cause_of, public_advice)

from ..alerting import DEMO_SCENARIOS, TRAFFIC_LABEL, demo_alerts
from ..auth import require_admin
from ..config import Settings
from ..deps import get_db, get_settings
from ..models import Alert, DerivedMeasurement, Zone
from .devices import iso

router = APIRouter(prefix="/v1", tags=["alerts"])
_ADMIN = [Depends(require_admin)]
RECENT = timedelta(hours=48)


def _zone_names(db: Session) -> dict[str, str]:
    return {z.zone_id: z.name for z in db.scalars(select(Zone))}


def _latest_derived(db: Session, zone_id: str) -> Optional[DerivedMeasurement]:
    return db.scalars(select(DerivedMeasurement).where(DerivedMeasurement.zone_id == zone_id, DerivedMeasurement.aqi.is_not(None))
                      .order_by(DerivedMeasurement.window_end.desc()).limit(1)).first()


def _alert_json(a: Alert, names: dict[str, str], official: bool) -> dict:
    out = {"id": a.id, "kind": a.kind, "severity": a.severity, "zone_id": a.zone_id, "zone_name": names.get(a.zone_id), "title": a.title, "message": a.message,
           "cause": {"key": a.cause, "name": CAUSE_NAMES.get(a.cause or UNKNOWN), "confidence": a.confidence} if a.cause else None,
           "advice": a.advice or [], "origin": a.origin, "demo": a.origin == "demo", "created_at": iso(a.created_at),
           "state": (a.evidence or {}).get("state"), "category": (a.evidence or {}).get("category"), "aqi": (a.evidence or {}).get("aqi")}
    if official:
        out["evidence"] = a.evidence or {}
    else:
        out["note"] = SUPPORT_NOTE
    return out


def _feed(db: Session, audience: str, since_id: int, limit: int) -> dict:
    q = select(Alert).where(Alert.audience == audience, Alert.created_at >= datetime.now(timezone.utc) - RECENT)
    if since_id:
        q = q.where(Alert.id > since_id)
    rows = list(db.scalars(q.order_by(Alert.id.desc()).limit(limit)))
    names = _zone_names(db)
    latest = db.scalar(select(Alert.id).where(Alert.audience == audience).order_by(Alert.id.desc()).limit(1)) or 0
    return {"alerts": [_alert_json(a, names, audience == "official") for a in rows], "latest_id": latest, "generated_at": iso(datetime.now(timezone.utc))}


# ---------------------------------------------------------------------------- public
@router.get("/public/alerts")
def public_alerts(since_id: int = Query(0, ge=0), limit: int = Query(30, ge=1, le=100), db: Session = Depends(get_db), settings: Settings = Depends(get_settings)):
    """Newest-first residents' alerts of the last 48 hours; pass the last `latest_id` as since_id to get only newer ones."""
    return {**_feed(db, "public", since_id, limit), "origin": settings.data_origin}


@router.get("/public/status")
def public_status(db: Session = Depends(get_db), settings: Settings = Depends(get_settings)):
    """Per-zone AQI with the likely cause and what to do (mask, precautions). Cause is a hypothesis and says so."""
    zones = []
    for z in db.scalars(select(Zone).order_by(Zone.zone_id)):
        d = _latest_derived(db, z.zone_id)
        if d is None:
            zones.append({"zone_id": z.zone_id, "name": z.name, "aqi": None, "category": None, "cause": None, "advice": None})
            continue
        cause = cause_of(d.source_label, d.source_confidence)
        zones.append({"zone_id": z.zone_id, "name": z.name, "aqi": d.aqi, "category": d.aqi_category, "pm25": d.pm25_smoothed,
                      "cause": {"key": cause, "name": CAUSE_NAMES[cause], "confidence": d.source_confidence if cause != UNKNOWN else None},
                      "advice": public_advice(d.aqi_category, cause)})
    with_aqi = [z for z in zones if z["aqi"] is not None]
    worst = max(with_aqi, key=lambda z: z["aqi"]) if with_aqi else None
    return {"generated_at": iso(datetime.now(timezone.utc)), "origin": settings.data_origin, "zones": zones,
            "city": {"aqi_avg": round(sum(z["aqi"] for z in with_aqi) / len(with_aqi)) if with_aqi else None,
                     "worst_zone": worst and worst["name"], "worst_aqi": worst and worst["aqi"]}, "note": SUPPORT_NOTE}


@router.get("/public/guidance")
def public_guidance():
    """Static guidance: advice by AQI band, the main causes of pollution and what residents can do about them."""
    return {"bands": [{"category": name, "up_to": top, **BAND_ADVICE[name]} for top, name in CATEGORIES if name in BAND_ADVICE],
            "causes": [{k: c[k] for k in ("key", "name", "what", "signature", "citizen")} for c in CAUSES], "note": SUPPORT_NOTE}


# ---------------------------------------------------------------------------- officials
@router.get("/officials/alerts", dependencies=_ADMIN)
def official_alerts(since_id: int = Query(0, ge=0), limit: int = Query(50, ge=1, le=200), db: Session = Depends(get_db), settings: Settings = Depends(get_settings)):
    return {**_feed(db, "official", since_id, limit), "origin": settings.data_origin}


def _traffic_level(score: Optional[float], label_is_traffic: bool) -> str:
    s = score or 0.0
    return "high" if label_is_traffic and s >= 0.5 else "elevated" if s >= 0.25 or label_is_traffic else "normal"


@router.get("/officials/overview", dependencies=_ADMIN)
def official_overview(db: Session = Depends(get_db), settings: Settings = Depends(get_settings)):
    """Per zone: AQI, likely cause, a traffic/vehicle-emission indicator for adaptive traffic control, and recommended actions."""
    zones = []
    for z in db.scalars(select(Zone).order_by(Zone.zone_id)):
        d = _latest_derived(db, z.zone_id)
        if d is None:
            zones.append({"zone_id": z.zone_id, "name": z.name, "aqi": None})
            continue
        f = d.source_features or {}
        cause = cause_of(d.source_label, d.source_confidence)
        score = (f.get("scores") or {}).get(TRAFFIC_LABEL)
        mq = f.get("mq_rise_over_own_baseline") or {}
        plan = OFFICIAL_ACTIONS[cause]
        zones.append({"zone_id": z.zone_id, "name": z.name, "aqi": d.aqi, "category": d.aqi_category, "pm25": d.pm25_smoothed, "pm10": d.pm10_smoothed,
                      "window_end": iso(d.window_end), "source_label": d.source_label,
                      "cause": {"key": cause, "name": CAUSE_NAMES[cause], "confidence": d.source_confidence if cause != UNKNOWN else None},
                      "traffic": {"level": _traffic_level(score, cause == TRAFFIC), "score": score, "mq9_rise": mq.get("mq9_adc"), "rush_hour_ist": f.get("rush_hour_ist"),
                                  "note": "A sensor-pattern indicator (PM + MQ-9 proxy), not a traffic count. Confirm with traffic data before acting."},
                      "action_needed": CATEGORY_RANK.get(d.aqi_category, 0) >= ALERT_FROM or cause == TRAFFIC and CATEGORY_RANK.get(d.aqi_category, 0) >= CATEGORY_RANK["Moderate"],
                      "plan": {"headline": plan["headline"], "actions": plan["actions"], "verify": plan["verify"]}})
    with_aqi = [z for z in zones if z.get("aqi") is not None]
    return {"generated_at": iso(datetime.now(timezone.utc)), "origin": settings.data_origin, "zones": zones,
            "city": {"aqi_avg": round(sum(z["aqi"] for z in with_aqi) / len(with_aqi)) if with_aqi else None, "zones_needing_action": sum(1 for z in zones if z.get("action_needed")),
                     "traffic_high": sum(1 for z in zones if z.get("traffic", {}).get("level") == "high")}, "note": SUPPORT_NOTE}


def _cause_stats(db: Session, zone_id: str, hours: int) -> dict:
    last = _latest_derived(db, zone_id)
    if last is None:
        return {"n_windows": 0}
    end = last.window_end if last.window_end.tzinfo else last.window_end.replace(tzinfo=timezone.utc)
    rows = list(db.scalars(select(DerivedMeasurement).where(DerivedMeasurement.zone_id == zone_id, DerivedMeasurement.aqi.is_not(None),
                                                            DerivedMeasurement.window_end >= end - timedelta(hours=hours)).order_by(DerivedMeasurement.window_end)))
    aq = [r.aqi for r in rows]
    cnt = Counter(cause_of(r.source_label, r.source_confidence) for r in rows)
    n = len(rows)
    shares = {k: round(cnt.get(k, 0) / n, 3) for k in (TRAFFIC, "dust", "smoke", UNKNOWN)} if n else {}
    named = {k: v for k, v in shares.items() if k != UNKNOWN}
    bad = [r for r in rows if CATEGORY_RANK.get(r.aqi_category, 0) >= ALERT_FROM]
    cnt_bad = Counter(cause_of(r.source_label, r.source_confidence) for r in bad)
    top_bad = max(((k, v) for k, v in cnt_bad.items() if k != UNKNOWN), key=lambda kv: kv[1], default=(None, 0))
    return {"n_windows": n, "window_end": iso(end), "aqi_mean": round(sum(aq) / n) if n else None, "aqi_max": max(aq) if aq else None,
            "pct_poor_or_worse": round(len(bad) / n, 3) if n else None, "cause_shares": shares,
            "dominant_cause": max(named, key=named.get) if named and max(named.values()) > 0 else None,
            "dominant_cause_when_poor": top_bad[0]}


@router.get("/officials/causes", dependencies=_ADMIN)
def official_causes(hours: int = Query(24, ge=1, le=720), db: Session = Depends(get_db), settings: Settings = Depends(get_settings)):
    """Which causes drive the AQI in each zone over the last `hours` of data (share of analysed windows), with the ways to reduce each."""
    zones = [{"zone_id": z.zone_id, "name": z.name, **_cause_stats(db, z.zone_id, hours)} for z in db.scalars(select(Zone).order_by(Zone.zone_id))]
    return {"generated_at": iso(datetime.now(timezone.utc)), "origin": settings.data_origin, "hours": hours, "zones": zones, "causes": CAUSES,
            "graded_response": GRADED_RESPONSE,
            "method": "Each analysed window is labelled by the rule-based source hypothesis (traffic, dust, smoke) or 'not determined' when no rule fits well enough. "
                      "Shares are the fraction of windows with each label: a sensor-pattern estimate on low-cost sensors, not a laboratory source apportionment.",
            "note": SUPPORT_NOTE}


def _report(db: Session, hours: int, settings: Settings) -> dict:
    names = _zone_names(db)
    causes = _all_zone_causes(db, hours)
    alerts = list(db.scalars(select(Alert).where(Alert.audience == "official", Alert.origin != "demo").order_by(Alert.id.desc()).limit(200)))
    per_zone = []
    for z in sorted(names):
        d = _latest_derived(db, z)
        st = causes[z]
        n_off = sum(1 for a in alerts if a.zone_id == z)
        n_tr = sum(1 for a in alerts if a.zone_id == z and a.kind == "traffic")
        cause = st.get("dominant_cause_when_poor") or st.get("dominant_cause") or UNKNOWN
        per_zone.append({"zone_id": z, "name": names[z], "current_aqi": d.aqi if d else None, "current_category": d.aqi_category if d else None, **st,
                         "official_alerts": n_off, "traffic_alerts": n_tr, "priority_cause": cause,
                         "recommended_actions": OFFICIAL_ACTIONS[cause]["actions"] if cause in OFFICIAL_ACTIONS else []})
    with_aqi = [p for p in per_zone if p["current_aqi"] is not None]
    return {"title": "Aeronex air-quality and causes report", "generated_at": iso(datetime.now(timezone.utc)), "origin": settings.data_origin, "period_hours": hours,
            "origin_note": {"simulated": "All readings behind this report come from SIMULATED sensors (demonstration data).",
                            "field": "Readings come from field sensors; low-cost sensors, not calibrated against a reference monitor.",
                            "unspecified": "The data origin is not declared; treat the figures as prototype output."}.get(settings.data_origin, ""),
            "city": {"mean_current_aqi": round(sum(p["current_aqi"] for p in with_aqi) / len(with_aqi)) if with_aqi else None,
                     "worst_zone": max(with_aqi, key=lambda p: p["current_aqi"])["name"] if with_aqi else None, "zones": len(per_zone),
                     "official_alerts": len(alerts), "traffic_alerts": sum(1 for a in alerts if a.kind == "traffic")},
            "zones": per_zone, "alerts": [_alert_json(a, names, True) for a in alerts[:50]], "graded_response": GRADED_RESPONSE,
            "causes": [{k: c[k] for k in ("key", "name", "what", "signature", "reduce_short", "reduce_long")} for c in CAUSES], "method_note": SUPPORT_NOTE}


def _all_zone_causes(db: Session, hours: int) -> dict[str, dict]:
    return {z.zone_id: _cause_stats(db, z.zone_id, hours) for z in db.scalars(select(Zone))}


@router.get("/officials/report", dependencies=_ADMIN)
def official_report(hours: int = Query(24, ge=1, le=720), db: Session = Depends(get_db), settings: Settings = Depends(get_settings)):
    return _report(db, hours, settings)


@router.get("/officials/report.csv", dependencies=_ADMIN)
def official_report_csv(part: str = Query("zones", pattern="^(zones|alerts)$"), hours: int = Query(24, ge=1, le=720), db: Session = Depends(get_db),
                        settings: Settings = Depends(get_settings)):
    """Spreadsheet export: part=zones (one row per zone) or part=alerts (the official alert log)."""
    rep = _report(db, hours, settings)
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow([f"# {rep['title']} | generated {rep['generated_at']} | origin: {rep['origin']} | {rep['origin_note']}"])
    if part == "zones":
        cols = ["zone_id", "name", "current_aqi", "current_category", "aqi_mean", "aqi_max", "pct_poor_or_worse", "n_windows", "dominant_cause", "dominant_cause_when_poor",
                "share_traffic", "share_dust", "share_smoke", "share_not_determined", "official_alerts", "traffic_alerts", "priority_cause"]
        w.writerow(cols)
        for z in rep["zones"]:
            sh = z.get("cause_shares") or {}
            w.writerow([z["zone_id"], z["name"], z["current_aqi"], z["current_category"], z.get("aqi_mean"), z.get("aqi_max"), z.get("pct_poor_or_worse"), z.get("n_windows"),
                        z.get("dominant_cause"), z.get("dominant_cause_when_poor"), sh.get("traffic"), sh.get("dust"), sh.get("smoke"), sh.get(UNKNOWN), z["official_alerts"],
                        z["traffic_alerts"], z["priority_cause"]])
    else:
        w.writerow(["id", "created_at", "kind", "severity", "zone_id", "zone_name", "title", "cause", "confidence", "aqi", "category", "origin", "message"])
        for a in rep["alerts"]:
            c = a.get("cause") or {}
            w.writerow([a["id"], a["created_at"], a["kind"], a["severity"], a["zone_id"], a["zone_name"], a["title"], c.get("key"), c.get("confidence"), a["aqi"], a["category"], a["origin"], a["message"]])
    return Response(buf.getvalue(), media_type="text/csv; charset=utf-8", headers={"Content-Disposition": f'attachment; filename="aeronex_{part}_report.csv"'})


class DemoBody(BaseModel):
    scenario: str = "smoke"
    audience: str = "both"                 # public | official | both
    zone_id: Optional[str] = None


@router.post("/alerts/demo", status_code=201, dependencies=_ADMIN)
def send_demo_alert(body: DemoBody, db: Session = Depends(get_db)):
    """Create a clearly labelled DEMO alert (origin 'demo') so the notification flow can be shown on stage. Not data; never feeds analytics."""
    names = _zone_names(db)
    zone = body.zone_id or (ACTIVE.default_zone if ACTIVE.default_zone in names else next(iter(names), None))
    if zone not in names:
        raise HTTPException(422, detail=f"unknown zone_id {zone!r}")
    if body.scenario not in DEMO_SCENARIOS:
        raise HTTPException(422, detail=f"scenario must be one of {sorted(DEMO_SCENARIOS)}")
    if body.audience not in ("public", "official", "both"):
        raise HTTPException(422, detail="audience must be public, official or both")
    made = demo_alerts(zone, names[zone], body.scenario, body.audience, datetime.now(timezone.utc))
    for a in made:
        db.add(a)
    db.commit()
    return {"created": [{"id": a.id, "audience": a.audience, "title": a.title} for a in made]}
