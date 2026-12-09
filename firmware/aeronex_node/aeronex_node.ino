// ==================================================
// AERONEX node firmware (ESP32-S3 N16R8)
// Sensor set: PMS7003 particulate sensor (PM1.0 / PM2.5 / PM10), MQ-131 ozone sensor, MQ-135 air-quality sensor, DHT11,
// BMP180 and a NMEA GPS module. MQ-2 and MQ-9 are NOT part of this node any more.
// Based on the hardware team's sketch (aeronex_wrong_thermistor_D0.ino). The machine-readable serial line is now
//     AERONEX_DATA,<ms>,<mq135>,<mq131>,<dht_t>,<dht_rh>,<bmp_t>,<hpa>,<alt>,<pm1>,<pm25>,<pm10>,<lat>,<lon>,<sats>,<hdop>,<kmh>
// (empty field = unavailable, never 0). The gateway still understands the old CSV_DATA lines from the previous firmware.
// NOT COMPILED OR FLASHED by the author of these changes (no Arduino toolchain was available): build it, then check the serial
// monitor shows plausible PM, ozone and GPS values before trusting them. See firmware/README.md.
// ==================================================
#include <Arduino.h>
#include <Wire.h>
#include <math.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <Adafruit_BMP085.h>
#include <DHT.h>
#include <FS.h>
#include <LittleFS.h>

// ==================================================
// AERONEX - ESP32-S3 N16R8
// ==================================================

// ---------------- PIN CONFIGURATION ----------------

#define MQ135_PIN 4
// MQ-131 ozone sensor: GPIO 5 is a DRAFT assignment (the pin the removed MQ-2 used): confirm the real wiring before trusting it.
#define MQ131_PIN 5

#define THERMISTOR_FRONT_PIN 7
#define THERMISTOR_REAR_PIN  8

#define DHT11_PIN 9
#define DHT_TYPE DHT11

#define OLED_SDA 11
#define OLED_SCL 12
#define OLED_ADDR 0x3C

#define BMP180_SDA 18
#define BMP180_SCL 17

// PMS7003 particulate sensor: its TX wire goes to PMS_RX_PIN (9600 baud, 32-byte frames, same layout as the PMS5003). Power it from 5 V, GND common, 3.3 V logic is fine.
// Optional GPS module (NMEA, 9600 baud): its TX wire goes to GPS_RX_PIN. GPIO 15/16 are free on the ESP32-S3 N16R8
// (not used by flash/PSRAM, not strapping pins).
#define PMS_RX_PIN 15
#define GPS_RX_PIN 16
#define PMS_BAUD 9600
#define GPS_BAUD 9600
const unsigned long PM_STALE_MS = 5000;     // no valid PMS frame for this long -> PM columns are printed empty
const unsigned long GPS_STALE_MS = 5000;    // no valid fix sentence for this long -> position columns are printed empty

#define SCREEN_WIDTH 128
#define SCREEN_HEIGHT 64

// ---------------- I2C BUSES ----------------

// Bus 0: OLED
// Bus 1: BMP180
TwoWire OLEDWire(0);
TwoWire BMPWire(1);

// ---------------- SENSOR OBJECTS ----------------

Adafruit_SSD1306 display(
  SCREEN_WIDTH,
  SCREEN_HEIGHT,
  &OLEDWire,
  -1
);

Adafruit_BMP085 bmp;
DHT dht(DHT11_PIN, DHT_TYPE);

HardwareSerial PMSerial(1);
HardwareSerial GPSSerial(2);

bool oledReady = false;
bool bmpReady = false;
bool filesystemReady = false;

const char *LOG_FILE = "/sensor_log_v2.csv";          // new name: the column set changed (no MQ-2 / MQ-9)

// ---------------- THERMISTOR SETTINGS ----------------

// Assumes a 10k thermistor and 10k fixed resistor.
// Thermistor connected to 3.3V; fixed resistor to GND.
// ADC reads the junction between them.

const float SERIES_RESISTOR = 10000.0;
const float NOMINAL_RESISTANCE = 10000.0;
const float NOMINAL_TEMP_K = 298.15;
const float BETA_COEFFICIENT = 3950.0;

// ---------------- TIMERS ----------------

unsigned long lastReadTime = 0;
unsigned long lastDisplayPageTime = 0;

const unsigned long READ_INTERVAL = 2000;
const unsigned long PAGE_INTERVAL = 2500;

