"""ESP32 node integration: firmware line -> data contract -> backend -> worker, without needing the hardware."""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select

from backend.models import DerivedMeasurement, Device, Measurement
from gateway import serial_bridge
from gateway.hardware import (CALIBRATION_VERSION, FIRMWARE_VERSION, NodeConfig, Window, build_payload, next_mode, parse_csv_line,
                              parse_mode_echo)
from shared.constants import FLAG_ENV_TH, FLAG_GPS_MODULE, FLAG_MQ2, FLAG_MQ131, FLAG_PM, FLAG_PRESSURE, decode_sensor_flags
from shared.schema import TelemetryPayload, quality_summary
from simulator.faults import FaultConfig
from simulator.fleet import Fleet
from worker.config import WorkerSettings
from worker.runner import Worker

#                CSV_DATA,millis,mq135,mq2,mq9,dhtT,dhtRH,bmpT,hPa,alt   (the firmware's exact field order)
LINE = "CSV_DATA,60000,2010,1100,1300,31.0,54.0,30.4,951.80,541.2"


def lines(n=20, start_ms=2000, **over):
    """n firmware lines, 2 s apart, as the node would print them."""
    out = []
    for i in range(n):
        v = dict(mq135=2000 + i, mq2=1100, mq9=1300, dht="31.0", rh="54.0", bmp="30.4", p="951.80", alt="541.2")
        v.update(over)
        out.append(f"CSV_DATA,{start_ms + 2000 * i},{v['mq135']},{v['mq2']},{v['mq9']},{v['dht']},{v['rh']},{v['bmp']},{v['p']},{v['alt']}")
    return out


def window(ls):
    w = Window()
    for ln in ls:
        w.add(parse_csv_line(ln))
    return w


# ---------------------------------------------------------------------------- parsing
def test_parse_follows_the_firmware_field_order():
    r = parse_csv_line(LINE)
    assert (r.uptime_ms, r.mq135, r.mq2, r.mq9) == (60000, 2010, 1100, 1300)      # firmware order is MQ135, MQ2, MQ9
    assert (r.dht_temp_c, r.dht_hum_pct, r.bmp_temp_c, r.pressure_hpa, r.altitude_m) == (31.0, 54.0, 30.4, 951.8, 541.2)


def test_parse_empty_fields_are_none_not_zero():
    r = parse_csv_line("CSV_DATA,4000,1500,1000,1200,,,,,")                          # DHT + BMP failed: firmware prints empty fields
    assert r.dht_temp_c is None and r.dht_hum_pct is None and r.bmp_temp_c is None and r.pressure_hpa is None
    assert (r.mq135, r.mq2, r.mq9) == (1500, 1000, 1200)


@pytest.mark.parametrize("bad", ["", "========", "MQ-135 raw ADC: 1500", "CSV_DATA,1,2,3", "CSV_DATA,x,1,2,3,4,5,6,7,8",
                                 "CSV_DATA,-5,1,2,3,4,5,6,7,8", "Starting AERONEX...", "MODE_SET,warning"])
def test_parse_ignores_everything_that_is_not_a_complete_data_line(bad):
    assert parse_csv_line(bad) is None


def test_parse_rejects_adc_values_outside_12_bit_range_per_field():
    r = parse_csv_line("CSV_DATA,4000,9999,1000,-3,30,50,30,950,500")
    assert r.mq135 is None and r.mq9 is None and r.mq2 == 1000


def test_mode_echo_parse():
    assert parse_mode_echo("MODE_SET,warning") == "warning" and parse_mode_echo("CSV_DATA,1") is None


