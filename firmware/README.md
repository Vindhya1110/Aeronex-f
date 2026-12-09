# firmware/ - Aeronex sensor node (ESP32-S3 N16R8)

`aeronex_node/aeronex_node.ino` is the hardware team's sketch (`aeronex_wrong_thermistor_D0.ino`) with these changes:

1. The OLED header says `AERONEX NODE` and shows the hardware mode set by the gateway (`!WARN` / `(mute)`).
2. **Current sensor set: PMS7003 particulate sensor (PM1.0 / PM2.5 / PM10), MQ-131 ozone sensor, MQ-135, DHT11, BMP180 and an NMEA GPS module.**
   **MQ-2 and MQ-9 are removed.** (No libraries are needed for the PMS7003 and GPS parsers.)
3. The machine-readable serial line is now `AERONEX_DATA` with 16 columns (see below). The gateway and this site still understand the old `CSV_DATA` lines.

> **Not compiled or flashed** (no Arduino toolchain was available). The PMS7003 and NMEA parsing code is compiled on a PC and checked against known frames
> and sentences by `tests/test_firmware_parsers.py` (valid, bad checksum, split, void fix, hemispheres, overlong lines), but the sketch as a whole has never run on
> a board. **Three pins are drafts**: MQ-131 on GPIO 5 (the pin the removed MQ-2 used), PMS7003 TX on GPIO 15 and GPS TX on GPIO 16. Confirm the real wiring,
> build it, open the serial monitor and check the PM, ozone and GPS values look right before trusting them.

## Hardware (as wired in the sketch)

| Part | Pin(s) | Notes |
|---|---|---|
| MQ-135 gas sensor | GPIO 4 (ADC) | raw 12-bit counts, 11 dB attenuation. Sent as a **gas proxy index**, never as ppm |
| MQ-131 ozone sensor | GPIO 5 (ADC) - **draft pin, confirm** | raw counts, same treatment; long preheat, needs calibration before any ozone figure |
| Thermistors (front, rear) | GPIO 7, 8 | shown on the serial report and OLED only; not in the serial line, not forwarded to the backend (the data contract has no field) |
| DHT11 | GPIO 9 | temperature + humidity |
| BMP180 | SDA 18, SCL 17 (I2C bus 1) | temperature + station pressure (hPa) |
| SSD1306 OLED | SDA 11, SCL 12 (I2C bus 0), addr 0x3C | 3 rotating pages |
| Flash log | LittleFS `/sensor_log_v2.csv` | one row per 2 s (the new gas columns; the file name changed with the columns) |
| **PMS7003** | its TX -> GPIO 15 (UART1 RX), 5 V, GND | 9600 baud, passive listening; uses the *atmospheric* PM1.0 / PM2.5 / PM10 values. Needs about 30 s after power-up for a stable reading |
| **GPS module** (optional, NMEA) | its TX -> GPIO 16 (UART2 RX), 3.3 V or 5 V per module, GND | 9600 baud; RMC (fix, position, speed) and GGA (satellites, HDOP) are used. A cold start can take minutes, outdoors with a clear sky |

Arduino IDE: board **ESP32S3 Dev Module**, flash 16 MB, PSRAM OPI, USB CDC on boot enabled, 115200 baud. Libraries: Adafruit GFX, Adafruit SSD1306,
Adafruit BMP085 Library, DHT sensor library (+ Adafruit Unified Sensor), ESP32 core (provides LittleFS).

## What the node sends over USB serial

Every 2 s, besides a human-readable report, one machine-readable line (empty field = unavailable, never 0):

```
AERONEX_DATA,<millis>,<mq135>,<mq131>,<dht_temp_c>,<dht_hum_pct>,<bmp_temp_c>,<pressure_hpa>,<altitude_m>,<pm1>,<pm25>,<pm10>,<lat>,<lon>,<satellites>,<hdop>,<speed_kmh>
```
PM columns are empty when no valid PMS7003 frame arrived in the last 5 s; position columns are empty when there is no valid fix in the last 5 s.
The gateway still accepts the older `CSV_DATA` lines (9 or 17 columns, with MQ-2 and MQ-9) from the previous firmware.
It accepts `MODE,normal`, `MODE,warning` or `MODE,silent` (answers `MODE_SET,<mode>`). The gateway sends `MODE,warning` while the node's zone AQI is above 300.

## How it joins the system

`gateway/serial_bridge.py` (PC or Raspberry Pi with the node on USB) reads `AERONEX_DATA` (or the older `CSV_DATA`), averages a window (default 30 s), maps it to the data contract and
POSTs it to the backend like any gateway - see `gateway/README.md`. The node then appears on **Node health** and in its zone, and takes part in
store-and-forward, de-duplication and the crash-recovery guarantees.

## What this node can and cannot contribute (read before demoing)

* **PM is real on this node.** With the PMS7003 wired, the node reports PM1.0 / PM2.5 / PM10 and joins its zone's AQI like any other node. Without it (or in the
  first seconds after power-up) the payload carries `pm = null` with the "PM sensor unavailable" flag, never an invented value.
* **The analytics rules are not changed.** The simulated fleet still carries MQ-2 / MQ-9 channels, and the source-attribution rules and ML add-on use them. The
  real node has neither sensor, so for a real node the system shows PM, MQ-131 and MQ-135 readings but makes **no gas-based source attribution** from them. This is a
  known seam, not a bug: extending the analytics to the new channels needs real data from the new sensors first.
* **MQ-131 is a raw proxy.** It does not feed AQI or any computed result and is never converted to an ozone concentration.

* **No GPS module (original firmware).** Position is "unavailable" (flag set); with the GPS fitted, a valid fix places the node by its coordinates and the zone is
  taken from them. With a fix whose HDOP is above 5 the position is stored but not trusted for placement. No fix yet = "no fix", not "no module".
  Without a GPS: a fixed node is placed in the zone named in its device ID (`ZONE_HITEC_90` -> Hitec City).
  If you know the install coordinates, pass `--lat/--lon` to the bridge (reported as a surveyed position).
* **No clock.** Timestamps are the PC's UTC clock when each window closes. (In the demo, the simulated fleet runs on a simulated December clock, so the
  node's real-time readings are stored but not time-aligned with the scripted story; in a real deployment everything shares the real clock.)
* **MQ sensors need warm-up** (the bridge marks packets `warmup` for the first 300 s after the node boots; a proper burn-in is 24-48 h) and are uncalibrated.
* Known firmware notes: the thermistor formula assumes a 3.3 V reference while the ADC at 11 dB saturates near 3.1 V (a few percent of error); the
  `hardwareMode` variable has no actuator (buzzer/LED) yet, only the OLED header marker.