uint8_t displayPage = 0;
String hardwareMode = "normal";

// ---------------- SENSOR VALUES ----------------

int mq135Value = 0;
int mq131Value = 0;

float frontTemp = NAN;
float rearTemp = NAN;

float dhtTemp = NAN;
float humidity = NAN;

float bmpTemp = NAN;
float pressureHpa = NAN;
float altitudeM = NAN;

// PMS7003 (atmospheric-environment values, ug/m3) and GPS state; updated continuously by pollPms() / pollGps()
float pm1Value = NAN;
float pm25Value = NAN;
float pm10Value = NAN;
unsigned long pmLastMs = 0;                 // millis() of the last frame with a valid checksum; 0 = none yet
uint8_t pmsBuf[32];
uint8_t pmsIdx = 0;

double gpsLat = NAN;
double gpsLon = NAN;
float gpsSpeedKmh = NAN;
float gpsHdop = NAN;
int gpsSats = -1;                           // -1 = never reported
unsigned long gpsFixMs = 0;                 // millis() of the last RMC sentence with status A (valid fix); 0 = none yet
unsigned long gpsGgaMs = 0;                 // millis() of the last GGA sentence (carries satellites + HDOP)
char nmeaBuf[120];
uint8_t nmeaLen = 0;

bool pmFresh() { return pmLastMs != 0 && millis() - pmLastMs < PM_STALE_MS; }
bool gpsFresh() { return gpsFixMs != 0 && millis() - gpsFixMs < GPS_STALE_MS && !isnan(gpsLat) && !isnan(gpsLon); }

// ==================================================
// PMS7003 FRAME PARSER (same 32-byte layout as the PMS5003: 32 bytes: 0x42 0x4D, length 28, 13 big-endian words, checksum = sum of the first 30 bytes)
// ==================================================

void pollPms() {
  while (PMSerial.available()) {
    uint8_t b = PMSerial.read();
    pmsBuf[pmsIdx++] = b;

    if (pmsIdx == 1 && b != 0x42) {
      pmsIdx = 0;
    } else if (pmsIdx == 2 && b != 0x4D) {
      if (b == 0x42) {                      // the second byte may itself start a frame
        pmsBuf[0] = 0x42;
        pmsIdx = 1;
      } else {
        pmsIdx = 0;
      }
    } else if (pmsIdx == 32) {
      pmsIdx = 0;
      uint16_t sum = 0;
      for (int i = 0; i < 30; i++) sum += pmsBuf[i];
      uint16_t checksum = ((uint16_t)pmsBuf[30] << 8) | pmsBuf[31];
      uint16_t frameLen = ((uint16_t)pmsBuf[2] << 8) | pmsBuf[3];
      if (sum == checksum && frameLen == 28) {
        pm1Value = ((uint16_t)pmsBuf[10] << 8) | pmsBuf[11];    // PM1.0  atmospheric
        pm25Value = ((uint16_t)pmsBuf[12] << 8) | pmsBuf[13];   // PM2.5  atmospheric
        pm10Value = ((uint16_t)pmsBuf[14] << 8) | pmsBuf[15];   // PM10   atmospheric
        pmLastMs = millis();
      }
    }
  }
}

// ==================================================
// NMEA GPS PARSER (RMC for the fix / position / speed, GGA for satellites / HDOP)
// ==================================================

double nmeaToDegrees(const char *value, const char *hemisphere) {
  if (value[0] == 0 || hemisphere[0] == 0) return NAN;
  double raw = atof(value);                 // ddmm.mmmm (lat) or dddmm.mmmm (lon)
  double degrees = floor(raw / 100.0);
  double result = degrees + (raw - degrees * 100.0) / 60.0;
  if (hemisphere[0] == 'S' || hemisphere[0] == 'W') result = -result;
  return result;
}

