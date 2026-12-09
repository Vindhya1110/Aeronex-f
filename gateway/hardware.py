"""Aeronex ESP32-S3 node -> data contract (pure functions, no I/O: easy to test).

The firmware (`firmware/aeronex_node/aeronex_node.ino`) prints, every 2 s, one machine-readable line. Two formats are understood:

  legacy (9 fields; node without PM sensor / GPS):
    CSV_DATA,<millis>,<mq135>,<mq2>,<mq9>,<dht_temp_c>,<dht_hum_pct>,<bmp_temp_c>,<pressure_hpa>,<altitude_m>
  extended (17 fields; node with a PMS5003 and a GPS module) = the 9 above followed by
    ,<pm1>,<pm25>,<pm10>,<lat>,<lon>,<satellites>,<hdop>,<speed_kmh>

(an empty field = that sensor returned nothing valid). This module turns a window of such lines into ONE contract payload
("1.0" for a legacy node, "1.1" for an extended one).

What a node may NOT have, and how the contract says so honestly (null value + sensor_flags bit, never a made-up number):
  * no PM data         -> pm.* = null, FLAG_PM set. The backend then never uses the node for AQI, forecasts or source
                          attribution; it contributes gas proxies, temperature, humidity and pressure.
  * no GPS module      -> (legacy node) gps.fix = false, lat/lon null, FLAG_GPS_MODULE set; the backend places a fixed node in
                          the zone encoded in its device ID (e.g. ZONE_HITEC_90 -> HITEC). Surveyed coordinates can be supplied.
  * GPS but no fix     -> (extended node) gps.fix = false, lat/lon null, gps_valid false: the backend falls back to the device ID.
  * a fix with HDOP above 5 is reported as gps.fix = true but quality.gps_valid = false (not trusted for placement).
  * no wall clock      -> timestamp is the host clock when the window closes.
Thermistors (front/rear) are not part of CSV_DATA and have no field in the contract, so they are not forwarded.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Optional

from shared.cities import ACTIVE
from shared.constants import (DEVICE_ID_RE, FLAG_ENV_TH, FLAG_GPS_MODULE, FLAG_MQ2, FLAG_MQ9, FLAG_MQ131, FLAG_MQ135, FLAG_PM,
                              FLAG_PRESSURE, HDOP_MAX_VALID, PLAUSIBLE_RANGES)
from shared.schema import TelemetryPayload

FIRMWARE_VERSION = "aeronex-node-1.0"             # legacy line (9 fields)
FIRMWARE_VERSION_EXT = "aeronex-node-1.1"         # extended line (PM sensor + GPS, original gas sensors)
FIRMWARE_VERSION_V3 = "aeronex-node-2.0"          # current hardware: AERONEX_DATA line (PMS7003, MQ-131, MQ-135, DHT11, BMP180, GPS)
CALIBRATION_VERSION = "hw-prototype-0"
CSV_PREFIX = "CSV_DATA,"
V3_PREFIX = "AERONEX_DATA,"
WARNING_ON_AQI, WARNING_OFF_AQI = 300, 270        # hardware "warning" mode: on above 300, off below 270 (hysteresis)


@dataclass(frozen=True)
class Reading:
    uptime_ms: int
    mq135: Optional[int]
    mq2: Optional[int]
    mq9: Optional[int]
    dht_temp_c: Optional[float]
    dht_hum_pct: Optional[float]
    bmp_temp_c: Optional[float]
    pressure_hpa: Optional[float]
    altitude_m: Optional[float]
    extended: bool = False                        # True: the line carried the PM + GPS columns
    pm1: Optional[float] = None
    pm25: Optional[float] = None
    pm10: Optional[float] = None
    lat: Optional[float] = None
    lon: Optional[float] = None
    satellites: Optional[int] = None
    hdop: Optional[float] = None
    speed_kmh: Optional[float] = None
    mq131: Optional[int] = None                   # only the current hardware has an MQ-131
    fmt: str = "legacy"                           # "legacy" (CSV_DATA, 9 or 17 fields) or "v3" (AERONEX_DATA, 16 fields)


def _num(s: str) -> Optional[float]:
    s = s.strip()
    if not s:
        return None
    try:
        v = float(s)
    except ValueError:
        return None
    return None if math.isnan(v) or math.isinf(v) else v


def parse_csv_line(line: str) -> Optional[Reading]:
    """A firmware CSV_DATA line -> Reading, or None for any other line (human-readable report, MODE_SET echo, boot text ...)."""
    line = line.strip()
    if line.startswith(V3_PREFIX):
        return _parse_v3(line[len(V3_PREFIX):].split(","))
    if not line.startswith(CSV_PREFIX):
        return None
    parts = line[len(CSV_PREFIX):].split(",")
    if len(parts) not in (9, 17):
        return None                                   # truncated by a serial glitch: drop, never guess
    ms = _num(parts[0])
    if ms is None or ms < 0:
        return None
    gas = [_num(p) for p in parts[1:4]]
    gas = [None if g is None or not (0 <= g <= 4095) else int(g) for g in gas]
    base = [_num(p) for p in parts[4:9]]
    if len(parts) == 9:
        return Reading(int(ms), gas[0], gas[1], gas[2], *base)
    ex = [_num(p) for p in parts[9:17]]
    pm = [None if v is None or not (0 <= v <= PLAUSIBLE_RANGES["pm25_ugm3"][1]) else v for v in ex[0:3]]   # an impossible value is not data
    lat, lon = ex[3], ex[4]
    if lat is None or lon is None or not (-90 <= lat <= 90 and -180 <= lon <= 180) or (lat == 0 and lon == 0):
        lat = lon = None                              # a half position or the NMEA "0,0" placeholder is not a fix
    sats = None if ex[5] is None or ex[5] < 0 else int(ex[5])
    hdop = None if ex[6] is None or ex[6] < 0 else ex[6]
    speed = None if ex[7] is None or ex[7] < 0 else ex[7]
    return Reading(int(ms), gas[0], gas[1], gas[2], *base, True, pm[0], pm[1], pm[2], lat, lon, sats, hdop, speed)


def _parse_v3(parts: list[str]) -> Optional[Reading]:
    """AERONEX_DATA,<ms>,<mq135>,<mq131>,<dht_t>,<dht_rh>,<bmp_t>,<hpa>,<alt>,<pm1>,<pm25>,<pm10>,<lat>,<lon>,<sats>,<hdop>,<kmh> (16 fields)."""
    if len(parts) != 16:
        return None
    ms = _num(parts[0])
    if ms is None or ms < 0:
        return None
    gas = [_num(p) for p in parts[1:3]]
    gas = [None if g is None or not (0 <= g <= 4095) else int(g) for g in gas]
    env = [_num(p) for p in parts[3:8]]
    pm = [None if v is None or not (0 <= v <= PLAUSIBLE_RANGES["pm25_ugm3"][1]) else v for v in (_num(p) for p in parts[8:11])]
    lat, lon = _num(parts[11]), _num(parts[12])
    if lat is None or lon is None or not (-90 <= lat <= 90 and -180 <= lon <= 180) or (lat == 0 and lon == 0):
        lat = lon = None
    sats = _num(parts[13]); sats = None if sats is None or sats < 0 else int(sats)
    hdop = _num(parts[14]); hdop = None if hdop is None or hdop < 0 else hdop
    speed = _num(parts[15]); speed = None if speed is None or speed < 0 else speed
    return Reading(int(ms), gas[0], None, None, *env, True, pm[0], pm[1], pm[2], lat, lon, sats, hdop, speed, mq131=gas[1], fmt="v3")


def parse_mode_echo(line: str) -> Optional[str]:
    line = line.strip()
    return line.split(",", 1)[1] if line.startswith("MODE_SET,") else None


def _mean(values: list[float]) -> Optional[float]:
    return sum(values) / len(values) if values else None


@dataclass
class Window:
    """Readings collected between two sends. The MQ sensors are noisy, so we send the window mean (like the simulator's cadence)."""
    readings: list[Reading] = field(default_factory=list)

    def add(self, r: Reading) -> None:
        self.readings.append(r)

    def __len__(self) -> int:
        return len(self.readings)

    def col(self, name: str) -> list[float]:
        return [getattr(r, name) for r in self.readings if getattr(r, name) is not None]

    @property
    def extended(self) -> bool:
        return any(r.extended for r in self.readings)

    @property
    def v3(self) -> bool:
        return any(r.fmt == "v3" for r in self.readings)

    def last_fix(self) -> Optional[Reading]:
        """The newest reading in the window that carried a position (a position is never averaged)."""
        return next((r for r in reversed(self.readings) if r.lat is not None and r.lon is not None), None)


def split_windows(timed: list[tuple[int, "Reading"]], interval_ms: int = 30000) -> list[tuple[Window, int]]:
    """[(receive time in epoch ms, Reading)] -> [(Window, end time in epoch ms)], oldest first.

    Same rule as gateway/serial_bridge.py: a window is measured in NODE time (its millis) and closes once it spans `interval_ms`;
    a drop in node uptime means the node rebooted, so the window closes there (a new warm-up starts). A window's timestamp is the
    receive time of its LAST reading, so a delayed upload never invents a time. A trailing window that has not yet reached the
    interval is returned too (the caller decides whether to send it)."""
    out: list[tuple[Window, int]] = []
    w, end = Window(), 0
    for t, r in timed:
        if len(w) and r.uptime_ms < w.readings[-1].uptime_ms:
            out.append((w, end))
            w = Window()
        w.add(r)
        end = t
        if r.uptime_ms - w.readings[0].uptime_ms >= interval_ms:
            out.append((w, end))
            w = Window()
    if len(w):
        out.append((w, end))
    return out


@dataclass(frozen=True)
class NodeConfig:
    device_id: str = ACTIVE.hardware["gateway_id"]            # the active city's own prototype-node ID (ZONE_HITEC_90 in Hyderabad, ZONE_BKC_90 in Mumbai)
    warmup_s: int = 300                        # MQ heaters need time; the contract's warm-up flag covers this
    lat: Optional[float] = None                # surveyed install position (optional; the node has no GPS module)
    lon: Optional[float] = None

    def __post_init__(self):
        if not DEVICE_ID_RE.match(self.device_id):
            raise ValueError("device_id must look like ZONE_<ZONECODE>_<NN>, e.g. ZONE_HITEC_90 (see docs/device_ids.md)")
        if (self.lat is None) != (self.lon is None):
            raise ValueError("give both --lat and --lon, or neither")


def build_payload(w: Window, cfg: NodeConfig, sequence: int, now: Optional[datetime] = None) -> Optional[dict]:
    """One contract payload (wire dict) for the window, or None if the window is empty."""
    if not len(w):
        return None
    now = (now or datetime.now(timezone.utc)).astimezone(timezone.utc).replace(microsecond=0)
    flags = 0

    def gas(name: str, bit: int) -> Optional[int]:
        nonlocal flags
        m = _mean(w.col(name))
        if m is None:
            flags |= bit
            return None
        return int(round(m))

    v3 = w.v3
    if v3:                                        # current hardware: MQ-135 + MQ-131 only (no MQ-2 / MQ-9 on the node)
        mq135, mq131 = gas("mq135", FLAG_MQ135), gas("mq131", FLAG_MQ131)
        gas_wire = {"mq135_adc": mq135, "mq131_adc": mq131}
    else:
        mq2, mq9, mq135 = gas("mq2", FLAG_MQ2), gas("mq9", FLAG_MQ9), gas("mq135", FLAG_MQ135)
        gas_wire = {"mq2_adc": mq2, "mq9_adc": mq9, "mq135_adc": mq135}

    # temperature: the BMP180 (+/-0.5 C) is the better thermometer; the DHT11 (+/-2 C) is the fallback
    bmp_t, dht_t, hum = _mean(w.col("bmp_temp_c")), _mean(w.col("dht_temp_c")), _mean(w.col("dht_hum_pct"))
    temp = bmp_t if bmp_t is not None else dht_t
    if temp is None or hum is None:
        flags |= FLAG_ENV_TH
    pres = _mean(w.col("pressure_hpa"))
    if pres is None:
        flags |= FLAG_PRESSURE

    ext = w.extended
    pm1, pm25, pm10 = (_mean(w.col(c)) for c in ("pm1", "pm25", "pm10"))
    if pm25 is None and pm10 is None:
        flags |= FLAG_PM                          # no usable particulate data in this window: PM stays null, the flag says why
        pm1 = None                                # a lone PM1.0 is never enough to call the sensor healthy

    # position: the newest valid fix in the window, else the surveyed install position, else none
    fix = w.last_fix()
    sats = hdop = speed = None
    if fix is not None:
        lat, lon, have_fix = fix.lat, fix.lon, True
        sats, hdop, speed = fix.satellites, fix.hdop, fix.speed_kmh
        gps_valid = hdop is None or hdop <= HDOP_MAX_VALID       # a poor fix is kept, but not trusted for placement
    elif cfg.lat is not None:
        lat, lon, have_fix, gps_valid, speed = cfg.lat, cfg.lon, True, True, 0.0     # surveyed, fixed install
    else:
        lat = lon = None
        have_fix = gps_valid = False
        if not ext:                               # (a v3 line always carries the GPS columns, so ext is true for it)
            flags |= FLAG_GPS_MODULE              # a legacy node has no GPS module at all (an extended one just has no fix yet)

    uptime_s = w.readings[-1].uptime_ms / 1000.0
    wire = TelemetryPayload.model_validate({
        "schema_version": "1.1" if (ext or v3) else "1.0",
        "device_id": cfg.device_id,
        "sequence": sequence,
        "timestamp_utc": now,
        "gps": {"lat": lat, "lon": lon, "fix": have_fix, "hdop": hdop, "speed_kmh": speed,
                **({"satellites": sats} if ext else {})},
        "env": {"temperature_c": None if temp is None else round(temp, 1),
                "humidity_pct": None if hum is None else round(hum, 1),
                "pressure_hpa": None if pres is None else round(pres, 1)},
        "pm": {"pm25_ugm3": None if pm25 is None else round(pm25, 1), "pm10_ugm3": None if pm10 is None else round(pm10, 1),
               **({"pm1_ugm3": None if pm1 is None else round(pm1, 1)} if ext else {})},
        "gas_proxy": gas_wire,
        "quality": {"warmup": uptime_s < cfg.warmup_s, "gps_valid": gps_valid, "sensor_flags": flags},
        "firmware_version": FIRMWARE_VERSION_V3 if v3 else FIRMWARE_VERSION_EXT if ext else FIRMWARE_VERSION,
        "calibration_version": CALIBRATION_VERSION,
    }).to_wire()
    return wire


# ---- hardware "mode" (the firmware accepts MODE,normal|warning|silent over serial) --------------------------------------
def next_mode(current: str, zone_aqi: Optional[float], forced: str = "auto") -> str:
    """auto: 'warning' while the node's zone AQI is above 300 (leaves below 270, so it cannot flicker); otherwise 'normal'."""
    if forced in ("normal", "warning", "silent"):
        return forced
    if zone_aqi is None:
        return current
    if current != "warning" and zone_aqi > WARNING_ON_AQI:
        return "warning"
    if current == "warning" and zone_aqi < WARNING_OFF_AQI:
        return "normal"
    return current
