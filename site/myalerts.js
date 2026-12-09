/* "My alerts" (signed-in residents): air quality by area, alerts with the likely cause and protection advice, notifications.
   Starts when a resident signs in and stops when they sign out. */
(() => {
  "use strict";
  const AX = (window.Aeronex = window.Aeronex || {});
  const C = AX.core, { $, esc } = C;
  const POLL_MS = 10000, STATUS_MS = 30000;
  let status = null, guidance = null, zoneId = C.store.get("aeronex.zone") || window.AERONEX_CITY.default_zone, onlyMine = C.store.get("aeronex.onlyMine") === "1";
  let poll = null, statusTimer = 0, running = false, wired = false;
  const feedItems = [];
  const catStyle = (name) => { const c = C.catByName(name); return c ? `--c:${c.c};--ink-c:${c.ink}` : "--c:#475569;--ink-c:#fff"; };

  /* ---------- rendering ---------- */
  function renderHero() {
    if (!status) return;
    const z = status.zones.find((q) => q.zone_id === zoneId) || status.zones[0];
    if (!z) return;
    const has = z.aqi != null;
    $("#paDial").style.cssText = catStyle(z.category);
    $("#paDialNum").textContent = has ? z.aqi : "--"; $("#paDialCat").textContent = has ? z.category : "no data";
    $("#paHeroName").textContent = z.name;
    $("#paHeroSub").textContent = has ? (z.pm25 != null ? `PM2.5 about ${Math.round(z.pm25)} µg/m³ (30-minute average)` : "Indicative air-quality index") : "No readings from this area yet.";
    const cz = z.cause;
    $("#paHeroCause").innerHTML = has && ["Poor", "Very Poor", "Severe", "Moderate"].includes(z.category) && cz
      ? `<span class="chip cause">${cz.key === "unknown" ? "Cause not yet clear" : "Likely cause: " + esc(cz.name)}${cz.confidence ? " (" + Math.round(cz.confidence * 100) + "% evidence)" : ""}</span>` : "";
    const c = status.city;
    $("#paCityLine").textContent = c.aqi_avg != null ? `City average AQI ${c.aqi_avg}. Worst area right now: ${c.worst_zone} (${c.worst_aqi}).` : "";
    const a = $("#paAdvice"); a.style.cssText = catStyle(z.category);
    if (!has || !z.advice) { a.innerHTML = "<h3>What you should do</h3><p class='pmuted'>Advice appears once this area reports air quality.</p>"; return; }
    a.innerHTML = `<h3>${esc(z.advice.headline)}</h3><div class="mask"><i aria-hidden="true">&#128567;</i><span>${esc(z.advice.mask)}</span></div>` +
      (z.advice.steps.length ? `<ul class="psteps">${z.advice.steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>` : "");
  }
  function renderZones() {
    if (!status) return;
    $("#paZoneSel").innerHTML = status.zones.map((z) => `<option value="${esc(z.zone_id)}"${z.zone_id === zoneId ? " selected" : ""}>${esc(z.name)}</option>`).join("");
    $("#paZoneGrid").innerHTML = status.zones.map((z) => `<button type="button" class="pcard zone-card${z.zone_id === zoneId ? " on" : ""}" data-z="${esc(z.zone_id)}" style="${catStyle(z.category)}"><b>${esc(z.name)}</b>
      <span class="pv">${z.aqi != null ? z.aqi : "--"}</span><span><span class="ppill">${esc(z.category || "no data")}</span></span>
      <small>${z.aqi != null && z.cause && z.cause.key !== "unknown" && ["Poor", "Very Poor", "Severe"].includes(z.category) ? "Likely: " + esc(z.cause.name) : z.aqi != null ? "Tap for advice" : "Waiting for data"}</small></button>`).join("");
    $("#paOrigin").innerHTML = C.originChip(status.origin);
    $("#paUpdated").textContent = "Updated " + new Date(status.generated_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  }
  function alertHtml(a) {
    const mine = a.zone_id === zoneId;
    const adv = (a.advice || []).length ? `<details><summary>What to do (${a.advice.length})</summary><ul>${a.advice.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></details>` : "";
    return `<article class="alert ${esc(a.severity)}${a.demo ? " demo" : ""}"><header><span class="sev ${esc(a.severity)}">${esc(a.severity)}</span><h4>${esc(a.title)}</h4>${mine ? '<span class="chip">Your area</span>' : ""}
      ${a.demo ? '<span class="src src-sim">DEMO</span>' : C.originChip(a.origin)}<time datetime="${esc(a.created_at)}" title="${esc(a.created_at)}">${C.ago(a.created_at)}</time></header><p>${esc(a.message)}</p>${adv}</article>`;
  }
  function renderFeed() { $("#paFeed").innerHTML = feedItems.length ? feedItems.slice(0, 12).map(alertHtml).join("") : '<div class="empty">No alerts right now. You will see one here, and get a notification, when air quality turns Poor or worse.</div>'; }
  function renderStatic() {
    if (!guidance) return;
    $("#paCauseGrid").innerHTML = guidance.causes.map((c) => `<div class="pcard"><h3>${esc(c.name)}</h3><p>${esc(c.what)}</p><p class="note"><b>How Aeronex spots it:</b> ${esc(c.signature)}</p>
      <p style="margin-top:8px"><b>What you can do</b></p><ul class="psteps">${c.citizen.map((s) => `<li>${esc(s)}</li>`).join("")}</ul></div>`).join("");
    $("#paBandTbl tbody").innerHTML = guidance.bands.map((b) => `<tr><td><span class="ppill" style="${catStyle(b.category)}">${esc(b.category)}</span></td><td>${esc(b.mask)}</td><td>${esc(b.steps.join(" "))}</td></tr>`).join("");
    $("#paDisclaimer").textContent = guidance.note;
  }

  /* ---------- notifications ---------- */
  async function renderNotif() {
    const perm = await C.permission(), ch = C.channel(), st = $("#paNotifState"), btn = $("#paEnableBtn"), note = $("#paNotifNote");
    const where = { app: "this app", "service-worker": "this browser (even as an installed web app)", browser: "this browser tab", "in-page": "this page only" }[ch];
    if (perm === "granted") { st.innerHTML = `<span class="status-dot" style="--c:#34d399"></span>Alerts are <b>on</b> (${where}).`; btn.hidden = true; }
    else if (perm === "denied") { st.innerHTML = `<span class="status-dot" style="--c:#ef4444"></span>Notifications are <b>blocked</b> for this site. Alerts still appear on this page; allow notifications in your browser or phone settings to get them elsewhere.`; btn.hidden = true; }
    else if (perm === "unsupported") { st.innerHTML = `<span class="status-dot" style="--c:#f59e0b"></span>This browser cannot show system notifications. Alerts still appear on this page with a sound.`; btn.hidden = true; }
    else { st.innerHTML = `<span class="status-dot" style="--c:#f59e0b"></span>Alerts are <b>off</b>. Turn them on to be notified when you are not looking at this page.`; btn.hidden = false; }
    note.textContent = !C.isSecure() && !window.Capacitor ? "Phones only allow system notifications on secure (https) pages or in the app. On plain http this page still shows alerts on screen." : "Notifications are delivered while the app or page is open or running in the background; there is no push server yet.";
    $("#paInstallBtn").hidden = !(C.canInstall() && !C.standalone());
  }

  /* ---------- data ---------- */
  async function loadStatus() {
    try { status = await C.getJson("/v1/public/status"); $("#paOffline").hidden = true; renderZones(); renderHero(); }
    catch (e) { showOffline(e); }
  }
  function showOffline(e) {
    $("#paOffline").hidden = false;
    $("#paOfflineTxt").textContent = `${e && e.status ? "The server answered " + e.status : "No connection"}. Retrying automatically. Server: ${C.base() || location.origin}`;
  }

  /* ---------- wiring (once) ---------- */
  function wire() {
    if (wired) return; wired = true;
    $("#paEnableBtn").addEventListener("click", async () => { await C.requestPermission(); await C.registerSW(); renderNotif(); });
    $("#paTestBtn").addEventListener("click", async () => {
      const a = { id: Date.now(), severity: "warning", title: "Aeronex test notification", message: "This is a test. Real alerts tell you the air quality, the likely cause and how to protect yourself." };
      const via = await C.notify(a, location.href);
      C.notice({ key: "test:" + a.id, severity: "warning", title: a.title, message: a.message, view: "#myalerts", note: "Delivered via: " + via });
    });
    $("#paInstallBtn").addEventListener("click", async () => { await C.install(); renderNotif(); });
    document.addEventListener("aeronex:installable", renderNotif);
    $("#paOnlyMine").checked = onlyMine;
    $("#paOnlyMine").addEventListener("change", (e) => { onlyMine = e.target.checked; C.store.set("aeronex.onlyMine", onlyMine ? "1" : "0"); });
    $("#paZoneSel").addEventListener("change", (e) => pick(e.target.value));
    $("#paZoneGrid").addEventListener("click", (e) => { const b = e.target.closest("[data-z]"); if (b) { pick(b.dataset.z); window.scrollTo({ top: 0, behavior: "smooth" }); } });
    $("#paRetry").addEventListener("click", () => { loadStatus(); poll && poll.now(); });
  }
  function pick(id) { zoneId = id; C.store.set("aeronex.zone", zoneId); renderZones(); renderHero(); renderFeed(); }

  async function start() {
    if (running) return; running = true; wire();
    feedItems.length = 0; renderFeed(); renderNotif(); C.registerSW().then(renderNotif);
    poll = C.poller({
      audience: "public", path: "/v1/public/alerts", intervalMs: POLL_MS, url: location.pathname + "#myalerts",
      filter: (a) => !onlyMine || a.zone_id === zoneId,
      onFeed: (f, first) => { const ids = new Set(feedItems.map((x) => x.id)); (f.alerts || []).forEach((a) => { if (!ids.has(a.id)) feedItems.push(a); }); feedItems.sort((a, b) => b.id - a.id); renderFeed(); if (!first) loadStatus(); },
      onNew: (a, via) => { C.notice({ key: "pub:" + a.id, severity: a.severity, title: a.title, message: a.message, view: "#myalerts", note: via === "muted" ? "Outside your area: no phone notification." : via === "grouped" ? "Several alerts arrived at once; only the most serious notify." : "" }); },
      onError: (e) => { if (e) showOffline(e); },
    });
    try { guidance = guidance || await C.getJson("/v1/public/guidance"); renderStatic(); } catch (e) { showOffline(e); }
    try { const f = await C.getJson("/v1/public/alerts"); feedItems.push(...f.alerts); feedItems.sort((a, b) => b.id - a.id); renderFeed(); } catch { /* the poller reports connection problems */ }
    await loadStatus(); poll.start(); statusTimer = setInterval(loadStatus, STATUS_MS);
  }
  function stop() { running = false; if (poll) poll.stop(); clearInterval(statusTimer); poll = null; const t = $("#toasts"); if (t) t.innerHTML = ""; }

  window.addEventListener("aeronex:auth", (e) => { const me = e.detail; if (me && me.role !== "admin") start(); else stop(); });
})();
