"""The firmware's PMS7003 and NMEA parsers, compiled on the PC with a tiny Arduino mock and fed known frames and sentences.

The whole sketch cannot be built here (no Arduino toolchain), but its two parsers are plain C++: this extracts them straight from
firmware/aeronex_node/aeronex_node.ino so the test always checks the code that would be flashed. Skipped when no g++ is installed."""
from __future__ import annotations

import re
import shutil
import subprocess
from pathlib import Path

import pytest

INO = Path(__file__).resolve().parent.parent / "firmware" / "aeronex_node" / "aeronex_node.ino"
GXX = shutil.which("g++") or next((p for p in (r"C:\msys64\ucrt64\bin\g++.exe", r"C:\msys64\mingw64\bin\g++.exe") if Path(p).exists()), None)

HARNESS = r'''
#include <cstdio>
#include <cstdint>
#include <cstring>
#include <cstdlib>
#include <cmath>
#include <deque>
#include <string>
#include <vector>
using std::isnan;
unsigned long g_now = 100000;
unsigned long millis() { return g_now; }
struct FakeSerial { std::deque<uint8_t> q; int available() { return (int)q.size(); } int read() { int v = q.front(); q.pop_front(); return v; }
  void feed(const std::vector<uint8_t>& v) { for (auto b : v) q.push_back(b); } void feedS(const char* s) { for (; *s; ++s) q.push_back((uint8_t)*s); } };
FakeSerial PMSerial, GPSSerial;
@CONSTS@
@CODE@
static uint8_t xorsum(const char* s) { uint8_t c = 0; for (; *s; ++s) c ^= (uint8_t)*s; return c; }
static std::string nmea(const std::string& body) { char buf[200]; snprintf(buf, sizeof buf, "$%s*%02X\r\n", body.c_str(), xorsum(body.c_str())); return buf; }
static std::vector<uint8_t> pmsFrame(uint16_t pm1, uint16_t pm25, uint16_t pm10, bool goodSum = true) {
  std::vector<uint8_t> f(32, 0); f[0] = 0x42; f[1] = 0x4D; f[2] = 0; f[3] = 28;
  auto w = [&](int i, uint16_t v) { f[i] = v >> 8; f[i + 1] = v & 255; };
  w(4, 1); w(6, 2); w(8, 3); w(10, pm1); w(12, pm25); w(14, pm10);
  uint16_t s = 0; for (int i = 0; i < 30; i++) s += f[i]; if (!goodSum) s += 1; w(30, s); return f; }
int fails = 0;
#define CHECK(c) do { if (!(c)) { printf("FAIL line %d: %s\n", __LINE__, #c); fails++; } } while (0)
int main() {
  CHECK(!pmFresh());
  PMSerial.feed({0x00, 0x13, 0x42, 0x42});
  PMSerial.feed(pmsFrame(12, 48, 90)); pollPms();
  CHECK(pmFresh() && pm1Value == 12 && pm25Value == 48 && pm10Value == 90);
  g_now += 1000; PMSerial.feed(pmsFrame(1, 2, 3, false)); pollPms(); CHECK(pm25Value == 48);
  PMSerial.feed(pmsFrame(5, 6, 7)); pollPms(); CHECK(pm25Value == 6);
  g_now += 6000; CHECK(!pmFresh());
  auto f = pmsFrame(9, 10, 11); PMSerial.feed(std::vector<uint8_t>(f.begin(), f.begin() + 13)); pollPms(); PMSerial.feed(std::vector<uint8_t>(f.begin() + 13, f.end())); pollPms();
  CHECK(pmFresh() && pm25Value == 10);
  CHECK(!gpsFresh());
  GPSSerial.feedS(nmea("GNGGA,123519,1726.610000,N,07822.632000,E,1,08,1.2,541.0,M,-76.0,M,,").c_str()); pollGps();
  CHECK(gpsSats == 8 && fabs(gpsHdop - 1.2) < 1e-6 && !gpsFresh());
  GPSSerial.feedS(nmea("GNRMC,123519,A,1726.610000,N,07822.632000,E,010.0,084.4,230394,003.1,W").c_str()); pollGps();
  CHECK(gpsFresh() && fabs(gpsLat - (17 + 26.61 / 60)) < 1e-9 && fabs(gpsLon - (78 + 22.632 / 60)) < 1e-9);
  CHECK(fabs(gpsSpeedKmh - 18.52) < 1e-6);
  g_now += 6000; GPSSerial.feedS(nmea("GNRMC,123520,V,,,,,,,230394,,").c_str()); pollGps(); CHECK(!gpsFresh());
  GPSSerial.feedS("$GNRMC,123521,A,1700.000000,N,07800.000000,E,0.0,0.0,230394,,*00\r\n"); pollGps(); CHECK(!gpsFresh());
  GPSSerial.feedS(nmea("GPRMC,123522,A,3351.000000,S,15112.000000,W,0.0,0.0,230394,,").c_str()); pollGps();
  CHECK(gpsFresh() && gpsLat < 0 && gpsLon < 0);
  std::string junk(300, 'x'); GPSSerial.feedS(("$" + junk + "\r\n").c_str()); pollGps();
  std::string s = nmea("GNGGA,1,1726.61,N,07822.63,E,1,07,0.9,500.0,M,0,M,,"); GPSSerial.feedS(s.substr(0, 20).c_str()); pollGps(); CHECK(gpsSats == 8);
  GPSSerial.feedS(s.substr(20).c_str()); pollGps(); CHECK(gpsSats == 7);
  printf(fails ? "FIRMWARE PARSER: %d FAILURES\n" : "FIRMWARE PARSER: all checks passed\n", fails);
  return fails != 0;
}
'''


def _sketch_parts() -> tuple[str, str]:
    ino = INO.read_text(encoding="utf-8")
    a = ino.index("// PMS7003 (atmospheric-environment values")
    b = ino.rfind("// ====", 0, ino.index("// THERMISTOR READING"))
    consts = re.search(r"const unsigned long PM_STALE_MS.*\n.*GPS_STALE_MS.*\n", ino).group(0)
    return consts, ino[a:b]


@pytest.mark.skipif(GXX is None, reason="no g++ available to compile the parsers")
def test_firmware_pms7003_and_nmea_parsers_pass_known_frames(tmp_path):
    consts, code = _sketch_parts()
    src = HARNESS.replace("@CONSTS@", consts).replace("@CODE@", code)
    cpp, exe = tmp_path / "parsers.cpp", tmp_path / "parsers.exe"
    cpp.write_text(src, encoding="utf-8")
    build = subprocess.run([GXX, "-std=c++17", "-Wall", "-o", str(exe), str(cpp)], capture_output=True, text=True)
    assert build.returncode == 0, build.stderr[-2000:]
    run = subprocess.run([str(exe)], capture_output=True, text=True)
    assert run.returncode == 0 and "all checks passed" in run.stdout, run.stdout + run.stderr


def test_firmware_has_the_current_sensor_set_and_the_new_serial_line():
    ino = INO.read_text(encoding="utf-8")
    code = re.sub(r"//.*", "", ino)                                       # ignore comments
    assert "MQ2_PIN" not in code and "MQ9_PIN" not in code and "mq2Value" not in code and "mq9Value" not in code      # MQ-2 / MQ-9 are gone
    assert "MQ131_PIN" in code and "mq131Value" in code and 'Serial.print("AERONEX_DATA,")' in code
    assert "PMS7003" in ino and "CSV_DATA" not in code                    # the old line is no longer printed
