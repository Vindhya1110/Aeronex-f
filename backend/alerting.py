"""Alert engine: turns a zone's latest AQI + source hypothesis into notifications for residents (public) and authorities (official).

Called by the worker after each new data window (worker/runner.py) and by the demo endpoint. Pure rules, no model of its own:
  public    air_quality  AQI reaches Poor or worse (and again on escalation / every REMIND_MIN while it stays high); a 'cleared' note when it drops
  official  traffic      a traffic/combustion signature with at least Moderate AQI (decision support for adaptive traffic control)
  official  air_quality  AQI Poor or worse, any cause, with the matching mitigation actions
Cool-downs are measured in DATA time (the window the alert is about), so replays and live runs behave the same.
Everything states its `origin` (simulated | field | unspecified | demo) and names the cause only as a likely, rule-based hypothesis.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Optional

from sqlalchemy import select
from sqlalchemy.orm import Session

from shared.advice import (ALERT_FROM, CATEGORY_RANK, CAUSE_NAMES, OFFICIAL_ACTIONS, SEVERITY_OF, SOURCE_LABEL_TO_CAUSE, SUPPORT_NOTE, TRAFFIC, UNKNOWN,
                           cause_of, public_advice)

from .models import Alert

REMIND_MIN = 120                # repeat a still-high public alert at most this often (data time); a worse category alerts at once
TRAFFIC_COOLDOWN_MIN = 60
OFFICIAL_AIR_COOLDOWN_MIN = 120
TRAFFIC_LABEL = next(k for k, v in SOURCE_LABEL_TO_CAUSE.items() if v == TRAFFIC)
SEV_RANK = {"advisory": 0, "warning": 1, "critical": 2}


def _utc(dt: Optional[datetime]) -> Optional[datetime]:
    return None if dt is None else (dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt)


def _pct(c: Optional[float]) -> str:
    return "" if c is None else f"{round(c * 100)}%"


def _cause_phrase(cause: str, confidence: Optional[float]) -> str:
    if cause == UNKNOWN:
        return "The cause is not yet clear from the sensors"
    return f"Likely cause: {CAUSE_NAMES[cause].lower()} (a sensor-pattern estimate, {_pct(confidence)} evidence strength)"


# ---------------------------------------------------------------------------- builders (no database access)
def public_alert(zone_id: str, zone_name: str, category: str, aqi: float, cause: str, confidence: Optional[float], origin: str,
                 data_time: Optional[datetime], evidence: Optional[dict] = None, kind: str = "air_quality") -> Alert:
    adv = public_advice(category, cause)
    sev = SEVERITY_OF.get(category, "advisory")
    msg = f"AQI {round(aqi)} ({category}). {_cause_phrase(cause, confidence)}. {adv['mask']}"
    return Alert(audience="public", kind=kind, severity=sev, zone_id=zone_id, title=f"{zone_name}: air quality is {category}", message=msg,
                 cause=cause, confidence=confidence, advice=[adv["headline"], adv["mask"], *adv["steps"]], origin=origin, data_time=data_time,
                 evidence={"state": "high", "category": category, "aqi": round(aqi), **(evidence or {}), "note": SUPPORT_NOTE})


def cleared_alert(zone_id: str, zone_name: str, category: str, aqi: float, origin: str, data_time: Optional[datetime]) -> Alert:
    return Alert(audience="public", kind="air_quality", severity="advisory", zone_id=zone_id, title=f"{zone_name}: air quality has improved",
                 message=f"AQI is now {round(aqi)} ({category}). You can relax the precautions, but check the app before long outdoor exercise.",
                 cause=None, confidence=None, advice=[], origin=origin, data_time=data_time,
                 evidence={"state": "cleared", "category": category, "aqi": round(aqi), "note": SUPPORT_NOTE})


def official_traffic_alert(zone_id: str, zone_name: str, category: str, aqi: float, confidence: Optional[float], origin: str,
                           data_time: Optional[datetime], evidence: dict) -> Alert:
    rank = CATEGORY_RANK[category]
    sev = "critical" if rank >= CATEGORY_RANK["Very Poor"] else "warning" if rank >= CATEGORY_RANK["Poor"] else "advisory"
    plan = OFFICIAL_ACTIONS[TRAFFIC]
    msg = (f"Vehicle-emission signature in {zone_name}: AQI {round(aqi)} ({category}), {_pct(confidence)} evidence strength. "
           f"Candidate for adaptive traffic control: {plan['actions'][0]}")
    return Alert(audience="official", kind="traffic", severity=sev, zone_id=zone_id, title=f"High vehicle emissions: {zone_name}", message=msg, cause=TRAFFIC,
                 confidence=confidence, advice=list(plan["actions"]), origin=origin, data_time=data_time,
                 evidence={"category": category, "aqi": round(aqi), "headline": plan["headline"], "verify_first": plan["verify"], **evidence, "note": SUPPORT_NOTE})


def official_air_alert(zone_id: str, zone_name: str, category: str, aqi: float, cause: str, confidence: Optional[float], origin: str,
                       data_time: Optional[datetime], evidence: dict) -> Alert:
    plan = OFFICIAL_ACTIONS.get(cause, OFFICIAL_ACTIONS[UNKNOWN])
    sev = SEVERITY_OF.get(category, "advisory")
    msg = f"{zone_name} is {category} (AQI {round(aqi)}). {_cause_phrase(cause, confidence)}. First step: {plan['actions'][0]}"
    return Alert(audience="official", kind="air_quality", severity=sev, zone_id=zone_id, title=f"{zone_name}: {category} air quality", message=msg, cause=cause,
                 confidence=confidence, advice=list(plan["actions"]), origin=origin, data_time=data_time,
                 evidence={"category": category, "aqi": round(aqi), "headline": plan["headline"], "verify_first": plan["verify"], **evidence, "note": SUPPORT_NOTE})


# ---------------------------------------------------------------------------- the engine
def _last(db: Session, zone_id: str, audience: str, kind: str) -> Optional[Alert]:
    return db.scalars(select(Alert).where(Alert.zone_id == zone_id, Alert.audience == audience, Alert.kind == kind, Alert.origin != "demo")
                      .order_by(Alert.data_time.desc(), Alert.id.desc()).limit(1)).first()


def _due(last: Optional[Alert], end: datetime, minutes: int, escalated: bool) -> bool:
    if last is None or last.data_time is None:
        return True
    if (last.evidence or {}).get("state") == "cleared":
        return True
    return escalated or (end - _utc(last.data_time)) >= timedelta(minutes=minutes)


def evaluate(db: Session, zone_id: str, zone_name: str, end: datetime, aqi: dict, src: dict, origin: str) -> list[Alert]:
    """Create the alerts this window warrants. Returns the new (already added) alerts; the caller commits."""
    val, cat = aqi.get("aqi"), aqi.get("category")
    if val is None or cat is None:
        return []
    end = _utc(end)
    rank = CATEGORY_RANK[cat]
    feats = (src or {}).get("features") or {}
    cause = cause_of((src or {}).get("label"), (src or {}).get("confidence"))
    conf = (src or {}).get("confidence") if cause != UNKNOWN else None
    mq = feats.get("mq_rise_over_own_baseline") or {}
    evidence = {"pm25_ugm3": feats.get("pm25_ugm3"), "pm10_ugm3": feats.get("pm10_ugm3"), "mq_rise_over_own_baseline": mq, "rush_hour_ist": feats.get("rush_hour_ist"),
                "rule_fired": feats.get("rule_fired"), "n_samples": feats.get("n_samples"), "n_devices": feats.get("n_devices"),
                "traffic_score": (feats.get("scores") or {}).get(TRAFFIC_LABEL), "ml_attribution": feats.get("ml_attribution"), "window_end": end.strftime("%Y-%m-%dT%H:%M:%SZ")}
    out: list[Alert] = []

    # --- residents --------------------------------------------------------------------------------------------
    last = _last(db, zone_id, "public", "air_quality")
    if rank >= ALERT_FROM:
        last_rank = CATEGORY_RANK.get((last.evidence or {}).get("category"), -1) if last and (last.evidence or {}).get("state") == "high" else -1
        if _due(last, end, REMIND_MIN, rank > last_rank >= 0):
            out.append(public_alert(zone_id, zone_name, cat, val, cause, conf, origin, end, evidence))
    elif last is not None and (last.evidence or {}).get("state") == "high":
        out.append(cleared_alert(zone_id, zone_name, cat, val, origin, end))

    # --- authorities: vehicle emissions (adaptive traffic control) ------------------------------------------------
    if cause == TRAFFIC and rank >= CATEGORY_RANK["Moderate"]:
        last = _last(db, zone_id, "official", "traffic")
        sev_now = SEV_RANK["critical" if rank >= CATEGORY_RANK["Very Poor"] else "warning" if rank >= CATEGORY_RANK["Poor"] else "advisory"]
        if _due(last, end, TRAFFIC_COOLDOWN_MIN, bool(last) and sev_now > SEV_RANK.get(last.severity, 0)):
            out.append(official_traffic_alert(zone_id, zone_name, cat, val, conf, origin, end, evidence))

    # --- authorities: any cause once AQI is Poor or worse ----------------------------------------------------------
    if rank >= ALERT_FROM:
        last = _last(db, zone_id, "official", "air_quality")
        if _due(last, end, OFFICIAL_AIR_COOLDOWN_MIN, bool(last) and SEV_RANK[SEVERITY_OF[cat]] > SEV_RANK.get(last.severity, 0)):
            out.append(official_air_alert(zone_id, zone_name, cat, val, cause, conf, origin, end, evidence))

    for a in out:
        db.add(a)
    return out


# ---------------------------------------------------------------------------- demo (for presentations): clearly labelled, never mistaken for data
DEMO_SCENARIOS = {
    "high_aqi": ("Very Poor", 332, UNKNOWN, None), "smoke": ("Very Poor", 345, "smoke", 0.74), "dust": ("Poor", 268, "dust", 0.68),
    "traffic": ("Poor", 241, TRAFFIC, 0.78),
}


def demo_alerts(zone_id: str, zone_name: str, scenario: str, audience: str, now: datetime) -> list[Alert]:
    if scenario not in DEMO_SCENARIOS:
        raise ValueError(f"scenario must be one of {sorted(DEMO_SCENARIOS)}")
    cat, val, cause, conf = DEMO_SCENARIOS[scenario]
    ev = {"demo": True, "note": "DEMO alert created by an official to show the notification flow. These numbers are not measurements.",
          "pm25_ugm3": None, "mq_rise_over_own_baseline": {}, "rule_fired": "demo"}
    out: list[Alert] = []
    if audience in ("public", "both"):
        a = public_alert(zone_id, zone_name, cat, val, cause, conf, "demo", now, ev); a.title = "DEMO - " + a.title; out.append(a)
    if audience in ("official", "both"):
        if cause == TRAFFIC:
            a = official_traffic_alert(zone_id, zone_name, cat, val, conf, "demo", now, ev)
        else:
            a = official_air_alert(zone_id, zone_name, cat, val, cause, conf, "demo", now, ev)
        a.title = "DEMO - " + a.title; out.append(a)
    return out
