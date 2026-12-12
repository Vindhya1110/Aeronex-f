/* Aeronex live layer
   1. ESP32 hardware readings over USB (Web Serial). Always visible: panel + sticky dock, and kept in localStorage.
   2. Open-Meteo air quality + weather as a clearly labelled reference feed (no API key).
   3. Leaflet map of the active city's zones plus the hardware node (offline SVG fallback if Leaflet can't load). */
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const AX = (window.Aeronex = window.Aeronex || {});

  /* ---------- config ---------- */
  const CITY = window.AERONEX_CITY;                                   // city.js: Live AQI areas, node, map centre ... of the city this system runs in (shared/cities.py)
  const NODE = { id: CITY.node.id, lat: CITY.node.lat, lon: CITY.node.lon };
  const ZONES = CITY.zones;
  const WARM_MS = 120000;                     // MQ heaters: treat first 2 min of board uptime as warm-up
  const KEY = "aeronex.hw.v2";                 // v2: the row layout changed (MQ-2 / MQ-9 removed, MQ-131 added), so old saved rows are not reused
  const HEADER = ["timestamp_ms", "mq135_raw_adc", "mq131_raw_adc", "dht11_temperature_c", "dht11_humidity_percent", "bmp180_temperature_c", "pressure_hpa", "altitude_m"];
  // The current firmware prints AERONEX_DATA with 16 columns (the 8 above + PMS7003 PM1/2.5/10 + GPS). The previous firmware's CSV_DATA lines (9 or 17
  // columns, with MQ-2 and MQ-9) are still accepted: their MQ-2 / MQ-9 values are dropped, MQ-131 stays empty.
  const HEADER_EXT = [...HEADER, "pm1_ugm3", "pm25_ugm3", "pm10_ugm3", "gps_lat", "gps_lon", "gps_satellites", "gps_hdop", "gps_speed_kmh"];
  // row = [receivedAt, ms, mq135, mq131, temp, hum, bmpT, pressure, altitude, pm1, pm25, pm10, lat, lon, sats, hdop, kmh, extFlag]; f.i is the CSV index so row index = f.i + 1
  const cell = (r, f) => (r && r[f.i + 1] != null ? r[f.i + 1] : null);
  const hasExt = (r) => !!r && r[r.length - 1] === true;       // set by handleLine for an extended (17-column) line
  const FIELDS = [
    { k: "mq135", i: 1, n: "MQ-135 air quality", u: "ADC", d: 0, gas: 1, s: "MQ-135" },
    { k: "mq131", i: 2, n: "MQ-131 ozone", u: "ADC", d: 0, gas: 1, s: "MQ-131" },
    { k: "temp", i: 3, n: "DHT11 temperature", u: "°C", d: 1, s: "Temp" },
    { k: "hum", i: 4, n: "DHT11 humidity", u: "%", d: 0, s: "RH" },
    { k: "bmpt", i: 5, n: "BMP temperature", u: "°C", d: 1, s: "BMP" },
    { k: "pres", i: 6, n: "Pressure", u: "hPa", d: 1, s: "Press" },
    { k: "alt", i: 7, n: "Altitude (from pressure)", u: "m", d: 0, s: "Alt" },
    // PMS7003 particulate sensor and GPS: shown only once the node reports them
    { k: "pm1", i: 8, n: "PM1.0 (PMS7003)", u: "µg/m³", d: 0, s: "PM1", ext: 1 },
    { k: "pm25", i: 9, n: "PM2.5 (PMS7003)", u: "µg/m³", d: 0, s: "PM2.5", ext: 1 },
    { k: "pm10", i: 10, n: "PM10 (PMS7003)", u: "µg/m³", d: 0, s: "PM10", ext: 1 },
    { k: "lat", i: 11, n: "GPS latitude", u: "°", d: 5, s: "Lat", ext: 1 },
    { k: "lon", i: 12, n: "GPS longitude", u: "°", d: 5, s: "Lon", ext: 1 },
    { k: "sats", i: 13, n: "GPS satellites", u: "", d: 0, s: "Sats", ext: 1 },
    { k: "hdop", i: 14, n: "GPS HDOP (lower is better)", u: "", d: 1, s: "HDOP", ext: 1 },
    { k: "kmh", i: 15, n: "GPS speed", u: "km/h", d: 1, s: "Speed", ext: 1 },
  ];
  const LOCF = ["lat", "lon"];                              // the two location cards: bound to the browser location (see "location from the browser" below)
  const NOCARD = ["sats", "hdop", "kmh"];                   // columns the firmware line still carries, but with no card: a browser gives no satellites / HDOP, and speed is not shown
  const GAS = FIELDS.filter((f) => f.gas);
  const HELP = {
    normal: "Normal: values only, no alerts.",
    warning: "Warning: banner and beep when a gas sensor reaches the alert level.",
    silent: "Silent: values only, alerts and sound muted.",
  };

  /* ---------- CPCB AQI from PM (reference feed only; never from MQ proxies) ---------- */
  // Same bands as worker/aqi.py: (conc_lo, conc_hi, aqi_lo, aqi_hi) in µg/m³, exactly as CPCB publishes them (PM2.5 "31-60" <-> AQI "51-100").
  // The open top bands ("250+", "430+") need an upper anchor for the interpolation: ASSUMED 500 / 600, capped at 500 beyond that.
  const BP = {
    pm25: [[0, 30, 0, 50], [31, 60, 51, 100], [61, 90, 101, 200], [91, 120, 201, 300], [121, 250, 301, 400], [251, 500, 401, 500]],
    pm10: [[0, 50, 0, 50], [51, 100, 51, 100], [101, 250, 101, 200], [251, 350, 201, 300], [351, 430, 301, 400], [431, 600, 401, 500]],
  };
  // Ip = (IHi - ILo) / (BPHi - BPLo) * (Cp - BPLo) + ILo ; missing / NaN / negative -> null (never 0 or 500)
  const sub = (v, kind) => {
    if (v == null || Number.isNaN(v) || v < 0) return null;
    for (const [lo, hi, ilo, ihi] of BP[kind]) if (v <= hi) return Math.round(ilo + Math.max(0, v - lo) * (ihi - ilo) / (hi - lo));
    return 500;
  };
  const CATS = [
    { max: 50, name: "Good", c: "#00b050" }, { max: 100, name: "Satisfactory", c: "#92d050" },
    { max: 200, name: "Moderate", c: "#ffc000" }, { max: 300, name: "Poor", c: "#ff7c00" },
    { max: 400, name: "Very Poor", c: "#ff0000" }, { max: 9999, name: "Severe", c: "#a00000" },
  ];
  const cpcb = (v) => CATS.find((x) => v <= x.max) || CATS[5];
  const WX = (c) => c === 0 ? "Clear" : c <= 3 ? "Partly cloudy" : c <= 48 ? "Fog" : c <= 57 ? "Drizzle" : c <= 67 ? "Rain" : c <= 77 ? "Snow" : c <= 82 ? "Showers" : c >= 95 ? "Thunderstorm" : "Cloudy";

  /* ---------- helpers ---------- */
  const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (x, d) => (x == null || Number.isNaN(x) ? "--" : Number(x).toFixed(d));
  const med = (a) => { const s = a.filter((v) => v != null).sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
  const ago = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 90 ? s + " s" : s < 5400 ? Math.round(s / 60) + " min" : Math.round(s / 3600) + " h"; };
  const clamp = (v) => Math.max(0, Math.min(4095, v));

  const getJson = (u) => fetch(u).then((r) => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); });
  const aqiFrom = (p25, p10) => { const a = sub(p25, "pm25"), b = sub(p10, "pm10"); return a == null && b == null ? null : Math.max(a || 0, b || 0); };
  AX.util = { aqiFrom, cpcb, num, esc, WX, getJson, ZONES, NODE, sub };

  /* ---------- state (restored from the last session so readings never disappear) ---------- */
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || "{}"); } catch { saved = {}; }
  let rows = Array.isArray(saved.rows) ? saved.rows : [];
  let mode = HELP[saved.mode] ? saved.mode : "normal";
  let portInfo = saved.portInfo || null;
  let port = null, reader = null, writer = null, connected = false, opening = false, keepReading = false, userClosed = false;
  let lastSave = 0, lastBeep = 0, audio = null, nSinceDraw = 0;
  const WIFI = { on: false, enabled: !!saved.wifi, lastId: 0, busy: false, health: null, healthAt: 0 };       // readings delivered by the Wi-Fi receiver, polled from the backend (see "Wi-Fi feed")
  const last = () => (rows.length ? rows[rows.length - 1] : null);

  /* ---------- server upload: browser storage is only a cache; a signed-in official also saves readings to the backend ---------- */
  const UP = { id: CITY.node.upload_id, everyMs: 30000, max: 1500, maxAgeMs: 6.5 * 3600 * 1000 };   // device numbers 90+ are for hardware (docs/device_ids.md)
  let pending = [], upBusy = false, upLast = null;
  const isOfficial = () => !!(AX.me && AX.me() && AX.me().role === "admin");
  const setSync = (cls, text) => { const el = $("#hwSync"); if (el) { el.className = "hw-sync " + cls; el.textContent = text; } };
  function paintSync(extra) {
    if (extra) { setSync(extra[0], extra[1]); return; }
    if (!connected && !pending.length && !upLast) {
      setSync("", isOfficial() ? "Signed in as an official: readings from a connected board are saved to the server as " + UP.id + "."
                               : "Readings are cached in this browser. Sign in as an official to also save them to the server.");
      return;
    }
    if (!isOfficial()) setSync("warn", "Not saved to the server: sign in with an official account (" + pending.length + " reading" + (pending.length === 1 ? "" : "s") + " waiting in this page).");
    else if (pending.length > 40) setSync("warn", "Server: " + pending.length + " readings waiting to be saved" + (upLast ? " (last saved " + upLast.toLocaleTimeString() + ")" : "") + ".");
    else setSync("ok", "Saved to the server as " + UP.id + (upLast ? ", last at " + upLast.toLocaleTimeString() : ", waiting for the first 30 s window") + ".");
  }
  async function upload(final) {
    const cut = Date.now() - UP.maxAgeMs;
    pending = pending.filter((p) => p.t >= cut);                       // the server refuses very old readings rather than invent a time
    if (!pending.length) { paintSync(); return; }
    if (!isOfficial()) { paintSync(); return; }
    if (upBusy) return;
    upBusy = true;
    const batch = pending.slice(0, UP.max);
    try {
      const r = await fetch("/v1/hardware/readings", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ device_id: UP.id, readings: batch, flush: !!final || !connected }) });
      const j = await r.json().catch(() => ({}));
      if (r.status === 202) {
        pending.splice(0, batch.length - (j.lines_held || 0));        // the server keeps the short tail window back: re-send it with the next batch
        if (j.packets && j.packets.length) upLast = new Date();
        paintSync();
      } else if (r.status === 401 || r.status === 403) paintSync(["warn", "Not saved to the server: this account is not an official one."]);
      else paintSync(["bad", "Server refused the readings: " + (typeof j.detail === "string" ? j.detail : "HTTP " + r.status)]);
    } catch { paintSync(["bad", "Server not reachable: " + pending.length + " readings are kept in this page and will be retried."]); }
    finally { upBusy = false; if (pending.length > UP.max * 2) pending.splice(0, pending.length - UP.max * 2); }
  }
  setInterval(() => upload(false), UP.everyMs);
  window.addEventListener("aeronex:auth", () => upload(false));
  const thresh = () => parseFloat($("#hwThresh").value) || 2500;

  /* ---------- build static pieces ---------- */
  $("#hwGrid").innerHTML = FIELDS.filter((f) => !NOCARD.includes(f.k)).map((f) =>
    `<div class="hw-tile" id="ht_${f.k}"${f.ext && !LOCF.includes(f.k) ? " data-ext hidden" : ""}><div class="k">${f.n}</div><div class="v"><span id="hv_${f.k}">--</span> <small>${f.u}</small></div><div class="s" id="hs_${f.k}">${f.gas ? "smoothed (median of 5): --" : "&nbsp;"}</div></div>`).join("");
  $("#dockVals").innerHTML = FIELDS.filter((f) => !["bmpt", "alt", "pm1", "pm10", "lat", "lon", "sats", "hdop", "kmh"].includes(f.k)).map((f) => `<span><b>${f.s}</b> <span id="dv_${f.k}">--</span><em>${f.u}</em></span>`).join("");
  const extTiles = () => $$(".hw-tile[data-ext]");
  if (saved.baud) $("#hwBaud").value = saved.baud;
  if (saved.thresh) $("#hwThresh").value = saved.thresh;

  const hasSerial = "serial" in navigator;
  if (!hasSerial) {
    $("#hwUnsupported").hidden = false;
    $("#hwConnect").disabled = true; $("#dockConnect").disabled = true;
  }

  function save(force) {
    if (!force && Date.now() - lastSave < 5000) return;
    lastSave = Date.now();
    try { localStorage.setItem(KEY, JSON.stringify({ rows: rows.slice(-400), wifi: WIFI.enabled, mode, baud: $("#hwBaud").value, thresh: $("#hwThresh").value, portInfo })); } catch { /* storage full or blocked */ }
  }
  addEventListener("beforeunload", () => save(true));

  /* ---------- connection status ---------- */
  function status() {
    const r = last(), a = r ? Date.now() - r[0] : null;
    if (!connected && WIFI.on && a != null && a <= 10000) return { c: "live", t: "Live: ESP32 streaming over Wi-Fi", s: "LIVE" };
    if (connected) {
      if (a != null && a <= 10000) return { c: "live", t: "Live: ESP32 streaming over USB", s: "LIVE" };
      return { c: "stale", t: "Connected, waiting for data" + (a != null ? " (last reading " + ago(a) + " ago)" : ""), s: "NO DATA" };
    }
    return r ? { c: "off", t: "Board offline: showing stored reading from " + ago(a) + " ago", s: "STORED " + ago(a) } : { c: "off", t: "Not connected: no readings yet", s: "OFFLINE" };
  }
  const isLive = () => status().c === "live";
  const setMsg = (t) => { $("#hwMsg").textContent = t || ""; };

  function setControls() {
    $("#hwConnect").disabled = connected || !hasSerial; $("#dockConnect").disabled = connected || !hasSerial;
    $("#dockConnect").hidden = connected;
    $("#hwDisconnect").disabled = !connected; $("#hwBaud").disabled = connected;
    $$("[data-hwmode]").forEach((b) => (b.disabled = !connected));
    window.dispatchEvent(new CustomEvent("aeronex:hwstatus", { detail: { connected } }));      // connect / disconnect, for the digital twin
  }

  /* ---------- open / read / close ---------- */
  async function openPort(p, silent) {
    if (opening || connected) return;
    opening = true; userClosed = false;
    const baud = parseInt($("#hwBaud").value, 10) || 115200;
    try {
      await p.open({ baudRate: baud });
      port = p; connected = true; keepReading = true;
      try { const i = p.getInfo(); portInfo = { usbVendorId: i.usbVendorId, usbProductId: i.usbProductId }; } catch { /* ignore */ }
      writer = p.writable.getWriter();
      setMsg(""); setControls(); renderAll(); save(true);
      readLoop();
    } catch (e) {
      if (!silent) setMsg(/open|busy|access|denied/i.test(e.message) ? "Could not open the port. Close the Arduino Serial Monitor and any Python script using it, then try again." : "Could not open the port: " + e.message);
    } finally { opening = false; }
  }
  async function connectClick() {
    if (!hasSerial) return;
    try { await openPort(await navigator.serial.requestPort(), false); }
    catch (e) { if (e.name !== "NotFoundError") setMsg("Port selection failed: " + e.message); }
  }
  async function autoConnect() {
    if (!hasSerial || connected || opening || userClosed) return;
    try {
      const ports = await navigator.serial.getPorts();
      if (!ports.length) return;
      const same = portInfo && ports.find((x) => { const i = x.getInfo(); return i.usbVendorId === portInfo.usbVendorId && i.usbProductId === portInfo.usbProductId; });
      await openPort(same || ports[0], true);
    } catch { /* ignore */ }
  }
  async function closePort() {
    userClosed = true; keepReading = false;
    try { if (reader) await reader.cancel(); } catch { /* ignore */ }
  }
  async function readLoop() {
    const dec = new TextDecoder(); let buf = "";
    while (port && port.readable && keepReading) {
      reader = port.readable.getReader();
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf("\n")) >= 0) { handleLine(buf.slice(0, i).trim()); buf = buf.slice(i + 1); }
          if (buf.length > 4000) buf = "";
        }
      } catch (e) { setMsg("Read error: " + e.message); }
      finally { reader.releaseLock(); reader = null; }
    }
    try { if (writer) { writer.releaseLock(); writer = null; } } catch { /* ignore */ }
    try { await port.close(); } catch { /* ignore */ }
    port = null; connected = false; setControls(); renderAll(); save(true);
    upload(true);                                                       // unplugged or closed: send the short last window too
    if (!userClosed) setTimeout(autoConnect, 3000);        // unplugged or reset: keep trying quietly
  }
  if (hasSerial) {
    navigator.serial.addEventListener("connect", () => setTimeout(autoConnect, 600));
    navigator.serial.addEventListener("disconnect", () => { keepReading = false; try { reader && reader.cancel(); } catch { /* ignore */ } setMsg("USB device unplugged. Showing the last stored reading."); });
  }

  function handleLine(line, opt) {
    if (!line) return;
    const at = (opt && opt.t) || Date.now();
    const lg = $("#hwLog"); lg.textContent += line + "\n";
    if (lg.textContent.length > 12000) lg.textContent = lg.textContent.slice(-8000);
    lg.scrollTop = lg.scrollHeight;
    const v3 = line.startsWith("AERONEX_DATA,"), legacy = line.startsWith("CSV_DATA,");
    if (v3 || legacy) {
      const v = line.slice(line.indexOf(",") + 1).split(",");
      if (v3 ? v.length !== HEADER_EXT.length : v.length !== 9 && v.length !== 17) return;     // a truncated line is dropped, never guessed
      let n = v.map((x) => { const f = parseFloat(x); return x.trim() === "" || Number.isNaN(f) ? null : f; });
      if (legacy) {                                                  // previous firmware: [ms, mq135, mq2, mq9, rest...] -> drop mq2/mq9, no mq131
        n = [n[0], n[1], null, ...n.slice(4)];
        while (n.length < HEADER_EXT.length) n.push(null);          // original 9-column firmware: no PM / GPS columns
      }
      const isExt = v3 || v.length === 17;
      if (isExt) {                                                   // an impossible value is not data
        for (const k of [8, 9, 10]) if (n[k] != null && (n[k] < 0 || n[k] > 1000)) n[k] = null;
        if (n[11] == null || n[12] == null || Math.abs(n[11]) > 90 || Math.abs(n[12]) > 180 || (n[11] === 0 && n[12] === 0)) { n[11] = null; n[12] = null; }
      }
      rows.push([at, ...n, isExt]);    // the last entry says "this line carried PM / GPS columns"
      if (!(opt && opt.wifi)) pending.push({ t: at, line });             // queued for the server (see upload); Wi-Fi lines already reached it through the receiver
      window.dispatchEvent(new CustomEvent("aeronex:reading", { detail: { row: rows[rows.length - 1] } }));
      if (rows.length > 20000) rows.splice(0, rows.length - 20000);
      save(false); nSinceDraw++;
      renderValues(); renderFlags(); renderStatus();
      if (nSinceDraw >= 3 || rows.length < 5) { nSinceDraw = 0; renderHeavy(); }
    } else if (line.startsWith("MODE_SET,")) {
      const m = line.split(",")[1]; if (HELP[m]) { mode = m; paintMode(); save(true); }
    }
  }

  /* ---------- modes ---------- */
  function paintMode() {
    $$("[data-hwmode]").forEach((b) => b.classList.toggle("on", b.dataset.hwmode === mode));
    $("#hwModeHelp").textContent = HELP[mode];
  }
  $$("[data-hwmode]").forEach((b) => b.addEventListener("click", async () => {
    if (!writer) { setMsg("Connect the USB port first."); return; }
    try { await writer.write(new TextEncoder().encode("MODE," + b.dataset.hwmode + "\n")); mode = b.dataset.hwmode; paintMode(); save(true); renderValues(); }
    catch (e) { setMsg("Could not send the mode: " + e.message); }
  }));
  function beep() {
    if (Date.now() - lastBeep < 3000) return; lastBeep = Date.now();
    try { audio = audio || new AudioContext(); const o = audio.createOscillator(); o.frequency.value = 880; o.connect(audio.destination); o.start(); o.stop(audio.currentTime + 0.25); } catch { /* ignore */ }
  }

  /* ---------- Wi-Fi feed: the ESP32 -> TCP receiver -> backend path; the browser only reads the backend ---------- */
  async function wifiPoll() {
    if (!WIFI.enabled || WIFI.busy || connected || !isOfficial()) return;          // only after "Connect over Wi-Fi"; a board plugged into this browser (USB) takes precedence
    WIFI.busy = true;
    try {
      const r = await fetch("/api/readings?" + (WIFI.lastId ? "after_id=" + WIFI.lastId + "&limit=200" : "since_s=120&limit=40"), { cache: "no-store" });
      if (!r.ok) { WIFI.on = false; return; }
      const j = await r.json();
      WIFI.on = j.readings.length > 0 || (WIFI.on && Date.now() - (last() ? last()[0] : 0) <= 10000);
      for (const x of j.readings) {
        WIFI.lastId = Math.max(WIFI.lastId, x.id);
        if (last() && x.t <= last()[0]) continue;                  // already in the browser cache (page reload)
        handleLine(x.line, { t: x.t, wifi: true });
      }
      if (!j.readings.length) renderStatus();
    } catch { WIFI.on = false; }
    finally { WIFI.busy = false; }
  }
  setInterval(wifiPoll, 2500);
  function paintWifi() {
    const st = $("#wifiState"), tx = $("#wifiTxt"), h = WIFI.health, r = last();
    const a = r && WIFI.on ? Date.now() - r[0] : null;
    let cls = "off", t = "Not connected";
    if (WIFI.enabled) {
      if (!isOfficial()) { cls = "stale"; t = "Sign in as an official to use Wi-Fi"; }
      else if (connected) { cls = "stale"; t = "USB board connected (USB takes precedence)"; }
      else if (a != null && a <= 10000) { cls = "live"; t = "Receiving from the ESP32 over Wi-Fi"; }
      else if (h && h.receiver === "silent") { cls = "stale"; t = "Waiting: last Wi-Fi reading " + ago((h.last_reading_age_s || 0) * 1000) + " ago"; }
      else { cls = "stale"; t = "Waiting for the ESP32 (nothing received yet)"; }
    }
    st.className = "hw-state " + cls; tx.textContent = t;
    $("#wifiConnect").disabled = WIFI.enabled; $("#wifiDisconnect").disabled = !WIFI.enabled;
    const where = h && h.lan_ips && h.lan_ips.length ? " Set the firmware's SERVER_IP to " + h.lan_ips.join(" or ") + " and SERVER_PORT to " + h.receiver_port + "." : "";
    $("#wifiHelp").innerHTML = WIFI.enabled ? "Listening through the receiver." + esc(where) : "The ESP32 sends to this computer over your Wi-Fi (2.4 GHz). Start the receiver first: <code>python tools/run_demo.py --hardware tcp</code>.";
  }
  async function wifiHealth() {
    if (!WIFI.enabled || !isOfficial()) { paintWifi(); return; }
    try { const r = await fetch("/api/health", { cache: "no-store" }); WIFI.health = r.ok ? await r.json() : null; } catch { WIFI.health = null; }
    paintWifi();
  }
  $("#wifiConnect").addEventListener("click", () => { WIFI.enabled = true; WIFI.lastId = 0; save(true); wifiHealth(); wifiPoll(); renderAll(); });
  $("#wifiDisconnect").addEventListener("click", () => { WIFI.enabled = false; WIFI.on = false; save(true); paintWifi(); renderAll(); });
  setInterval(wifiHealth, 4000);
  paintWifi();
  window.addEventListener("aeronex:auth", () => { WIFI.lastId = 0; WIFI.on = false; if (isOfficial()) { wifiPoll(); wifiHealth(); } else paintWifi(); });

  /* ---------- Part 2: derived AQI values (from the raw PM readings of Part 1) ---------- */
  const AQI_WIN_MS = 15 * 60 * 1000, AQI_MIN_N = 12, AQI_STALE_MS = 3 * 60 * 1000;
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  function renderAqi() {
    const box = $("#hwAqi"); if (!box) return;
    const now = Date.now(), f25 = FIELDS.find((f) => f.k === "pm25"), f10 = FIELDS.find((f) => f.k === "pm10");
    const recent = rows.filter((x) => now - x[0] <= AQI_WIN_MS);
    const v25 = recent.map((x) => cell(x, f25)).filter((v) => v != null && Number.isFinite(v) && v >= 0);
    const v10 = recent.map((x) => cell(x, f10)).filter((v) => v != null && Number.isFinite(v) && v >= 0);
    const newest = rows.length ? now - last()[0] : Infinity;
    const enough = v25.length >= AQI_MIN_N && newest <= AQI_STALE_MS;
    const tile = (name, big, unit, sub2, color) => `<div class="hw-tile aqi-tile"${color ? ` style="--c:${color}"` : ""}><div class="k">${name}</div><div class="v"><span>${big}</span> <small>${unit}</small></div><div class="s">${sub2}</div></div>`;
    if (!enough) {
      const why = !rows.length || !hasExt(last()) ? "The node has not reported PM2.5 / PM10 yet (connect a PMS7003 board)." : newest > AQI_STALE_MS ? "The last reading is older than 3 minutes, so it is not treated as current." : `Collecting readings: ${v25.length} of ${AQI_MIN_N} needed in the last 15 minutes.`;
      box.innerHTML = tile("PM2.5 sub-index", "--", "", "no value yet") + tile("PM10 sub-index", "--", "", "no value yet") + tile("Provisional particulate indicator", "--", "", esc(why));
      return;
    }
    const a25 = mean(v25), a10 = v10.length >= AQI_MIN_N ? mean(v10) : null;
    const s25 = sub(a25, "pm25"), s10 = a10 == null ? null : sub(a10, "pm10");
    const dom = s10 != null && s10 > s25 ? "PM10" : "PM2.5", top = Math.max(s25, s10 || 0), c = cpcb(top);
    const spanMin = Math.round((recent[recent.length - 1][0] - recent[0][0]) / 60000);
    const col = (v) => (v == null ? null : cpcb(v).c);
    box.innerHTML =
      tile("PM2.5 sub-index", s25, "/ 500", `${cpcb(s25).name} &middot; from ${num(a25, 1)} µg/m³ (mean of ${v25.length} readings)`, col(s25)) +
      tile("PM10 sub-index", s10 == null ? "--" : s10, s10 == null ? "" : "/ 500", s10 == null ? "no PM10 average yet" : `${cpcb(s10).name} &middot; from ${num(a10, 1)} µg/m³ (mean of ${v10.length} readings)`, col(s10)) +
      tile("Provisional particulate indicator", top, "/ 500", `<b>${c.name}</b> &middot; set by ${dom} &middot; averaged over the last ${Math.max(1, spanMin)} min`, c.c);
  }
  setInterval(renderAqi, 5000);

  /* ---------- location from the browser (Geolocation API), not from a GPS module ----------
     Latitude / longitude describe the device running the browser (a laptop is not the ESP32 node).
     Asked once per session when an official opens this page (Chrome shows its own permission pop-up); never on every refresh; nothing is sent to the server. */
  const LOC = { state: "idle", lat: null, lon: null, acc: null, at: null, id: null };
  const LOC_TXT = { idle: "Location permission required", asking: "Waiting for your permission", active: "Location active", denied: "Location permission denied", unavailable: "Location unavailable", timeout: "Location timed out, still trying", unsupported: "Location not supported by this browser", insecure: "Location needs HTTPS (or localhost)" };
  function paintLoc() {
    const act = LOC.state === "active" && LOC.lat != null;
    const set = (k, t, sub) => { const v = $("#hv_" + k), sb = $("#hs_" + k); if (v) v.textContent = t; if (sb && sub != null) sb.innerHTML = sub; };
    set("lat", act ? LOC.lat.toFixed(6) : "--", act && LOC.acc != null ? "±" + Math.round(LOC.acc) + " m" + (LOC.acc > 1000 ? " (approximate: Wi-Fi / network based)" : "") : "from this browser");
    set("lon", act ? LOC.lon.toFixed(6) : "--", "from this browser");
    const chip = $("#locChip"), meta = $("#locMeta"), btn = $("#locBtn");
    if (chip) {
      chip.textContent = LOC_TXT[LOC.state]; chip.className = "flag " + (LOC.state === "active" ? "ok" : LOC.state === "asking" || LOC.state === "idle" ? "" : "warn");
      meta.textContent = act ? "Last update " + new Date(LOC.at).toLocaleTimeString() : "";
      btn.hidden = LOC.state === "active" || LOC.state === "asking" || LOC.state === "unsupported" || LOC.state === "insecure";
      btn.textContent = LOC.state === "denied" ? "Try again" : "Enable location";
    }
  }
  let locLast = 0;
  function onPos(p) {
    const now = Date.now(), c = p.coords;
    LOC.state = "active"; LOC.lat = c.latitude; LOC.lon = c.longitude; LOC.acc = Number.isFinite(c.accuracy) ? c.accuracy : null;
    LOC.at = p.timestamp || now;
    if (now - locLast < 1000) return; locLast = now;                                       // at most one repaint per second
    paintLoc(); updateMapHW();
    window.dispatchEvent(new CustomEvent("aeronex:location"));
  }
  function onErr(e) {
    LOC.state = e.code === 1 ? "denied" : e.code === 3 ? (LOC.state === "active" ? "active" : "timeout") : "unavailable";
    if (e.code === 1 && LOC.id != null) { navigator.geolocation.clearWatch(LOC.id); LOC.id = null; }     // denied: stop, never nag
    paintLoc();
  }
  function startLoc() {
    if (LOC.id != null) return;
    if (!("geolocation" in navigator)) { LOC.state = "unsupported"; paintLoc(); return; }
    if (!window.isSecureContext) { LOC.state = "insecure"; paintLoc(); return; }
    LOC.state = "asking"; paintLoc();
    LOC.id = navigator.geolocation.watchPosition(onPos, onErr, { enableHighAccuracy: true, timeout: 20000, maximumAge: 10000 });
  }
  function stopLoc() {
    if (LOC.id != null) { navigator.geolocation.clearWatch(LOC.id); LOC.id = null; }
    LOC.state = "idle"; LOC.lat = LOC.lon = LOC.acc = LOC.at = null; paintLoc();
  }
  async function locAuto() {                                      // called when an official opens the Hardware page
    if (!isOfficial() || LOC.id != null) return;
    let perm = "prompt";
    try { perm = (await navigator.permissions.query({ name: "geolocation" })).state; } catch { /* no Permissions API: treat as "prompt" */ }
    if (perm === "granted") return startLoc();
    if (perm === "denied") { LOC.state = "denied"; return paintLoc(); }
    if (sessionStorage.getItem("aeronex.loc.asked")) return;     // already asked once this session: wait for the button
    sessionStorage.setItem("aeronex.loc.asked", "1"); startLoc();
  }
  $("#locBtn").addEventListener("click", startLoc);
  window.addEventListener("aeronex:view", (e) => { if (e.detail === "hardware") locAuto(); });
  window.addEventListener("aeronex:auth", () => { if (!isOfficial()) stopLoc(); else if (document.body.dataset.view === "hardware") locAuto(); });
  window.addEventListener("pagehide", () => { if (LOC.id != null) navigator.geolocation.clearWatch(LOC.id); });
  paintLoc();

  /* ---------- rendering: values, status, flags ---------- */
  function renderValues() {
    const r = last(), live = isLive(), th = thresh(), hot = [];
    const ext = hasExt(r) || rows.some((x) => hasExt(x));
    extTiles().forEach((t) => { t.hidden = !ext; });
    FIELDS.forEach((f) => {
      if (LOCF.includes(f.k) || NOCARD.includes(f.k)) return;                       // latitude, longitude, satellites, HDOP, speed: painted by paintLoc from the browser location
      const v = cell(r, f);
      $("#hv_" + f.k).textContent = num(v, f.d);
      if (f.gas) $("#hs_" + f.k).textContent = "smoothed (median of 5): " + num(med(rows.slice(-5).map((x) => cell(x, f))), 0);
      const over = live && mode === "warning" && f.gas && v != null && v >= th;
      $("#ht_" + f.k).classList.toggle("alarm", over);
      if (over) hot.push(f.s);
      const d = $("#dv_" + f.k); if (d) d.textContent = num(v, f.d);
    });
    const b = $("#hwBanner");
    if (hot.length) { b.style.display = "block"; b.textContent = "High gas reading: " + hot.join(", ") + " (alert level " + th + " ADC)"; beep(); } else b.style.display = "none";
    $("#hwDock").classList.toggle("alarm", hot.length > 0);
    renderAqi();
    updateMapHW();
  }
  function renderStatus() {
    const st = status();
    ["#hwState", "#dockState"].forEach((id) => { $(id).className = "hw-state " + st.c; });
    $("#hwStateTxt").textContent = st.t; $("#dockTxt").textContent = st.s;
    $("#hwCount").textContent = rows.length + " readings kept";
    $("#hwDownload").disabled = $("#hwClear").disabled = rows.length === 0;
  }
  function renderFlags() {
    const r = last(), fl = [];
    if (!r) fl.push(["warn", "No readings yet"]);
    else {
      const st = status();
      fl.push([st.c === "live" ? "ok" : st.c === "stale" ? "warn" : "bad", st.c === "live" ? "Fresh data" : st.c === "stale" ? "Stale data" : "Stored data, not live"]);
      if (r[1] != null && connected) fl.push(r[1] < WARM_MS ? ["warn", "MQ warm-up: " + Math.ceil((WARM_MS - r[1]) / 1000) + " s left"] : ["ok", "MQ warmed up"]);
      if (r[2] != null && (r[2] <= 0 || r[2] >= 4095)) fl.push(["bad", "MQ-135 ADC at 0 or 4095 (check wiring)"]);
      if (r[3] == null) fl.push(["warn", "MQ-131: no value (not wired, or an older firmware)"]);
      else if (r[3] <= 0 || r[3] >= 4095) fl.push(["bad", "MQ-131 ADC at 0 or 4095 (check wiring)"]);
      if (r[4] == null || r[5] == null) fl.push(["warn", "DHT11 reading missing"]);
      if (r[7] == null || r[7] < 300 || r[7] > 1100) fl.push(["warn", "BMP pressure implausible or missing"]);
      if (hasExt(r)) {
        fl.push(r[10] == null ? ["warn", "PMS7003: no valid data (warming up, wiring or not fitted)"] : ["ok", "PMS7003 reporting"]);
      } else fl.push(["", "Original firmware: no PM sensor, no MQ-131"]);
      fl.push([LOC.state === "active" ? "ok" : LOC.state === "idle" || LOC.state === "asking" ? "" : "warn", LOC_TXT[LOC.state] + " (browser)"]);
      fl.push(["", "Raw values are never modified"]);
    }
    $("#hwFlags").innerHTML = fl.map(([c, t]) => `<span class="flag ${c}">${t}</span>`).join("");
  }

  /* ---------- gas-proxy trend + source hint (proxy indices only; a trend extrapolation, NOT a validated forecast) ---------- */
  function trend(col) {
    const now = Date.now();
    const pts = rows.filter((r) => now - r[0] <= 30 * 60000 && r[1] != null && r[1] >= WARM_MS && r[col] != null);
    if (pts.length < 20) return { n: pts.length };
    const t1 = pts[pts.length - 1][0], span = (t1 - pts[0][0]) / 60000;
    if (span < 5) return { n: pts.length, span };
    const xs = pts.map((r) => (r[0] - t1) / 60000), ys = pts.map((r) => r[col]);
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length, my = ys.reduce((a, b) => a + b, 0) / ys.length;
    let sxy = 0, sxx = 0; xs.forEach((x, i) => { sxy += (x - mx) * (ys[i] - my); sxx += (x - mx) ** 2; });
    const slope = sxx ? sxy / sxx : 0;
    return { n: pts.length, span, slope, cur: med(ys.slice(-5)) };
  }
  function renderForecast() {
    const el = $("#hwFc"); let ok = 0, maxN = 0, maxSpan = 0;
    if (!isLive()) { el.innerHTML = `<p class="hw-note">The trend pauses while the board is offline, so it never projects from old data.</p>`; return; }
    const body = GAS.map((f) => {
      const t = trend(f.i + 1); maxN = Math.max(maxN, t.n || 0); maxSpan = Math.max(maxSpan, t.span || 0);
      if (t.cur == null) return `<tr><td>${f.s}</td><td colspan="3">needs about 5 min of warmed-up data</td></tr>`;
      ok++;
      const p = (h) => Math.round(clamp(t.cur + t.slope * h));
      return `<tr><td>${f.s}</td><td>${Math.round(t.cur)} / ${p(15)}</td><td>${Math.round(t.cur)} / ${p(30)}</td><td>${Math.round(t.cur)} / ${p(60)}</td></tr>`;
    }).join("");
    const conf = ok && maxN >= 120 && maxSpan >= 20 ? "Medium" : "Low";
    el.innerHTML = `<table class="hw-t"><thead><tr><th>Index (ADC)</th><th>+15 min</th><th>+30 min</th><th>+60 min</th></tr></thead><tbody>${body}</tbody></table>
      <p class="hw-note">Each cell: current value / straight-line extrapolation of the last 30 min. Reliability of this trend: <b>${ok ? conf : "none yet"}</b>${ok ? " (never High: it has not been checked against held-out measurements)" : ""}. Proxy indices, not concentrations, and not a forecast.</p>`;
  }
  function renderSource() {
    const el = $("#hwSrc"), now = Date.now();
    const recent = rows.filter((r) => r[1] != null && r[1] >= WARM_MS);
    const base = recent.filter((r) => now - r[0] > 2 * 60000 && now - r[0] <= 30 * 60000);
    if (!connected || recent.length < 5 || base.length < 20) {
      el.innerHTML = `<b>Insufficient evidence.</b> Needs a warmed-up live stream and at least a few minutes of baseline.`; return;
    }
    const rise = {};
    GAS.forEach((f) => { const b = med(base.map((r) => r[f.i + 1])), c = med(recent.slice(-5).map((r) => r[f.i + 1])); rise[f.k] = c != null && b != null && c - b >= Math.max(150, 0.2 * b); });
    let txt;
    if (rise.mq131 && rise.mq135) txt = "<b>Both gas proxies are above baseline</b> (MQ-131 and MQ-135 rose together): a general air-quality change.";
    else if (rise.mq131) txt = "<b>Ozone-sensitive proxy (MQ-131) is above baseline.</b>";
    else if (rise.mq135) txt = "<b>Air-quality proxy (MQ-135) is above baseline.</b>";
    else txt = "<b>No elevated gas-proxy signal</b> against the last 30 min baseline.";
    el.innerHTML = txt + `<p class="hw-note">Two MQ proxies cannot tell the pollution source apart${hasExt(last()) ? "; the PM readings are shown separately" : ". This node has no PM sensor, so dust cannot be assessed"}, and nothing here is chemical proof.</p>`;
  }

  /* ---------- chart ---------- */
  function drawChart() {
    const c = $("#hwChart"), W = c.clientWidth, H = c.clientHeight; if (!W) return;
    const dpr = window.devicePixelRatio || 1; c.width = W * dpr; c.height = H * dpr;
    const g = c.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    g.font = "11px system-ui,sans-serif"; g.fillStyle = "#a9c9d4";
    const pts = rows.slice(-240);
    if (pts.length < 2) { g.fillText("The chart appears after two readings.", 12, 24); return; }
    const th = thresh(), mx = Math.max(th + 200, ...pts.flatMap((p) => [p[2] || 0, p[3] || 0]));
    const L = 40, B = 20, T = 26, y = (v) => H - B - ((H - B - T) * v) / mx;
    const t0 = pts[0][0], t1 = pts[pts.length - 1][0], x = (t) => L + ((W - L - 8) * (t - t0)) / Math.max(1, t1 - t0);
    g.lineWidth = 1;
    for (let i = 0; i <= 4; i++) { const v = (mx * i) / 4; g.strokeStyle = "rgba(255,255,255,.12)"; g.beginPath(); g.moveTo(L, y(v)); g.lineTo(W, y(v)); g.stroke(); g.fillStyle = "#a9c9d4"; g.fillText(Math.round(v), 4, y(v) + 4); }
    g.strokeStyle = "#ff7c00"; g.setLineDash([5, 4]); g.beginPath(); g.moveTo(L, y(th)); g.lineTo(W, y(th)); g.stroke(); g.setLineDash([]);
    const S = [[2, "#5eead4", "MQ-135"], [3, "#fbbf24", "MQ-131"]];
    S.forEach(([col, color]) => { g.strokeStyle = color; g.lineWidth = 2; g.beginPath(); pts.forEach((p, i) => { const X = x(p[0]), Y = y(p[col] || 0); i ? g.lineTo(X, Y) : g.moveTo(X, Y); }); g.stroke(); });
    let lx = L + 6; S.forEach(([, color, name]) => { g.fillStyle = color; g.fillRect(lx, 8, 12, 3); g.fillStyle = "#e6f6fb"; g.fillText(name, lx + 17, 13); lx += 84; });
    const tf = (t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    g.fillStyle = "#a9c9d4"; g.fillText(tf(t0), L, H - 5); g.textAlign = "right"; g.fillText(tf(t1), W - 4, H - 5); g.textAlign = "left";
  }

  /* ---------- sensor vs reference ---------- */
  function renderCmp() {
    const el = $("#hwCmp"), z = AX.ref && AX.ref.zones[0], r = last();
    if (!z) { el.innerHTML = `<p class="hw-note">Reference weather is not loaded yet (needs internet).</p>`; return; }
    const line = (name, sv, rv, d, u) => {
      if (sv == null || rv == null) return "";
      const diff = sv - rv;
      return `<tr><td>${name}</td><td>${num(sv, d)} ${u}</td><td>${num(rv, d)} ${u}</td><td>${diff > 0 ? "+" : ""}${diff.toFixed(d)}</td></tr>`;
    };
    const body = r ? line("Temperature (DHT11)", r[4], z.temp, 1, "°C") + line("Temperature (BMP)", r[6], z.temp, 1, "°C") + line("Humidity (DHT11)", r[5], z.hum, 0, "%") + line("Pressure (BMP)", r[7], z.pres, 1, "hPa") : "";
    el.innerHTML = body ? `<table class="hw-t"><thead><tr><th></th><th>Your sensor</th><th>Open-Meteo</th><th>Diff</th></tr></thead><tbody>${body}</tbody></table>
      <p class="hw-note">Open-Meteo is a model value for ${esc(ZONES[0].name)}, not a collocated reference monitor. Use it as a sanity check only.</p>` : `<p class="hw-note">Waiting for a sensor reading to compare.</p>`;
  }

  function renderHeavy() { drawChart(); renderForecast(); renderSource(); renderCmp(); }
  function renderAll() { paintMode(); paintSync(); setControls(); renderValues(); renderStatus(); renderFlags(); renderHeavy(); }

  /* ---------- buttons ---------- */
  $("#hwConnect").addEventListener("click", connectClick);
  $("#dockConnect").addEventListener("click", connectClick);
  $("#hwDisconnect").addEventListener("click", closePort);
  $("#hwThresh").addEventListener("input", () => { renderValues(); drawChart(); save(true); });
  $("#hwDownload").addEventListener("click", () => {
    const ext = rows.some(hasExt), head = ext ? HEADER_EXT : HEADER;
    const csv = head.join(",") + "\n" + rows.map((r) => r.slice(1, 1 + head.length).map((v) => (v == null ? "" : v)).join(",")).join("\n") + "\n";
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = "aeronex_log_" + new Date().toISOString().replace(/[:.]/g, "-") + ".csv";
    a.click(); URL.revokeObjectURL(a.href);
  });
  $("#hwClear").addEventListener("click", () => { rows = []; save(true); renderAll(); });
  addEventListener("resize", () => drawChart());

  /* ---------- node position: the GPS when it has a fix, otherwise the fixed install position (and the page says which) ---------- */
  const gpsOf = (r) => (r && r[12] != null && r[13] != null ? { lat: r[12], lon: r[13] } : null);     // raw serial columns, kept in the data but no longer used for position
  function nodePos() {
    return LOC.state === "active" && LOC.lat != null ? { lat: LOC.lat, lon: LOC.lon, src: "browser" } : { lat: NODE.lat, lon: NODE.lon, src: "fixed install position (no browser location)" };
  }
  AX.nodePos = nodePos;

  /* ---------- Leaflet map (offline SVG fallback) ---------- */
  let map = null, zoneMarks = [], zoneCircles = [], hwMark = null;
  const pin = (z) => { const c = z && z.aqi != null ? cpcb(z.aqi).c : "#94a3b8"; return L.divIcon({ className: "aq-wrap", html: `<div class="aq-pin" style="--c:${c}">${z && z.aqi != null ? z.aqi : "--"}</div>`, iconSize: [40, 40], iconAnchor: [20, 20] }); };
  function zonePopup(z) {
    const c = z.aqi != null ? cpcb(z.aqi) : null;
    return `<b>${esc(z.name)}</b><br>${c ? `AQI ${z.aqi} (${c.name})` : "No reading"}<br>PM2.5 ${num(z.pm25, 0)} · PM10 ${num(z.pm10, 0)} µg/m³<br>NO₂ ${num(z.no2, 0)} · O₃ ${num(z.o3, 0)} µg/m³<br>${num(z.temp, 1)} °C · ${num(z.hum, 0)} % · wind ${num(z.wind, 0)} km/h<br><small>Open-Meteo model, indicative.</small>`;
  }
  function hwText() {
    const r = last(); if (!r) return "ESP32: no reading yet";
    const pm = hasExt(r) && r[10] != null ? `PM2.5 ${num(r[10], 0)} · ` : "";
    return `${pm}MQ135 ${num(r[2], 0)}` + (r[3] != null ? ` · MQ131 ${num(r[3], 0)}` : "");
  }
  function hwPopup() {
    const r = last(); if (!r) return `<b>${NODE.id}</b><br>No reading yet`;
    const pos = nodePos(), pm = hasExt(r) && r[10] != null ? `PM1 ${num(r[9], 0)} · PM2.5 ${num(r[10], 0)} · PM10 ${num(r[11], 0)} µg/m³<br>` : "";
    return `<b>${NODE.id}</b> (${esc(status().s)})<br>${pm}MQ-135 ${num(r[2], 0)} · MQ-131 ${num(r[3], 0)} ADC<br>${num(r[4], 1)} °C · ${num(r[5], 0)} % · ${num(r[7], 1)} hPa<br>Position: ${esc(pos.src)}<br><small>Gas values are proxy indices, not concentrations.</small>`;
  }
  function initMap() {
    const el = $("#mapEl"); if (!el) return;
    if (!window.L) { drawOfflineMap(); return; }
    map = L.map(el, { scrollWheelZoom: false, minZoom: 4 }).setView([22.5, 80.5], 5);       // starts on all of India; zoom in for a city
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 18, attribution: "&copy; OpenStreetMap contributors" }).addTo(map);
    zoneCircles = ZONES.map((z) => L.circle([z.lat, z.lon], { radius: 2500, color: "#94a3b8", weight: 2, fillColor: "#94a3b8", fillOpacity: 0.22 }).addTo(map).bindTooltip(esc(z.name) + ": loading"));
    zoneMarks = ZONES.map((z) => L.marker([z.lat, z.lon], { icon: pin(null) }).addTo(map).bindPopup(esc(z.name) + "<br>Loading..."));
    hwMark = L.marker([NODE.lat, NODE.lon], { icon: L.divIcon({ className: "hw-pin", html: "<i></i>", iconSize: [22, 22] }), zIndexOffset: 500 })
      .addTo(map).bindTooltip(hwText(), { permanent: true, direction: "top", offset: [0, -12], className: "hw-tip" }).bindPopup(hwPopup());
    AX.map = map; AX.mapLayers = () => [...zoneCircles, ...zoneMarks, hwMark].filter(Boolean);
    setTimeout(() => map.invalidateSize(), 500);
    if (window.ResizeObserver) new ResizeObserver(() => map.invalidateSize()).observe($("#mapEl"));
  }
  function updateMapHW() {
    if (hwMark) { const p = nodePos(); hwMark.setLatLng([p.lat, p.lon]); hwMark.setTooltipContent(hwText()); hwMark.setPopupContent(hwPopup()); }
    else if (!window.L) drawOfflineMap();
  }
  function updateMapZones() {
    if (!AX.ref) return;
    if (map) AX.ref.zones.forEach((z, i) => { zoneMarks[i].setIcon(pin(z)); zoneMarks[i].setPopupContent(zonePopup(z));
      const c = z.aqi != null ? cpcb(z.aqi) : null;
      zoneCircles[i].setStyle({ color: c ? c.c : "#94a3b8", fillColor: c ? c.c : "#94a3b8" });
      zoneCircles[i].setTooltipContent(esc(z.name) + ": AQI " + (z.aqi != null ? z.aqi : "--"));
    });
    else drawOfflineMap();
  }
  function drawOfflineMap() {
    const el = $("#mapEl"); if (!el || window.L) return;
    const W = 700, H = 480, ls = ZONES.concat([NODE]).map((p) => p.lat), os = ZONES.concat([NODE]).map((p) => p.lon), la0 = Math.min(...ls) - 0.03, la1 = Math.max(...ls) + 0.03, lo0 = Math.min(...os) - 0.03, lo1 = Math.max(...os) + 0.03;
    const X = (lo) => 30 + ((lo - lo0) / (lo1 - lo0)) * (W - 60), Y = (la) => H - 30 - ((la - la0) / (la1 - la0)) * (H - 60);
    const zs = (AX.ref ? AX.ref.zones : ZONES).map((z) => {
      const c = z.aqi != null ? cpcb(z.aqi).c : "#94a3b8";
      return `<g><circle cx="${X(z.lon)}" cy="${Y(z.lat)}" r="20" fill="${c}" stroke="#06202b" stroke-width="2"/><text x="${X(z.lon)}" y="${Y(z.lat) + 5}" text-anchor="middle" font-size="13" font-weight="700" fill="#06202b">${z.aqi != null ? z.aqi : "--"}</text><text x="${X(z.lon)}" y="${Y(z.lat) + 38}" text-anchor="middle" font-size="12" fill="#0f2a35">${esc(z.name.split(" - ")[0])}</text></g>`;
    }).join("");
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Offline schematic map of ${esc(CITY.name)} zones" style="width:100%;height:100%;background:#e6f3f6"><text x="14" y="22" font-size="12" fill="#5b7480">Offline schematic: map tiles need internet</text>${zs}<g><circle cx="${X(NODE.lon)}" cy="${Y(NODE.lat)}" r="9" fill="#5eead4" stroke="#06202b" stroke-width="3"/><text x="${X(NODE.lon) + 14}" y="${Y(NODE.lat) - 12}" font-size="12" font-weight="700" fill="#06202b">${esc(hwText())}</text></g></svg>`;
  }

  /* ---------- Open-Meteo reference feed ---------- */
  function renderWx() {
    const el = $("#wx"), z = AX.ref && AX.ref.zones[0];
    if (!z) { el.innerHTML = `<h3>Weather</h3><p class="hw-note" style="color:var(--muted)">${AX.refError || "Loading..."}</p>`; return; }
    el.innerHTML = `<h3>Weather, ${esc(ZONES[0].name)}</h3>
      <div class="wx-main"><b>${num(z.temp, 0)}°C</b><span>${WX(z.code)}</span></div>
      <ul class="wx-list"><li>Feels like <b>${num(z.feels, 0)}°C</b></li><li>Humidity <b>${num(z.hum, 0)}%</b></li><li>Wind <b>${num(z.wind, 0)} km/h</b></li><li>Pressure <b>${num(z.pres, 0)} hPa</b></li>
      <li>PM2.5 <b>${num(z.pm25, 0)}</b> · PM10 <b>${num(z.pm10, 0)}</b> µg/m³</li></ul>
      <small>Updated ${new Date(AX.ref.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · Open-Meteo</small>`;
  }
  async function loadReference() {
    const lat = ZONES.map((z) => z.lat).join(","), lon = ZONES.map((z) => z.lon).join(",");
    try {
      const [aq, wx] = await Promise.all([
        getJson(`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}&current=pm2_5,pm10,nitrogen_dioxide,ozone&timezone=auto`),
        getJson(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,relative_humidity_2m,apparent_temperature,wind_speed_10m,surface_pressure,weather_code&timezone=auto`),
      ]);
      const A = [].concat(aq), W = [].concat(wx);
      const zones = ZONES.map((z, i) => {
        const a = (A[i] || {}).current || {}, w = (W[i] || {}).current || {};
        const pm25 = a.pm2_5 ?? null, pm10 = a.pm10 ?? null;
        const aqi = aqiFrom(pm25, pm10);
        return { ...z, pm25, pm10, no2: a.nitrogen_dioxide ?? null, o3: a.ozone ?? null, aqi, temp: w.temperature_2m ?? null, feels: w.apparent_temperature ?? null, hum: w.relative_humidity_2m ?? null, wind: w.wind_speed_10m ?? null, pres: w.surface_pressure ?? null, code: w.weather_code ?? 3 };
      });
      AX.ref = { zones, at: Date.now() }; AX.refError = null;
      updateMapZones(); renderWx(); renderCmp(); applyFallback();
    } catch (e) {
      AX.refError = "Reference weather and AQI could not be loaded (" + e.message + "). Hardware readings are unaffected.";
      renderWx();
    }
  }
  function applyFallback() {                         // only when the Aeronex backend is not answering
    if (AX.backend === true || !AX.ref || !AX.renderZoneCards || AX.renderedAt === AX.ref.at) return;
    AX.renderedAt = AX.ref.at;
    const zs = AX.ref.zones;
    AX.renderZoneCards(zs.map((z) => ({ name: z.name, aqi: z.aqi, note: z.pm25 != null ? `PM2.5 ${z.pm25.toFixed(0)} · PM10 ${num(z.pm10, 0)} µg/m³ · Open-Meteo model` : "No reference reading" })));
    const v = zs.filter((z) => z.aqi != null);
    if (v.length) {
      AX.setGauge(Math.round(v.reduce((a, z) => a + z.aqi, 0) / v.length));
      $("#gFoot").textContent = "Average of " + v.length + " zones · Open-Meteo model with CPCB bands, indicative";
      const w = v.reduce((a, b) => (b.aqi > a.aqi ? b : a));
      $("#stWorst").textContent = w.aqi; $("#stWorst").nextElementSibling.textContent = "highest: " + w.name.split(" ")[0];
    }
  }
  AX.onOffline = () => { if (AX.ref) applyFallback(); else { $("#gCat").textContent = "loading reference data"; $("#gFoot").textContent = "No backend found; using Open-Meteo reference values"; } };

  function tickStats() {
    if (AX.backend === true) return;
    const n = $("#stNodes"), o = $("#stOnline"); if (!n || !o) return;
    n.textContent = "1"; o.textContent = (isLive() ? 1 : 0) + " / 1";
  }

  AX.hwLast = last; AX.hwStatus = status;
  /* read-only view of the hardware state for other modules (the 3D digital twin). Nothing here is a second copy of the data. */
  AX.hw = {
    last, status, isLive,
    rows: () => rows,
    connected: () => connected,
    hasExt, gpsOf, cell, FIELDS,
    warmMs: WARM_MS,
    threshold: thresh,
    message: () => $("#hwMsg").textContent,
    serialSupported: hasSerial,
    connect: () => connectClick(),
    sync: () => ({ pending: pending.length, lastSaved: upLast, official: isOfficial(), deviceId: UP.id }),
  };
  window.addEventListener("aeronex:view", (e) => {       // hidden views have no size, so redraw when one opens
    if (e.detail === "hardware") renderHeavy();
    if (e.detail === "map" && map) setTimeout(() => { map.invalidateSize(); if (!map._fitted) { map._fitted = true; map.fitBounds([[7.5, 68.5], [36, 97]]); } }, 50);
  });

  /* ---------- start ---------- */
  initMap(); renderWx(); renderAll(); loadReference();
  setInterval(loadReference, 10 * 60000);
  setInterval(() => { renderStatus(); renderFlags(); renderValues(); tickStats(); }, 1000);
  setInterval(renderHeavy, 15000);
  autoConnect();
  if (!saved.rows || !saved.rows.length) setMsg(hasSerial ? "Click Connect USB port and choose the entry labelled COM9." : "");
})();
