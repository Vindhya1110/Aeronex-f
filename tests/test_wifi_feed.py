"""Wi-Fi path: ESP32 -> TcpSource (TCP) -> bridge -> POST /v1/hardware/raw -> GET /api/*  (the user's real firmware lines)."""
from __future__ import annotations

import socket
import time

from gateway.tcp_source import TcpSource
from tests.test_auth import add_user, bearer
from tests.conftest import API_KEY

REAL = "AERONEX_DATA,13622,171,1822,29.4,43.0,29.5,942.94,603.17,0,9,9,,,,,"
SPARSE = "AERONEX_DATA,231921,0,0,,,29.3,942.79,603.78,,,,,,,,"          # DHT and PMS missing (as in the first bench output)
H = {"X-API-Key": API_KEY}


def admin(client):
    add_user(client, "boss", "admin")
    return bearer(client, "boss")


def post_raw(client, line, device="ZONE_HITEC_90", headers=H):
    return client.post("/v1/hardware/raw", json={"device_id": device, "line": line}, headers=headers)


# ---------------------------------------------------------------------------- backend
def test_raw_feed_needs_the_gateway_key_and_a_valid_firmware_line(client):
    assert post_raw(client, REAL, headers={}).status_code == 401
    assert post_raw(client, REAL, headers={"X-API-Key": "wrong"}).status_code == 403
    assert post_raw(client, "AERONEX_DATA,1,2,3").status_code == 422                     # truncated: refused, never guessed
    assert post_raw(client, "hello world").status_code == 422
    assert post_raw(client, REAL, device="nonsense").status_code == 422
    assert post_raw(client, REAL).status_code == 202


def test_values_are_stored_exactly_and_empty_fields_stay_null(client):
    assert post_raw(client, REAL).status_code == 202 and post_raw(client, SPARSE).status_code == 202
    h = admin(client)
    rows = client.get("/api/readings", headers=h).json()["readings"]
    assert len(rows) == 2
    a, b = rows
    assert (a["uptime_ms"], a["mq135_raw"], a["mq131_raw"], a["dht_temperature"], a["humidity"]) == (13622, 171, 1822, 29.4, 43.0)
    assert (a["bmp_temperature"], a["pressure_hpa"], a["altitude_m"], a["pm1"], a["pm25"], a["pm10"]) == (29.5, 942.94, 603.17, 0.0, 9.0, 9.0)
    assert a["line"] == REAL and a["timestamp_utc"].endswith("Z")
    assert b["dht_temperature"] is None and b["humidity"] is None and b["pm25"] is None and b["mq135_raw"] == 0     # missing is null, a real 0 stays 0


def test_read_endpoints_are_officials_only(client):
    post_raw(client, REAL)
    assert client.get("/api/latest").status_code == 401
    add_user(client, "citizen", "user")
    assert client.get("/api/latest", headers=bearer(client, "citizen")).status_code == 403


def test_latest_health_stats_and_after_id(client):
    h = admin(client)
    assert client.get("/api/latest", headers=h).status_code == 404                        # nothing yet
    assert client.get("/api/health", headers=h).json()["receiver"] == "no data"
    post_raw(client, REAL); post_raw(client, SPARSE)
    latest = client.get("/api/latest", headers=h).json()
    assert latest["uptime_ms"] == 231921 and latest["age_s"] < 5
    hl = client.get("/api/health", headers=h).json()
    assert hl["receiver"] == "delivering" and hl["readings_stored"] == 2
    assert hl["receiver_port"] == 5000 and isinstance(hl["lan_ips"], list)              # tells the page where the ESP32 must connect
    st = client.get("/api/stats?minutes=10", headers=h).json()["values"]
    assert st["mq135_raw"]["n"] == 2 and st["mq135_raw"]["min"] == 0 and st["mq135_raw"]["max"] == 171
    assert st["humidity"]["n"] == 1 and st["humidity"]["mean"] == 43.0                    # the missing humidity is not averaged in as 0
    first = client.get("/api/readings", headers=h).json()["readings"][0]["id"]
    assert [r["uptime_ms"] for r in client.get(f"/api/readings?after_id={first}", headers=h).json()["readings"]] == [231921]


# ---------------------------------------------------------------------------- TCP side
def _wait(pred, secs=3.0):
    end = time.time() + secs
    while time.time() < end:
        if pred():
            return True
        time.sleep(0.02)
    return False


def test_tcp_source_handles_split_packets_batches_and_reconnects():
    src = TcpSource(port=0, host="127.0.0.1").start()
    try:
        def lines():
            out = []
            while not src.q.empty():
                out.append(src.q.get_nowait())
            return out

        c = socket.create_connection(("127.0.0.1", src.port))
        c.sendall((REAL + "\n" + SPARSE + "\n").encode())                                    # two lines in one packet
        assert _wait(lambda: src.received == 2)
        c.sendall(REAL[:20].encode()); time.sleep(0.1); c.sendall((REAL[20:] + "\r\n").encode())   # one line split across packets, CRLF
        assert _wait(lambda: src.received == 3)
        c.sendall(b"\xff\xfe garbage \n")                                                    # not UTF-8: passed on, the parser rejects it later
        assert _wait(lambda: src.received == 4)
        c.close()
        assert _wait(lambda: src.peer is None)                                               # disconnect noticed
        c2 = socket.create_connection(("127.0.0.1", src.port))                               # the node reconnects
        c2.sendall((SPARSE + "\n").encode())
        assert _wait(lambda: src.received == 5)
        got = lines()
        assert got[0] == REAL and got[1] == SPARSE and got[2] == REAL and got[4] == SPARSE
        c2.close()
    finally:
        src.close()


def test_tcp_to_backend_end_to_end(client):
    """A line sent to the TCP receiver shows up in /api/latest (the feed posts through the real app, in process)."""
    from gateway.raw_feed import RawFeed
    from gateway.hardware import parse_csv_line

    class Fake:                                           # RawFeed's HTTP session replaced by the FastAPI test client
        def post(self, url, json, headers, timeout):
            return client.post("/v1/hardware/raw", json=json, headers=headers)

    feed = RawFeed.__new__(RawFeed)
    feed.url, feed.headers, feed.device_id = "x", {"X-API-Key": API_KEY}, "ZONE_HITEC_90"
    import queue, threading
    feed.q, feed.sent, feed.failed, feed._warned, feed._session = queue.Queue(), 0, 0, 0.0, Fake()
    threading.Thread(target=feed._loop, daemon=True).start()
    src = TcpSource(port=0, host="127.0.0.1").start()
    try:
        c = socket.create_connection(("127.0.0.1", src.port))
        c.sendall((REAL + "\n").encode())
        assert _wait(lambda: src.received == 1)
        line = src.q.get(timeout=1)
        assert parse_csv_line(line) is not None
        feed.push(line)
        assert _wait(lambda: feed.sent == 1)
        h = admin(client)
        assert client.get("/api/latest", headers=h).json()["mq131_raw"] == 1822
        c.close()
    finally:
        src.close()


def test_the_hardware_page_has_an_explicit_wifi_connect_control(client):
    html = client.get("/").text
    assert 'id="wifiConnect"' in html and 'id="wifiDisconnect"' in html and 'id="wifiState"' in html and "Connect over Wi-Fi" in html
    js = client.get("/live.js").text
    assert "WIFI.enabled" in js and "/api/readings" in js                                 # nothing is polled until the official clicks Connect
