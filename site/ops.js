/* Officials' operations panels (these replace the old separate Analytics dashboard):
     Live AQI   -> Network overview        (every zone: AQI, raw PM, early warning, source, devices)
     Map        -> City heatmap            (AQI estimated between sensors)
     Forecast   -> Zone forecast + Zone detail (learned-model forecast with 80% band; PM history and quality flags)
     Control    -> Source insight + Node health
   All data comes from the backend API with the official's session; nothing here is calibrated or invented. */
(() => {
  "use strict";
  const AX = (window.Aeronex = window.Aeronex || {});
  const C = AX.core, U = AX.util;
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = C.esc, num = U.num, cpcb = U.cpcb;
  const isAdmin = () => !!(AX.me && AX.me() && AX.me().role === "admin");
  const J = (path) => C.getJson(path).catch(() => null);
  const chip = (v) => { const c = v == null ? null : cpcb(v); return c ? `<span class="aq-chip" style="--c:${c.c}">${c.name}</span>` : ""; };
  const hlabel = (m) => (m < 120 ? m + " min" : m / 60 + " h");
  let zones = [], warn = {}, zoneId = null;

  /* ---------- tiny canvas line chart ---------- */
  function lineChart(cv, series, o = {}) {
    const dpr = window.devicePixelRatio || 1, W = cv.clientWidth || 600, H = o.h || 220;
    cv.width = W * dpr; cv.height = H * dpr; cv.style.height = H + "px";
    const g = cv.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    const L = 44, R = 12, T = 10, B = o.labels ? 26 : 18;
    const xs = series.flatMap((s) => s.pts.map((p) => p[0])), ys = series.flatMap((s) => s.pts.flatMap((p) => p.slice(1)).filter((v) => v != null));
    if (!xs.length || !ys.length) { g.fillStyle = "#a9c9d4"; g.fillText("No data in this range.", L, 40); return; }
    const x0 = Math.min(...xs), x1 = Math.max(...xs) || x0 + 1, y0 = Math.min(0, ...ys), y1 = Math.max(...ys) * 1.08 || 1;
    const X = (x) => L + ((x - x0) / (x1 - x0 || 1)) * (W - L - R), Y = (y) => H - B - ((y - y0) / (y1 - y0 || 1)) * (H - T - B);
    g.strokeStyle = "rgba(255,255,255,.12)"; g.fillStyle = "#a9c9d4"; g.font = "11px sans-serif"; g.lineWidth = 1;
    for (let i = 0; i <= 4; i++) { const v = y0 + ((y1 - y0) * i) / 4, y = Y(v); g.beginPath(); g.moveTo(L, y); g.lineTo(W - R, y); g.stroke(); g.fillText(Math.round(v), 6, y + 4); }
    if (o.labels) o.labels.forEach(([x, t]) => { g.fillText(t, Math.min(Math.max(X(x) - 14, L), W - R - 40), H - 6); });
    series.forEach((s) => {
      if (s.band) {                                              // [x, lo, hi]
        g.fillStyle = s.color + "33"; g.beginPath();
        s.pts.forEach((p, i) => (i ? g.lineTo(X(p[0]), Y(p[2])) : g.moveTo(X(p[0]), Y(p[2]))));
        [...s.pts].reverse().forEach((p) => g.lineTo(X(p[0]), Y(p[1]))); g.closePath(); g.fill(); return;
      }
      g.strokeStyle = s.color; g.lineWidth = s.w || 2; g.setLineDash(s.dash || []); g.beginPath(); let pen = false;
      s.pts.forEach((p) => { if (p[1] == null) { pen = false; return; } pen ? g.lineTo(X(p[0]), Y(p[1])) : g.moveTo(X(p[0]), Y(p[1])); pen = true; });
      g.stroke(); g.setLineDash([]);
      if (s.dots) s.pts.forEach((p) => { if (p[1] != null) { g.fillStyle = s.color; g.beginPath(); g.arc(X(p[0]), Y(p[1]), 3, 0, 7); g.fill(); } });
    });
    if (o.legend) { let x = L; series.filter((s) => !s.band).forEach((s) => { g.fillStyle = s.color; g.fillRect(x, 2, 10, 3); g.fillStyle = "#e6f6fb"; g.fillText(s.name, x + 14, 8); x += 24 + g.measureText(s.name).width; }); }
  }

  /* ---------- zones (shared by every panel) ---------- */
  async function loadZones() {
    const [z, w] = await Promise.all([J("/v1/zones"), J("/v1/insights/early-warning")]);
    if (z && z.zones) zones = z.zones;
    warn = w && w.zones ? Object.fromEntries(w.zones.map((x) => [x.zone_id, x])) : {};
    const sel = $("#opZone");
    if (sel && zones.length && sel.options.length !== zones.length) { sel.innerHTML = zones.map((x) => `<option value="${esc(x.zone_id)}">${esc(x.name)}</option>`).join(""); zoneId = zoneId || zones[0].zone_id; }
    if (sel && zoneId) sel.value = zoneId;
  }

  /* ---------- Live AQI: network overview ---------- */
  function renderOverview() {
    const el = $("#opOvGrid"); if (!el) return;
    el.innerHTML = zones.map((z) => {
      const aqi = z.aqi, cov = z.coverage || {}, cur = z.current, sh = z.source_hypothesis, w = warn[z.zone_id], d = z.devices || {};
      let early = "";
      if (w && w.aqi_now != null && w.aqi_now > 300) early = '<p class="op-warn bad">Very Poor now (already above the warning threshold)</p>';
      else if (w && w.very_poor) { const pp = w.poor || {}; early = `<p class="op-warn ${w.very_poor.alert ? "bad" : pp.alert ? "mid" : ""}">${(w.aqi_now || 0) > 200 ? "Poor now" : "Early warning"}: P(Poor in 3 h) ${Math.round((pp.p || 0) * 100)}% &middot; P(Very Poor) ${Math.round(w.very_poor.p * 100)}%${w.limited_history ? " <i>(limited history)</i>" : ""}</p>`; }
      const raw = cur && cur.pm25_ugm3 != null ? `Raw PM2.5 <b>${num(cur.pm25_ugm3, 1)}</b> / PM10 <b>${num(cur.pm10_ugm3, 1)}</b> µg/m³ <small>(${cur.n_samples} samples, ${cur.window_min} min)</small>` : cur ? "No particulate readings in this zone yet (gas / environment only)." : "No readings from this zone yet.";
      return `<article class="op-card"><h3>${esc(z.name)}</h3><div class="op-aqi">${aqi ? `<b style="color:${cpcb(aqi.value).c}">${aqi.value}</b> ${chip(aqi.value)}` : "<b>--</b> <small>AQI not computed yet</small>"}</div>
        <p>${raw}</p>${early}${sh ? `<p>Source: <b>${esc(sh.label)}</b> <small>(confidence ${esc(sh.confidence)})</small></p>` : ""}
        <p class="op-foot">Devices online ${d.online ?? "-"}/${d.total ?? "-"}${z.stale ? " &middot; <b>STALE</b>" : ""}${cov.blind_spot ? " &middot; <b>BLIND SPOT</b>" : ""}</p></article>`;
    }).join("") || '<p class="muted">No zone data yet.</p>';
  }

  /* ---------- Map: city heatmap ---------- */
  async function renderHeat() {
    const msg = $("#opHeatMsg"), cv = $("#opHeatCv"); if (!cv) return;
    const h = await J("/v1/heatmap?n=36");
    if (!h || h.status !== "ok") { msg.textContent = (h && h.reason) || "Heatmap unavailable right now."; cv.hidden = true; return; }
    cv.hidden = false;
    const g = h.grid, lats = g.lats, lons = g.lons, W = cv.clientWidth || 700, Hh = Math.round(W * 0.62), dpr = window.devicePixelRatio || 1;
    cv.width = W * dpr; cv.height = Hh * dpr; cv.style.height = Hh + "px";
    const c = cv.getContext("2d"); c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const la0 = Math.min(...lats), la1 = Math.max(...lats), lo0 = Math.min(...lons), lo1 = Math.max(...lons);
    const dla = lats[1] - lats[0], dlo = lons[1] - lons[0], X = (lo) => ((lo - lo0) / (lo1 + dlo - lo0)) * W, Y = (la) => Hh - ((la - la0) / (la1 + dla - la0)) * Hh;
    const fade = $("#opHeatFade").checked, maxStd = Math.max(1, ...g.std.flat());
    c.fillStyle = "#04141c"; c.fillRect(0, 0, W, Hh);
    lats.forEach((la, i) => lons.forEach((lo, j) => {
      c.globalAlpha = fade ? 1 - 0.7 * (g.std[i][j] / maxStd) : 1; c.fillStyle = cpcb(g.aqi[i][j]).c;
      c.fillRect(X(lo), Y(la + dla), X(lo + dlo) - X(lo) + 1, Y(la) - Y(la + dla) + 1);
    }));
    c.globalAlpha = 1;
    (h.nodes || []).forEach((n) => { c.fillStyle = "#fff"; c.strokeStyle = "#06202b"; c.beginPath(); c.arc(X(n.lon), Y(n.lat), 5, 0, 7); c.fill(); c.stroke(); });
    const loo = g.leave_one_out_mae || {};
    msg.textContent = `${g.points} nodes used (white dots). Method now: ${g.method_used || "gp"} (leave-one-out error: kriging ${num(loo.gp, 0)}, inverse-distance ${num(loo.idw, 0)} AQI points). Data as of ${h.as_of}. ${h.caveat ? h.caveat[0].toUpperCase() + h.caveat.slice(1) + "." : ""}`;
  }

  /* ---------- Forecast: zone forecast + zone detail ---------- */
  async function renderForecast() {
    if (!zoneId) return;
    const f = await J(`/v1/zones/${encodeURIComponent(zoneId)}/forecast`), box = $("#opFcBody");
    if (!f || f.status !== "ok" || !f.forecasts || !f.forecasts.length) { box.innerHTML = '<p class="muted">Forecast unavailable: the analytics worker has not produced one yet.</p>'; return; }
    const w = warn[zoneId], gbt = f.forecasts.filter((r) => r.method === "gbt").sort((a, b) => a.horizon_min - b.horizon_min), base = f.forecasts.filter((r) => r.method !== "gbt");
    const wcards = w && w.very_poor ? `<div class="fc-cards"><div class="fc-card" style="--c:${cpcb(w.aqi_now || 0).c}"><span>AQI now</span><b>${w.aqi_now != null ? Math.round(w.aqi_now) : "--"}</b></div>
      <div class="fc-card"><span>P(Poor, AQI&gt;200) in 3 h</span><b>${Math.round(w.poor.p * 100)}%</b><em>${(w.aqi_now || 0) > 200 ? "already above" : w.poor.alert ? "alert" : ""}</em></div>
      <div class="fc-card"><span>P(Very Poor, AQI&gt;300) in 3 h</span><b>${Math.round(w.very_poor.p * 100)}%</b><em>${(w.aqi_now || 0) > 300 ? "already above" : w.very_poor.alert ? "alert" : ""}</em></div></div>
      ${w.limited_history ? `<p class="hw-note">Limited history (${esc(w.history_hours)} h): the 24 h baselines are missing, so these probabilities are less reliable and raise no events.</p>` : ""}` : "";
    box.innerHTML = `<p class="hw-note">Issued ${esc(f.issued_at)}</p>${wcards}
      ${gbt.length ? `<div class="hw-card"><h3>AQI forecast (learned model, 80% interval)</h3><canvas id="opFcCv"></canvas>
      <div class="tbl-wrap"><table class="pl-t"><thead><tr><th>Horizon</th><th>AQI</th><th>Low (p10)</th><th>High (p90)</th><th>Held-out MAE</th><th>Skill vs best baseline</th></tr></thead><tbody>${gbt.map((r) => `<tr><td>${hlabel(r.horizon_min)}</td><td><b>${num(r.aqi_pred, 0)}</b> ${chip(r.aqi_pred)}</td><td>${num(r.aqi_p10, 0)}</td><td>${num(r.aqi_p90, 0)}</td><td>${num((r.basis || {}).test_mae_aqi, 1)}</td><td>${num((r.basis || {}).test_skill_vs_best_baseline, 2)}</td></tr>`).join("")}</tbody></table></div>
      <p class="hw-note">Gradient-boosted trees on recent AQI, lags, temperature / humidity / pressure and calendar. The 6 h / 24 h / 72 h values are mostly the daily pattern plus today's level. Trained on simulated history; no wind or traffic feed exists yet.</p></div>` : ""}
      ${base.length ? `<details class="hw-card"><summary>Short-horizon baselines (persistence and linear trend, PM)</summary><div class="tbl-wrap"><table class="pl-t"><thead><tr><th>Minutes</th><th>Method</th><th>PM2.5</th><th>PM10</th><th>Confidence</th><th>Note</th></tr></thead><tbody>${base.map((r) => `<tr><td>${r.horizon_min}</td><td>${esc(r.method)}</td><td>${num(r.pm25_pred, 1)}</td><td>${num(r.pm10_pred, 1)}</td><td>${esc(r.confidence ?? "")}</td><td>${esc((r.basis || {}).reason || "")}</td></tr>`).join("")}</tbody></table></div></details>` : ""}
      <p class="hw-note">${esc(f.disclaimer || "")} A blank value means the method had too little data.</p>`;
    const cv = $("#opFcCv");
    if (cv && gbt.length) lineChart(cv, [{ band: true, color: "#5eead4", pts: gbt.map((r, i) => [i, r.aqi_p10, r.aqi_p90]) }, { name: "AQI", color: "#5eead4", dots: true, pts: gbt.map((r, i) => [i, r.aqi_pred]) }],
      { labels: gbt.map((r, i) => [i, hlabel(r.horizon_min)]), h: 220 });                    // evenly spaced horizons (5 min ... 72 h)
  }
  async function renderDetail() {
    if (!zoneId) return;
    const z = zones.find((x) => x.zone_id === zoneId), hrs = +($("#opHours").value || 6), box = $("#opZdBody");
    $("#opHoursTxt").textContent = hrs + " h";
    const to = z && z.last_seen_utc, q = new URLSearchParams({ fields: "pm25_ugm3,pm10_ugm3", include_smoothed: "true", max_points: "200" });
    if (to) { q.set("to", to); q.set("from", new Date(new Date(to).getTime() - hrs * 3600e3).toISOString().replace(/\.\d+Z$/, "Z")); }
    const h = await J(`/v1/zones/${encodeURIComponent(zoneId)}/history?` + q);
    if (!h || !h.points || !h.points.length) { box.innerHTML = '<p class="muted">No history in this range.</p>'; return; }
    const P = h.points.map((p) => ({ t: new Date(p.t).getTime(), v: p.values || {}, s: p.smoothed || {}, n: p.n, f: p.flags || {} }));
    box.innerHTML = `<div class="hw-card"><h3>PM2.5: raw vs smoothed (µg/m³)</h3><canvas id="opZd25"></canvas></div><div class="hw-card"><h3>PM10: raw vs smoothed (µg/m³)</h3><canvas id="opZd10"></canvas></div>
      <details class="hw-card"><summary>Quality flags per bucket</summary><div class="tbl-wrap"><table class="pl-t"><thead><tr><th>Time</th><th>n</th><th>Warm-up</th><th>GPS invalid</th><th>Sensor fault</th></tr></thead><tbody>${P.slice(-60).reverse().map((p) => `<tr><td>${new Date(p.t).toLocaleTimeString()}</td><td>${p.n}</td><td>${p.f.warmup_samples ?? 0}</td><td>${p.f.gps_invalid_samples ?? 0}</td><td>${p.f.sensor_fault_samples ?? 0}</td></tr>`).join("")}</tbody></table></div></details>
      <p class="hw-note">Raw values are never altered; smoothed is the worker's separate rolling mean.</p>`;
    const lab = [P[0], P[Math.floor(P.length / 2)], P[P.length - 1]].map((p) => [p.t, new Date(p.t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })]);
    lineChart($("#opZd25"), [{ name: "raw", color: "#94a3b8", w: 1.5, pts: P.map((p) => [p.t, p.v.pm25_ugm3 ?? null]) }, { name: "smoothed", color: "#5eead4", pts: P.map((p) => [p.t, p.s.pm25_ugm3 ?? null]) }], { legend: true, labels: lab });
    lineChart($("#opZd10"), [{ name: "raw", color: "#94a3b8", w: 1.5, pts: P.map((p) => [p.t, p.v.pm10_ugm3 ?? null]) }, { name: "smoothed", color: "#38bdf8", pts: P.map((p) => [p.t, p.s.pm10_ugm3 ?? null]) }], { legend: true, labels: lab });
  }

  /* ---------- Control room: source insight + node health ---------- */
  function renderSource() {
    const el = $("#ocSourceBody"); if (!el) return;
    el.innerHTML = zones.map((z) => {
      const sh = z.source_hypothesis;
      if (!sh) return `<div class="pcard"><h3>${esc(z.name)}</h3><p class="note">Context: ${esc(z.source_context || "")}</p><p>No hypothesis yet.</p></div>`;
      const conf = Math.min(Math.max(+sh.confidence || 0, 0), 1), ml = (sh.features || {}).ml_attribution;
      const rule = { "probable traffic/combustion signature": "traffic", "probable dust-dominant signature": "dust", "probable smoke/combustion signature": "smoke", "insufficient evidence": "background" }[sh.label];
      const mls = ml && ({ industrial: "smoke" }[ml.label] || ml.label);
      const disagree = ml && rule && mls !== rule && !(rule === "background" && ["industrial", "background"].includes(ml.label));
      const probs = ml ? Object.entries(ml.probabilities || {}).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<div class="op-bar"><span>${esc(k)}</span><i style="--w:${Math.round(v * 100)}%"></i><b>${Math.round(v * 100)}%</b></div>`).join("") : "";
      return `<div class="pcard"><h3>${esc(z.name)}</h3><p class="note">Context: ${esc(z.source_context || "")} | tags: ${esc((z.source_tags || []).join(", "))}</p>
        <p><b>${esc(sh.label)}</b></p><div class="op-bar"><span>confidence</span><i style="--w:${Math.round(conf * 100)}%"></i><b>${sh.confidence}</b></div>
        <p class="note">${sh.label === "insufficient evidence" ? "confidence that no rule fits (ordinal, not a probability)" : "ordinal evidence strength, not a probability"}</p>
        ${ml ? `<p><b>Learned classifier:</b> ${esc(ml.label)} (${Math.round(ml.probability * 100)}%)</p>${disagree ? '<p class="op-warn mid">The rule set and the learned classifier disagree here. The classifier was trained only on the simulator own episodes, so treat disagreement as a prompt to look closer, not as a verdict.</p>' : ""}${probs}` : ""}
        <p class="note">${esc(sh.note || "")}</p></div>`;
    }).join("") || '<p class="muted">No zones yet.</p>';
  }
  async function renderNodes() {
    const el = $("#ocNodesBody"); if (!el) return;
    const [d, cal] = await Promise.all([J("/v1/devices"), J("/v1/insights/calibration")]);
    const devs = (d && d.devices) || [], online = devs.filter((x) => x.status === "online").length;
    const rows = devs.map((x) => `<tr><td>${esc(x.device_id)}</td><td>${esc(x.kind)}</td><td>${esc(x.zone_id || "-")}</td><td><span class="op-st ${x.status === "online" ? "ok" : "off"}">${esc(x.status)}</span></td><td>${x.last_age_s ?? "-"}</td><td>${x.last_sequence ?? "-"}</td><td>${x.warmup ? "yes" : "no"}</td><td>${esc((x.sensor_faults || []).join(", ") || "-")}</td><td>${esc(x.firmware_version || "")}</td><td>${esc(x.calibration_version || "")}</td></tr>`).join("");
    const covRows = zones.map((z) => `<tr><td>${esc(z.name)}</td><td>${(z.devices || {}).online ?? "-"}/${(z.devices || {}).total ?? "-"}</td><td>${(z.coverage || {}).last_sample_age_s ?? "-"}</td><td>${(z.coverage || {}).blind_spot ? "yes" : "no"}</td></tr>`).join("");
    const drift = cal && cal.status === "ok" && cal.buses && cal.buses.length ? `<h4>Sensor drift correction (mobile nodes)</h4><p class="note">${esc(cal.note || "")}</p><div class="tbl-wrap"><table class="pl-t"><thead><tr>${Object.keys(cal.buses[0]).map((k) => `<th>${esc(k)}</th>`).join("")}</tr></thead><tbody>${cal.buses.map((b) => `<tr>${Object.values(b).map((v) => `<td>${esc(typeof v === "number" ? +v.toFixed(3) : v ?? "")}</td>`).join("")}</tr>`).join("")}</tbody></table></div>` : "";
    el.innerHTML = `<div class="kpis"><div><b>${online}/${devs.length}</b><span>devices online</span></div><div><b>${devs.length - online}</b><span>offline</span></div></div>
      <div class="pcard tbl-wrap"><table class="pl-t"><thead><tr><th>Device</th><th>Kind</th><th>Zone</th><th>Status</th><th>Age (s)</th><th>Last seq</th><th>Warm-up</th><th>Faults</th><th>Firmware</th><th>Calibration</th></tr></thead><tbody>${rows}</tbody></table></div>
      ${drift}<h4>Zone coverage</h4><div class="pcard tbl-wrap"><table class="pl-t"><thead><tr><th>Zone</th><th>Devices online</th><th>Last sample age (s)</th><th>Blind spot</th></tr></thead><tbody>${covRows}</tbody></table></div>`;
  }

  /* ---------- wiring ---------- */
  let timer = 0;
  async function refresh(view) {
    if (!isAdmin()) return;
    await loadZones();
    if (view === "live") renderOverview();
    else if (view === "map") renderHeat();
    else if (view === "forecast") { renderForecast(); renderDetail(); }
    else if (view === "control") { renderSource(); renderNodes(); }
  }
  const active = () => document.body.dataset.view;
  window.addEventListener("aeronex:view", (e) => { clearInterval(timer); if (["live", "map", "forecast", "control"].includes(e.detail)) { refresh(e.detail); timer = setInterval(() => refresh(active()), 30000); } });
  window.addEventListener("aeronex:auth", () => { if (isAdmin() && ["live", "map", "forecast", "control"].includes(active())) refresh(active()); });
  const sel = $("#opZone"); if (sel) sel.addEventListener("change", () => { zoneId = sel.value; renderForecast(); renderDetail(); });
  const hrs = $("#opHours"); if (hrs) hrs.addEventListener("input", () => renderDetail());
  const fade = $("#opHeatFade"); if (fade) fade.addEventListener("change", renderHeat);
  addEventListener("resize", () => { if (active() === "forecast") { renderForecast(); renderDetail(); } });
})();
