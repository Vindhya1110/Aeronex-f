/* Aeronex landing: animated sky, live public snapshot, scroll reveals. No dependencies. */
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const AX = (window.Aeronex = window.Aeronex || {});

  const CATS = [ // CPCB AQI bands
    { max: 50, name: "Good", c: "#00b050" }, { max: 100, name: "Satisfactory", c: "#92d050" },
    { max: 200, name: "Moderate", c: "#ffc000" }, { max: 300, name: "Poor", c: "#ff7c00" },
    { max: 400, name: "Very Poor", c: "#ff0000" }, { max: 9999, name: "Severe", c: "#a00000" },
  ];
  const cat = (v) => CATS.find((x) => v <= x.max);

  /* ---------- accounts: separate public and official sign-in, and one create-account form where you choose the kind of account ----------
     One session for the whole site (HttpOnly cookie, or a bearer token inside the mobile app). What you can open depends on who you are:
       guest     the basic views: Home, Live AQI, Map, Heatmap, Forecast, Bus routes
       resident  + My alerts (alerts with the likely cause and protection advice, notifications)
       official  + Control room (alerts, traffic control, causes, reports), Hardware, Digital twin (no separate analytics dashboard: its panels are inside Live AQI, Map, Forecast and the Control room) */
  const core = AX.core;                                  // common.js
  let me = null;                                         // {username, display_name, role} when signed in, else null
  /* ---------- the city this system runs in (city.js): texts that name it follow it ---------- */
  const CITY = window.AERONEX_CITY;
  if (CITY) {
    const WORD = ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
    const val = { name: CITY.name, zones: CITY.counts.zones, nodes: CITY.counts.fixed_nodes + CITY.counts.bus_nodes, dest: CITY.destination.name.split(" (")[0], "zones-word": WORD[CITY.counts.zones] || CITY.counts.zones };
    document.querySelectorAll("[data-city]").forEach((el) => { const v = val[el.dataset.city]; if (v != null) el.textContent = v; });
    document.title = `Aeronex - zone-by-zone air quality intelligence for ${CITY.name}`;
    const ex = { hyderabad: "500081 or Kukatpally", mumbai: "400051 or Andheri" }[CITY.key] || "a PIN code or place";
    document.querySelectorAll("[data-city-ph=search]").forEach((el) => { el.placeholder = "PIN code or place, e.g. " + ex; });
    const md = document.querySelector('meta[name="description"]'); if (md) md.content = `Aeronex turns low-cost sensors into zone-level AQI, pollution-source hypotheses, anomaly alerts and short-term forecasts for ${CITY.name}.`;
  }
  const navAuth = $("#navAuth"), modal = $("#loginModal");
  const esc = core.esc;
  const roleOf = (m) => (!m ? "guest" : m.role === "admin" ? "admin" : "user");
  const HOME = { admin: "#control", user: "#myalerts" };

  function applyRole() {
    const role = roleOf(me); document.body.dataset.role = role; AX.role = () => role;
    $$("[data-roles]:not(.view)").forEach((el) => { const ok = el.dataset.roles.split(" ").includes(role); el.hidden = !ok; if (el.tagName === "OPTION") el.disabled = !ok; });
  }
  /* ---------- notification box (the bell): alerts land here after their pop-up ---------- */
  const bell = $("#nbBell"), box = $("#np");
  function closeBox() { box.hidden = true; bell.setAttribute("aria-expanded", "false"); }
  function paintBell() {
    const n = core.inbox.unread(), badge = $("#nbN"); badge.hidden = n === 0; badge.textContent = n > 9 ? "9+" : String(n);
    bell.setAttribute("aria-label", n ? `Notifications, ${n} unread` : "Notifications");
    const items = core.inbox.list();
    $("#npList").innerHTML = items.length ? items.map((x) => `<li class="${esc(x.severity)}${x.read ? "" : " unread"}" data-k="${esc(x.key)}" data-v="${esc(x.view || "")}"><b>${esc(x.title)}</b>${esc(x.message)}<small>${esc(core.ago(x.t))}${x.note ? " &middot; " + esc(x.note) : ""}</small></li>`).join("") : '<li class="np-empty">No notifications yet. New alerts appear here after their pop-up.</li>';
  }
  bell.addEventListener("click", (e) => { e.stopPropagation(); const open = box.hidden; box.hidden = !open; bell.setAttribute("aria-expanded", String(open)); if (open) paintBell(); });
  box.addEventListener("click", (e) => {
    e.stopPropagation(); const li = e.target.closest("li[data-k]"); if (!li) return;
    core.inbox.markRead(li.dataset.k); if (li.dataset.v) { closeBox(); location.hash = li.dataset.v; }
  });
  $("#npRead").addEventListener("click", () => core.inbox.markAll());
  $("#npClear").addEventListener("click", () => core.inbox.clear());
  document.addEventListener("click", closeBox); document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeBox(); });
  window.addEventListener("aeronex:inbox", paintBell);
  setInterval(() => { if (!box.hidden) paintBell(); }, 30000);                 // keep the "x min ago" text fresh while it is open

  /* ---------- install the app (home page) ---------- */
  const hib = $("#homeInstallBtn");
  const paintInstall = () => { if (hib) hib.hidden = !(core.canInstall() && !core.standalone()); };
  if (hib) hib.addEventListener("click", async () => { await core.install(); paintInstall(); });
  document.addEventListener("aeronex:installable", paintInstall);
  paintInstall();

  function renderAuth() {
    AX.me = () => me;                                    // live.js uploads hardware readings only for a signed-in official
    if (me) {
      const who = `<i></i>${me.role === "admin" ? "Official" : "Resident"} &middot; ${esc(me.display_name || me.username)}`;
      navAuth.innerHTML = (me.role === "admin"
        ? `<div class="prof"><button class="nav-chip prof-btn" id="profBtn" type="button" aria-haspopup="true" aria-expanded="false">${who}<svg viewBox="0 0 12 8" width="10" height="7" aria-hidden="true"><path d="M1 1l5 5 5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button><div class="prof-menu" id="profMenu" hidden><a href="#hexashield" id="profHx">View HexaShield</a><a href="#control">Control room</a></div></div>`
        : `<span class="nav-chip">${who}</span>`) + `<button class="btn-out" id="btnOut" type="button">Sign out</button>`;
      $("#btnOut").addEventListener("click", signOut);
      const pb = $("#profBtn"), pm = $("#profMenu");
      if (pb) {
        const shut = () => { pm.hidden = true; pb.setAttribute("aria-expanded", "false"); };
        pb.addEventListener("click", (e) => { e.stopPropagation(); pm.hidden = !pm.hidden; pb.setAttribute("aria-expanded", String(!pm.hidden)); });
        pm.addEventListener("click", shut);
        document.addEventListener("click", (e) => { if (!pm.contains(e.target)) shut(); });
        document.addEventListener("keydown", (e) => { if (e.key === "Escape") shut(); });
      }
    } else {
      navAuth.innerHTML = `<a class="nav-off" href="#" data-login="inoff">Officials</a><a class="btn btn-ghost nav-cta" href="#" data-login="up">Create account</a><a class="btn btn-primary nav-cta" href="#" data-login="in">Sign in</a>`;
    }
    $$("[data-login]").forEach((el) => {
      if (el.id === "mobAuth") { el.textContent = me ? "Sign out" : "Sign in"; return; }
      if (!navAuth.contains(el)) el.hidden = !!me;      // page buttons disappear once signed in
    });
    applyRole();
    core.inbox.setUser(me ? me.username : null); $("#nbWrap").hidden = !me; closeBox(); paintBell();
    window.dispatchEvent(new CustomEvent("aeronex:auth", { detail: me }));
  }
  async function loadMe() { me = await core.session.load(); AX.authReady = true; renderAuth(); }
  async function signOut() { await core.session.logout(); me = null; renderAuth(); AX.go("#home"); }

  /* ----- the dialog ----- */
  const TITLES = { in: "Public sign in", inoff: "Official sign in", up: "Create an account" };
  let cfg = null, demo = null;
  function setRole(r) {                                  // create-account form: resident or official
    const off = r === "official";
    $$("input[name=role]", modal).forEach((i) => { i.checked = i.value === r; });
    $("#upOfficial").hidden = !off; $("#upCodeBox").hidden = !off;
    ["upEmail", "upDept"].forEach((id) => { $("#" + id).required = off; });
    $("#upSubmit").textContent = off ? "Request official account" : "Create account";
    $("#upErr").textContent = $("#upOk").textContent = "";
  }
  function setTab(t, role) {
    $$(".auth-tabs button", modal).forEach((b) => { const on = b.dataset.tab === t; b.classList.toggle("on", on); b.setAttribute("aria-selected", on); });
    $$("form[data-panel]", modal).forEach((f) => { f.hidden = f.dataset.panel !== t; });
    $("#lmTitle").textContent = TITLES[t]; $$(".err,.auth-ok", modal).forEach((e) => { e.textContent = ""; });
    if (t === "up") setRole(role || "public");
    $("#demoIn").hidden = !(demo && demo.public); $("#demoOff").hidden = !(demo && demo.official);
  }
  async function openLogin(tab = "in", note = "") {
    let role; if (tab === "off") { tab = "up"; role = "official"; }          // old shortcut: "official access" = create an official account
    setTab(tab, role); $("#authNote").textContent = note; modal.hidden = false; document.body.style.overflow = "hidden";
    if (!cfg) { try { cfg = await core.getJson("/v1/auth/config"); } catch { cfg = {}; } }
    if (demo === null) { try { demo = await core.getJson("/v1/auth/demo-logins"); } catch { demo = {}; } }            // answered only on the computer running the demo
    setTab(tab, role); $("#authNote").textContent = note;
    $("#upCodeHint").textContent = cfg.official_invite_enabled ? "Enter the invite code you were given to be approved at once, or leave it empty and an existing official will review your request." : "An existing official reviews your request before you can sign in.";
    setTimeout(() => { const f = $("form:not([hidden]) input:not([type=radio])", modal); f && f.focus(); }, 30);
  }
  function closeLogin() { modal.hidden = true; document.body.style.overflow = ""; }
  $("#lmClose").addEventListener("click", closeLogin);
  modal.addEventListener("click", (e) => { if (e.target === modal) closeLogin(); });
  addEventListener("keydown", (e) => { if (e.key === "Escape" && !modal.hidden) closeLogin(); });
  $(".auth-tabs", modal).addEventListener("click", (e) => { const b = e.target.closest("[data-tab]"); if (b) setTab(b.dataset.tab); });
  modal.addEventListener("click", (e) => { const g = e.target.closest("[data-goto]"); if (g) { e.preventDefault(); setTab(g.dataset.goto, g.dataset.role); } });
  modal.addEventListener("click", (e) => {                // demo accounts: fill the form so nobody has to type (or mistype) a password
    const f = e.target.closest("[data-fill]"); if (!f || !demo) return; const d = demo[f.dataset.fill]; if (!d) return;
    const [u, p] = f.dataset.fill === "official" ? ["ioUser", "ioPass"] : ["inUser", "inPass"]; $("#" + u).value = d.username; $("#" + p).value = d.password;
    $("#" + p).type = "password"; $("#" + p).focus();
  });
  modal.addEventListener("change", (e) => {
    const t = e.target.closest("[data-showpw]"); if (t) t.dataset.showpw.split(",").forEach((id) => { $("#" + id).type = t.checked ? "text" : "password"; });
    if (e.target.name === "role") setRole(e.target.value);
  });

  async function postJson(path, body) {
    let r, j = {};
    try { r = await core.api(path, { method: "POST", body: JSON.stringify(body) }); j = await r.json().catch(() => ({})); }
    catch { throw new Error("Cannot reach the server. Check your connection and try again."); }
    if (!r.ok) throw new Error(core.apiError(j, r.status));
    return j;
  }
  const busy = (form, on) => { $$("button[type=submit]", form).forEach((b) => { b.disabled = on; }); };
  async function finish(user) { me = user; closeLogin(); renderAuth(); AX.go(HOME[roleOf(me)]); }

  function signInForm(formId, userId, passId, errId, portal) {
    $("#" + formId).addEventListener("submit", async (e) => {
      e.preventDefault(); const f = e.currentTarget, err = $("#" + errId); err.textContent = ""; busy(f, true);
      try { const u = await core.session.login($("#" + userId).value.trim(), $("#" + passId).value, portal); $("#" + passId).value = ""; await finish(u); }
      catch (er) { err.textContent = er.message + (/^Invalid username or password/.test(er.message) ? " Tip: a browser can fill in an old saved password. Tick Show password and retype it" + (demo && (demo.public || demo.official) ? ", or use the demo fill link below." : ".") : ""); }
      finally { busy(f, false); }
    });
  }
  signInForm("formIn", "inUser", "inPass", "inErr", "public");
  signInForm("formInOff", "ioUser", "ioPass", "ioErr", "official");

  $("#formUp").addEventListener("submit", async (e) => {
    e.preventDefault(); const f = e.currentTarget, err = $("#upErr"), ok = $("#upOk"); err.textContent = ok.textContent = "";
    const official = $("input[name=role]:checked", modal).value === "official";
    if ($("#upPass").value !== $("#upPass2").value) { err.textContent = "The two passwords do not match."; return; }
    busy(f, true);
    try {
      const username = $("#upUser").value.trim(), password = $("#upPass").value, name = $("#upName").value.trim();
      if (!official) {
        await postJson("/v1/auth/register", { username, password, display_name: name });
        const u = await core.session.login(username, password, "public"); $("#upPass").value = $("#upPass2").value = ""; await finish(u);
        return;
      }
      const j = await postJson("/v1/auth/register-official", { username, password, display_name: name, email: $("#upEmail").value.trim(), department: $("#upDept").value.trim(),
        employee_id: $("#upEmp").value.trim(), invite_code: $("#upCode").value.trim() });
      $("#upPass").value = $("#upPass2").value = "";
      if (j.approved) { const u = await core.session.login(username, password, "official"); await finish(u); }
      else { ok.textContent = j.message + " Then sign in on the Official sign in tab."; busy(f, true); }          // stays disabled: the request is in; the next step belongs to an existing official
    } catch (er) { err.textContent = er.message; busy(f, false); }
  });

  document.addEventListener("click", (e) => {
    const el = e.target.closest("[data-login]");
    if (!el) return;
    e.preventDefault();
    links.classList.remove("open");
    if (me) { if (el.id === "mobAuth") signOut(); return; }
    openLogin(el.dataset.login || "in");
  });
  $("#settingsLink") && $("#settingsLink").addEventListener("click", (e) => { e.preventDefault(); $("#apiIn").value = core.store.get("aeronex.api") || ""; $("#settings").showModal(); });
  $("#apiSave") && $("#apiSave").addEventListener("click", () => { core.setBase($("#apiIn").value); location.reload(); });
  window.addEventListener("aeronex:needlogin", (e) => {
    const v = e.detail.view;
    if (me) core.toast("That area is for officials. You are signed in as a resident.", "warning");
    else openLogin(v === "myalerts" ? "in" : "inoff", "Sign in to open " + ({ myalerts: "your alerts", control: "the control room", hardware: "the hardware view", twin: "the digital twin" }[v] || "that page") + ".");
  });
  loadMe().then(() => { if (!me && new URLSearchParams(location.search).get("login")) openLogin(); });

  /* ---------- navbar ---------- */
  const nav = $("#nav"), burger = $("#burger"), links = $("#links");
  const onScroll = () => nav.classList.toggle("solid", scrollY > 24);
  addEventListener("scroll", onScroll, { passive: true }); onScroll();
  burger.addEventListener("click", () => {
    const open = links.classList.toggle("open");
    burger.setAttribute("aria-expanded", open);
  });
  links.addEventListener("click", (e) => { if (e.target.tagName === "A") { links.classList.remove("open"); burger.setAttribute("aria-expanded", false); } });
  /* ---------- scroll reveal (staggered inside grids) ---------- */
  $$(".cards,.zones,.steps,.two,.stat-strip").forEach((g) => $$(".reveal", g).forEach((el, i) => el.style.setProperty("--d", i * 0.08 + "s")));
  const rev = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); rev.unobserve(e.target); } }), { threshold: 0.12 });
  $$(".reveal").forEach((el) => (reduce ? el.classList.add("in") : rev.observe(el)));

  /* ---------- animated sky: drifting particles that react to the pointer, tinted by city AQI ---------- */
  const cv = $("#sky"), cx = cv.getContext("2d");
  let W = 0, H = 0, dots = [], tint = [94, 234, 212], mouse = { x: -999, y: -999 };
  const resize = () => {
    const dpr = Math.min(devicePixelRatio || 1, 2), r = cv.getBoundingClientRect();
    W = r.width; H = r.height; cv.width = W * dpr; cv.height = H * dpr; cx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const n = Math.round(Math.min(150, (W * H) / 11000));
    dots = Array.from({ length: n }, () => ({
      x: Math.random() * W, y: Math.random() * H, r: 0.8 + Math.random() * 2.8,
      vx: 0.12 + Math.random() * 0.45, vy: (Math.random() - 0.5) * 0.14, a: 0.25 + Math.random() * 0.5, p: Math.random() * 6.28,
    }));
  };
  addEventListener("resize", resize); resize();
  cv.parentElement.addEventListener("pointermove", (e) => { const r = cv.getBoundingClientRect(); mouse = { x: e.clientX - r.left, y: e.clientY - r.top }; });
  cv.parentElement.addEventListener("pointerleave", () => (mouse = { x: -999, y: -999 }));
  const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const setTint = (c) => { tint = hex(c); };
  let t0 = 0, visible = true;
  new IntersectionObserver((e) => (visible = e[0].isIntersecting)).observe(cv);
  const frame = (t) => {
    requestAnimationFrame(frame);
    if (!visible) return;
    cx.clearRect(0, 0, W, H);
    const [R, G, B] = tint;
    for (const d of dots) {
      d.x += d.vx; d.y += d.vy + Math.sin(t / 1800 + d.p) * 0.12;
      const dx = d.x - mouse.x, dy = d.y - mouse.y, dist = Math.hypot(dx, dy);
      if (dist < 110) { d.x += (dx / dist) * 1.6; d.y += (dy / dist) * 1.6; }   // particles scatter away from the cursor
      if (d.x > W + 10) { d.x = -10; d.y = Math.random() * H; }
      if (d.y < -10) d.y = H + 10; if (d.y > H + 10) d.y = -10;
      cx.beginPath(); cx.arc(d.x, d.y, d.r, 0, 6.283);
      cx.fillStyle = `rgba(${R},${G},${B},${d.a * (0.7 + 0.3 * Math.sin(t / 900 + d.p))})`; cx.fill();
    }
    for (let i = 0; i < dots.length; i++) for (let j = i + 1; j < dots.length; j++) {  // faint links between near particles
      const a = dots[i], b = dots[j], dd = (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
      if (dd < 8100) { cx.strokeStyle = `rgba(${R},${G},${B},${0.13 * (1 - dd / 8100)})`; cx.lineWidth = 1; cx.beginPath(); cx.moveTo(a.x, a.y); cx.lineTo(b.x, b.y); cx.stroke(); }
    }
  };
  if (!reduce) requestAnimationFrame(frame);

  /* ---------- number tween ---------- */
  const tween = (el, to, ms = 1100) => {
    const from = parseFloat(el.dataset.v || "0") || 0; el.dataset.v = to;
    if (reduce || isNaN(to)) { el.textContent = to; return; }
    const s = performance.now();
    const step = (n) => { const k = Math.min(1, (n - s) / ms), e = 1 - Math.pow(1 - k, 3); el.textContent = Math.round(from + (to - from) * e); if (k < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  };

  /* ---------- live public snapshot ---------- */
  const zonesEl = $("#zones");
  zonesEl.innerHTML = Array.from({ length: 6 }, () => `<div class="zone skel reveal"><h3>Loading&hellip;</h3><div class="row"><span class="aqi">--</span></div><div class="bar"><i></i></div></div>`).join("");
  $$(".zone", zonesEl).forEach((z, i) => { z.style.setProperty("--d", i * 0.08 + "s"); rev.observe(z); });

  const setGauge = (v) => {
    const arc = $("#gArc"), c = cat(v), frac = Math.min(1, v / 500);
    arc.style.setProperty("--gc", c.c); $(".gauge-card").style.setProperty("--gc", c.c);
    arc.style.strokeDashoffset = 528 * (1 - frac);
    tween($("#gNum"), v); $("#gCat").textContent = c.name; setTint(c.c);
  };

  /* shared with live.js: zone cards can come from the backend OR from the browser-side reference feed */
  function renderZoneCards(zones) {
    zonesEl.innerHTML = zones.map((z, i) => {
      const c = z.aqi != null ? cat(z.aqi) : null;
      const sub = z.note || (z.pm25 != null ? "PM2.5 ~ " + z.pm25.toFixed(0) + " µg/m³ (smoothed)" : "No reading yet");
      return `<article class="zone reveal in" style="--zc:${c ? c.c : "#cbd5e1"};--d:${i * 0.06}s">
        <h3>${esc(z.name)}</h3>
        <div class="row"><span class="aqi" data-v="0" data-t="${z.aqi ?? ""}">${z.aqi ?? "--"}</span>${c ? `<span class="cat">${c.name}</span>` : ""}</div>
        <div class="bar"><i data-w="${z.aqi != null ? Math.min(100, (z.aqi / 500) * 100) : 0}"></i></div>
        <small>${esc(sub)}</small></article>`;
    }).join("");
    requestAnimationFrame(() => {
      $$(".zone .bar i", zonesEl).forEach((b) => (b.style.width = b.dataset.w + "%"));
      $$(".zone .aqi", zonesEl).forEach((a) => a.dataset.t && tween(a, +a.dataset.t));
    });
  }
  AX.cat = cat; AX.setGauge = setGauge; AX.renderZoneCards = renderZoneCards; AX.backend = null;

  /* where the numbers come from, shown next to them (the backend declares its own origin) */
  const ORIGIN = {
    simulated: ["src src-sim", "Simulated network"],
    field: ["src src-hw", "Measured network"],
    unspecified: ["src src-net", "Prototype network"],
  };
  const setSrc = (kind, label) => { ["#gSrc", "#liveSrc"].forEach((id) => { const el = $(id); if (el) { el.className = kind; el.textContent = label; } }); };
  const setUpd = (text, stale) => { const el = $("#liveUpd"); if (el) { el.textContent = text; el.classList.toggle("stale", !!stale); } };
  const hhmmss = (d) => d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const valid = (s) => s && Array.isArray(s.zones) && s.city && typeof s.city === "object" && s.network && typeof s.network === "object"
    && s.zones.every((z) => z && typeof z.name === "string" && (z.aqi == null || Number.isFinite(z.aqi)));
  let lastOk = null, fails = 0;

  async function refresh() {
    let s;
    try {
      const r = await fetch("/v1/public/summary", { cache: "no-store" });
      if (!r.ok) throw new Error("backend " + r.status);
      s = await r.json();
      if (!valid(s)) throw new Error("unexpected response");
    } catch (e) { fails++; return offline(e); }
    fails = 0; lastOk = new Date(); AX.backend = true;
    const [kind, label] = ORIGIN[s.origin] || ORIGIN.unspecified;
    setSrc(kind, label);
    const gen = s.generated_at ? new Date(s.generated_at) : lastOk;
    setUpd("Last updated " + hhmmss(Number.isNaN(+gen) ? lastOk : gen), false);
    if (s.city.aqi_avg != null) {
      setGauge(s.city.aqi_avg);
      $("#gFoot").textContent = "Average of " + s.zones.filter((z) => z.aqi != null).length + " zones - indicative PM-based AQI" + (s.origin === "simulated" ? ", simulated sensors" : s.origin === "field" ? ", field sensors" : ", prototype sensors");
    } else { $("#gCat").textContent = "waiting for data"; $("#gFoot").textContent = "The network has not reported any PM readings yet."; }
    renderZoneCards(s.zones);
    $("#stOnline").textContent = s.network.online + " / " + s.network.devices;
    $("#stWorst").textContent = s.city.worst_zone ? s.city.worst_aqi : "--";
    $("#stWorst").nextElementSibling.textContent = s.city.worst_zone ? "highest: " + s.city.worst_zone.split(" ")[0] : "highest zone right now";
  }
  function offline(err) {
    AX.backend = false;                       // no backend: live.js fills the cards from the Open-Meteo reference feed
    setSrc("src src-ref", "Model · Open-Meteo");
    setUpd("Aeronex backend not reachable (" + (err && err.message ? err.message : "no response") + "), retrying every 15 s" + (lastOk ? ". Last good update " + hhmmss(lastOk) : ""), true);
    if (AX.onOffline) AX.onOffline();
    else { $("#gCat").textContent = "live feed offline"; $("#gFoot").textContent = "Start the backend to see live values"; }
  }
  refresh(); setInterval(refresh, 15000);
})();
