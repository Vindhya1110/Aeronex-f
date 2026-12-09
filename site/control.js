/* Control room (signed-in officials): alert centre, adaptive traffic control, causes of AQI increase, ways to reduce it, reports, access requests.
   Starts when an official signs in and stops when they sign out. */
(() => {
  "use strict";
  const AX = (window.Aeronex = window.Aeronex || {});
  const C = AX.core, { $, esc } = C, $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const POLL_MS = 10000, REFRESH_MS = 30000;
  const CAUSE_COLORS = { traffic: "#fb923c", dust: "#c4b5fd", smoke: "#f87171", unknown: "#64748b" };
  const CAUSE_LABEL = { traffic: "Vehicle exhaust / congestion", dust: "Dust", smoke: "Smoke / burning", unknown: "Not determined" };
  const catStyle = (name) => { const c = C.catByName(name); return c ? `--c:${c.c};--ink-c:${c.ink}` : "--c:#475569;--ink-c:#fff"; };
  let overview = null, causes = null, report = null, filter = "all", poll = null, timer = 0, feedItems = [], requests = [], running = false, wired = false;

  /* ---------- data ---------- */
  function offline(e) { $("#ocOffline").hidden = !e; if (e) $("#ocOfflineTxt").textContent = (e.status ? "The server answered " + e.status : "No connection") + ". Retrying automatically. Server: " + (C.base() || location.origin); }
  async function refresh() {
    try {
      [overview, causes] = await Promise.all([C.getJson("/v1/officials/overview"), C.getJson("/v1/officials/causes?hours=" + $("#ocHours").value)]);
      offline(null); renderKpis(); renderTraffic(); renderCauses(); renderReduce(); loadRequests();
    } catch (e) { offline(e); }
  }
  async function loadRequests() {
    try { requests = (await C.getJson("/v1/auth/requests")).requests; renderRequests(); } catch { /* shown on the next refresh */ }
  }

  /* ---------- rendering ---------- */
  function renderKpis() {
    if (!overview) return; const c = overview.city, cat = c.aqi_avg != null ? C.cat(c.aqi_avg) : null;
    $("#ocKpis").innerHTML = [[c.aqi_avg != null ? c.aqi_avg : "--", "city average AQI" + (cat ? " (" + cat.name + ")" : ""), cat ? `border-left:5px solid ${cat.c}` : ""], [c.zones_needing_action, "areas needing action", ""],
      [c.traffic_high, "areas with high vehicle emissions", c.traffic_high ? "border-left:5px solid #ef4444" : ""], [feedItems.length, "alerts in the last 48 h", ""]].map(([v, l, st]) => `<div class="kpi" style="${st}"><b>${v}</b><span>${esc(l)}</span></div>`).join("");
    $("#ocOrigin").innerHTML = C.originChip(overview.origin);
    $("#ocUpdated").textContent = "Updated " + new Date(overview.generated_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    if (!$("#ocDemoZone").options.length) $("#ocDemoZone").innerHTML = overview.zones.map((z) => `<option value="${esc(z.zone_id)}">${esc(z.name)}</option>`).join("");
  }
  function evidenceHtml(a) {
    const e = a.evidence || {}, mq = e.mq_rise_over_own_baseline || {}, pct = (v) => (v == null ? "n/a" : (v >= 0 ? "+" : "") + Math.round(v * 100) + "%");
    const rows = [["AQI", `${e.aqi} (${e.category})`], ["PM2.5 / PM10", `${e.pm25_ugm3 ?? "n/a"} / ${e.pm10_ugm3 ?? "n/a"} µg/m³`], ["Gas sensors vs own baseline", `MQ-9 ${pct(mq.mq9_adc)}, MQ-2 ${pct(mq.mq2_adc)}, MQ-135 ${pct(mq.mq135_adc)}`],
      ["Rush hour (IST)", e.rush_hour_ist == null ? "n/a" : e.rush_hour_ist ? "yes" : "no"], ["Sensors", e.n_devices != null ? `${e.n_samples} samples from ${e.n_devices} device(s)` : "n/a"], ["Rule", e.rule_fired || "n/a"], ["Data window", e.window_end || "n/a"]];
    return `<dl class="ev">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>${e.verify_first ? `<p class="note"><b>Verify first:</b> ${esc(e.verify_first)}</p>` : ""}<p class="note">${esc(e.note || "")}</p>`;
  }
  function alertHtml(a) {
    const c = a.cause ? `<span class="chip cause">${esc(a.cause.name)}${a.cause.confidence ? " " + Math.round(a.cause.confidence * 100) + "%" : ""}</span>` : "";
    return `<article class="alert ${esc(a.severity)}${a.demo ? " demo" : ""}"><header><span class="sev ${esc(a.severity)}">${esc(a.severity)}</span><h4>${esc(a.title)}</h4>${a.kind === "traffic" ? '<span class="chip">Traffic control</span>' : ""}${c}
      ${a.demo ? '<span class="src src-sim">DEMO</span>' : C.originChip(a.origin)}<time datetime="${esc(a.created_at)}">${C.ago(a.created_at)}</time></header><p>${esc(a.message)}</p>
      <details><summary>Evidence and recommended actions</summary>${evidenceHtml(a)}<p><b>Recommended actions</b></p><ul>${(a.advice || []).map((x) => `<li>${esc(x)}</li>`).join("")}</ul></details></article>`;
  }
  function renderFeed() {
    const list = feedItems.filter((a) => filter === "all" || a.kind === filter);
    $("#ocFeed").innerHTML = list.length ? list.slice(0, 40).map(alertHtml).join("") : '<div class="empty">No alerts in this view yet.</div>'; renderKpis();
  }
  function renderTraffic() {
    if (!overview) return;
    $("#ocTrTbl tbody").innerHTML = overview.zones.map((z) => {
      if (z.aqi == null) return `<tr><td>${esc(z.name)}</td><td colspan="6" class="pmuted">No data yet</td></tr>`;
      const t = z.traffic, plan = z.plan;
      return `<tr class="${t.level === "high" || z.action_needed ? "act" : ""}"><td><b>${esc(z.name)}</b></td><td><span class="ppill" style="${catStyle(z.category)}">${z.aqi} ${esc(z.category)}</span></td>
        <td>${esc(z.cause.name)}${z.cause.confidence ? `<br><small class="pmuted">${Math.round(z.cause.confidence * 100)}% evidence</small>` : ""}</td><td><span class="lvl ${esc(t.level)}">${esc(t.level)}</span>${t.rush_hour_ist ? '<br><small class="pmuted">rush hour</small>' : ""}</td>
        <td>${z.pm25 != null ? Math.round(z.pm25) : "--"}</td><td>${t.mq9_rise != null ? (t.mq9_rise >= 0 ? "+" : "") + Math.round(t.mq9_rise * 100) + "%" : "--"}</td>
        <td><details><summary>${esc(plan.headline)}</summary><ul>${plan.actions.map((x) => `<li>${esc(x)}</li>`).join("")}</ul><p class="note"><b>Verify first:</b> ${esc(plan.verify)}</p></details></td></tr>`;
    }).join("");
  }
  function renderCauses() {
    if (!causes) return;
    $("#ocCauseLegend").innerHTML = Object.keys(CAUSE_COLORS).map((k) => `<span style="--c:${CAUSE_COLORS[k]}">${CAUSE_LABEL[k]}</span>`).join("");
    $("#ocCauseTbl tbody").innerHTML = causes.zones.map((z) => {
      if (!z.n_windows) return `<tr><td>${esc(z.name)}</td><td colspan="5" class="pmuted">No analysed data in this period</td></tr>`;
      const bar = `<div class="stack" role="img" aria-label="${esc(Object.entries(z.cause_shares).map(([k, v]) => CAUSE_LABEL[k] + " " + Math.round(v * 100) + "%").join(", "))}">${Object.keys(CAUSE_COLORS).map((k) => `<i style="width:${(z.cause_shares[k] || 0) * 100}%;background:${CAUSE_COLORS[k]}" title="${CAUSE_LABEL[k]} ${Math.round((z.cause_shares[k] || 0) * 100)}%"></i>`).join("")}</div>`;
      return `<tr><td><b>${esc(z.name)}</b><br><small class="pmuted">${z.n_windows} windows</small></td><td><span class="ppill" style="${catStyle(C.cat(z.aqi_mean).name)}">${z.aqi_mean}</span></td><td>${z.aqi_max}</td><td>${Math.round((z.pct_poor_or_worse || 0) * 100)}%</td><td>${bar}</td><td>${z.dominant_cause_when_poor ? esc(CAUSE_LABEL[z.dominant_cause_when_poor]) : '<span class="pmuted">none while Poor</span>'}</td></tr>`;
    }).join("");
    $("#ocCauseMethod").textContent = causes.method;
    $("#ocCauseCards").innerHTML = causes.causes.map((c) => `<div class="pcard"><h3>${esc(c.name)}</h3><p>${esc(c.what)}</p><p class="note"><b>Sensor signature:</b> ${esc(c.signature)}</p></div>`).join("");
  }
  function renderReduce() {
    if (!causes) return;
    $("#ocGraded").innerHTML = causes.graded_response.map((g) => `<p><b>${esc(g.band)}</b></p><ul class="psteps">${g.measures.map((m) => `<li>${esc(m)}</li>`).join("")}</ul>`).join("");
    $("#ocMeasures").innerHTML = causes.causes.map((c) => `<details style="margin-bottom:8px"><summary style="cursor:pointer;font-weight:700;color:var(--teal);min-height:32px">${esc(c.name)}</summary>
      <p class="note"><b>Short term</b></p><ul class="psteps">${c.reduce_short.map((m) => `<li>${esc(m)}</li>`).join("")}</ul><p class="note"><b>Long term</b></p><ul class="psteps">${c.reduce_long.map((m) => `<li>${esc(m)}</li>`).join("")}</ul></details>`).join("");
  }
  function renderRequests() {
    $("#ocReqBadge").textContent = requests.length ? "(" + requests.length + ")" : "";
    $("#ocReqList").innerHTML = requests.length ? `<div class="tbl-wrap"><table><thead><tr><th>Name</th><th>Username</th><th>Email</th><th>Department</th><th>Employee ID</th><th>Requested</th><th></th></tr></thead><tbody>${requests.map((r) => `<tr><td><b>${esc(r.display_name)}</b></td><td>${esc(r.username)}</td><td>${esc(r.email || "")}</td><td>${esc(r.department || "")}</td><td>${esc(r.employee_id || "-")}</td><td>${r.requested_at ? esc(C.hhmm(r.requested_at)) : ""}</td>
      <td style="white-space:nowrap"><button class="btn btn-primary btn-sm" data-approve="${esc(r.username)}" type="button">Approve</button> <button class="btn btn-danger btn-sm" data-reject="${esc(r.username)}" type="button">Decline</button></td></tr>`).join("")}</tbody></table></div>`
      : '<div class="empty">No requests are waiting.</div>';
  }

  /* ---------- reports ---------- */
  async function loadReport() {
    try { report = await C.getJson("/v1/officials/report?hours=" + $("#ocRepHours").value); $("#ocRepPreview").innerHTML = reportHtml(report); } catch (e) { $("#ocRepPreview").innerHTML = `<p class="perr">Could not load the report (${esc(e.message)}).</p>`; }
  }
  function reportHtml(r) {
    const z = r.zones.map((p) => `<tr><td>${esc(p.name)}</td><td>${p.current_aqi ?? "--"} ${esc(p.current_category || "")}</td><td>${p.aqi_mean ?? "--"} / ${p.aqi_max ?? "--"}</td><td>${p.pct_poor_or_worse != null ? Math.round(p.pct_poor_or_worse * 100) + "%" : "--"}</td>
      <td>${p.cause_shares ? Object.entries(p.cause_shares).filter(([, v]) => v > 0).map(([k, v]) => CAUSE_LABEL[k] + " " + Math.round(v * 100) + "%").join(", ") : "--"}</td><td>${p.traffic_alerts}</td></tr>`).join("");
    const acts = r.zones.filter((p) => p.recommended_actions.length && (p.current_aqi || 0) > 100).map((p) => `<h4>${esc(p.name)}: priority cause ${esc(CAUSE_LABEL[p.priority_cause] || p.priority_cause)}</h4><ul>${p.recommended_actions.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`).join("");
    return `<div class="pcard"><h3>${esc(r.title)}</h3><p class="note">Generated ${esc(C.hhmm(r.generated_at))} · last ${r.period_hours} h of data · ${esc(r.origin_note)}</p>
      <p>City mean AQI <b>${r.city.mean_current_aqi ?? "--"}</b> · worst area <b>${esc(r.city.worst_zone || "--")}</b> · official alerts <b>${r.city.official_alerts}</b> (vehicle-emission alerts <b>${r.city.traffic_alerts}</b>)</p>
      <div class="tbl-wrap"><table><thead><tr><th>Area</th><th>AQI now</th><th>Mean / peak</th><th>Time Poor+</th><th>Likely causes (share of time)</th><th>Traffic alerts</th></tr></thead><tbody>${z}</tbody></table></div>
      <h3 style="margin-top:14px">Recommended actions for areas above Moderate</h3>${acts || "<p class='pmuted'>No area is above Moderate in this report.</p>"}
      <h3 style="margin-top:14px">Graded response</h3>${r.graded_response.map((g) => `<p><b>${esc(g.band)}</b>: ${esc(g.measures.join("; "))}</p>`).join("")}
      <h3 style="margin-top:14px">Recent alerts</h3><div class="tbl-wrap"><table><thead><tr><th>Time</th><th>Area</th><th>Type</th><th>Severity</th><th>Message</th></tr></thead><tbody>${r.alerts.slice(0, 15).map((a) => `<tr><td>${esc(C.hhmm(a.created_at))}</td><td>${esc(a.zone_name || "")}</td><td>${esc(a.kind)}</td><td>${esc(a.severity)}</td><td>${esc(a.message)}</td></tr>`).join("") || '<tr><td colspan="5" class="pmuted">None</td></tr>'}</tbody></table></div>
      <p class="note">${esc(r.method_note)}</p></div>`;
  }
  async function download(path, name, type) {
    try {
      const r = await C.api(path); if (!r.ok) throw new Error("HTTP " + r.status);
      const blob = new Blob([await r.text()], { type: type || "text/csv" }), a = document.createElement("a");
      a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    } catch (e) { C.toast("Download failed: " + esc(e.message), "warning"); }
  }

  /* ---------- notifications ---------- */
  async function renderNotif() {
    const perm = await C.permission(), st = $("#ocNotifState"), btn = $("#ocEnableBtn");
    st.innerHTML = perm === "granted" ? `<span class="status-dot" style="--c:#34d399"></span>Alerts are <b>on</b> for this device.` : perm === "denied" ? `<span class="status-dot" style="--c:#ef4444"></span>Blocked in settings; alerts still show on this page.` : perm === "unsupported" ? `<span class="status-dot" style="--c:#f59e0b"></span>System notifications unavailable; alerts show on this page with a sound.` : `<span class="status-dot" style="--c:#f59e0b"></span>Alerts are <b>off</b> on this device.`;
    btn.hidden = perm !== "default"; $("#ocNotifNote").textContent = !C.isSecure() && !window.Capacitor ? "System notifications need https or the mobile app; on plain http the page still shows alerts on screen." : "Delivered while the app is open or in the background; there is no push server yet.";
    $("#ocInstallBtn").hidden = !(C.canInstall() && !C.standalone());
  }

  /* ---------- wiring (once) ---------- */
  function wire() {
    if (wired) return; wired = true;
    $("#ocDlZones").addEventListener("click", () => download("/v1/officials/report.csv?part=zones&hours=" + $("#ocRepHours").value, "aeronex_zone_report.csv"));
    $("#ocDlAlerts").addEventListener("click", () => download("/v1/officials/report.csv?part=alerts&hours=" + $("#ocRepHours").value, "aeronex_alert_log.csv"));
    $("#ocDlJson").addEventListener("click", () => download("/v1/officials/report?hours=" + $("#ocRepHours").value, "aeronex_report.json", "application/json"));
    $("#ocPrintBtn").addEventListener("click", async () => {
      await loadReport(); if (!report) return;
      $("#reportView").innerHTML = reportHtml(report); document.body.classList.add("printing");
      const done = () => { document.body.classList.remove("printing"); removeEventListener("afterprint", done); }; addEventListener("afterprint", done); window.print();
    });
    $("#ocRepHours").addEventListener("change", loadReport);
    $("#ocHours").addEventListener("change", refresh);
    $$("#control .ptab").forEach((b) => b.addEventListener("click", () => { filter = b.dataset.f; $$("#control .ptab").forEach((x) => x.setAttribute("aria-pressed", x === b)); renderFeed(); }));
    $$("#control [data-scroll]").forEach((b) => b.addEventListener("click", () => { const t = document.getElementById(b.dataset.scroll); t && t.scrollIntoView({ behavior: "smooth", block: "start" }); }));
    $("#ocDemoBtn").addEventListener("click", async () => {
      const msg = $("#ocDemoMsg"); msg.textContent = "Sending...";
      try {
        const r = await C.api("/v1/alerts/demo", { method: "POST", body: JSON.stringify({ scenario: $("#ocDemoScn").value, audience: $("#ocDemoAud").value, zone_id: $("#ocDemoZone").value }) });
        const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(C.apiError(j, r.status));
        msg.textContent = "Sent: " + j.created.map((x) => x.audience).join(" and ") + ". It should appear within about 10 seconds."; poll && poll.now();
      } catch (e) { msg.textContent = "Could not send: " + e.message; }
    });
    $("#ocReqList").addEventListener("click", async (e) => {
      const ok = e.target.closest("[data-approve]"), no = e.target.closest("[data-reject]"), who = ok ? ok.dataset.approve : no && no.dataset.reject; if (!who) return;
      try {
        const r = await C.api(`/v1/auth/requests/${encodeURIComponent(who)}/${ok ? "approve" : "reject"}`, { method: "POST" });
        if (!r.ok) throw new Error(C.apiError(await r.json().catch(() => ({})), r.status));
        C.toast(`<b>${ok ? "Approved" : "Declined"}</b>${esc(who)}`, "advisory", 5000); loadRequests();
      } catch (er) { C.toast("Could not update the request: " + esc(er.message), "warning"); }
    });
    $("#ocEnableBtn").addEventListener("click", async () => { await C.requestPermission(); await C.registerSW(); renderNotif(); });
    $("#ocInstallBtn").addEventListener("click", async () => { await C.install(); renderNotif(); });
    document.addEventListener("aeronex:installable", renderNotif);
  }

  async function start() {
    if (running) return; running = true; wire();
    feedItems = []; renderFeed(); renderNotif(); C.registerSW().then(renderNotif);
    try { const f = await C.getJson("/v1/officials/alerts"); feedItems = f.alerts; renderFeed(); } catch { /* shown by refresh */ }
    refresh(); loadReport();
    timer = setInterval(refresh, REFRESH_MS);
    poll = C.poller({
      audience: "official", path: "/v1/officials/alerts", intervalMs: POLL_MS, url: location.pathname + "#control",
      onFeed: (f, first) => { const ids = new Set(feedItems.map((x) => x.id)); (f.alerts || []).forEach((a) => { if (!ids.has(a.id)) feedItems.push(a); }); feedItems.sort((a, b) => b.id - a.id); renderFeed(); if (!first) refresh(); },
      onNew: (a, via) => C.notice({ key: "off:" + a.id, severity: a.severity, title: a.title, message: a.message, view: "#control", note: via === "grouped" ? "Several alerts arrived at once; only the most serious notify." : "" }),
      onError: (e) => { if (e) offline(e); },
    });
    poll.start();
  }
  function stop() { running = false; if (poll) poll.stop(); clearInterval(timer); poll = null; const t = $("#toasts"); if (t) t.innerHTML = ""; }

  window.addEventListener("aeronex:auth", (e) => { const me = e.detail; if (me && me.role === "admin") start(); else stop(); });
})();
