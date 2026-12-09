"""POST /v1/hardware/readings - a signed-in official uploads the readings their ESP32 sent over USB to the BROWSER (Web Serial).

The website cannot hold the gateway API key (anyone could read it), so this endpoint is authenticated by the login session
instead and is ALWAYS admin-only (even when AIRDNA_REQUIRE_AUTH is off, because it writes data). The server does the same mapping
as the serial bridge (gateway/hardware.py): firmware CSV lines -> 30 s windows -> contract payloads -> the normal ingest path, so
validation, de-duplication, zone placement and the raw/typed tables behave exactly as for any gateway.

Honesty rules: the browser says WHEN it received each line; the server never invents a time (a clock more than 7 h off is refused),
device numbers below 90 are refused (they belong to fleet gateways), and a line that is not a complete firmware line is counted
and dropped, never guessed.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from gateway.hardware import NodeConfig, build_payload, parse_csv_line, split_windows
from shared.cities import ACTIVE
from shared.constants import DEVICE_ID_RE
from shared.schema import TelemetryPayload

from ..auth import require_admin
from ..ingest import DuplicatePacket, store_telemetry
from ..models import RawMeasurement

router = APIRouter(prefix="/v1/hardware", tags=["hardware"], dependencies=[Depends(require_admin)])

MAX_LINES = 1500
MAX_AGE = timedelta(hours=7)
MIN_DEVICE_NUMBER = 90                      # 01-89: simulator / fleet gateways; 90+: hardware nodes (docs/device_ids.md)


class Reading(BaseModel):
    t: int = Field(..., description="epoch milliseconds, when the browser received the line")
    line: str = Field(..., max_length=400)


class Upload(BaseModel):
    device_id: str
    readings: list[Reading] = Field(..., min_length=1, max_length=MAX_LINES)
    lat: Optional[float] = Field(default=None, ge=-90, le=90)       # surveyed install position (optional)
    lon: Optional[float] = Field(default=None, ge=-180, le=180)
    warmup_s: int = Field(default=300, ge=0, le=3600)
    flush: bool = Field(default=True, description="also send the last, still-short window (set false to hold it for the next upload)")


@router.post("/readings", status_code=202)
async def upload_readings(body: Upload, request: Request, background: BackgroundTasks):
    m = DEVICE_ID_RE.match(body.device_id)
    if not m:
        raise HTTPException(422, detail="device_id must look like ZONE_<ZONECODE>_<NN>, e.g. " + ACTIVE.hardware["upload_id"])
    if int(m.group("seq")) < MIN_DEVICE_NUMBER:
        raise HTTPException(422, detail=f"hardware uploads must use a device number of {MIN_DEVICE_NUMBER} or higher "
                                        "(lower numbers belong to the fleet gateways)")
    if (body.lat is None) != (body.lon is None):
        raise HTTPException(422, detail="give both lat and lon, or neither")
    now = datetime.now(timezone.utc)
    lo, hi = int((now - MAX_AGE).timestamp() * 1000), int((now + timedelta(minutes=2)).timestamp() * 1000)
    if any(not (lo <= r.t <= hi) for r in body.readings):
        raise HTTPException(422, detail="a reading time is more than 7 hours old or in the future: check the clock of the "
                                        "computer running the browser. Readings are never stored with an invented time.")

    timed, rejected = [], 0
    for r in sorted(body.readings, key=lambda x: x.t):
        parsed = parse_csv_line(r.line)
        if parsed is None:
            rejected += 1
        else:
            timed.append((r.t, parsed))
    if not timed:
        raise HTTPException(422, detail="none of the lines is a complete firmware AERONEX_DATA (or older CSV_DATA) line")

    windows = split_windows(timed)
    if not body.flush and windows and windows[-1][0].readings[-1].uptime_ms - windows[-1][0].readings[0].uptime_ms < 30000:
        windows = windows[:-1]                                # hold the short tail back; the caller re-sends it with the next batch
    held = len(timed) - sum(len(w) for w, _ in windows)
    cfg = NodeConfig(device_id=body.device_id, warmup_s=body.warmup_s, lat=body.lat, lon=body.lon)
    factory = request.app.state.session_factory

    def _store_all() -> list[dict]:
        with factory() as db:
            seq = db.scalar(select(func.max(RawMeasurement.sequence)).where(RawMeasurement.device_id == body.device_id)) or 0
        out = []
        for w, end_ms in windows:
            end = datetime.fromtimestamp(end_ms / 1000, tz=timezone.utc)
            for _ in range(5):                                 # another uploader may take a sequence number between our read and write
                seq += 1
                wire = build_payload(w, cfg, seq, end)
                try:
                    stored = store_telemetry(factory, TelemetryPayload.model_validate(wire), wire)
                    out.append({"sequence": stored.sequence, "timestamp_utc": stored.timestamp_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
                                "zone_id": stored.zone_id, "quality_flags": stored.quality_flags, "readings": len(w)})
                    break
                except DuplicatePacket:
                    continue
            else:
                raise HTTPException(409, detail="could not allocate a sequence number for this device; retry")
        return out

    stored = await run_in_threadpool(_store_all)
    for s in stored:
        background.add_task(request.app.state.live_hub.broadcast, {
            "type": "telemetry_accepted", "device_id": body.device_id, "sequence": s["sequence"],
            "timestamp_utc": s["timestamp_utc"], "zone_id": s["zone_id"], "quality_flags": s["quality_flags"]})
    return {"status": "accepted", "device_id": body.device_id, "packets": stored, "lines_used": len(timed) - held,
            "lines_held": held, "lines_rejected": rejected}
