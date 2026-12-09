"""Browser (Web Serial) -> backend upload of ESP32 readings: POST /v1/hardware/readings (admin session, same mapping as the serial bridge)."""
from __future__ import annotations

import time

import pytest
from sqlalchemy import select

from backend.models import Measurement
from gateway.hardware import parse_csv_line, split_windows
from tests.test_auth import add_user, bearer


def line(ms, pm25="", extended=False):
    base = f"CSV_DATA,{ms},2000,1100,1300,31.0,54.0,30.4,951.8,541.2"
    return base + (f",30,{pm25},80,17.4435,78.3772,8,1.2,0.0" if extended else "")


def readings(n=20, start_ms=400000, now_ms=None, extended=False, pm25="48"):
    """n firmware lines 2 s apart, received by the browser ending 'now'."""
    now_ms = now_ms or int(time.time() * 1000)
    return [{"t": now_ms - 2000 * (n - 1 - i), "line": line(start_ms + 2000 * i, pm25, extended)} for i in range(n)]


@pytest.fixture
def admin(client):
    add_user(client, "boss", "admin")
    return bearer(client, "boss")


def post(client, headers, **over):
    body = {"device_id": "ZONE_HITEC_91", "readings": readings()}
    body.update(over)
    return client.post("/v1/hardware/readings", json=body, headers=headers)


# ---------------------------------------------------------------------------- who may upload
def test_anonymous_and_public_accounts_cannot_upload(client):
    assert client.post("/v1/hardware/readings", json={"device_id": "ZONE_HITEC_91", "readings": readings()}).status_code == 401
    add_user(client, "citizen", "user")
    assert post(client, bearer(client, "citizen")).status_code == 403


def test_the_gateway_api_key_is_not_a_login(client, auth):
    assert post(client, auth).status_code == 401                 # the key is for gateways; uploads need an official session


def test_upload_is_admin_only_even_when_the_read_api_is_open(make_client):
    c = make_client(require_auth=False)
    add_user(c, "boss", "admin")
    assert c.post("/v1/hardware/readings", json={"device_id": "ZONE_HITEC_91", "readings": readings()}).status_code == 401   # it writes data


# ---------------------------------------------------------------------------- what is stored
def test_readings_become_30s_packets_through_the_normal_ingest(client, admin):
    r = post(client, admin, readings=readings(40))               # 78 s of node time -> 2 full windows + a short tail
    assert r.status_code == 202, r.text
    b = r.json()
    assert len(b["packets"]) == 3 and [p["sequence"] for p in b["packets"]] == [1, 2, 3]
    assert b["lines_used"] == 40 and b["lines_rejected"] == 0 and b["lines_held"] == 0
    with client.app.state.session_factory() as db:
        ms = list(db.scalars(select(Measurement).where(Measurement.device_id == "ZONE_HITEC_91").order_by(Measurement.sequence if hasattr(Measurement, "sequence") else Measurement.id)))
    assert len(ms) == 3 and all(m.zone_id == "HITEC" and m.mq135_adc == 2000 for m in ms)
    devs = {d["device_id"]: d for d in client.get("/v1/devices").json()["devices"]}
    assert devs["ZONE_HITEC_91"]["kind"] == "fixed"


def test_sequence_numbers_continue_across_uploads(client, admin):
    a = post(client, admin, readings=readings(20)).json()
    b = post(client, admin, readings=readings(20, start_ms=500000)).json()
    assert a["packets"][-1]["sequence"] + 1 == b["packets"][0]["sequence"]


def test_a_node_with_pm_and_gps_is_stored_with_both(client, admin):
    r = post(client, admin, readings=readings(20, extended=True))
    assert r.status_code == 202, r.text
    with client.app.state.session_factory() as db:
        m = db.scalars(select(Measurement).where(Measurement.device_id == "ZONE_HITEC_91")).first()
    assert (m.pm25_ugm3, m.pm1_ugm3, m.gps_satellites, m.zone_source) == (48.0, 30.0, 8, "gps")


def test_noise_lines_are_counted_and_dropped_not_guessed(client, admin):
    rs = readings(20)
    rs.insert(3, {"t": rs[3]["t"], "line": "Starting AERONEX..."})
    rs.insert(5, {"t": rs[5]["t"], "line": "CSV_DATA,12,1,2"})
    b = post(client, admin, readings=rs).json()
    assert b["lines_rejected"] == 2 and b["lines_used"] == 20


def test_flush_false_holds_the_short_tail_back_for_the_next_upload(client, admin):
    b = post(client, admin, readings=readings(20), flush=False).json()     # 38 s: one full window, one 8 s tail
    assert len(b["packets"]) == 1 and b["lines_held"] > 0 and b["lines_used"] + b["lines_held"] == 20


def test_a_reboot_inside_the_batch_closes_the_window(client, admin):
    now = int(time.time() * 1000)
    rs = [{"t": now - 20000 + 2000 * i, "line": line(400000 + 2000 * i)} for i in range(6)]
    rs += [{"t": now - 8000 + 2000 * i, "line": line(2000 + 2000 * i)} for i in range(5)]      # uptime restarts: the node rebooted
    b = post(client, admin, readings=rs).json()
    assert len(b["packets"]) == 2
    with client.app.state.session_factory() as db:
        ms = list(db.scalars(select(Measurement).where(Measurement.device_id == "ZONE_HITEC_91").order_by(Measurement.id)))
    assert ms[0].warmup is False and ms[1].warmup is True                  # the rebooted node is warming up again


# ---------------------------------------------------------------------------- what is refused
@pytest.mark.parametrize("device", ["ZONE_HITEC_01", "ZONE_HITEC_89", "BUS_CHNAM_02", "nonsense"])
def test_fleet_device_numbers_and_bad_ids_are_refused(client, admin, device):
    assert post(client, admin, device_id=device).status_code == 422


def test_readings_with_an_unbelievable_clock_are_refused_not_stamped(client, admin):
    old = int(time.time() * 1000) - 9 * 3600 * 1000
    assert post(client, admin, readings=readings(20, now_ms=old)).status_code == 422
    future = int(time.time() * 1000) + 3600 * 1000
    assert post(client, admin, readings=readings(20, now_ms=future)).status_code == 422


def test_an_upload_with_no_usable_line_is_refused(client, admin):
    assert post(client, admin, readings=[{"t": int(time.time() * 1000), "line": "hello"}]).status_code == 422


def test_half_a_surveyed_position_is_refused(client, admin):
    assert post(client, admin, lat=17.4).status_code == 422


# ---------------------------------------------------------------------------- the pure windowing helper
def test_split_windows_stamps_each_window_with_its_last_reading_time():
    timed = [(1000 + 2000 * i, parse_csv_line(line(2000 * i))) for i in range(40)]
    ws = split_windows(timed)
    assert [end for _, end in ws] == [1000 + 2000 * 15, 1000 + 2000 * 31, 1000 + 2000 * 39]
    assert sum(len(w) for w, _ in ws) == 40