# ---------------------------------------------------------------------------- mapping to the contract
def test_payload_is_a_valid_contract_packet_and_honest_about_what_is_missing():
    cfg = NodeConfig(device_id="ZONE_HITEC_90", warmup_s=10)
    wire = build_payload(window(lines()), cfg, 7, datetime(2026, 12, 10, 4, 0, 5, 999, tzinfo=timezone.utc))
    p = TelemetryPayload.model_validate(wire)                                        # the SAME validation the backend applies
    assert p.sequence == 7 and p.timestamp_utc == datetime(2026, 12, 10, 4, 0, 5, tzinfo=timezone.utc)
    assert p.pm.pm25_ugm3 is None and p.pm.pm10_ugm3 is None                         # no PM sensor: null, never 0 or invented
    assert p.gas_proxy.mq135_adc == round(sum(2000 + i for i in range(20)) / 20) and p.gas_proxy.mq2_adc == 1100   # window MEAN
    assert p.gps.fix is False and p.gps.lat is None and p.quality.gps_valid is False
    assert p.quality.sensor_flags & FLAG_PM and p.quality.sensor_flags & FLAG_GPS_MODULE
    assert not (p.quality.sensor_flags & (FLAG_MQ2 | FLAG_ENV_TH | FLAG_PRESSURE))   # everything that IS fitted reported fine
    assert p.firmware_version == FIRMWARE_VERSION and p.calibration_version == CALIBRATION_VERSION
    assert set(decode_sensor_flags(p.quality.sensor_flags)) == {"pm_sensor", "gps_module"}
    assert p.env.pressure_hpa == 951.8 and p.env.humidity_pct == 54.0


def test_temperature_prefers_the_bmp180_and_falls_back_to_the_dht11():
    cfg = NodeConfig()
    assert build_payload(window(lines(dht="33.0", bmp="30.4")), cfg, 1)["env"]["temperature_c"] == 30.4
    w = build_payload(window(lines(dht="33.0", bmp="")), cfg, 1)
    assert w["env"]["temperature_c"] == 33.0 and w["quality"]["sensor_flags"] & FLAG_PRESSURE == 0


def test_failed_sensors_become_null_plus_the_matching_flag():
    w = build_payload(window(lines(dht="", rh="", bmp="", p="")), NodeConfig(), 1)
    assert w["env"] == {"temperature_c": None, "humidity_pct": None, "pressure_hpa": None}
    assert w["quality"]["sensor_flags"] & FLAG_ENV_TH and w["quality"]["sensor_flags"] & FLAG_PRESSURE
    TelemetryPayload.model_validate(w)
    only_mq135 = [f"CSV_DATA,{2000 * i},1500,,,30,50,30,950,500" for i in range(1, 5)]
    w = build_payload(window(only_mq135), NodeConfig(), 1)
    assert w["gas_proxy"] == {"mq2_adc": None, "mq9_adc": None, "mq135_adc": 1500} and w["quality"]["sensor_flags"] & FLAG_MQ2


def test_warmup_follows_node_uptime_and_survives_a_reboot():
    cfg = NodeConfig(warmup_s=300)
    assert build_payload(window(lines(5, start_ms=2000)), cfg, 1)["quality"]["warmup"] is True
    assert build_payload(window(lines(5, start_ms=400_000)), cfg, 1)["quality"]["warmup"] is False


def test_empty_window_sends_nothing():
    assert build_payload(Window(), NodeConfig(), 1) is None


def test_surveyed_position_is_reported_as_a_fix_only_when_supplied():
    w = build_payload(window(lines()), NodeConfig(lat=17.45, lon=78.38), 1)
    assert w["gps"]["fix"] is True and w["quality"]["gps_valid"] is True and not (w["quality"]["sensor_flags"] & FLAG_GPS_MODULE)
    with pytest.raises(ValueError):
        NodeConfig(lat=17.45)


@pytest.mark.parametrize("bad", ["hitec", "ZONE_HITEC", "NODE_HITEC_01", "ZONE_hitec_01", "ZONE_HITEC_1"])
def test_device_id_must_follow_the_convention(bad):
    with pytest.raises(ValueError):
        NodeConfig(device_id=bad)


def test_hardware_mode_has_hysteresis_and_can_be_forced():
    assert next_mode("normal", 250) == "normal" and next_mode("normal", 310) == "warning"
    assert next_mode("warning", 290) == "warning"                  # 270-300: stays on, so it cannot flicker
    assert next_mode("warning", 260) == "normal" and next_mode("normal", None) == "normal"
    assert next_mode("normal", 400, forced="silent") == "silent" and next_mode("warning", 100, forced="normal") == "normal"