void handleNmea(char *line) {
  if (line[0] != '$') return;
  char *star = strchr(line, '*');
  if (!star) return;
  uint8_t calc = 0;
  for (char *p = line + 1; p < star; p++) calc ^= (uint8_t)*p;
  if (calc != (uint8_t)strtol(star + 1, NULL, 16)) return;      // corrupted sentence: ignore it
  *star = 0;

  char *f[20];                              // comma-separated fields; empty fields stay empty strings
  int n = 0;
  f[n++] = line;
  for (char *p = line; *p && n < 20; p++) {
    if (*p == ',') {
      *p = 0;
      f[n++] = p + 1;
    }
  }
  if (strlen(f[0]) < 6) return;

  if (strcmp(f[0] + 3, "RMC") == 0 && n >= 8) {
    if (f[2][0] == 'A') {                   // A = valid fix, V = void
      double la = nmeaToDegrees(f[3], f[4]);
      double lo = nmeaToDegrees(f[5], f[6]);
      if (!isnan(la) && !isnan(lo)) {
        gpsLat = la;
        gpsLon = lo;
        gpsSpeedKmh = atof(f[7]) * 1.852;   // knots -> km/h
        gpsFixMs = millis();
      }
    }
  } else if (strcmp(f[0] + 3, "GGA") == 0 && n >= 9) {
    gpsSats = atoi(f[7]);
    gpsHdop = f[8][0] ? atof(f[8]) : NAN;
    gpsGgaMs = millis();
  }
}

void pollGps() {
  while (GPSSerial.available()) {
    char c = GPSSerial.read();
    if (c == '$') {
      nmeaLen = 0;
    }
    if (c == '\n' || c == '\r') {
      if (nmeaLen > 6) {
        nmeaBuf[nmeaLen] = 0;
        handleNmea(nmeaBuf);
      }
      nmeaLen = 0;
      continue;
    }
    if (nmeaLen < sizeof(nmeaBuf) - 1) {
      nmeaBuf[nmeaLen++] = c;
    } else {
      nmeaLen = 0;                          // overlong line: noise, start over
    }
  }
}

// ==================================================
// THERMISTOR READING
// ==================================================

float readThermistorC(int pin) {
  int adc = analogRead(pin);

  if (adc <= 0 || adc >= 4095) {
    return NAN;
  }

  // Divider assumed:
  // 3.3V -> thermistor -> ADC -> fixed resistor -> GND

  float resistance =
      SERIES_RESISTOR * ((4095.0 / adc) - 1.0);

  if (resistance <= 0) {
    return NAN;
  }

  float steinhart =
      resistance / NOMINAL_RESISTANCE;

  steinhart = log(steinhart);
  steinhart /= BETA_COEFFICIENT;
  steinhart += 1.0 / NOMINAL_TEMP_K;
  steinhart = 1.0 / steinhart;

  return steinhart - 273.15;
}

// ==================================================
// SERIAL OUTPUT HELPERS
// ==================================================

void printTemperature(const char *label, float value) {
  Serial.print(label);

  if (isnan(value)) {
    Serial.println("Invalid / unavailable");
  } else {
    Serial.print(value, 2);
    Serial.println(" C");
  }
}

void writeCsvFloat(File &file, float value, int decimals = 2) {
  if (isnan(value)) {
    return;
  }

  file.print(value, decimals);
}

void initializeCsvLog() {
  if (!LittleFS.begin(true)) {
    Serial.println("ERROR: LittleFS initialization failed.");
    return;
  }

  filesystemReady = true;

  File logFile = LittleFS.open(LOG_FILE, FILE_APPEND);

  if (!logFile) {
    Serial.println("ERROR: Could not open the sensor log.");
    filesystemReady = false;
    return;
  }

  if (logFile.size() == 0) {
    logFile.println(
      "timestamp_ms,mq135_raw_adc,mq131_raw_adc,"
      "dht11_temperature_c,dht11_humidity_percent,bmp180_temperature_c,"
      "pressure_hpa,altitude_m"
    );
  }

  logFile.close();
  Serial.println("CSV logging enabled: /sensor_log_v2.csv");
}

void logSensorValuesToCsv() {
  if (!filesystemReady) {
    return;
  }

  File logFile = LittleFS.open(LOG_FILE, FILE_APPEND);

  if (!logFile) {
    Serial.println("ERROR: Could not append to the sensor log.");
    return;
  }

  logFile.print(millis());
  logFile.print(',');
  logFile.print(mq135Value);
  logFile.print(',');
  logFile.print(mq131Value);
  logFile.print(',');
  writeCsvFloat(logFile, dhtTemp);
  logFile.print(',');
  writeCsvFloat(logFile, humidity);
  logFile.print(',');
  writeCsvFloat(logFile, bmpTemp);
  logFile.print(',');
  writeCsvFloat(logFile, pressureHpa);
  logFile.print(',');
  writeCsvFloat(logFile, altitudeM);
  logFile.println();
  logFile.close();
}

