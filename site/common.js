/* Aeronex shared client core for the two portals (public.html, official.html): server address, login, API calls, alert polling,
   notifications (native app, service worker, browser or in-page fallback), and PWA install. No dependencies.
   Works the same in a browser tab, an installed web app and a Capacitor-wrapped mobile app. */
(() => {
  "use strict";
  const AX = (window.Aeronex = window.Aeronex || {});
  const $ = (s, r = document) => r.querySelector(s);
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
    del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
  };
  const esc = (t) => String(t == null ? "" : t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  /* ---------- server address: same origin unless an app build or the user says otherwise ---------- */
  const base = () => (store.get("aeronex.api") || window.AERONEX_API || "").replace(/\/+$/, "");
  const crossOrigin = () => base() !== "" && base() !== location.origin;
  function setBase(url) { const u = String(url || "").trim().replace(/\/+$/, ""); if (u) store.set("aeronex.api", u); else store.del("aeronex.api"); }

  /* ---------- API: cookie session on the same origin, bearer token when the server is elsewhere (an app) ---------- */
  const TOKEN = "aeronex.token";
  async function api(path, opts = {}) {
    const headers = Object.assign({}, opts.headers || {});
    if (opts.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
    const tok = store.get(TOKEN);
    if (crossOrigin() && tok) headers.Authorization = "Bearer " + tok;
    return fetch(base() + path, Object.assign({ cache: "no-store", credentials: crossOrigin() ? "omit" : "same-origin" }, opts, { headers }));
  }
  async function getJson(path) {
    const r = await api(path);
    if (!r.ok) { const e = new Error("HTTP " + r.status); e.status = r.status; throw e; }
    return r.json();
  }
  const session = {
    me: null,
    async load() { try { const r = await api("/v1/auth/me"); this.me = r.ok ? await r.json() : null; } catch { this.me = null; } return this.me; },
    async login(username, password, portal) {
      let r, body = {};
      try { r = await api("/v1/auth/login", { method: "POST", body: JSON.stringify({ username, password, portal }) }); body = await r.json().catch(() => ({})); }
      catch { throw new Error("Cannot reach the server at " + (base() || location.origin) + "."); }
      if (!r.ok) throw new Error(apiError(body, r.status));
      if (crossOrigin()) store.set(TOKEN, body.token); else store.del(TOKEN);
      this.me = body.user; return this.me;
    },
    async logout() { try { await api("/v1/auth/logout", { method: "POST" }); } catch { /* ignore */ } store.del(TOKEN); this.me = null; },
  };

  /* readable text for any API failure (FastAPI "detail" string, or the validation list this server returns) */
  function apiError(body, status) {
    if (body && typeof body.detail === "string") return body.detail;
    if (body && Array.isArray(body.errors) && body.errors.length) return body.errors.map((e) => (e.field ? e.field + ": " : "") + e.message).join("; ");
    return "Something went wrong (HTTP " + status + ").";
  }

  /* ---------- small UI helpers ---------- */
  const CATS = [{ max: 50, name: "Good", c: "#00b050", ink: "#04210f" }, { max: 100, name: "Satisfactory", c: "#92d050", ink: "#142a05" }, { max: 200, name: "Moderate", c: "#ffc000", ink: "#2b2000" },
    { max: 300, name: "Poor", c: "#ff7c00", ink: "#2b1200" }, { max: 400, name: "Very Poor", c: "#ff0000", ink: "#fff" }, { max: 9999, name: "Severe", c: "#a00000", ink: "#fff" }];
  const cat = (v) => CATS.find((x) => v <= x.max) || CATS[5];
  const catByName = (n) => CATS.find((x) => x.name === n) || null;
  const ORIGIN = { simulated: ["src-sim", "SIMULATED DATA"], field: ["src-hw", "FIELD SENSORS"], unspecified: ["src-net", "PROTOTYPE DATA"], demo: ["src-sim", "DEMO"] };
  const originChip = (o) => { const [c, l] = ORIGIN[o] || ORIGIN.unspecified; return `<span class="src ${c}">${l}</span>`; };
  const hhmm = (t) => new Date(t).toLocaleString([], { hour: "2-digit", minute: "2-digit", day: "numeric", month: "short" });
  const ago = (t) => { const s = Math.max(0, (Date.now() - new Date(t).getTime()) / 1000); return s < 90 ? Math.round(s) + " s ago" : s < 5400 ? Math.round(s / 60) + " min ago" : s < 129600 ? Math.round(s / 3600) + " h ago" : Math.round(s / 86400) + " d ago"; };
  function toast(html, cls = "", ms = 9000) {
    let box = $("#toasts"); if (!box) { box = document.createElement("div"); box.id = "toasts"; box.setAttribute("role", "status"); box.setAttribute("aria-live", "polite"); ($("#ptRoot") || document.body).appendChild(box); }
    const t = document.createElement("div"); t.className = "toast " + cls; t.innerHTML = html + '<button type="button" aria-label="Dismiss">&times;</button>';
    t.querySelector("button").addEventListener("click", () => t.remove()); box.appendChild(t); if (ms) setTimeout(() => t.remove(), ms); return t;
  }

  /* ---------- the notification box: every alert pops up bottom-right for a few seconds, then is filed here ----------
     Kept per signed-in user in this browser only (localStorage), at most 50 entries, newest first. */
  const inbox = (() => {
    let uid = "guest", items = [];
    const KEY = () => "aeronex.inbox." + uid;
    const load = () => { try { items = JSON.parse(localStorage.getItem(KEY()) || "[]"); if (!Array.isArray(items)) items = []; } catch { items = []; } };
    const save = () => { try { localStorage.setItem(KEY(), JSON.stringify(items)); } catch { /* storage full or blocked */ } };
    const emit = () => window.dispatchEvent(new CustomEvent("aeronex:inbox"));
    return {
      setUser(u) { uid = u || "guest"; load(); emit(); },
      add(it) { if (it.key && items.some((x) => x.key === it.key)) return; items.unshift(Object.assign({ t: Date.now(), read: false }, it)); items = items.slice(0, 50); save(); emit(); },
      list: () => items, unread: () => items.filter((x) => !x.read).length,
      markAll() { items.forEach((x) => { x.read = true; }); save(); emit(); },
      markRead(key) { const x = items.find((i) => i.key === key); if (x && !x.read) { x.read = true; save(); emit(); } },
      clear() { items = []; save(); emit(); },
    };
  })();
  const NOTICE_MS = 6500;
  /* An alert notification: a card at the bottom right for NOTICE_MS (hover keeps it open), then it moves into the box. Clicking it opens `url`. */
  function notice(n, ms = NOTICE_MS) {
    const html = `<b>${esc(n.title)}</b>${esc(n.message)}${n.note ? `<br><small class="pmuted">${esc(n.note)}</small>` : ""}`;
    const el = toast(html, n.severity || "", 0); el.classList.add("toast-n");
    let done = false, timer = null;
    const finish = () => {
      if (done) return; done = true; clearTimeout(timer); el.classList.add("out"); setTimeout(() => el.remove(), 260);
      inbox.add({ key: n.key, severity: n.severity || "advisory", title: n.title, message: n.message, note: n.note || "", view: n.view || "", t: n.t || Date.now() });
    };
    const arm = () => { clearTimeout(timer); timer = setTimeout(finish, ms); };
    el.addEventListener("mouseenter", () => clearTimeout(timer)); el.addEventListener("mouseleave", arm);
    el.querySelector("button").addEventListener("click", finish);
    el.addEventListener("click", (e) => { if (e.target.closest("button")) return; finish(); if (n.view) location.hash = n.view; });
    arm(); return el;
  }

  /* ---------- notifications: the best channel available, always with an in-page fallback ---------- */
  const cap = () => (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.LocalNotifications) || null;
  let swReg = null;
  const channel = () => (cap() ? "app" : swReg ? "service-worker" : "Notification" in window ? "browser" : "in-page");
  async function permission() {
    if (cap()) { try { const p = await cap().checkPermissions(); return p.display === "granted" ? "granted" : p.display === "denied" ? "denied" : "default"; } catch { return "default"; } }
    return "Notification" in window ? Notification.permission : "unsupported";
  }
  async function requestPermission() {
    if (cap()) { try { const p = await cap().requestPermissions(); return p.display === "granted" ? "granted" : "denied"; } catch { return "denied"; } }
    if (!("Notification" in window)) return "unsupported";
    try { return await Notification.requestPermission(); } catch { return Notification.permission; }
  }
  const PREFIX = { critical: "CRITICAL: ", warning: "", advisory: "" };
  let audioCtx = null;
  function beep(sev) {
    try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); const o = audioCtx.createOscillator(), g = audioCtx.createGain(); o.frequency.value = sev === "critical" ? 880 : 660; g.gain.value = 0.05; o.connect(g); g.connect(audioCtx.destination); o.start(); o.stop(audioCtx.currentTime + (sev === "critical" ? 0.35 : 0.2)); } catch { /* ignore */ }
  }
  async function notify(a, url) {
    const title = (PREFIX[a.severity] || "") + a.title, body = a.message, tag = "aeronex-" + a.id;
    try { navigator.vibrate && navigator.vibrate(a.severity === "critical" ? [200, 100, 200, 100, 400] : [150]); } catch { /* ignore */ }
    beep(a.severity);
    const granted = (await permission()) === "granted";
    if (granted && cap()) {
      try { await cap().schedule({ notifications: [{ id: (a.id % 2147483000) + 1, title, body, schedule: { at: new Date(Date.now() + 300) }, extra: { url } }] }); return "app"; } catch { /* fall through */ }
    }
    if (granted && swReg) { try { await swReg.showNotification(title, { body, tag, icon: "icons/icon-192.png", badge: "icons/icon-192.png", requireInteraction: a.severity === "critical", data: { url: url || location.href } }); return "service-worker"; } catch { /* fall through */ } }
    if (granted && "Notification" in window) { try { const n = new Notification(title, { body, tag, icon: "icons/icon-192.png" }); n.onclick = () => { window.focus(); n.close(); }; return "browser"; } catch { /* fall through */ } }
    return "in-page";
  }

  /* ---------- polling: only alerts newer than the last one seen are announced ---------- */
  function poller({ audience, path, intervalMs = 10000, onFeed, onNew, onError, url, filter }) {
    const key = "aeronex.seen." + audience;
    let timer = 0, running = false, lastOk = null;
    async function tick() {
      if (running) return; running = true;
      try {
        const seen = parseInt(store.get(key) || "-1", 10);
        const first = seen < 0;
        const feed = await getJson(path + (first ? "" : "?since_id=" + seen));
        lastOk = new Date();
        if (first) { store.set(key, String(feed.latest_id || 0)); onFeed && onFeed(feed, true); }   // first run: show history, announce nothing old
        else {
          if (feed.latest_id > seen) store.set(key, String(feed.latest_id));
          const fresh = (feed.alerts || []).slice().sort((a, b) => a.id - b.id);
          if (fresh.length) {
            onFeed && onFeed(feed, false);
            // a burst never buries the phone: the 2 most severe (then newest) alerts notify, the rest only appear on the page
            const rank = { critical: 2, warning: 1, advisory: 0 }, loud = new Set(fresh.filter((a) => !filter || filter(a)).sort((a, b) => (rank[b.severity] - rank[a.severity]) || (b.id - a.id)).slice(0, 2).map((a) => a.id));
            for (const a of fresh) {
              if (filter && !filter(a)) { onNew && onNew(a, "muted"); continue; }
              if (!loud.has(a.id)) { onNew && onNew(a, "grouped"); continue; }
              const via = await notify(a, url); onNew && onNew(a, via);
            }
          }
        }
        onError && onError(null, lastOk);
      } catch (e) { onError && onError(e, lastOk); }
      finally { running = false; }
    }
    let wired = false;
    return { start() { if (timer) return; tick(); timer = setInterval(tick, intervalMs); if (!wired) { wired = true; document.addEventListener("visibilitychange", () => { if (!document.hidden && timer) tick(); }); } },
             stop() { clearInterval(timer); timer = 0; }, now: tick, resetSeen() { store.del(key); } };
  }

  /* ---------- PWA: service worker + install prompt ---------- */
  let installEvt = null;
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvt = e; document.dispatchEvent(new CustomEvent("aeronex:installable")); });
  async function install() { if (!installEvt) return false; installEvt.prompt(); const r = await installEvt.userChoice.catch(() => ({})); installEvt = null; return r.outcome === "accepted"; }
  async function registerSW() {
    if (!("serviceWorker" in navigator) || !window.isSecureContext || window.Capacitor) return null;
    try { swReg = await navigator.serviceWorker.register("sw.js"); } catch { swReg = null; }
    return swReg;
  }
  const standalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true || !!window.Capacitor;

  AX.core = { $, esc, apiError, store, base, crossOrigin, setBase, api, getJson, session, cat, catByName, CATS, originChip, hhmm, ago, toast, notice, inbox, notify, permission, requestPermission, channel, poller, registerSW, install, canInstall: () => !!installEvt, standalone,
              isSecure: () => window.isSecureContext };
})();