# ---------------------------------------------------------------------------- the bridge loop
class FakeClient:
    def __init__(self):
        self.sent, self.buffer, self.stats = [], [], {"delivered": 0}

    def send(self, wire):
        self.sent.append(wire)
        self.stats["delivered"] += 1


class Args:
    device_id, interval_s, warmup_s, lat, lon, mode, fresh, max_packets, url = "ZONE_HITEC_90", 10, 300, None, None, "normal", False, 0, "http://x"


def run_bridge(src_lines, monkeypatch, tmp_path, **over):
    monkeypatch.setattr(serial_bridge, "STATE", tmp_path / "hw_state.json")
    a = Args()
    for k, v in over.items():
        setattr(a, k, v)
    client = FakeClient()
    serial_bridge.run(a, serial_bridge.ReplaySource(src_lines), client)
    return client.sent


def test_bridge_windows_by_node_time_and_numbers_packets_continuously(monkeypatch, tmp_path):
    sent = run_bridge(lines(31), monkeypatch, tmp_path)                 # 31 lines x 2 s, 10 s windows
    assert [w["sequence"] for w in sent] == list(range(1, len(sent) + 1)) and len(sent) == 5      # 6 readings span 10 s -> 5 full windows
    assert all(TelemetryPayload.model_validate(w) for w in sent)


def test_bridge_resumes_sequence_numbers_after_a_restart(monkeypatch, tmp_path):
    first = run_bridge(lines(11), monkeypatch, tmp_path)
    second = run_bridge(lines(11), monkeypatch, tmp_path)
    assert second[0]["sequence"] == first[-1]["sequence"] + 1            # no reuse: the backend would answer 409 for a repeat
    third = run_bridge(lines(11), monkeypatch, tmp_path, fresh=True)
    assert third[0]["sequence"] == 1                                     # --fresh after wiping the database


def test_bridge_closes_the_window_when_the_node_reboots(monkeypatch, tmp_path):
    ls = lines(3, start_ms=500_000) + lines(3, start_ms=2000)             # uptime goes backwards = reboot
    sent = run_bridge(ls, monkeypatch, tmp_path)
    assert len(sent) == 1 and sent[0]["quality"]["warmup"] is False       # the pre-reboot readings are flushed, not mixed with warm-up ones


def test_bridge_ignores_noise_between_data_lines(monkeypatch, tmp_path):
    noisy = []
    for ln in lines(12):
        noisy += ["========================================", "       AERONEX FLEET SENSOR REPORT", "MQ-135 raw ADC: 2000", ln, "MODE_SET,normal"]
    assert len(run_bridge(noisy, monkeypatch, tmp_path)) == 2


def test_serial_source_reads_data_lines_and_writes_mode_commands_over_a_real_pyserial_port():
    """pyserial loop:// port echoes what is written: exercises the real SerialSource code path (open, readline, decode, write)."""
    src = serial_bridge.SerialSource("loop://")
    src._open()
    src.ser.write((LINE + chr(13) + chr(10)).encode())
    src.write("MODE,warning" + chr(10))
    got = []
    for ln in src.lines():
        got.append(ln)
        if len(got) == 2:
            break
    assert parse_csv_line(got[0]).mq135 == 2010 and got[1] == "MODE,warning"
    src.ser.close()


# ---------------------------------------------------------------------------- backend + worker with the node in the fleet
START = datetime(2026, 12, 10, 2, 0, tzinfo=timezone.utc)


def feed_sim(client, auth, minutes=100):
    for em in Fleet(5, START, FaultConfig.none(), allow_route_download=False).run_until(START + timedelta(minutes=minutes)):
        assert client.post("/v1/telemetry", json=em.wire, headers=auth).status_code == 202


def feed_node(client, auth, minutes=100, device_id="ZONE_HITEC_90"):
    cfg, seq, n = NodeConfig(device_id=device_id, warmup_s=60), 0, 0
    while n < minutes * 2:                                             # one packet per 30 s
        w = Window()
        for i in range(15):
            w.add(parse_csv_line(f"CSV_DATA,{(n * 15 + i) * 2000 + 2000},{2000 + (n % 7)},1100,1300,31.0,54.0,30.4,951.8,541.2"))
        seq += 1
        r = client.post("/v1/telemetry", json=build_payload(w, cfg, seq, START + timedelta(seconds=30 * n)), headers=auth)
        assert r.status_code == 202, r.text
        n += 1