void printSerialCsvFloat(float value, int decimals = 2) {
  if (!isnan(value)) {
    Serial.print(value, decimals);
  }
}

void printSerialCsvRow() {
  // AERONEX_DATA,<ms>,<mq135>,<mq131>,<dht_t>,<dht_rh>,<bmp_t>,<hpa>,<alt>,<pm1>,<pm25>,<pm10>,<lat>,<lon>,<sats>,<hdop>,<kmh>
  Serial.print("AERONEX_DATA,");
  Serial.print(millis());
  Serial.print(',');
  Serial.print(mq135Value);
  Serial.print(',');
  Serial.print(mq131Value);
  Serial.print(',');
  printSerialCsvFloat(dhtTemp);
  Serial.print(',');
  printSerialCsvFloat(humidity);
  Serial.print(',');
  printSerialCsvFloat(bmpTemp);
  Serial.print(',');
  printSerialCsvFloat(pressureHpa);
  Serial.print(',');
  printSerialCsvFloat(altitudeM);

  // PMS7003 and GPS: empty = unavailable (no valid frame / no fix in the last 5 s), never 0
  bool pm = pmFresh();
  bool fix = gpsFresh();
  Serial.print(',');
  if (pm) printSerialCsvFloat(pm1Value, 0);
  Serial.print(',');
  if (pm) printSerialCsvFloat(pm25Value, 0);
  Serial.print(',');
  if (pm) printSerialCsvFloat(pm10Value, 0);
  Serial.print(',');
  if (fix) Serial.print(gpsLat, 6);
  Serial.print(',');
  if (fix) Serial.print(gpsLon, 6);
  Serial.print(',');
  if (gpsGgaMs != 0 && millis() - gpsGgaMs < GPS_STALE_MS && gpsSats >= 0) Serial.print(gpsSats);
  Serial.print(',');
  if (fix && !isnan(gpsHdop)) printSerialCsvFloat(gpsHdop, 1);
  Serial.print(',');
  if (fix && !isnan(gpsSpeedKmh)) printSerialCsvFloat(gpsSpeedKmh, 1);
  Serial.println();
}

// ==================================================
// READ ALL SENSORS
// ==================================================

void readAllSensors() {
  // Gas sensor raw ADC readings
  mq135Value = analogRead(MQ135_PIN);
  mq131Value = analogRead(MQ131_PIN);

  // Thermistors
  frontTemp = readThermistorC(THERMISTOR_FRONT_PIN);
  rearTemp = readThermistorC(THERMISTOR_REAR_PIN);

  // DHT11
  dhtTemp = dht.readTemperature();
  humidity = dht.readHumidity();

  // BMP180
  if (bmpReady) {
    bmpTemp = bmp.readTemperature();
    pressureHpa = bmp.readPressure() / 100.0;
    altitudeM = bmp.readAltitude();
  }
}

// ==================================================
// SERIAL MONITOR REPORT
// ==================================================

void printSerialReport() {
  Serial.println();
  Serial.println("========================================");
  Serial.println("       AERONEX FLEET SENSOR REPORT");
  Serial.println("========================================");

  Serial.print("MQ-135 raw ADC: ");
  Serial.println(mq135Value);

  Serial.print("MQ-131 raw ADC (ozone sensor): ");
  Serial.println(mq131Value);

  Serial.println("----------------------------------------");

  printTemperature("Front thermistor: ", frontTemp);
  printTemperature("Rear thermistor:  ", rearTemp);
  printTemperature("DHT11 temperature: ", dhtTemp);

  Serial.print("DHT11 humidity: ");

  if (isnan(humidity)) {
    Serial.println("Invalid / unavailable");
  } else {
    Serial.print(humidity, 2);
    Serial.println(" %");
  }

  Serial.println("----------------------------------------");

  printTemperature("BMP180 temperature: ", bmpTemp);

  Serial.print("Pressure: ");

  if (isnan(pressureHpa)) {
    Serial.println("Unavailable");
  } else {
    Serial.print(pressureHpa, 2);
    Serial.println(" hPa");
  }

  Serial.print("Estimated altitude: ");

  if (isnan(altitudeM)) {
    Serial.println("Unavailable");
  } else {
    Serial.print(altitudeM, 2);
    Serial.println(" m");
  }

  Serial.println("----------------------------------------");

  if (pmFresh()) {
    Serial.print("PM1.0 / PM2.5 / PM10: ");
    Serial.print(pm1Value, 0);
    Serial.print(" / ");
    Serial.print(pm25Value, 0);
    Serial.print(" / ");
    Serial.print(pm10Value, 0);
    Serial.println(" ug/m3");
  } else {
    Serial.println("PMS7003: no valid data (not fitted, warming up, or wiring)");
  }

  if (gpsFresh()) {
    Serial.print("GPS: ");
    Serial.print(gpsLat, 6);
    Serial.print(", ");
    Serial.print(gpsLon, 6);
    Serial.print("  sats ");
    Serial.println(gpsSats);
  } else {
    Serial.println("GPS: no fix");
  }

  Serial.println("----------------------------------------");
}

