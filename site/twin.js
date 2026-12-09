/* Aeronex digital twin: UI, state binding, simulation, timeline, "why was this flagged" and data-flow explanation.
   It READS the hardware state exposed by live.js (window.Aeronex.hw) and never keeps a second copy of the sensor data.
   Two modes that never mix: "Live hardware" (only what the connected board / stored readings say) and "Simulation" (deterministic sample
   data, always labelled). The 3D scene (twin3d.js) is loaded lazily the first time this view opens. */
(() => {
  "use strict";
  const AX = (window.Aeronex = window.Aeronex || {});
  const D = AX.twinData; if (!D) return;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const root = $("#twin"); if (!root) return;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const coarse = matchMedia("(pointer: coarse)").matches;
  const CBY = Object.fromEntries(D.COMPONENTS.map((c) => [c.id, c]));
  const SENSOR_IDS = ["pm", "mq131", "mq135", "dht11", "baro", "gps"];
  const GAS_IDS = ["mq131", "mq135"];
  const STALE_S = 10, SIM_WARM_S = 20, SIM_FIX_S = 8;
  const hms = (t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const ago = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 90 ? s + " s" : s < 5400 ? Math.round(s / 60) + " min" : Math.round(s / 3600) + " h"; };
  const num = (v, d) => (v == null || Number.isNaN(v) ? null : Number(v).toFixed(d));
  const med = (a) => { const s = a.filter((v) => v != null).sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };

  /* ------------------------------------------------------------------ state */
  const S = {
    mode: null, sel: null, flowOn: false, flowStage: "sensor", view: "exterior", exploded: false,
    layers: { power: true, data: true, wireless: true }, touch: false,
    sim: { t: 0, running: true, speed: 30, route: "A", hist: {}, lastEvt: {}, hot: null, inBump: false, pmHigh: false, started: false, warmDone: false, fixDone: false },
    timeline: { live: [], sim: [] }, why: null, scene: null, loading: false, failed: false, opened: false, viewActive: false,
    live: { lastEvt: {}, gasHigh: {}, pmHigh: false, fix: null, conn: null, stale: false, lastPulse: 0 },
  };
  let simPrev = 0;

  /* ------------------------------------------------------------------ deterministic simulation (same inputs, same output) */
  const frac = (x) => x - Math.floor(x);
  const noise = (k) => frac(Math.sin(k * 12.9898 + 78.233) * 43758.5453) - 0.5;
  const routeOf = () => (AX.routes && AX.routes.list.find((r) => r.id === S.sim.route)) || null;
  const routeLenM = () => { const r = routeOf(); if (r && r.len) return r.len; if (!r) return 12000; const R = 111320; return Math.hypot((r.from.lat - 17.4937) * R, (r.from.lon - 78.3914) * R * 0.955) * 1.25; };
  const tripS = () => routeLenM() / ((routeOf() ? routeOf().speed : 24) * 0.85 / 3.6);
  function simPos(progress) {
    const r = routeOf(); if (!r) return null;
    if (r.path && r.cum) return AX.routes.posAt(r, progress * r.len);
    const pts = [r.from, ...r.via, AX.routes.JNTU], k = progress * (pts.length - 1), i = Math.min(pts.length - 2, Math.floor(k)), f = k - i;
    return [pts[i].lat + (pts[i + 1].lat - pts[i].lat) * f, pts[i].lon + (pts[i + 1].lon - pts[i].lon) * f];
  }
  function simBump(progress) { const r = routeOf(); if (!r || !r.hot) return 0; const d = progress * r.len; let b = 0; r.hot.forEach((c) => { b += c.h * Math.exp(-0.5 * ((d - c.at) / c.w) ** 2); }); return b; }
  function simVals(t) {
    const trip = tripS(), p = (t % trip) / trip, bump = simBump(p), k = Math.floor(t);
    const pm25 = Math.max(6, 34 + 6 * Math.sin(t / 40) + bump * 55 + 2.5 * noise(k));
    const pos = simPos(p), kmh = (routeOf() ? routeOf().speed : 24) * (0.7 + 0.5 * (0.5 + 0.5 * Math.sin(t / 11)));
    const temp = 31 + 1.2 * Math.sin(t / 200), pres = 951.8 + 0.3 * Math.sin(t / 300);
    return {
      progress: p, bump, pos,
      v: {
        pm1: pm25 * 0.6, pm25, pm10: pm25 * 1.65,
        mq135: Math.round(1500 + pm25 * 6 + 30 * noise(k + 1)),
        mq131: Math.round(900 + 60 * Math.sin(t / 90) + bump * 120 + 20 * noise(k + 4)),
        temp, hum: 52 + 4 * Math.cos(t / 180), bmpT: temp - 0.6, pres, alt: 541 - (pres - 951.8) * 8.4,
        lat: pos ? pos[0] : null, lon: pos ? pos[1] : null, sats: 9, hdop: 1.1, kmh,
      },
    };
  }

  /* ------------------------------------------------------------------ live snapshot (read from live.js, never copied) */
  const F = () => (AX.hw ? Object.fromEntries(AX.hw.FIELDS.map((f) => [f.k, f])) : {});
  function liveSnap() {
    const H = AX.hw; if (!H) return { mode: "live", unavailable: true, connected: false };
    const r = H.last(), now = Date.now(), f = F(), c = (k) => (r ? H.cell(r, f[k]) : null);
    const age = r ? now - r[0] : null, connected = H.connected();
    const v = { mq135: c("mq135"), mq131: c("mq131"), temp: c("temp"), hum: c("hum"), bmpT: c("bmpt"), pres: c("pres"), alt: c("alt"), pm1: c("pm1"), pm25: c("pm25"), pm10: c("pm10"), lat: c("lat"), lon: c("lon"), sats: c("sats"), hdop: c("hdop"), kmh: c("kmh") };
    let lastFix = null;
    if (H.hasExt(r) || H.rows().some((x) => H.hasExt(x))) { const rows = H.rows(); for (let i = rows.length - 1; i >= 0 && i > rows.length - 4000; i--) { const la = H.cell(rows[i], f.lat), lo = H.cell(rows[i], f.lon); if (la != null && lo != null) { lastFix = { lat: la, lon: lo, t: rows[i][0] }; break; } } }
    return { mode: "live", at: r ? r[0] : null, age, connected, fresh: connected && age != null && age <= STALE_S * 1000, ext: H.hasExt(r), uptimeMs: r ? r[1] : null, warm: r && r[1] != null ? r[1] < H.warmMs : false, v, lastFix, hasRow: !!r };
  }
  function simSnap() {
    const t = S.sim.t, sv = simVals(t);
    return { mode: "sim", at: Date.now(), age: 0, connected: true, fresh: true, ext: true, uptimeMs: t * 1000, warm: t < SIM_WARM_S, v: sv.v, progress: sv.progress, bump: sv.bump, fixed: t >= SIM_FIX_S, hasRow: true, pos: sv.pos };
  }
  const snapshot = () => (S.mode === "sim" ? simSnap() : liveSnap());

  /* ------------------------------------------------------------------ per-component description (status, readings, notes) */
  const item = (label, v, unit, d, note, kind) => ({ label, text: v == null ? null : (typeof v === "string" ? v : num(v, d) + (unit ? " " + unit : "")), note: note || "", kind: kind || "value" });
  function seriesOf(key) {
    if (S.mode === "sim") return (S.sim.hist[key] || []).slice(-150);
    const H = AX.hw; if (!H) return []; const f = F()[key]; if (!f) return [];
    return H.rows().slice(-150).map((r) => H.cell(r, f));
  }
  function gasRelative(id) {
    const H = AX.hw; if (!H || S.mode !== "live") return null; const f = F()[id]; if (!f) return null; const rows = H.rows(), now = Date.now();
    const base = med(rows.filter((r) => now - r[0] > 2 * 60000 && now - r[0] <= 30 * 60000 && r[1] != null && r[1] >= H.warmMs).map((r) => H.cell(r, f)));
    const cur = med(rows.slice(-5).map((r) => H.cell(r, f)));
    return base && cur != null ? ((cur - base) / base) * 100 : null;
  }
  function describe(id, snap) {
    const v = snap.v || {}, sim = snap.mode === "sim", live = !sim;
    const conn = snap.connected, stale = live && conn && !snap.fresh;
    const out = { status: "info", note: "", items: [], updated: snap.at, series: null, seriesLabel: "", stored: live && !conn && snap.hasRow };
    const stat = (okCond, hasData) => {
      if (sim) return "simulated";
      if (!conn) return "disconnected";
      if (stale || !hasData) return "nodata";
      return okCond;
    };
    const fwNote = "Not available from firmware: the current firmware does not send this measurement.";
    switch (id) {
      case "esp32": {
        out.status = sim ? "simulated" : !conn ? "disconnected" : stale ? "nodata" : "live";
        const H = AX.hw, sy = H ? H.sync() : null;
        out.items = [
          item("Link", sim ? "Simulated (no board)" : conn ? (snap.fresh ? "Streaming over USB" : "Connected, no recent line") : "Not connected", null, 0, ""),
          item("Last line received", snap.at ? hms(snap.at) + " (" + ago(snap.age) + " ago)" : null, null, 0, ""),
          item("Board uptime", snap.uptimeMs != null ? Math.floor(snap.uptimeMs / 60000) + " min " + Math.floor((snap.uptimeMs % 60000) / 1000) + " s" : null, null, 0, ""),
          item("Serial format", sim ? "Simulated extended line" : snap.hasRow ? (snap.ext ? "Extended (PM + GPS columns)" : "Original (9 columns)") : null, null, 0, ""),
        ];
        if (!sim && sy) out.items.push(item("Saved to server", sy.official ? (sy.lastSaved ? "Yes, last at " + hms(sy.lastSaved) + (sy.pending ? " (" + sy.pending + " waiting)" : "") : sy.pending ? sy.pending + " waiting" : "Nothing yet") : "No: needs an official sign-in", null, 0, "Device ID " + sy.deviceId));
        out.series = null;
        break;
      }
      case "pm": {
        const has = v.pm25 != null || v.pm10 != null || v.pm1 != null;
        out.status = sim ? "simulated" : !snap.ext ? "planned" : stat("live", has);
        if (live && !snap.ext) out.note = fwNote;
        out.items = [item("PM1.0", v.pm1, "µg/m³", 0, ""), item("PM2.5", v.pm25, "µg/m³", 0, ""), item("PM10", v.pm10, "µg/m³", 0, "")];
        if (live && !snap.ext) out.items.forEach((i) => { i.text = null; i.na = "Not available from firmware"; });
        out.series = seriesOf("pm25"); out.seriesLabel = "PM2.5, µg/m³";
        break;
      }
      case "mq135": case "mq131": {
        const x = v[id]; const bad = x == null || x <= 0 || x >= 4095;
        out.status = sim ? "simulated" : stat(snap.warm ? "warming" : "live", !bad);
        const rel = gasRelative(id);
        out.items = [item("Raw ADC", x, "counts (0-4095)", 0, "Raw sensor response, not a concentration", "raw"),
          item("Concentration", null, "", 0, "", "calc"),
          item("Change vs this session's baseline", rel == null ? null : (rel > 0 ? "+" : "") + rel.toFixed(0) + " %", "", 0, "Experimental, relative, unitless. Needs a warmed-up baseline of a few minutes.", "estimate")];
        out.items[1].na = id === "mq131" ? "Not available: no validated ozone calibration" : "Not available: no validated calibration";
        if (id === "mq131" && live && x == null && conn) out.note = "No MQ-131 value: the sensor is not wired, or the board runs the older firmware.";
        if (rel == null) out.items[2].na = sim ? "Not computed in Simulation" : "Needs about 2 min of warmed-up data";
        out.series = seriesOf(id); out.seriesLabel = "raw ADC";
        break;
      }
      case "dht11": {
        const has = v.temp != null && v.hum != null;
        out.status = stat("live", has);
        out.items = [item("Temperature", v.temp, "°C", 1, ""), item("Relative humidity", v.hum, "%", 0, "")];
        out.series = seriesOf("temp"); out.seriesLabel = "temperature, °C";
        break;
      }
      case "baro": {
        out.status = stat("live", v.pres != null);
        const dd = v.bmpT != null && v.temp != null ? v.bmpT - v.temp : null;
        out.items = [item("Pressure", v.pres, "hPa", 1, ""), item("Estimated altitude", v.alt, "m", 0, "Calculated from pressure with a standard sea-level reference"),
          item("Temperature", v.bmpT, "°C", 1, "Cross-reference to the DHT11, not a precision value" + (dd != null ? " (differs from the DHT11 by " + (dd > 0 ? "+" : "") + dd.toFixed(1) + " °C)" : ""))];
        out.series = seriesOf("pres"); out.seriesLabel = "pressure, hPa";
        break;
      }
      case "gps": {
        const fixNow = v.lat != null && v.lon != null && (sim ? snap.fixed : true);
        out.status = sim ? "simulated" : !snap.ext ? "planned" : stat("live", fixNow);
        if (live && !snap.ext) out.note = fwNote;
        if (live && snap.ext && !fixNow && conn) out.note = "Location unavailable: no GPS fix.";
        const lf = live ? snap.lastFix : null;
        out.items = [item("Latitude", fixNow ? v.lat : null, "°", 5, ""), item("Longitude", fixNow ? v.lon : null, "°", 5, ""), item("Speed", fixNow ? v.kmh : null, "km/h", 1, "From the GPS receiver"),
          item("Satellites", v.sats, "", 0, ""), item("HDOP (fix quality)", fixNow ? v.hdop : null, "", 1, "Lower is better; above 5 is not trusted for placement"),
          item("Fix", sim ? (snap.fixed ? "Simulated fix" : "Simulated: waiting for a fix") : fixNow ? "Valid fix" : null, "", 0, "")];
        if (live && !snap.ext) out.items.forEach((i) => { i.text = null; i.na = "Not available from firmware"; });
        else if (live) { out.items.forEach((i) => { if (i.text == null && !i.na) i.na = "Location unavailable"; }); if (!fixNow && lf) out.items.push(item("Last valid location", lf.lat.toFixed(5) + ", " + lf.lon.toFixed(5) + " at " + hms(lf.t) + " (" + ago(Date.now() - lf.t) + " ago)", "", 0, "Stale: kept with its original time, not a current position")); }
        out.series = seriesOf("kmh"); out.seriesLabel = "speed, km/h";
        break;
      }
      case "psu": out.status = "info"; out.note = "No electronic readout: supply voltage and current are not measured by the firmware."; break;
      case "enclosure": out.status = "info"; out.note = "A physical part with no electronic readout."; break;
      case "comms": out.status = "planned"; out.note = "Proposed upgrade. Not built, not wired, no pin assigned."; break;
      default: break;
    }
    return out;
  }
  function allDescribed() { const snap = snapshot(), m = {}; D.COMPONENTS.forEach((c) => { m[c.id] = describe(c.id, snap); }); return { snap, comps: m }; }

  /* ------------------------------------------------------------------ rendering: chips, banner, list, detail */
  const statusPill = (s) => { const st = D.STATUS[s] || D.STATUS.info; return `<span class="tw-pill" style="--c:${st.color}" title="${esc(st.help)}"><i></i>${esc(st.label)}</span>`; };
  const provChip = (k) => { const p = D.PROVENANCE[k]; return `<span class="src ${p.cls}" title="${esc(p.help)}">${p.label}</span>`; };
  let cache = null;

  function renderChips() {
    const { snap, comps } = cache;
    const chips = [];
    if (S.mode === "sim") {
      chips.push(`<span class="tw-chip sim">Simulation clock ${Math.floor(S.sim.t / 60)} min ${Math.floor(S.sim.t % 60)} s</span>`);
      chips.push(`<span class="tw-chip">Route ${esc(S.sim.route)}: ${(snap.progress * 100).toFixed(0)} %</span>`);
      chips.push(`<span class="tw-chip sim">Location: simulated</span>`);
    } else {
      const H = AX.hw, st = H ? H.status() : { c: "off", t: "Hardware module not loaded" };
      chips.push(`<span class="tw-chip ${st.c}">${esc(st.t)}</span>`);
      chips.push(`<span class="tw-chip ${snap.fresh ? "live" : "stale"}">Last data: ${snap.at ? hms(snap.at) + (snap.fresh ? "" : " (" + ago(snap.age) + " ago, stale)") : "none yet"}</span>`);
      const g = comps.gps;
      chips.push(`<span class="tw-chip ${g.status === "live" ? "live" : ""}">${g.status === "live" ? "GPS fix" : "Location unavailable"}</span>`);
    }
    $("#twChips").innerHTML = chips.join("");
    $("#twConnect").hidden = S.mode === "sim" || !AX.hw || AX.hw.connected();
    $("#twConnect").disabled = !AX.hw || !AX.hw.serialSupported;
  }
  function renderBanner() {
    const b = $("#twBanner"), tag = $("#twSimTag");
    if (S.mode === "sim") {
      b.className = "tw-banner sim"; b.innerHTML = `<span class="src src-sim">SIMULATION</span> Every value, position and event here is generated by the twin from a deterministic script. None of it is a measurement, and none of it is stored or sent anywhere.`;
      tag.hidden = false;
    } else {
      tag.hidden = true;
      const H = AX.hw;
      if (!H) { b.className = "tw-banner warn"; b.textContent = "The hardware module did not load, so no live data is available."; return; }
      if (!H.connected()) {
        b.className = "tw-banner warn";
        const msg = H.message();
        b.innerHTML = `<span class="src src-hw">LIVE HARDWARE</span> No board is connected. ` + (H.last() ? "Panels show the last stored reading with its original time. " : "No readings have been received yet. ") + (H.serialSupported ? "Use Connect USB, or switch to Simulation." : "This browser cannot open serial ports (use Chrome or Edge on a desktop).") + (msg ? " " + esc(msg) : "");
      } else if (!cache.snap.fresh) { b.className = "tw-banner warn"; b.innerHTML = `<span class="src src-hw">LIVE HARDWARE</span> Connected, but no line has arrived for ${ago(cache.snap.age == null ? 0 : cache.snap.age)}. Values below are the last received ones.`; }
      else { b.className = "tw-banner live"; b.innerHTML = `<span class="src src-hw">LIVE HARDWARE</span> Values come from the connected board. Missing sensors show as No data or Not available from firmware, never as invented numbers.`; }
    }
  }
  function renderList() {
    const { comps } = cache, groups = {};
    D.COMPONENTS.forEach((c) => (groups[c.group] = groups[c.group] || []).push(c));
    $("#twList").innerHTML = Object.keys(D.GROUPS).filter((g) => groups[g]).map((g) => `<div class="tw-grp"><h4 style="--c:${D.GROUPS[g].color}">${esc(D.GROUPS[g].name)}</h4>` +
      groups[g].map((c) => { const d = comps[c.id], st = D.STATUS[d.status]; return `<button type="button" class="tw-li${S.sel === c.id ? " on" : ""}" data-comp="${c.id}" aria-pressed="${S.sel === c.id}"><i style="--c:${st.color}"></i><span>${esc(c.name.replace(/ \(.*\)$/, ""))}</span><em>${esc(st.label)}</em></button>`; }).join("") + "</div>").join("");
  }
  function spark(vals, label) {
    const pts = vals.filter((x) => x != null); if (pts.length < 2) return `<p class="tw-note">History: not enough readings yet.</p>`;
    const w = 280, h = 54, mn = Math.min(...pts), mx = Math.max(...pts), sp = mx - mn || 1;
    const path = vals.map((x, i) => (x == null ? null : `${((i / (vals.length - 1)) * w).toFixed(1)},${(h - 4 - ((x - mn) / sp) * (h - 8)).toFixed(1)}`)).filter(Boolean).join(" ");
    return `<div class="tw-spark"><svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="History of ${esc(label)}"><polyline points="${path}" fill="none" stroke="#5eead4" stroke-width="1.6" vector-effect="non-scaling-stroke"/></svg><div><span>${esc(label)}</span><span>${mn.toFixed(0)} to ${mx.toFixed(0)}</span></div></div>`;
  }
  function renderDetail() {
    const el = $("#twDetail"), id = S.sel;
    if (!id || !CBY[id]) {
      el.innerHTML = `<h3>Select a component</h3><p class="tw-note">Click a part of the bus model, or pick one from the list. You will see what it is, its readings, how its data reaches the ESP32-S3 and the software, and what it can and cannot tell you.</p>
        <p class="tw-note">The model is simplified, and the enclosure is drawn larger than life so the parts can be seen. Placement inside it is illustrative.</p>`;
      return;
    }
    const c = CBY[id], d = cache.comps[id], g = D.GROUPS[c.group], sim = S.mode === "sim";
    const prov = sim && d.status === "simulated" ? "simulated" : "measured";
    const items = d.items.map((i) => `<tr class="k-${i.kind}"><th>${esc(i.label)}</th><td>${i.text != null ? esc(i.text) : `<em class="na">${esc(i.na || "No data")}</em>`}${i.kind === "estimate" ? ' <span class="exp">experimental</span>' : ""}${i.note ? `<small>${esc(i.note)}</small>` : ""}</td></tr>`).join("");
    const pins = c.pins.map((p) => `<li><b>${esc(p.k)}:</b> ${esc(p.v)} <span class="pin-${p.src}">${p.src === "firmware" ? "verified in firmware" : p.src === "draft" ? "draft, not flashed" : "not defined"}</span></li>`).join("");
    const upd = d.updated ? `${hms(d.updated)}${S.mode === "live" ? " (" + ago(Date.now() - d.updated) + " ago)" : ""}` : "none yet";
    el.innerHTML = `<div class="tw-dh"><span class="tw-dot" style="--c:${g.color}"></span><div><h3>${esc(c.name)}</h3><div class="tw-dtags">${statusPill(d.status)} ${["pm", "mq131", "mq135", "dht11", "baro", "gps"].includes(id) ? provChip(prov) : ""} <span class="tw-grp-tag" style="--c:${g.color}">${esc(g.name)}</span></div></div></div>
      ${d.note ? `<p class="tw-callout">${esc(d.note)}</p>` : ""}
      ${d.stored ? `<p class="tw-callout warn">Stored reading, not live: the board is disconnected. Shown with its original time.</p>` : ""}
      ${items ? `<table class="tw-vals"><tbody>${items}</tbody></table>` : ""}
      ${d.series ? spark(d.series, d.seriesLabel) : ""}
      <dl class="tw-dl">
        <dt>Last update</dt><dd>${esc(upd)}</dd>
        <dt>Where on the bus</dt><dd>${esc(c.where)}</dd>
        <dt>What it does</dt><dd>${esc(c.purpose)}</dd>
        <dt>How it contributes to Aeronex</dt><dd>${esc(c.contribution)}</dd>
        <dt>How its data travels</dt><dd>${esc(c.link)}<br><small>then USB serial -> this page (Web Serial) or the serial bridge -> validation and storage -> analysis -> dashboard and map.</small></dd>
        <dt>Pins</dt><dd><ul class="tw-pins">${pins}</ul></dd>
        <dt>Calibration</dt><dd>${esc(c.calibration)}</dd>
        <dt>Limitations</dt><dd><ul>${c.limits.map((l) => `<li>${esc(l)}</li>`).join("")}</ul></dd>
      </dl>
      <div class="tw-actions"><button type="button" class="btn btn-ghost" id="twFocus">Focus in 3D</button><button type="button" class="btn btn-primary" id="twFull">Back to full bus</button></div>`;
  }

  /* ------------------------------------------------------------------ data-flow explanation */
  function flowStatus(stage) {
    const { snap, comps } = cache, sim = S.mode === "sim", H = AX.hw, sy = H ? H.sync() : null;
    if (sim) return { s: "simulated", note: "Illustrative only: in Simulation mode no data leaves this page." };
    const anyLive = SENSOR_IDS.some((i) => comps[i].status === "live" || comps[i].status === "warming");
    switch (stage) {
      case "sensor": return anyLive ? { s: "live", note: "At least one sensor is delivering valid readings." } : snap.connected ? { s: "nodata", note: "The board is connected but no sensor delivered a valid value." } : { s: "disconnected", note: "No board connected." };
      case "esp32": return { s: comps.esp32.status, note: comps.esp32.status === "live" ? "Printing a line every 2 s." : "" };
      case "link": return snap.fresh ? { s: "live", note: "USB serial is carrying lines. A wireless link is a proposed upgrade." } : snap.connected ? { s: "nodata", note: "Connected, but no recent line." } : { s: "disconnected", note: "No USB serial connection to the board." };
      case "store": {
        if (!snap.hasRow) return { s: "disconnected", note: "Nothing received yet." };
        const note = !sy ? "" : sy.official ? (sy.lastSaved ? "Also saved to the server, last at " + hms(sy.lastSaved) + "." : "Signed in as an official; waiting for the first 30 s window to save.") : "Cached in this browser only: saving to the server needs an official sign-in.";
        return { s: snap.fresh ? "live" : "disconnected", note };
      }
      case "analysis": {
        const backend = AX.backend === true;
        if (!backend) return { s: "disconnected", note: "The Aeronex backend is not reachable from this page." };
        const saved = sy && sy.official && sy.lastSaved && Date.now() - sy.lastSaved < 120000;
        if (!saved) return { s: "planned", note: "Backend reachable, but this node's readings are not being saved to it right now, so they are not part of any analysis." };
        return snap.ext && snap.v.pm25 != null ? { s: "live", note: "Saved readings include PM data, so this node can contribute to the PM-based AQI and forecasts." } : { s: "nodata", note: "Saved readings carry no PM data: the AQI, forecasts and source hints are PM-based, so this node does not enter them yet." };
      }
      case "dash": return { s: "live", note: "This page, and the Live AQI, Map and Hardware views." };
      default: return { s: "info", note: "" };
    }
  }
  function renderFlow() {
    const el = $("#twFlowBody"); if (!el) return;
    const st = D.FLOW.map((f) => { const s = flowStatus(f.id), c = D.STATUS[s.s]; return `<button type="button" class="tw-step${S.flowStage === f.id ? " on" : ""}" data-stage="${f.id}" aria-pressed="${S.flowStage === f.id}"><i style="--c:${c.color}"></i><b>${esc(f.name)}</b><em>${esc(c.label)}</em></button>`; });
    const f = D.FLOW.find((x) => x.id === S.flowStage) || D.FLOW[0], s = flowStatus(f.id), c = D.STATUS[s.s];
    el.innerHTML = `<div class="tw-steps">${st.join('<span class="tw-arrow" aria-hidden="true">&rarr;</span>')}</div>
      <div class="tw-stage-detail"><h4>${esc(f.name)} ${statusPill(s.s)}</h4>${s.note ? `<p class="tw-callout">${esc(s.note)}</p>` : ""}
        <dl class="tw-dl"><dt>Goes in</dt><dd>${esc(f.input)}</dd><dt>What happens</dt><dd>${esc(f.process)}</dd><dt>Comes out</dt><dd>${esc(f.output)}</dd><dt>Done by</dt><dd>${esc(f.module)}</dd></dl></div>
      <p class="tw-note">${S.mode === "sim" ? "Amber pulses in the 3D view are <b>illustrative</b>." : "Teal pulses appear only when a reading actually arrives from the board."} Animation is a drawing of the path, not proof that a transmission or an AI computation took place.</p>`;
  }

  /* ------------------------------------------------------------------ timeline and "why was this flagged" */
  function addEvent(mode, text, o) {
    const list = S.timeline[mode]; const ev = Object.assign({ t: Date.now(), text, comp: null, why: null, mode }, o || {});
    list.unshift(ev); if (list.length > 60) list.pop();
    if (mode === S.mode) { renderTimeline(); if (ev.why) { S.why = ev; renderWhy(); } }
    return ev;
  }
  function renderTimeline() {
    const el = $("#twTimeBody"), list = S.timeline[S.mode];
    el.innerHTML = list.length ? `<ol class="tw-tl">${list.map((e, i) => `<li><button type="button" data-ev="${i}" class="${e.why ? "has-why" : ""}"><time>${hms(e.t)}</time>${S.mode === "sim" ? '<span class="src src-sim">SIM</span>' : '<span class="src src-hw">LIVE</span>'}<span>${esc(e.text)}</span>${e.why ? "<em>why?</em>" : ""}</button></li>`).join("")}</ol>` : `<p class="tw-note">No events yet. ${S.mode === "live" ? "Events appear when the board connects, a sensor drops out, or a reading crosses an alert level." : "Press play: simulated events appear as the bus drives its route."}</p>`;
  }
  function renderWhy() {
    const el = $("#twWhyBody"), e = S.why && S.why.mode === S.mode ? S.why : null;
    if (!e) { el.innerHTML = `<p class="tw-note">Select an event marked <em>why?</em> in the timeline. This panel then lists the evidence behind it: where and when it was seen, which measurements and sources contributed, whether the result is a measurement, an external model estimate, a simulation or an AI prediction, the rule that produced it, and what to check next.</p>`; return; }
    const w = e.why;
    el.innerHTML = `<h4>${esc(w.title)} ${provChip(w.provenance)}</h4>
      <dl class="tw-dl"><dt>Where</dt><dd>${esc(w.where)}</dd><dt>When</dt><dd>${hms(e.t)}</dd>
      <dt>Evidence used</dt><dd><ul>${w.sources.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></dd>
      <dt>Rule or model</dt><dd>${esc(w.rule)}</dd><dt>Confidence</dt><dd>${esc(w.confidence)}</dd><dt>Check next</dt><dd>${esc(w.next)}</dd></dl>
      <p class="tw-note">The twin explains evidence and limits. It does not measure pollution, identify a real source, or prove that an intervention worked.</p>`;
  }
  const refPm = () => { const z = AX.ref && AX.ref.zones && AX.ref.zones[0]; return z && z.pm25 != null ? `External model estimate (not a co-located measurement): Open-Meteo PM2.5 for ${z.name} is about ${z.pm25.toFixed(0)} µg/m³.` : null; };

  /* ---------- live events: only transitions of real state */
  function watchLive(snap, comps) {
    const L = S.live, H = AX.hw; if (!H) return;
    if (L.conn !== snap.connected) { if (L.conn != null) addEvent("live", snap.connected ? "Board connected over USB serial" : "Board disconnected", { comp: "esp32" }); L.conn = snap.connected; }
    const stale = snap.connected && !snap.fresh;
    if (L.stale !== stale) { if (stale && snap.at) addEvent("live", "No line from the board for " + STALE_S + " s: data is stale", { comp: "esp32" }); L.stale = stale; }
    const fix = comps.gps.status === "live";
    if (L.fix !== fix) { if (L.fix != null && snap.ext) addEvent("live", fix ? "GPS fix acquired" : "GPS fix lost: location unavailable", { comp: "gps" }); L.fix = fix; }
    if (!snap.fresh) return;
    const th = H.threshold();
    for (const id of ["mq135", "mq131"]) {
      const x = snap.v[id], hi = !snap.warm && x != null && x >= th;
      if (hi && !L.gasHigh[id]) {
        addEvent("live", `${CBY[id].name.split(" ")[0]} raw reading ${x} is at or above your alert level (${th} ADC)`, { comp: id, why: {
          title: `Raw gas reading above the alert level (${id.toUpperCase().replace("MQ", "MQ-")})`, provenance: "measured",
          where: snap.v.lat != null ? `${snap.v.lat.toFixed(5)}, ${snap.v.lon.toFixed(5)} (GPS)` : "Location unavailable (no GPS fix)",
          sources: [`${id.toUpperCase().replace("MQ", "MQ-")} raw ADC = ${x} (alert level you set: ${th})`, `Temperature ${num(snap.v.temp, 1) || "no data"} °C and humidity ${num(snap.v.hum, 0) || "no data"} % from the DHT11 (context: they change gas-sensor response)`, snap.v.pm25 != null ? `PM2.5 from the particulate sensor: ${num(snap.v.pm25, 0)} µg/m³` : "No PM reading is available to confirm or contradict it", refPm()].filter(Boolean),
          rule: "A simple threshold on the raw ADC count, set by you in the Hardware view. It is not a model and not a calibrated concentration.", confidence: "Not estimated: a threshold rule has no meaningful confidence.",
          next: "Check the sensor is warmed up, repeat the measurement, compare with the PM reading, and ideally with a calibrated reference instrument before drawing any conclusion about a gas or a source." } });
      }
      L.gasHigh[id] = hi;
    }
    const pmHi = snap.v.pm25 != null && snap.v.pm25 > 60;
    if (pmHi && !L.pmHigh) addEvent("live", `PM2.5 above 60 µg/m³ (${num(snap.v.pm25, 0)})`, { comp: "pm", why: {
      title: "PM2.5 above 60 µg/m³", provenance: "measured", where: snap.v.lat != null ? `${snap.v.lat.toFixed(5)}, ${snap.v.lon.toFixed(5)} (GPS)` : "Location unavailable (no GPS fix)",
      sources: [`PM2.5 = ${num(snap.v.pm25, 0)} µg/m³, PM10 = ${num(snap.v.pm10, 0) || "no data"} µg/m³ from the particulate sensor`, refPm()].filter(Boolean),
      rule: "60 µg/m³ is the upper end of the CPCB 'Satisfactory' PM2.5 band. This is a plain threshold on one low-cost sensor reading, not an official AQI.", confidence: "Not estimated. The sensor has not been calibrated against a reference monitor.",
      next: "Confirm the sensor is not in warm-up or fogged by humidity, repeat over several minutes, and compare with a reference monitor or the external estimate." } });
    L.pmHigh = pmHi;
  }

  /* ---------- simulation: events and history, all labelled simulated */
  function simStep(dtReal) {
    const s = S.sim; if (!s.running) return;
    const prevT = s.t; s.t += dtReal * s.speed;
    const sv = simVals(s.t), tr = tripS();
    const hist = (k, v) => { (s.hist[k] = s.hist[k] || []).push(v); if (s.hist[k].length > 400) s.hist[k].shift(); };
    const k = Math.floor(s.t); if (k !== s.lastK) { s.lastK = k; Object.keys(sv.v).forEach((key) => hist(key, sv.v[key])); }
    if (!s.started) { s.started = true; addEvent("sim", `Simulated trip started on Route ${s.route}`, { comp: "gps" }); }
    if (!s.fixDone && s.t >= SIM_FIX_S) { s.fixDone = true; addEvent("sim", "Simulated GPS fix acquired", { comp: "gps" }); }
    if (!s.warmDone && s.t >= SIM_WARM_S) { s.warmDone = true; addEvent("sim", "Simulated MQ sensors warmed up", { comp: "mq135" }); }
    const hi = sv.bump > 0.5;
    if (hi && !s.inBump) {
      const r = routeOf(), pos = sv.pos;
      addEvent("sim", `Simulated hotspot candidate on ${r ? r.name : "the route"}`, { comp: "pm", why: {
        title: "Hotspot candidate (simulated)", provenance: "simulated", where: pos ? `${pos[0].toFixed(4)}, ${pos[1].toFixed(4)}: a simulated bus position on ${r ? r.name : "the route"}` : "simulated position",
        sources: [`Simulated PM2.5 = ${sv.v.pm25.toFixed(0)} µg/m³ (the twin's baseline plus a scripted congestion bump of ${(sv.bump * 100).toFixed(0)} %)`, `Simulated MQ-131 raw ADC = ${sv.v.mq131}`, "Route geometry: real OpenStreetMap road data (OSRM). The bus position along it is simulated."],
        rule: "Flagged when the scripted congestion bump exceeds 50 %. The Routes view and the ML hotspot module use a similar idea (a road cell staying well above the trip average over repeated passes), simplified here.",
        confidence: "Not estimated: a rule applied to simulated data has no meaningful confidence.",
        next: "On a real bus: repeat passes over the same road cell on different days, compare with a reference monitor, and check traffic and wind. Nothing here identifies a real pollution source." } });
    }
    s.inBump = hi;
    const pmHi = sv.v.pm25 > 60;
    if (pmHi && !s.pmHigh) addEvent("sim", `Simulated PM2.5 above 60 µg/m³ (${sv.v.pm25.toFixed(0)})`, { comp: "pm" });
    s.pmHigh = pmHi;
    if (Math.floor(prevT / tr) !== Math.floor(s.t / tr)) { addEvent("sim", "Simulated trip complete; starting again", { comp: "gps" }); s.inBump = false; s.pmHigh = false; }
  }
  function simReset() {
    const s = S.sim; Object.assign(s, { t: 0, hist: {}, hot: null, inBump: false, pmHigh: false, started: false, warmDone: false, fixDone: false, lastK: -1 }); S.timeline.sim = [];
    renderTimeline(); if (S.mode === "sim") { S.why = null; renderWhy(); }
  }

  /* ------------------------------------------------------------------ operation card + mini map */
  let map = null, busMarker = null, routeLayer = null, mapRoute = null;
  function ensureMap() {
    if (map || !window.L || !$("#twMap")) return;
    map = L.map("twMap", { scrollWheelZoom: false, zoomControl: true }).setView(window.AERONEX_CITY.destination.map_center, 10);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 18, attribution: "&copy; OpenStreetMap contributors" }).addTo(map);
    routeLayer = L.layerGroup().addTo(map);
    busMarker = L.circleMarker([17.4, 78.4], { radius: 9, color: "#06202b", weight: 3, fillColor: "#f59e0b", fillOpacity: 1 }).bindTooltip("Bus position");
    if (AX.routes) AX.routes.ensure().then(() => { drawRoute(); updateOps(); }).catch(() => {});
    drawRoute();
  }
  function drawRoute() {
    if (!map || !routeLayer || !AX.routes) return; const r = routeOf(); if (!r) return;
    const key = r.id + (r.path ? ":" + r.path.length : ""); if (mapRoute === key) return; mapRoute = key;
    routeLayer.clearLayers();
    const pts = r.path || [[r.from.lat, r.from.lon], ...r.via.map((v) => [v.lat, v.lon]), [AX.routes.JNTU.lat, AX.routes.JNTU.lon]];
    const line = L.polyline(pts, { color: r.color, weight: 4, opacity: 0.7, dashArray: S.mode === "sim" ? "6 8" : null }).addTo(routeLayer);
    map.fitBounds(line.getBounds(), { padding: [20, 20] });
  }
  function updateOps() {
    const snap = cache ? cache.snap : snapshot(), sim = S.mode === "sim", H = AX.hw;
    $$("#twRoute,#twPlay,#twSpeed,#twReset").forEach((c) => { c.disabled = !sim; });
    $("#twPlay").textContent = S.sim.running ? "Pause" : "Play";
    const prog = sim ? snap.progress : 0;
    $("#twProg i").style.width = (prog * 100).toFixed(0) + "%";
    const r = routeOf();
    let info;
    if (sim) info = `<span class="src src-sim">SIMULATED ROUTE PLAYBACK</span> ${r ? esc(r.name) : "Route"}, ${(prog * 100).toFixed(0)} % of ${((routeLenM()) / 1000).toFixed(1)} km. Speed ${snap.v.kmh.toFixed(0)} km/h (simulated).`;
    else info = `<span class="src src-hw">LIVE</span> Route playback is a Simulation feature. In Live mode the bus position comes from the GPS only and is never invented.`;
    $("#twOpsInfo").innerHTML = info;
    // location card + marker
    let loc = "", mk = null, mkc = "#f59e0b";
    if (sim) { const v = snap.v; loc = snap.fixed ? `<b>Simulated position</b> ${v.lat.toFixed(5)}, ${v.lon.toFixed(5)}` : `<b>Simulated:</b> waiting for a simulated GPS fix`; mk = snap.fixed && v.lat != null ? [v.lat, v.lon] : null; }
    else if (!H) loc = "Hardware module not loaded.";
    else {
      const g = cache ? cache.comps.gps : null;
      if (g && g.status === "live") { loc = `<b>GPS position</b> ${snap.v.lat.toFixed(5)}, ${snap.v.lon.toFixed(5)}${snap.v.kmh != null ? ", " + snap.v.kmh.toFixed(0) + " km/h" : ""} <small>at ${hms(snap.at)}</small>`; mk = [snap.v.lat, snap.v.lon]; mkc = "#34d399"; }
      else if (snap.lastFix) { loc = `<b>Location unavailable.</b> Last valid fix ${snap.lastFix.lat.toFixed(5)}, ${snap.lastFix.lon.toFixed(5)} at ${hms(snap.lastFix.t)} (${ago(Date.now() - snap.lastFix.t)} ago): stale.`; mk = [snap.lastFix.lat, snap.lastFix.lon]; mkc = "#94a3b8"; }
      else loc = `<b>Location unavailable.</b> ${g && g.status === "planned" ? "The current firmware does not send GPS data." : "No GPS fix has been received."}`;
    }
    $("#twLoc").innerHTML = loc;
    if (map) {
      if (mk) { busMarker.setLatLng(mk).setStyle({ fillColor: mkc }); if (!map.hasLayer(busMarker)) busMarker.addTo(map); busMarker.setTooltipContent(sim ? "Simulated bus position" : mkc === "#34d399" ? "GPS position" : "Last valid GPS fix (stale)"); }
      else if (map.hasLayer(busMarker)) map.removeLayer(busMarker);
      drawRoute();
    }
  }

  /* ------------------------------------------------------------------ 3D scene wiring */
  function statusMap() { const m = {}; D.COMPONENTS.forEach((c) => { const s = D.STATUS[cache.comps[c.id].status]; m[c.id] = { color: s.color }; }); return m; }
  function motionKmh() { const { snap, comps } = cache; if (S.mode === "sim") return S.sim.running ? Math.min(60, snap.v.kmh * 1.0) : 0; return comps.gps.status === "live" && snap.v.kmh != null ? snap.v.kmh : 0; }
  function syncScene() { if (!S.scene) return; S.scene.setStatus(statusMap()); S.scene.setMotion(motionKmh()); }
  function select(id) {
    S.sel = id; if (S.scene) S.scene.select(id === "sensors-all" ? "sensors-all" : id);
    renderList(); renderDetail();
  }
  function emitPulses(kind) {
    if (!S.scene) return; const { comps } = cache;
    const ids = SENSOR_IDS.filter((id) => ["live", "warming", "simulated"].includes(comps[id].status));          // only sensors that really have (or, in Simulation, simulate) a value
    ids.forEach((id, i) => S.scene.pulse("data:" + id, kind, i === 0 ? () => { if (S.flowOn) chain(kind); } : null));
  }
  function chain(kind) {
    const sc = S.scene, sy = AX.hw ? AX.hw.sync() : null;
    sc.pulse("flow:link", kind, () => sc.pulse("flow:store", kind, () => {
      const goOn = kind === "sim" || (sy && sy.official && sy.lastSaved && Date.now() - sy.lastSaved < 120000);
      if (goOn) sc.pulse("flow:analysis", kind, () => sc.pulse("flow:dash", kind));
    }));
  }
  function onReading() {
    if (S.mode !== "live" || !S.viewActive) return;
    const now = Date.now(); if (now - S.live.lastPulse < 1800) return; S.live.lastPulse = now;
    refresh(false); emitPulses("live");
  }
  async function ensureScene() {
    if (S.scene || S.loading) return;
    S.loading = true; $("#twLoading").hidden = false; $("#twErr").hidden = true;
    try {
      await AX.twin3d.loadLibs();
      S.scene = AX.twin3d.create($("#twView"), $("#twCanvas"), { onSelect: (id, kind) => { if (kind === "stage") { S.flowStage = id; if (!S.flowOn) setFlow(true); renderFlow(); S.scene.select(id); } else select(id); }, onHover: tip });
      S.scene.setTouchControl(!coarse || S.touch);
      S.scene.setLayers(S.layers); S.scene.setView(S.view); S.scene.setExploded(S.exploded); if (S.flowOn) S.scene.setFlow(true);
      S.scene.setActive(S.viewActive); S.scene.select(S.sel); syncScene();
      $("#twLoading").hidden = true;
    } catch (e) {
      S.failed = true; $("#twLoading").hidden = true; const er = $("#twErr"); er.hidden = false;
      er.innerHTML = `<b>The 3D view could not start.</b> ${esc(e && e.message ? e.message : "WebGL or the 3D library is unavailable")}. Everything else on this page still works: components, readings, data flow, timeline and the map.<br><button type="button" class="btn btn-ghost" id="twRetry">Try again</button>`;
    } finally { S.loading = false; }
  }
  function tip(h, x, y) {
    const t = $("#twTip"); if (!h) { t.hidden = true; return; }
    const w = $("#twView").getBoundingClientRect(); let name, st = "";
    if (h.kind === "part") { name = CBY[h.id] ? CBY[h.id].name : h.id; const d = cache && cache.comps[h.id]; if (d) st = D.STATUS[d.status].label; }
    else { const f = D.FLOW.find((q) => q.id === h.id); name = f ? f.name : h.id; st = "data-flow stage"; }
    t.hidden = false; t.innerHTML = `<b>${esc(name)}</b><span>${esc(st)}</span>`; t.style.left = Math.min(x - w.left + 14, w.width - 230) + "px"; t.style.top = (y - w.top + 14) + "px";
  }

  /* ------------------------------------------------------------------ mode, flow, view controls */
  function setMode(m) {
    if (S.mode === m) return; S.mode = m;
    $("#twModeLive").setAttribute("aria-pressed", m === "live"); $("#twModeSim").setAttribute("aria-pressed", m === "sim");
    $("#twView").classList.toggle("is-sim", m === "sim"); S.why = null; refresh(true); renderTimeline(); renderWhy(); if (S.scene) S.scene.setMotion(0);
  }
  function setFlow(on) {
    S.flowOn = on; $("#twFlowToggle").setAttribute("aria-pressed", on); $("#twFlowBox").hidden = false; $("#twFlowBox").classList.toggle("on", on);
    if (S.scene) S.scene.setFlow(on); renderFlow();
  }
  function setView(v) { S.view = v; $("#twViewExt").setAttribute("aria-pressed", v === "exterior"); $("#twViewInsp").setAttribute("aria-pressed", v === "inspect"); if (S.scene) { S.scene.setView(v); if (v === "inspect") S.scene.preset("enclosure"); } }

  /* ------------------------------------------------------------------ refresh loop (only while this view is open) */
  let lastDetailAt = 0;
  function refresh(full) {
    if (!S.opened) return;
    cache = allDescribed();
    if (S.mode === "live") watchLive(cache.snap, cache.comps);
    renderChips(); renderBanner(); updateOps(); syncScene();
    const now = Date.now();
    if (full || now - lastDetailAt > 900) { lastDetailAt = now; renderList(); renderDetail(); renderFlow(); }
  }
  let timer = 0, simTimer = 0;
  function startTimers() {
    stopTimers();
    timer = setInterval(() => refresh(false), 1000);
    simPrev = performance.now();
    simTimer = setInterval(() => {
      const n = performance.now(), dt = Math.min(0.5, (n - simPrev) / 1000); simPrev = n;
      if (S.mode === "sim" && S.viewActive) {
        simStep(dt); S.sim.pulseAcc = (S.sim.pulseAcc || 0) + dt;
        if (S.sim.running && S.sim.pulseAcc > 2) { S.sim.pulseAcc = 0; refresh(false); emitPulses("sim"); }
      }
    }, 200);
  }
  function stopTimers() { clearInterval(timer); clearInterval(simTimer); timer = simTimer = 0; }

  function setViewActive(on) {
    S.viewActive = on;
    if (on) { startTimers(); refresh(true); if (S.scene) S.scene.setActive(true); }
    else { stopTimers(); if (S.scene) S.scene.setActive(false); }
  }

  /* ------------------------------------------------------------------ build static UI pieces and bind events */
  function buildStatic() {
    $("#twLegend").innerHTML =
      `<div><h5>Status</h5>${["live", "warming", "disconnected", "simulated", "planned", "nodata"].map((k) => `<span class="lg"><i style="--c:${D.STATUS[k].color}"></i>${D.STATUS[k].label}</span>`).join("")}</div>
       <div><h5>Connections</h5><span class="lg"><i class="ln" style="--c:#22d3ee"></i>Data</span><span class="lg"><i class="ln" style="--c:#ef4444"></i>Power</span><span class="lg"><i class="ln dash" style="--c:#fbbf24"></i>Wireless (GNSS signal)</span></div>
       <div><h5>Provenance</h5>${["measured", "model", "simulated", "ai"].map((k) => provChip(k)).join(" ")}<small>No AI prediction is shown by the twin itself.</small></div>
       <div><h5>Pulses</h5><span class="lg"><i style="--c:#5eead4"></i>Real reading arrived</span><span class="lg"><i style="--c:#f59e0b"></i>Illustrative</span></div>`;
    $("#twRoute").innerHTML = (AX.routes ? AX.routes.list : window.AERONEX_CITY.destination.routes).map((r) => `<option value="${r.id}">${esc(r.name)}</option>`).join("");
  }
  function bind() {
    $("#twModeLive").addEventListener("click", () => setMode("live")); $("#twModeSim").addEventListener("click", () => setMode("sim"));
    $("#twConnect").addEventListener("click", () => { if (AX.hw) AX.hw.connect(); });
    $("#twList").addEventListener("click", (e) => { const b = e.target.closest("[data-comp]"); if (b) { select(b.dataset.comp); if (S.scene) S.scene.focus(b.dataset.comp); } });
    $("#twDetail").addEventListener("click", (e) => {
      if (e.target.closest("#twFocus") && S.scene && S.sel) S.scene.focus(S.sel);
      if (e.target.closest("#twFull")) { select(null); if (S.scene) S.scene.preset(S.flowOn ? "wide" : "iso"); }
    });
    $$("[data-cam]").forEach((b) => b.addEventListener("click", () => { if (S.scene) S.scene.preset(b.dataset.cam); }));
    $("#twViewExt").addEventListener("click", () => setView("exterior")); $("#twViewInsp").addEventListener("click", () => setView("inspect"));
    $("#twExplode").addEventListener("change", (e) => { S.exploded = e.target.checked; if (S.scene) S.scene.setExploded(S.exploded); });
    [["twLPower", "power"], ["twLData", "data"], ["twLWire", "wireless"]].forEach(([id, k]) => $("#" + id).addEventListener("change", (e) => { S.layers[k] = e.target.checked; if (S.scene) S.scene.setLayers(S.layers); }));
    $("#twFlowToggle").addEventListener("click", () => setFlow(!S.flowOn));
    $("#twReset3d").addEventListener("click", () => {
      S.exploded = false; $("#twExplode").checked = false; setView("exterior"); if (S.flowOn) setFlow(false); select(null);
      Object.keys(S.layers).forEach((k) => (S.layers[k] = true)); ["twLPower", "twLData", "twLWire"].forEach((i) => ($("#" + i).checked = true));
      if (S.scene) { S.scene.setLayers(S.layers); S.scene.setExploded(false); S.scene.preset("iso"); }
    });
    $("#twTouch").addEventListener("click", () => { S.touch = !S.touch; $("#twTouch").setAttribute("aria-pressed", S.touch); $("#twTouch").textContent = S.touch ? "3D touch control: on (page scroll off over the model)" : "3D touch control: off (swipe scrolls the page)"; if (S.scene) S.scene.setTouchControl(S.touch); });
    $("#twFlowBody").addEventListener("click", (e) => { const b = e.target.closest("[data-stage]"); if (!b) return; S.flowStage = b.dataset.stage; if (!S.flowOn) setFlow(true); renderFlow();
      if (S.scene) { const map2 = { sensor: "sensors-all", esp32: "esp32" }; const sel = map2[S.flowStage] || S.flowStage; S.scene.select(sel); if (map2[S.flowStage]) S.scene.focus(sel === "sensors-all" ? "enclosure" : sel); else S.scene.focus(S.flowStage); } });
    $("#twTimeBody").addEventListener("click", (e) => { const b = e.target.closest("[data-ev]"); if (!b) return; const ev = S.timeline[S.mode][+b.dataset.ev]; if (!ev) return; if (ev.comp) { select(ev.comp); if (S.scene) S.scene.focus(ev.comp); } if (ev.why) { S.why = ev; renderWhy(); $("#twWhy").scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" }); } });
    $("#twRoute").addEventListener("change", (e) => { S.sim.route = e.target.value; simReset(); mapRoute = null; drawRoute(); updateOps(); });
    $("#twPlay").addEventListener("click", () => { S.sim.running = !S.sim.running; updateOps(); });
    $("#twSpeed").addEventListener("change", (e) => { S.sim.speed = +e.target.value; });
    $("#twReset").addEventListener("click", () => { simReset(); refresh(true); });
    root.addEventListener("click", (e) => { if (e.target.closest("#twRetry")) { S.failed = false; ensureScene(); } });
    $("#twCanvas").addEventListener("keydown", (e) => { if (e.key === "Escape") { select(null); if (S.scene) S.scene.preset(S.flowOn ? "wide" : "iso"); } });
    $("#twTouch").hidden = !coarse;
    window.addEventListener("aeronex:reading", onReading);
    window.addEventListener("aeronex:hwstatus", () => { if (S.viewActive) refresh(true); });
    document.addEventListener("visibilitychange", () => setViewActive(S.opened && !document.hidden && document.body.dataset.view === "twin"));
    window.addEventListener("pagehide", () => { if (S.scene) { S.scene.destroy(); S.scene = null; } });
    new IntersectionObserver((es) => { if (S.scene) S.scene.setActive(es[0].isIntersecting && S.viewActive); }, { threshold: 0.05 }).observe($("#twView"));
  }

  /* ------------------------------------------------------------------ open / close (lazy: nothing heavy happens until the view is opened) */
  function onOpen() {
    if (!S.opened) {
      S.opened = true; buildStatic(); bind();
      const H = AX.hw; setMode(H && (H.connected() || H.last()) ? "live" : "sim");
      S.mode = S.mode || "sim";
      $("#twSpeed").value = String(S.sim.speed);
      renderTimeline(); renderWhy(); renderFlow(); $("#twFlowBox").hidden = false;
    }
    setViewActive(!document.hidden);
    ensureMap(); setTimeout(() => { if (map) map.invalidateSize(); }, 80);
    ensureScene();
  }
  window.addEventListener("aeronex:view", (e) => {
    if (e.detail === "twin") onOpen(); else if (S.opened) setViewActive(false);
  });
  if (document.body.dataset.view === "twin") onOpen();

  AX.twin = { state: S, select, setMode, describe: (id) => describe(id, snapshot()) };      // small read-only surface for debugging and tests
})();