def test_node_is_accepted_and_placed_in_its_zone(client, auth):
    feed_node(client, auth, minutes=5)
    devs = {d["device_id"]: d for d in client.get("/v1/devices").json()["devices"]}
    d = devs["ZONE_HITEC_90"]
    assert d["kind"] == "fixed" and d["zone_id"] == "HITEC" and d["gps_valid"] is False
    assert set(d["sensor_faults"]) == {"pm_sensor", "gps_module"}        # shown on Node health: no PM sensor, no GPS module
    z = {x["zone_id"]: x for x in client.get("/v1/zones").json()["zones"]}["HITEC"]
    assert z["devices"]["total"] == 1 and z["current"]["pm25_ugm3"] is None and z["current"]["n_samples"] == 0
    with client.app.state.session_factory() as db:
        m = db.scalars(select(Measurement).where(Measurement.device_id == "ZONE_HITEC_90")).first()
        assert m.zone_id == "HITEC" and m.zone_source == "device_home" and m.pm25_ugm3 is None and m.mq135_adc is not None


def test_resending_a_packet_is_safe_after_a_dropped_connection(client, auth):
    w = window(lines())
    wire = build_payload(w, NodeConfig(), 1, START)
    assert client.post("/v1/telemetry", json=wire, headers=auth).status_code == 202
    assert client.post("/v1/telemetry", json=wire, headers=auth).status_code == 409      # store-and-forward resend: harmless


def test_worker_with_the_node_joining_a_running_fleet_leaves_air_quality_unchanged(client, auth):
    feed_sim(client, auth)
    worker = Worker(client.app.state.session_factory, WorkerSettings(backend=client.app.state.settings))
    worker.run_pass()
    before = {z["zone_id"]: z for z in client.get("/v1/zones").json()["zones"]}
    feed_node(client, auth)                                              # the ESP32 node joins HITEC while everything is running
    worker.run_pass()
    after = {z["zone_id"]: z for z in client.get("/v1/zones").json()["zones"]}
    for zid in before:
        assert before[zid]["aqi"]["value"] == after[zid]["aqi"]["value"], zid        # the PM-less node never changes AQI, anywhere
        assert before[zid]["source_hypothesis"]["label"] == after[zid]["source_hypothesis"]["label"], zid
    assert after["HITEC"]["devices"]["total"] == before["HITEC"]["devices"]["total"] + 1     # but it IS counted as a device of its zone
    assert after["HITEC"]["coverage"]["devices"]["total"] == after["HITEC"]["devices"]["total"]
    assert after["HITEC"]["current"]["n_samples"] == before["HITEC"]["current"]["n_samples"]  # PM samples only


def test_worker_survives_a_zone_that_has_only_the_pm_less_node(client, auth):
    feed_node(client, auth, minutes=40, device_id="ZONE_SANATH_90")
    rows = Worker(client.app.state.session_factory, WorkerSettings(backend=client.app.state.settings)).run_pass()
    assert any(r.get("zone") == "SANATH" for r in rows)                  # no crash, an honest "no AQI" row
    z = {x["zone_id"]: x for x in client.get("/v1/zones").json()["zones"]}["SANATH"]
    assert z["aqi"] is None or z["aqi"]["value"] is None
    with client.app.state.session_factory() as db:
        assert db.scalar(select(Device).where(Device.device_id == "ZONE_SANATH_90")) is not None


# ============================================================================ node with a PMS5003 and a GPS (schema 1.1)
#                  CSV_DATA, 9 legacy fields,                                  pm1, pm25, pm10, lat,       lon,       sats, hdop, kmh
def xlines(n=15, pm25="48.0", pm10="80.0", pm1="30.0", lat="17.443500", lon="78.377200", sats="8", hdop="1.2", kmh="0.0", start_ms=400000):
    return [f"CSV_DATA,{start_ms + 2000 * i},2000,1100,1300,31.0,54.0,30.4,951.8,541.2,{pm1},{pm25},{pm10},{lat},{lon},{sats},{hdop},{kmh}"
            for i in range(n)]


