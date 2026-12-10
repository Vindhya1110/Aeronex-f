/* HexaShield dashboard (part of Aeronex). Shows simulated values by default (a gentle random walk around sensorData.json)
   and real values once the HexaShield ESP32 is connected over USB (Web Serial). Added sensors: MQ-2 and MQ-9.
   ESP32 line format, one per reading, either JSON or key=value pairs, e.g.
     {"temperature":24.7,"humidity":41.9,"ldr":2568,"gas":520,"aqi":29,"gas1":540,"gas2":500,"mq2":410,"mq9":330}
     temperature=24.7,humidity=41.9,ldr=2568,gas=520,aqi=29,gas1=540,gas2=500,mq2=410,mq9=330
   mq2 / mq9 are raw ADC values (0-4095): proxy indices, not gas concentrations. */
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const HIST = 40;
  let v = { temperature: 24.7, humidity: 41.9, ldr: 2568, gas: 520, aqi: 29, gas1: 540, gas2: 500, mq2: 410, mq9: 330 };
  let live = false;
  const hist = { t: [], ldr: [], temp: [], hum: [], aqi: [], gas1: [], gas2: [], mq2: [], mq9: [] };
  const charts = {};

  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const walk = (x, step, a, b) => clamp(x + (Math.random() - 0.5) * step, a, b);

  function paint() {
    $("ldrValue").textContent = Math.round(v.ldr);
    $("tempValue").textContent = v.temperature.toFixed(1) + "°C";
    $("humidityValue").textContent = v.humidity.toFixed(1) + "%";
    $("mq-135-card-1").textContent = Math.round(v.gas1);
    $("mq-135-card-2").textContent = Math.round(v.gas2);
    $("mq2Value").textContent = Math.round(v.mq2);
    $("mq9Value").textContent = Math.round(v.mq9);
    document.querySelector(".gauge-reading").textContent = Math.round(v.gas);
    const f = clamp(v.aqi / 300, 0, 1);                                  // gauge: 0..300
    document.querySelector(".gauge-fill").style.strokeDashoffset = String(251 * (1 - f));
    document.querySelector(".needle").style.transform = `rotate(${-90 + 180 * f}deg)`;
    document.querySelector(".mq-2-card").classList.toggle("warn", v.mq2 > 2000);
    document.querySelector(".mq-9-card").classList.toggle("warn", v.mq9 > 2000);
  }

  function record() {
    const t = new Date().toLocaleTimeString();
    const push = (k, x) => { hist[k].push(x); if (hist[k].length > HIST) hist[k].shift(); };
    push("t", t); push("ldr", v.ldr); push("temp", v.temperature); push("hum", v.humidity); push("aqi", v.aqi);
    push("gas1", v.gas1); push("gas2", v.gas2); push("mq2", v.mq2); push("mq9", v.mq9);
    Object.values(charts).forEach((c) => c.update("none"));
  }

  function mk(id, type, sets, fill) {
    const el = $(id); if (!el || !window.Chart) return;
    charts[id] = new Chart(el, {
      type: "line",
      data: { labels: hist.t, datasets: sets.map((s) => ({ label: s[0], data: hist[s[1]], borderColor: s[2], backgroundColor: s[2] + "44", fill: !!fill, tension: 0.35, pointRadius: 0, borderWidth: 2 })) },
      options: { responsive: true, animation: false, plugins: { legend: { labels: { color: "#e7d9a8" } } },
        scales: { x: { ticks: { color: "#c9bb86", maxTicksLimit: 6 }, grid: { color: "#ffffff14" } }, y: { ticks: { color: "#c9bb86" }, grid: { color: "#ffffff14" } } } },
    });
  }
  function initCharts() {
    if (!window.Chart) { document.querySelectorAll(".chart-card").forEach((c) => { c.insertAdjacentHTML("afterbegin", '<p style="color:#e7d9a8;padding:20px">Charts need an internet connection (Chart.js).</p>'); }); return; }
    mk("ldrChart", "line", [["LDR (lux)", "ldr", "#facc15"]]);
    mk("tempChart", "line", [["Temperature (°C)", "temp", "#fb923c"]], true);
    mk("humidityChart", "line", [["Humidity (%)", "hum", "#38bdf8"]], true);
    mk("aqiChart", "line", [["MQ-135 (1) inside", "gas1", "#ef4444"], ["MQ-135 (2) outside", "gas2", "#22c55e"]]);
    mk("mqChart", "line", [["MQ-2 smoke / LPG", "mq2", "#f97316"], ["MQ-9 CO / flammable", "mq9", "#a78bfa"]]);
  }

  function simulate() {
    if (live) return;
    v.temperature = walk(v.temperature, 0.4, 18, 40); v.humidity = walk(v.humidity, 1, 20, 90);
    v.ldr = walk(v.ldr, 90, 300, 4000); v.gas = walk(v.gas, 20, 100, 1500); v.aqi = walk(v.aqi, 3, 5, 280);
    v.gas1 = walk(v.gas1, 25, 150, 1600); v.gas2 = walk(v.gas2, 25, 100, 1200);
    v.mq2 = walk(v.mq2, 30, 150, 2500); v.mq9 = walk(v.mq9, 25, 120, 2200);
    paint(); record();
  }

  /* ---------- real ESP32 over USB (Web Serial; Chrome / Edge) ---------- */
  function parseLine(line) {
    line = line.trim(); if (!line) return null;
    let o = null;
    if (line[0] === "{") { try { o = JSON.parse(line); } catch (e) { return null; } }
    else { o = {}; line.split(",").forEach((p) => { const [k, x] = p.split("="); if (k && x !== undefined) o[k.trim()] = parseFloat(x); }); }
    const out = {}; let n = 0;
    Object.keys(v).forEach((k) => { if (typeof o[k] === "number" && isFinite(o[k])) { out[k] = o[k]; n++; } });
    return n ? out : null;
  }
  async function connect() {
    const state = $("espState"), btn = $("espBtn");
    if (!("serial" in navigator)) { state.textContent = "This browser cannot open a USB port. Use Chrome or Edge."; return; }
    try {
      const port = await navigator.serial.requestPort();
      await port.open({ baudrate: 115200, baudRate: 115200 });
      live = true; btn.disabled = true; state.textContent = "ESP32 connected: showing real readings.";
      const tag = $("simTag"); if (tag) tag.textContent = "LIVE · HEXASHIELD ESP32";
      const dec = new TextDecoderStream(); port.readable.pipeTo(dec.writable);
      const reader = dec.readable.getReader(); let buf = "";
      for (;;) {
        const { value, done } = await reader.read(); if (done) break;
        buf += value; let i;
        while ((i = buf.indexOf("\n")) >= 0) { const r = parseLine(buf.slice(0, i)); buf = buf.slice(i + 1); if (r) { Object.assign(v, r); paint(); record(); } }
      }
    } catch (e) { state.textContent = "Could not use the port: " + (e && e.message ? e.message : e); }
    live = false; btn.disabled = false;
  }

  async function start() {
    try { const r = await fetch("sensorData.json", { cache: "no-store" }); if (r.ok) { const j = await r.json(); Object.keys(v).forEach((k) => { if (typeof j[k] === "number") v[k] = j[k]; }); } } catch (e) { /* keep defaults */ }
    const grid = document.querySelector(".sensor-grid");
    grid.insertAdjacentHTML("beforebegin", '<div style="text-align:center"><span class="sim-tag" id="simTag">SIMULATED DATA</span></div>');
    $("espBtn").addEventListener("click", connect);
    initCharts(); paint();
    for (let i = 0; i < 20; i++) simulate();
    setInterval(simulate, 2000);
    if (typeof startLdrMonitoring === "function") startLdrMonitoring();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