// ==================================================
// OLED DISPLAY
// ==================================================

void drawHeader(const char *title) {
  display.clearDisplay();
  display.setTextColor(SSD1306_WHITE);
  display.setTextSize(1);
  display.setCursor(0, 0);

  display.print("AERONEX NODE");
  if (hardwareMode == "warning") {
    display.print(" !WARN");        // set by the gateway (MODE,warning) while this zone's AQI is above 300
  } else if (hardwareMode == "silent") {
    display.print(" (mute)");
  }
  display.println();
  display.println("------------------------");
  display.println(title);
  display.println();
}

void drawGasPage() {
  drawHeader("GAS SENSOR ADC");

  display.print("MQ135: ");
  display.println(mq135Value);

  display.print("MQ131: ");
  display.println(mq131Value);

  display.println();
  display.println("Raw ADC: 0-4095");
}

void drawTemperaturePage() {
  drawHeader("TEMPERATURE / HUMIDITY");

  display.print("Front: ");

  if (isnan(frontTemp)) {
    display.println("--");
  } else {
    display.print(frontTemp, 1);
    display.println(" C");
  }

  display.print("Rear:  ");

  if (isnan(rearTemp)) {
    display.println("--");
  } else {
    display.print(rearTemp, 1);
    display.println(" C");
  }

  display.print("DHT11: ");

  if (isnan(dhtTemp)) {
    display.println("--");
  } else {
    display.print(dhtTemp, 1);
    display.println(" C");
  }

  display.print("Humidity: ");

  if (isnan(humidity)) {
    display.println("--");
  } else {
    display.print(humidity, 1);
    display.println(" %");
  }
}

void drawPressurePage() {
  drawHeader("BMP180 ENVIRONMENT");

  display.print("Temperature: ");

  if (isnan(bmpTemp)) {
    display.println("--");
  } else {
    display.print(bmpTemp, 1);
    display.println(" C");
  }

  display.print("Pressure: ");

  if (isnan(pressureHpa)) {
    display.println("--");
  } else {
    display.print(pressureHpa, 1);
    display.println(" hPa");
  }

  display.print("Altitude: ");

  if (isnan(altitudeM)) {
    display.println("--");
  } else {
    display.print(altitudeM, 1);
    display.println(" m");
  }
}

void drawAirPage() {
  drawHeader("PM / GPS");

  display.print("PM1/2.5/10: ");
  if (pmFresh()) {
    display.print(pm1Value, 0);
    display.print("/");
    display.print(pm25Value, 0);
    display.print("/");
    display.println(pm10Value, 0);
  } else {
    display.println("--");
  }

  display.print("GPS: ");
  if (gpsFresh()) {
    display.print("fix, sats ");
    display.println(gpsSats);
    display.print(gpsLat, 4);
    display.print(" ");
    display.println(gpsLon, 4);
  } else {
    display.println("no fix");
  }
}

void animateLogo() {
  // Draw a compact animated AERONEX mark before the sensor pages start.
  for (int frame = 0; frame < 18; frame++) {
    display.clearDisplay();
    display.setTextColor(SSD1306_WHITE);

    // Expanding orbit around the A-shaped mark.
    int radius = 5 + frame * 2;
    display.drawCircle(64, 25, radius, SSD1306_WHITE);
    display.drawLine(54, 34, 64, 13, SSD1306_WHITE);
    display.drawLine(64, 13, 74, 34, SSD1306_WHITE);
    display.drawLine(58, 27, 70, 27, SSD1306_WHITE);

    display.setTextSize(1);
    display.setCursor(39, 43);
    display.print("AERONEX");
    display.setCursor(43, 54);
    display.print("STARTING");

    // Animate a short loading bar.
    display.drawRect(20, 3, 88, 5, SSD1306_WHITE);
    display.fillRect(22, 5, (frame * 5) % 84, 1, SSD1306_WHITE);

    display.display();
    delay(60);
  }
}
void updateOLED() {
  if (!oledReady) {
    return;
  }

  switch (displayPage) {
    case 0:
      drawGasPage();
      break;

    case 1:
      drawTemperaturePage();
      break;

    case 2:
      drawPressurePage();
      break;

    case 3:
      drawAirPage();
      break;
  }

  display.display();
}