def test_extended_line_is_parsed_and_legacy_still_is():
    r = parse_csv_line(xlines(1)[0])
    assert r.extended and (r.pm1, r.pm25, r.pm10) == (30.0, 48.0, 80.0) and (r.lat, r.lon, r.satellites, r.hdop) == (17.4435, 78.3772, 8, 1.2)
    old = parse_csv_line(LINE)
    assert not old.extended and old.pm25 is None and old.lat is None
    assert parse_csv_line("CSV_DATA," + ",".join(["1"] * 12)) is None            # 12 fields is neither format: dropped, never guessed


def test_impossible_pm_and_placeholder_positions_are_not_data():
    r = parse_csv_line(xlines(1, pm25="5000", lat="0.0", lon="0.0")[0])
    assert r.pm25 is None and r.pm10 == 80.0                                   # beyond the plausible range: unavailable, not clamped
    assert r.lat is None and r.lon is None                                     # NMEA 0,0 placeholder is not a fix
    half = parse_csv_line(xlines(1, lon="")[0])
    assert half.lat is None and half.lon is None                              # half a position is no position


def test_extended_payload_carries_pm_gps_and_is_schema_1_1():
    wire = build_payload(window(xlines()), NodeConfig(), 1, START)
    p = TelemetryPayload.model_validate(wire)
    assert wire["schema_version"] == "1.1" and wire["firmware_version"] == "aeronex-node-1.1"
    assert (p.pm.pm1_ugm3, p.pm.pm25_ugm3, p.pm.pm10_ugm3) == (30.0, 48.0, 80.0)
    assert (p.gps.lat, p.gps.lon, p.gps.fix, p.gps.satellites, p.gps.hdop) == (17.4435, 78.3772, True, 8, 1.2)
    assert p.quality.gps_valid and p.quality.sensor_flags == 0                  # healthy node: no fault flag at all


def test_legacy_payload_stays_schema_1_0_without_the_new_keys():
    wire = build_payload(window(lines()), NodeConfig(), 1, START)
    assert wire["schema_version"] == "1.0" and "pm1_ugm3" not in wire["pm"] and "satellites" not in wire["gps"]


def test_a_1_0_packet_cannot_carry_1_1_fields():
    wire = build_payload(window(xlines()), NodeConfig(), 1, START)
    wire["schema_version"] = "1.0"
    with pytest.raises(Exception, match="1.1"):
        TelemetryPayload.model_validate(wire)


def test_pm_dropout_sets_the_pm_flag_and_keeps_everything_else():
    wire = build_payload(window(xlines(pm1="", pm25="", pm10="")), NodeConfig(), 1, START)
    p = TelemetryPayload.model_validate(wire)
    assert p.pm.pm25_ugm3 is None and p.pm.pm1_ugm3 is None and p.quality.sensor_flags & FLAG_PM
    assert "pm_sensor" in quality_summary(p)[0:3] or "sensor_fault:pm_sensor" in quality_summary(p)
    assert p.gas_proxy.mq135_adc == 2000 and p.gps.fix                         # the rest of the packet is unaffected


def test_a_partial_pm_window_is_averaged_over_the_valid_readings_only():
    ls = xlines(4, pm25="40.0") + xlines(4, pm25="", start_ms=408000)           # half the window has no PM25 reading
    p = TelemetryPayload.model_validate(build_payload(window(ls), NodeConfig(), 1, START))
    assert p.pm.pm25_ugm3 == 40.0                                              # not 20: missing readings are not zeros


def test_no_gps_fix_is_reported_as_no_fix_without_claiming_the_module_is_missing():
    p = TelemetryPayload.model_validate(build_payload(window(xlines(lat="", lon="", sats="0", hdop="", kmh="")), NodeConfig(), 1, START))
    assert p.gps.fix is False and p.gps.lat is None and not p.quality.gps_valid
    assert not p.quality.sensor_flags & FLAG_GPS_MODULE                        # an extended node has a module, it just has no fix yet


