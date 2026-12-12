"""Raw hardware feed: the Wi-Fi (TCP) receiver posts each valid firmware line here; the dashboard reads it back.

    POST /v1/hardware/raw          gateway API key (X-API-Key), from gateway/tcp_receiver.py: one firmware line + the device id
    GET  /api/latest               newest reading                         (signed-in official)
    GET  /api/readings             history, newest last: ?limit=&after_id=&since_s=
    GET  /api/health               is the receiver delivering? age of the newest reading, rows stored
    GET  /api/stats                min / mean / max of each raw value over the last ?minutes=

Honest by construction: values are exactly what the firmware sent (an empty field is null, never 0), the time is the server clock when
the line arrived, nothing here is calibrated and nothing is turned into AQI. The ESP32 is never contacted by the browser.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from gateway.hardware import parse_csv_line
from gateway.tcp_receiver import local_ips
from shared.constants import DEVICE_ID_RE

from ..auth import require_admin
from ..deps import get_db, require_api_key
from ..models import SensorReading

ingest_router = APIRouter(prefix="/v1/hardware", tags=["hardware"])
api_router = APIRouter(prefix="/api", tags=["hardware-live"], dependencies=[Depends(require_admin)])

TCP_PORT = 5000                                 # default port of gateway/tcp_receiver.py (tools/run_demo.py --tcp-port changes it)
ONLINE_S = 15                                   # a node sends every ~2.5 s: silent for 15 s = not delivering
VALUES = ("mq135_raw", "mq131_raw", "dht_temperature", "humidity", "bmp_temperature", "pressure_hpa", "altitude_m", "pm1", "pm25", "pm10")


class RawLine(BaseModel):
    device_id: str
    line: str = Field(..., max_length=400)


def _row(r: SensorReading) -> dict:
    d = {"id": r.id, "device_id": r.device_id, "timestamp_utc": r.timestamp_utc.strftime("%Y-%m-%dT%H:%M:%S.%fZ"),
         "t": int(r.timestamp_utc.timestamp() * 1000), "uptime_ms": r.uptime_ms, "line": r.raw_line}
    d.update({k: getattr(r, k) for k in VALUES})
    return d


@ingest_router.post("/raw", status_code=202, dependencies=[Depends(require_api_key)])
def post_raw(body: RawLine, db: Session = Depends(get_db)):
    if not DEVICE_ID_RE.match(body.device_id):
        raise HTTPException(422, detail="device_id must look like ZONE_<ZONECODE>_<NN>")
    p = parse_csv_line(body.line.strip())
    if p is None:
        raise HTTPException(422, detail="not a complete firmware AERONEX_DATA / CSV_DATA line")      # malformed lines are refused, never guessed
    row = SensorReading(device_id=body.device_id, timestamp_utc=datetime.now(timezone.utc), uptime_ms=p.uptime_ms,
                        mq135_raw=p.mq135, mq131_raw=p.mq131, dht_temperature=p.dht_temp_c, humidity=p.dht_hum_pct,
                        bmp_temperature=p.bmp_temp_c, pressure_hpa=p.pressure_hpa, altitude_m=p.altitude_m,
                        pm1=p.pm1, pm25=p.pm25, pm10=p.pm10, raw_line=body.line.strip())
    db.add(row)
    db.commit()
    return {"status": "accepted", "id": row.id}


@api_router.get("/latest")
def latest(device_id: Optional[str] = None, db: Session = Depends(get_db)):
    q = select(SensorReading).order_by(SensorReading.id.desc()).limit(1)
    if device_id:
        q = q.where(SensorReading.device_id == device_id)
    r = db.scalar(q)
    if r is None:
        raise HTTPException(404, detail="no hardware reading has been received yet")
    d = _row(r)
    d["age_s"] = round((datetime.now(timezone.utc) - r.timestamp_utc).total_seconds(), 1)
    return d


@api_router.get("/readings")
def readings(device_id: Optional[str] = None, limit: int = Query(200, ge=1, le=5000), after_id: Optional[int] = None,
             since_s: Optional[int] = Query(None, ge=1, le=7 * 86400), db: Session = Depends(get_db)):
    q = select(SensorReading)
    if device_id:
        q = q.where(SensorReading.device_id == device_id)
    if after_id is not None:
        q = q.where(SensorReading.id > after_id)
    if since_s is not None:
        q = q.where(SensorReading.timestamp_utc >= datetime.now(timezone.utc) - timedelta(seconds=since_s))
    rows = list(db.scalars(q.order_by(SensorReading.id.desc()).limit(limit)))[::-1]      # the newest `limit`, oldest first
    return {"count": len(rows), "readings": [_row(r) for r in rows]}


@api_router.get("/health")
def health(request: Request, db: Session = Depends(get_db)):
    r = db.scalar(select(SensorReading).order_by(SensorReading.id.desc()).limit(1))
    total = db.scalar(select(func.count(SensorReading.id))) or 0
    age = None if r is None else round((datetime.now(timezone.utc) - r.timestamp_utc).total_seconds(), 1)
    return {"backend": "ok", "receiver": "delivering" if age is not None and age <= ONLINE_S else "no data" if r is None else "silent",
            "last_reading_age_s": age, "last_device_id": r.device_id if r else None, "readings_stored": total, "online_if_newer_than_s": ONLINE_S,
            "receiver_port": TCP_PORT, "lan_ips": local_ips()}               # where the ESP32 must connect (this computer)


@api_router.get("/stats")
def stats(minutes: int = Query(60, ge=1, le=7 * 24 * 60), device_id: Optional[str] = None, db: Session = Depends(get_db)):
    since = datetime.now(timezone.utc) - timedelta(minutes=minutes)
    out = {}
    for k in VALUES:
        col = getattr(SensorReading, k)
        q = select(func.count(col), func.min(col), func.avg(col), func.max(col)).where(SensorReading.timestamp_utc >= since)
        if device_id:
            q = q.where(SensorReading.device_id == device_id)
        n, lo, mean, hi = db.execute(q).one()
        out[k] = {"n": n, "min": lo, "mean": None if mean is None else round(mean, 3), "max": hi}
    return {"window_minutes": minutes, "values": out, "note": "raw sensor units; not calibrated, not AQI"}