void readHardwareCommands() {
  if (!Serial.available()) {
    return;
  }

  String command = Serial.readStringUntil('\n');
  command.trim();
  if (!command.startsWith("MODE,")) {
    return;
  }

  String requestedMode = command.substring(5);
  if (requestedMode == "normal" || requestedMode == "warning" || requestedMode == "silent") {
    hardwareMode = requestedMode;
    Serial.print("MODE_SET,");
    Serial.println(hardwareMode);
  } else {
    Serial.println("MODE_ERROR,expected normal|warning|silent");
  }
}

// ==================================================
// SETUP
// ==================================================

void setup() {
  Serial.begin(115200);
  delay(1000);

  Serial.println();
  Serial.println("Starting AERONEX...");

  // ADC configuration
  analogReadResolution(12);
  analogSetAttenuation(ADC_11db);

  pinMode(MQ135_PIN, INPUT);
  pinMode(MQ131_PIN, INPUT);

  pinMode(THERMISTOR_FRONT_PIN, INPUT);
  pinMode(THERMISTOR_REAR_PIN, INPUT);

  // Initialize independent I2C buses
  OLEDWire.begin(OLED_SDA, OLED_SCL, 100000);
  BMPWire.begin(BMP180_SDA, BMP180_SCL, 100000);

  // Initialize OLED
  oledReady = display.begin(
    SSD1306_SWITCHCAPVCC,
    OLED_ADDR,
    true,
    false
  );

  if (oledReady) {
    animateLogo();
    display.clearDisplay();
    display.setTextColor(SSD1306_WHITE);
    display.setTextSize(1);
    display.setCursor(0, 0);

    display.println("AERONEX");
    display.println();
    display.println("ESP32-S3 N16R8");
    display.println("Initializing...");
    display.display();

    Serial.println("OLED initialized.");
  } else {
    Serial.println("ERROR: OLED initialization failed.");
    Serial.println("Check wiring and I2C address.");
  }

  // Optional particulate sensor and GPS: if they are not fitted these UARTs simply stay silent and the columns stay empty
  GPSSerial.setRxBufferSize(1024);          // an NMEA burst is ~400 bytes and the OLED refresh blocks for ~100 ms
  PMSerial.begin(PMS_BAUD, SERIAL_8N1, PMS_RX_PIN, -1);
  GPSSerial.begin(GPS_BAUD, SERIAL_8N1, GPS_RX_PIN, -1);

  // Initialize DHT11
  dht.begin();

  // Initialize internal flash storage for CSV logging
  initializeCsvLog();

  // Initialize BMP180 on separate I2C bus
  bmpReady = bmp.begin(
    BMP085_ULTRAHIGHRES,
    &BMPWire
  );

  if (bmpReady) {
    Serial.println("BMP180 initialized.");
  } else {
    Serial.println("ERROR: BMP180 not detected.");
    Serial.println("Check SDA=18, SCL=17 and power.");
  }

  Serial.println("DHT11 initialized.");
  Serial.println("Setup complete.");

  delay(2000);

  lastReadTime = millis();
  lastDisplayPageTime = millis();
}

// ==================================================
// MAIN LOOP
// ==================================================

void loop() {
  unsigned long now = millis();

  readHardwareCommands();
  pollPms();
  pollGps();

  // Read sensors and print report every 2 seconds
  if (now - lastReadTime >= READ_INTERVAL) {
    lastReadTime = now;

    readAllSensors();
    printSerialReport();
    logSensorValuesToCsv();
    printSerialCsvRow();
  }

  // Rotate OLED pages every 2.5 seconds
  if (now - lastDisplayPageTime >= PAGE_INTERVAL) {
    lastDisplayPageTime = now;
    displayPage = (displayPage + 1) % 4;
  }

  updateOLED();
  delay(50);
}