def test_poor_hdop_keeps_the_fix_but_is_not_trusted_for_placement():
    p = TelemetryPayload.model_validate(build_payload(window(xlines(hdop="9.5")), NodeConfig(), 1, START))
    assert p.gps.fix is True and p.gps.hdop == 9.5 and p.quality.gps_valid is False


def test_the_newest_fix_in_the_window_wins_and_positions_are_never_averaged():
    ls = xlines(3, lat="17.400000", lon="78.400000") + xlines(3, lat="17.450000", lon="78.350000", start_ms=406000)
    p = TelemetryPayload.model_validate(build_payload(window(ls), NodeConfig(), 1, START))
    assert (p.gps.lat, p.gps.lon) == (17.45, 78.35)


def test_surveyed_position_is_only_a_fallback_when_there_is_no_fix():
    cfg = NodeConfig(lat=17.5, lon=78.5)
    nofix = TelemetryPayload.model_validate(build_payload(window(xlines(lat="", lon="")), cfg, 1, START))
    assert (nofix.gps.lat, nofix.gps.lon) == (17.5, 78.5)
    fixed = TelemetryPayload.model_validate(build_payload(window(xlines()), cfg, 1, START))
    assert (fixed.gps.lat, fixed.gps.lon) == (17.4435, 78.3772)                # a real fix beats the surveyed position


def test_synthetic_extended_node_is_a_valid_stream():
    gen = serial_bridge.synthetic_lines(extended=True)
    w = Window()
    for _ in range(40):
        w.add(parse_csv_line(next(gen)))
    p = TelemetryPayload.model_validate(build_payload(w, NodeConfig(), 1, START))
    assert p.schema_version == "1.1" and p.pm.pm25_ugm3 is not None and p.gps.fix


def test_backend_stores_pm1_and_satellites_and_places_a_gps_node_by_position(client, auth):
    cfg = NodeConfig(device_id="ZONE_PGPT_90")                                 # device-ID home zone: PGPT ...
    w = window(xlines(lat="17.4435", lon="78.3772"))                           # ... but the GPS says HITEC City
    r = client.post("/v1/telemetry", json=build_payload(w, cfg, 1, START), headers=auth)
    assert r.status_code == 202, r.text
    with client.app.state.session_factory() as db:
        m = db.scalars(select(Measurement).where(Measurement.device_id == "ZONE_PGPT_90")).one()
        assert (m.pm1_ugm3, m.pm25_ugm3, m.pm10_ugm3, m.gps_satellites) == (30.0, 48.0, 80.0, 8)
        assert m.zone_id == "HITEC" and m.zone_source == "gps"                 # a trusted fix beats the device-ID zone
    hist = client.get("/v1/zones/HITEC/history", params={"fields": "pm1_ugm3,pm25_ugm3"}, headers=auth)
    assert hist.status_code == 200


def test_a_node_with_pm_joins_the_zone_air_quality(client, auth):
    for i in range(6):                                                         # 6 packets, 30 s apart, from a node WITH a PM sensor
        w = window(xlines(15, pm25="90.0", pm10="140.0", start_ms=400000 + i * 30000))
        assert client.post("/v1/telemetry", json=build_payload(w, NodeConfig(device_id="ZONE_HITEC_90"), i + 1, START + timedelta(seconds=30 * i)),
                           headers=auth).status_code == 202
    z = {x["zone_id"]: x for x in client.get("/v1/zones").json()["zones"]}["HITEC"]
    assert z["current"]["pm25_ugm3"] == 90.0 and z["current"]["n_samples"] > 0   # now it does feed the zone (the PM-less node never could)


# ---------------------------------------------------------------------------- current hardware: PMS7003, MQ-131, MQ-135 (no MQ-2 / MQ-9)
#  AERONEX_DATA,ms,mq135,mq131,dhtT,dhtRH,bmpT,hPa,alt,pm1,pm25,pm10,lat,lon,sats,hdop,kmh
def v3lines(n=20, start_ms=2000, **over):
    out = []
    for i in range(n):
        v = dict(mq135=2000 + i, mq131=900, dht="31.0", rh="54.0", bmp="30.4", p="951.80", alt="541.2", pm1="30", pm25="48", pm10="80",
                 lat="17.4435", lon="78.3772", sats="8", hdop="1.2", kmh="12.0")
        v.update(over)
        out.append("AERONEX_DATA,%d,%s" % (start_ms + 2000 * i, ",".join(str(v[k]) for k in
                   ("mq135", "mq131", "dht", "rh", "bmp", "p", "alt", "pm1", "pm25", "pm10", "lat", "lon", "sats", "hdop", "kmh"))))
    return out


def test_v3_line_is_parsed_with_mq131_pm_and_gps():
    r = parse_csv_line(v3lines(1)[0])
    assert r.fmt == "v3" and r.mq135 == 2000 and r.mq131 == 900 and r.mq2 is None and r.mq9 is None
    assert (r.pm1, r.pm25, r.pm10, r.lat, r.lon, r.satellites) == (30.0, 48.0, 80.0, 17.4435, 78.3772, 8)
    assert parse_csv_line("AERONEX_DATA," + ",".join(["1"] * 12)) is None            # wrong column count: dropped, never guessed
    assert parse_csv_line(v3lines(1, mq131="9000")[0]).mq131 is None                  # beyond the 12-bit ADC range: unavailable, not clamped


def test_v3_payload_is_schema_1_1_with_only_the_sensors_the_node_has():
    wire = build_payload(window(v3lines()), NodeConfig(), 1, START)
    p = TelemetryPayload.model_validate(wire)
    assert wire["schema_version"] == "1.1" and wire["firmware_version"] == "aeronex-node-2.0"
    assert set(wire["gas_proxy"]) == {"mq135_adc", "mq131_adc"}                         # no mq2 / mq9 keys at all (not null: the node has no such sensor)
    assert p.gas_proxy.mq131_adc == 900 and p.gas_proxy.mq2_adc is None and p.pm.pm25_ugm3 == 48.0
    assert p.quality.sensor_flags == 0


def test_a_dead_mq131_sets_its_own_flag_only():
    p = TelemetryPayload.model_validate(build_payload(window(v3lines(mq131="")), NodeConfig(), 1, START))
    assert p.gas_proxy.mq131_adc is None and p.quality.sensor_flags & FLAG_MQ131


def test_schema_1_0_still_requires_the_original_gas_keys_and_rejects_mq131():
    wire = build_payload(window(lines()), NodeConfig(), 1, START)
    assert set(wire["gas_proxy"]) == {"mq2_adc", "mq9_adc", "mq135_adc"}
    bad = json.loads(json.dumps(wire)); bad["gas_proxy"]["mq131_adc"] = 900
    with pytest.raises(Exception):
        TelemetryPayload.model_validate(bad)
    bad = json.loads(json.dumps(wire)); del bad["gas_proxy"]["mq9_adc"]
    with pytest.raises(Exception):
        TelemetryPayload.model_validate(bad)
    v11 = build_payload(window(v3lines()), NodeConfig(), 1, START); v11["gas_proxy"] = {}
    with pytest.raises(Exception):
        TelemetryPayload.model_validate(v11)                                          # 1.1 needs at least mq135 or mq131


def test_backend_stores_mq131(client, auth):
    cfg = NodeConfig(device_id="ZONE_PGPT_90")
    r = client.post("/v1/telemetry", json=build_payload(window(v3lines()), cfg, 1, START), headers=auth)
    assert r.status_code == 202, r.text
    with client.app.state.session_factory() as db:
        m = db.scalars(select(Measurement).where(Measurement.device_id == "ZONE_PGPT_90")).one()
        assert m.mq131_adc == 900 and m.mq135_adc is not None and m.mq2_adc is None and m.mq9_adc is None


def test_synthetic_v3_node_is_a_valid_stream():
    gen = serial_bridge.synthetic_lines(extended=True)
    first = next(gen)
    assert first.startswith("AERONEX_DATA,")
    w = Window(); w.add(parse_csv_line(first))
    for _ in range(40):
        w.add(parse_csv_line(next(gen)))
    p = TelemetryPayload.model_validate(build_payload(w, NodeConfig(), 1, START))
    assert p.gas_proxy.mq131_adc is not None and p.pm.pm10_ugm3 is not None
