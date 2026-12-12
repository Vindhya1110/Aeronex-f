/* Aeronex explore layer
   1. Click anywhere on the map (or search a PIN / place) for AQI, PIN code, district and weather.
   2. National heat-shade drawn on the map itself (interpolated model grid over India) plus major-city AQI markers.
   3. Hourly AQI forecast view.
   Data: Open-Meteo (air quality, weather), OpenStreetMap Nominatim (place names, PIN codes). All indicative model values. */
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const AX = (window.Aeronex = window.Aeronex || {});
  const U = AX.util; if (!U) return;
  const { aqiFrom, cpcb, num, esc, WX, getJson, ZONES, NODE } = U;
  const AQ = "https://air-quality-api.open-meteo.com/v1/air-quality";
  const FC = "https://api.open-meteo.com/v1/forecast";
  const NOM = "https://nominatim.openstreetmap.org";
  const km = (a, b, c, d) => { const r = Math.PI / 180, x = Math.sin(((c - a) * r) / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(((d - b) * r) / 2) ** 2; return 12742 * Math.asin(Math.sqrt(x)); };
  const HEALTH = {
    "Good": "Minimal impact.",
    "Satisfactory": "May cause minor breathing discomfort to sensitive people.",
    "Moderate": "May cause breathing discomfort to people with lung disease such as asthma, and discomfort to people with heart disease, children and older adults.",
    "Poor": "May cause breathing discomfort to most people on prolonged exposure, and discomfort to people with heart disease.",
    "Very Poor": "May cause respiratory illness on prolonged exposure.",
    "Severe": "May cause respiratory impact even on healthy people, and serious health impacts on people with lung or heart disease.",
  };

  /* =====================================================================
     1. Place lookup
     ===================================================================== */
  let token = 0, lastRev = 0, placeMarker = null, hist = [];
  const placeEl = $("#place"), msgEl = $("#placeMsg");
  const msg = (t) => { msgEl.textContent = t || ""; };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function lookup(lat, lon, hint) {
    const my = ++token;
    if (AX.map && window.L) {
      if (placeMarker) placeMarker.setLatLng([lat, lon]);
      else placeMarker = L.circleMarker([lat, lon], { radius: 9, color: "#06202b", weight: 3, fillColor: "#ffffff", fillOpacity: 1 }).addTo(AX.map);
    }
    placeEl.innerHTML = `<h3>Selected place</h3><p class="muted">Looking up ${lat.toFixed(4)}, ${lon.toFixed(4)}...</p>`;
    const [aq, wx, geo] = await Promise.allSettled([
      getJson(`${AQ}?latitude=${lat}&longitude=${lon}&current=pm2_5,pm10,nitrogen_dioxide,ozone,sulphur_dioxide,carbon_monoxide&timezone=auto`),
      getJson(`${FC}?latitude=${lat}&longitude=${lon}&current=temperature_2m,relative_humidity_2m,wind_speed_10m,weather_code&timezone=auto`),
      (async () => { const w = 1100 - (Date.now() - lastRev); if (w > 0) await sleep(w); lastRev = Date.now(); return getJson(`${NOM}/reverse?format=jsonv2&lat=${lat}&lon=${lon}&zoom=16&addressdetails=1&accept-language=en`); })(),
    ]);
    if (my !== token) return;                                   // a newer click replaced this one
    const a = aq.status === "fulfilled" ? aq.value.current || {} : null;
    const w = wx.status === "fulfilled" ? wx.value.current || {} : {};
    const g = geo.status === "fulfilled" ? geo.value : null, ad = (g && g.address) || {};
    const name = ad.neighbourhood || ad.suburb || ad.city_district || ad.village || ad.town || ad.city || ad.county || hint || (g && g.name) || "Unnamed location";
    const district = ad.state_district || ad.county || ad.city || "";
    const pin = ad.postcode || "";
    const sub = [pin ? "PIN " + pin : "PIN not available here", district, ad.state].filter(Boolean).map(esc).join(" · ");
    if (!a) { placeEl.innerHTML = `<h3>Selected place</h3><div class="pl-name">${esc(name)}</div><div class="pl-sub">${sub}</div><p class="muted">Air-quality data could not be loaded. Check your internet connection and try again.</p>`; return; }
    const pm25 = a.pm2_5 ?? null, pm10 = a.pm10 ?? null, aqi = aqiFrom(pm25, pm10), c = aqi != null ? cpcb(aqi) : null;
    const dom = aqi == null ? "" : (U.sub(pm25, "pm25") || 0) >= (U.sub(pm10, "pm10") || 0) ? "PM2.5" : "PM10";
    const np = AX.nodePos ? AX.nodePos() : NODE, d = km(lat, lon, np.lat, np.lon), r = AX.hwLast && AX.hwLast();
    const node = `Nearest hardware node <b>${NODE.id}</b> is ${d.toFixed(1)} km away${np.src === "GPS" ? " (GPS position)" : ""}` + (r ? ` · MQ-135 ${num(r[2], 0)} ADC (${esc(AX.hwStatus().s.toLowerCase())})` : "") + ".";
    placeEl.innerHTML = `<h3>Selected place</h3>
      <div class="pl-name">${esc(name)}</div><div class="pl-sub">${sub}</div>
      <div class="pl-aqi" style="--c:${c ? c.c : "#94a3b8"}"><b>${aqi ?? "--"}</b><span>${c ? c.name : "No data"}</span></div>
      ${c ? `<p class="pl-health">${HEALTH[c.name]}${dom ? " Driven by " + dom + "." : ""}</p>` : ""}
      <table class="pl-t"><tbody>
        <tr><td>PM2.5</td><td>${num(pm25, 0)} µg/m³</td><td>PM10</td><td>${num(pm10, 0)} µg/m³</td></tr>
        <tr><td>NO₂</td><td>${num(a.nitrogen_dioxide, 0)} µg/m³</td><td>O₃</td><td>${num(a.ozone, 0)} µg/m³</td></tr>
        <tr><td>SO₂</td><td>${num(a.sulphur_dioxide, 0)} µg/m³</td><td>CO</td><td>${num(a.carbon_monoxide, 0)} µg/m³</td></tr></tbody></table>
      <p class="pl-wx">${num(w.temperature_2m, 1)} °C · ${num(w.relative_humidity_2m, 0)} % · wind ${num(w.wind_speed_10m, 0)} km/h · ${WX(w.weather_code ?? 3)}</p>
      <p class="pl-near">${node}</p>
      <small>Model estimate (Open-Meteo / CAMS). The model grid is tens of km wide, so nearby places often match. Indicative, not an official reading.</small>`;
    AX.selected = { name, lat, lon };
    hist = [{ name, lat, lon, aqi, c: c ? c.c : "#94a3b8" }, ...hist.filter((h) => Math.abs(h.lat - lat) > 0.002 || Math.abs(h.lon - lon) > 0.002)].slice(0, 6);
    renderHist();
    window.dispatchEvent(new Event("aeronex:place"));
  }
  AX.lookup = lookup;

  function renderHist() {
    $("#placeHist").innerHTML = hist.map((h, i) => `<button type="button" data-h="${i}"><i style="--c:${h.c}"></i>${esc(h.name)} <b>${h.aqi ?? "--"}</b></button>`).join("");
  }
  $("#placeHist").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-h]"); if (!b) return;
    const h = hist[+b.dataset.h]; if (AX.map) AX.map.flyTo([h.lat, h.lon], 13); lookup(h.lat, h.lon, h.name);
  });

  async function search(q) {
    q = q.trim(); if (!q) return;
    msg("Searching...");
    let r = [];
    const pinQ = /^\d{6}$/.test(q);
    try {
      if (pinQ) r = await getJson(`${NOM}/search?format=jsonv2&postalcode=${q}&country=India&limit=1&accept-language=en`);
      if (!r.length) r = await getJson(`${NOM}/search?format=jsonv2&q=${encodeURIComponent(q + (/india/i.test(q) ? "" : ", India"))}&countrycodes=in&limit=1&accept-language=en`);
    } catch (e) { msg("Search failed (" + e.message + "). Try again in a few seconds."); return; }
    if (!r.length) { msg("No match found. Try a 6-digit PIN code or a place name."); return; }
    msg("");
    const p = r[0], lat = +p.lat, lon = +p.lon;
    if (AX.map) AX.map.flyTo([lat, lon], pinQ ? 14 : 12);
    lookup(lat, lon, pinQ ? "PIN " + q : (p.display_name || q).split(",")[0]);
  }
  $("#placeForm").addEventListener("submit", (e) => { e.preventDefault(); search($("#placeQ").value); });
  if (AX.map) AX.map.on("click", (e) => lookup(e.latlng.lat, e.latlng.lng));
  else msg("The map needs internet. You can still search a PIN code or place once you're online.");

  /* =====================================================================
     2. National heat-shade on the map itself (no separate heatmap page)
        A coarse lattice of Open-Meteo / CAMS model points over India, bilinearly interpolated into one image that is laid on the Leaflet map and clipped
        to an approximate outline of India. It is a MODEL picture (regional patterns, not streets) and is never built from Aeronex sensors.
     ===================================================================== */
  const IND = { la0: 6.5, la1: 37.5, lo0: 68, lo1: 97.5 }, NR = 14, NC = 13;
  // very coarse outline of India [lat, lon] (including Andaman and Nicobar is skipped): only used to clip the shading, so it is deliberately simple and approximate
  const OUTLINE = [[37.0, 74.6], [37.0, 77.8], [35.6, 78.4], [34.6, 78.9], [33.0, 79.4], [32.5, 79.0], [31.0, 79.0], [30.2, 81.0], [28.8, 80.5], [27.7, 81.7], [27.2, 84.0], [26.4, 88.1],
    [27.9, 88.9], [26.8, 89.1], [26.8, 92.0], [28.2, 92.1], [29.4, 94.9], [29.1, 96.1], [28.2, 97.4], [27.3, 97.4], [25.5, 95.5], [24.0, 94.6], [23.0, 93.3], [22.0, 93.0], [23.0, 92.2],
    [24.2, 92.3], [25.2, 92.0], [25.2, 90.3], [26.0, 89.8], [25.2, 88.9], [24.1, 88.7], [22.5, 89.0], [21.7, 88.6], [20.0, 86.6], [19.3, 85.0], [17.0, 82.3], [15.7, 80.5], [13.3, 80.3],
    [10.3, 79.8], [8.1, 77.5], [8.2, 76.9], [9.9, 76.3], [12.9, 74.8], [15.0, 74.0], [18.9, 72.8], [20.7, 72.8], [21.5, 72.5], [20.7, 71.0], [22.2, 68.9], [23.6, 68.4], [24.2, 68.7],
    [24.7, 71.1], [27.8, 70.0], [28.8, 70.5], [30.0, 71.8], [31.0, 74.5], [32.5, 75.0], [33.2, 74.2], [34.5, 73.8], [35.5, 74.0]];
  const inIndia = (la, lo) => { let c = false; for (let i = 0, j = OUTLINE.length - 1; i < OUTLINE.length; j = i++) { const [yi, xi] = OUTLINE[i], [yj, xj] = OUTLINE[j]; if (yi > la !== yj > la && lo < ((xj - xi) * (la - yi)) / (yj - yi) + xi) c = !c; } return c; };
  const CITIES = [["Delhi", 28.61, 77.21], ["Mumbai", 19.08, 72.88], ["Kolkata", 22.57, 88.36], ["Chennai", 13.08, 80.27], ["Bengaluru", 12.97, 77.59], ["Hyderabad", 17.39, 78.49],
    ["Ahmedabad", 23.02, 72.57], ["Pune", 18.52, 73.86], ["Jaipur", 26.91, 75.79], ["Lucknow", 26.85, 80.95], ["Patna", 25.59, 85.14], ["Bhopal", 23.26, 77.41], ["Nagpur", 21.15, 79.09],
    ["Chandigarh", 30.73, 76.78], ["Srinagar", 34.08, 74.8], ["Guwahati", 26.14, 91.74], ["Bhubaneswar", 20.3, 85.82], ["Visakhapatnam", 17.69, 83.22], ["Kochi", 9.93, 76.27],
    ["Coimbatore", 11.02, 76.96], ["Indore", 22.72, 75.86], ["Raipur", 21.25, 81.63], ["Ranchi", 23.34, 85.31], ["Dehradun", 30.32, 78.03], ["Varanasi", 25.32, 82.97], ["Amritsar", 31.63, 74.87],
    ["Surat", 21.17, 72.83], ["Agra", 27.18, 78.01], ["Panaji", 15.5, 73.83], ["Leh", 34.15, 77.58]];
  const CACHE = "aeronex.indiagrid.v1", FRESH_MS = 30 * 60000;
  let grid = null, overlay = null, cityLayer = null, cityAqi = null, loading = false;
  const hms = (t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const stamp = (id, text, stale) => { const el = $(id); if (el) { el.textContent = text; el.classList.toggle("stale", !!stale); } };
  const latOf = (i) => IND.la0 + ((IND.la1 - IND.la0) * i) / (NR - 1), lonOf = (j) => IND.lo0 + ((IND.lo1 - IND.lo0) * j) / (NC - 1);
  const pts = [];                                                                // the lattice, row by row (south to north)
  for (let i = 0; i < NR; i++) for (let j = 0; j < NC; j++) pts.push([+latOf(i).toFixed(3), +lonOf(j).toFixed(3)]);
  const aqiAt = (list) => getJson(`${AQ}?latitude=${list.map((p) => p[0]).join(",")}&longitude=${list.map((p) => p[1]).join(",")}&current=pm2_5,pm10&timezone=auto`)
    .then((r) => [].concat(r).map((x) => { const c = (x || {}).current || {}; return aqiFrom(c.pm2_5 ?? null, c.pm10 ?? null); }));

  async function loadGrid(force) {
    if (loading) return; loading = true;
    try {
      let saved = null; try { saved = JSON.parse(localStorage.getItem(CACHE) || "null"); } catch { /* ignore */ }
      if (!force && saved && saved.v && saved.v.length === pts.length + CITIES.length && Date.now() - saved.at < FRESH_MS) { setData(saved.v.slice(0, pts.length), saved.v.slice(pts.length), saved.at); return; }
      const chunks = []; for (let k = 0; k < pts.length; k += 70) chunks.push(pts.slice(k, k + 70));
      const parts = await Promise.all([...chunks.map(aqiAt), aqiAt(CITIES.map((c) => [c[1], c[2]]))]);
      const city = parts.pop(), v = parts.flat();
      if (v.filter((x) => x != null).length < 20) throw new Error("no data");
      const at = Date.now(); try { localStorage.setItem(CACHE, JSON.stringify({ at, v: [...v, ...city] })); } catch { /* storage full or blocked */ }
      setData(v, city, at);
    } catch (e) {
      stamp("#hmUpd", "Could not refresh (" + e.message + "), retrying every 15 min" + (grid ? ". Showing the shading from " + hms(grid.at) : ""), true);
      if (!grid) $("#hmNote").textContent = "The national shading could not be loaded (" + e.message + "). Check your internet connection; the map, search and zone pins still work.";
    } finally { loading = false; }
  }
  function setData(v, city, at) {
    const ok = v.filter((x) => x != null), avg = Math.round(ok.reduce((a, b) => a + b, 0) / ok.length);
    grid = { v: v.map((x) => (x == null ? avg : x)), at }; cityAqi = city;
    const land = pts.map((p, i) => [p, v[i]]).filter(([p, x]) => x != null && inIndia(p[0], p[1])).map(([, x]) => x);
    const hi = land.length ? land : ok;
    stamp("#hmUpd", "Last updated " + hms(at), false);
    $("#hmStats").textContent = `Across the model points over India: lowest ${Math.min(...hi)} · average ${Math.round(hi.reduce((a, b) => a + b, 0) / hi.length)} · highest ${Math.max(...hi)}`;
    $("#hmNote").textContent = `${NR * NC} model points (about every ${Math.round((IND.la1 - IND.la0) / (NR - 1) * 111)} km) are interpolated smoothly and clipped to an approximate outline of India. The shading shows regional patterns only: ` +
      `it is a model estimate (Open-Meteo / CAMS), not an Aeronex measurement, and it cannot show a single street or neighbourhood. Click the map for a place-level value.`;
    updateOverlay(); drawCities();
  }
  const gv = (i, j) => grid.v[Math.max(0, Math.min(NR - 1, i)) * NC + Math.max(0, Math.min(NC - 1, j))];
  function sample(la, lo) {                                                      // bilinear AQI between the four surrounding model points
    const fi = ((la - IND.la0) / (IND.la1 - IND.la0)) * (NR - 1), fj = ((lo - IND.lo0) / (IND.lo1 - IND.lo0)) * (NC - 1);
    const i = Math.floor(fi), j = Math.floor(fj), ti = fi - i, tj = fj - j;
    return gv(i, j) * (1 - ti) * (1 - tj) + gv(i + 1, j) * ti * (1 - tj) + gv(i, j + 1) * (1 - ti) * tj + gv(i + 1, j + 1) * ti * tj;
  }
  const mer = (la) => Math.log(Math.tan(Math.PI / 4 + (la * Math.PI) / 360)), unmer = (y) => ((2 * Math.atan(Math.exp(y)) - Math.PI / 2) * 180) / Math.PI;
  function updateOverlay() {                                                     // one canvas image in Web-Mercator rows, so it lines up with the map tiles
    if (!AX.map || !window.L || !grid) return;
    const W = 220, y0 = mer(IND.la0), y1 = mer(IND.la1), H = Math.round((W * (y1 - y0)) / (((IND.lo1 - IND.lo0) * Math.PI) / 180));
    const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
    const g = cv.getContext("2d"), img = g.createImageData(W, H);
    for (let r = 0; r < H; r++) {
      const la = unmer(y1 - ((r + 0.5) / H) * (y1 - y0));
      for (let q = 0; q < W; q++) {
        const lo = IND.lo0 + ((q + 0.5) / W) * (IND.lo1 - IND.lo0), o = (r * W + q) * 4;
        if (!inIndia(la, lo)) continue;
        const hex = cpcb(sample(la, lo)).c; img.data[o] = parseInt(hex.slice(1, 3), 16); img.data[o + 1] = parseInt(hex.slice(3, 5), 16); img.data[o + 2] = parseInt(hex.slice(5, 7), 16); img.data[o + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
    let url; try { url = cv.toDataURL("image/png"); } catch { return; }
    if (overlay) AX.map.removeLayer(overlay);
    overlay = L.imageOverlay(url, [[IND.la0, IND.lo0], [IND.la1, IND.lo1]], { opacity: 0.55, interactive: false, className: "heat-shade" });
    if ($("#mapHeat").checked) overlay.addTo(AX.map);
  }
  $("#mapHeat").addEventListener("change", () => { if (!overlay || !AX.map) return; if ($("#mapHeat").checked) overlay.addTo(AX.map); else AX.map.removeLayer(overlay); });

  /* ---- major-city AQI markers (model values), shown when zoomed out; zooming in swaps them for the active city's Aeronex zone pins ---- */
  const LOCAL_ZOOM = 9, ACTIVE = () => (window.AERONEX_CITY && window.AERONEX_CITY.name) || "";
  function drawCities() {
    if (!AX.map || !window.L || !cityAqi) return;
    if (cityLayer) AX.map.removeLayer(cityLayer);
    cityLayer = L.layerGroup(CITIES.map(([name, la, lo], i) => {
      const v = cityAqi[i], c = v != null ? cpcb(v) : null;
      const m = L.marker([la, lo], { icon: L.divIcon({ className: "aq-wrap", html: `<div class="aq-pin sm" style="--c:${c ? c.c : "#94a3b8"}">${v != null ? v : "--"}</div>`, iconSize: [34, 34], iconAnchor: [17, 17] }), title: name });
      m.bindPopup(`<b>${esc(name)}</b><br>${c ? `AQI ${v} (${c.name})` : "No reading"}<br><small>Open-Meteo model value, indicative.</small>`);
      m.on("click", () => lookup(la, lo, name)); m._city = name; return m;
    }));
    applyZoom();
  }
  function applyZoom() {
    const map = AX.map; if (!map) return;
    const local = map.getZoom() >= LOCAL_ZOOM, layers = (AX.mapLayers && AX.mapLayers()) || [];
    layers.forEach((l) => { if (local) { if (!map.hasLayer(l)) l.addTo(map); } else map.removeLayer(l); });
    if (cityLayer) { if (!map.hasLayer(cityLayer)) cityLayer.addTo(map); cityLayer.eachLayer((m) => { const hide = local && m._city === ACTIVE(); if (hide && map.hasLayer(m)) map.removeLayer(m); else if (!hide && !cityLayer.hasLayer(m)) cityLayer.addLayer(m); }); }
  }
  if (AX.map) AX.map.on("zoomend", applyZoom);
  AX.drawCities = drawCities; AX.applyMapZoom = applyZoom;

  /* ---- jump chips: India, the active city, the other big cities ---- */
  function buildChips() {
    const act = window.AERONEX_CITY, list = [["India", 22.5, 80.5, 0]];
    if (act) list.push([act.name, act.center[0], act.center[1], 11]);
    ["Delhi", "Mumbai", "Bengaluru", "Chennai", "Kolkata", "Hyderabad"].forEach((n) => { const c = CITIES.find((x) => x[0] === n); if (c && !(act && act.name === n)) list.push([n, c[1], c[2], 11]); });
    $("#distChips").innerHTML = list.map(([n, la, lo, z]) => `<button type="button" data-fly="${la},${lo},${z}">${esc(n)}</button>`).join("");
  }
  $("#distChips").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-fly]"); if (!b || !AX.map) return;
    const [la, lo, z] = b.dataset.fly.split(",").map(Number);
    if (!z) AX.map.fitBounds([[IND.la0 + 1, IND.lo0 + 0.5], [IND.la1 - 1.5, IND.lo1 - 0.5]]); else AX.map.flyTo([la, lo], z);
  });
  buildChips();

  /* =====================================================================
     2b. The device: once it reports a GPS position, show where it is and the air quality of the areas around it (any city)
         Position source, best first: the board plugged into this browser (Web Serial, GPS fix); otherwise, for a signed-in official, the last position
         the prototype node sent to the server. The air-quality values around it are Open-Meteo model values, never the node's own sensors.
     ===================================================================== */
  const DEV = { pos: null, key: "", at: 0, busy: false, ring: [], layer: null, follow: true };
  const DIRS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"], RING_KM = 12;
  const dest = (la, lo, bearing, kmAway) => { const r = Math.PI / 180, d = kmAway / 6371, b = bearing * r, la1 = la * r, lo1 = lo * r; const la2 = Math.asin(Math.sin(la1) * Math.cos(d) + Math.cos(la1) * Math.sin(d) * Math.cos(b)); const lo2 = lo1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la1), Math.cos(d) - Math.sin(la1) * Math.sin(la2)); return [la2 / r, lo2 / r]; };
  const cityOf = (la, lo) => { let best = null; for (const [n, a, b] of CITIES) { const d = km(la, lo, a, b); if (!best || d < best.d) best = { n, d }; } return best && best.d <= 60 ? best : null; };

  async function devicePosition() {
    const np = AX.nodePos && AX.nodePos();
    if (np && np.src === "browser") return { lat: np.lat, lon: np.lon, src: "location of this browser (the device running Chrome, not necessarily the sensor node)", at: Date.now(), live: true };
    if (AX.me && AX.me() && AX.me().role === "admin" && AX.core) {                // the prototype node's last position on the server
      try {
        const j = await AX.core.getJson("/v1/devices"), ids = [window.AERONEX_CITY.node.gateway_id, window.AERONEX_CITY.node.upload_id];
        const d = (j.devices || []).filter((x) => ids.includes(x.device_id) && x.last_lat != null && x.last_lon != null).sort((a, b) => a.last_age_s - b.last_age_s)[0];
        if (d) return { lat: d.last_lat, lon: d.last_lon, src: `GPS of ${d.device_id}, as last sent to the server`, at: Date.now() - d.last_age_s * 1000, live: d.status === "online" };
      } catch { /* not signed in, or the server is unreachable */ }
    }
    return null;
  }
  const devCard = () => $("#devLoc");
  const near = () => { const a = AX.ref ? AX.ref.zones : ZONES; return (a || []).map((z) => ({ ...z, d: km(DEV.pos.lat, DEV.pos.lon, z.lat, z.lon) })).sort((x, y) => x.d - y.d).slice(0, 3).filter((z) => z.d <= 40); };
  function drawDevice(msgNote) {
    const el = devCard(), p = DEV.pos; if (!el) return;
    if (!p) { el.hidden = true; return; }
    el.hidden = false;
    const city = cityOf(p.lat, p.lon), act = window.AERONEX_CITY, mism = city && act && city.n !== act.name;
    const rows = DEV.ring.map((r) => { const c = r.aqi != null ? cpcb(r.aqi) : null; return `<tr><td>${r.dir}</td><td>${r.km} km</td><td><i class="dot" style="background:${c ? c.c : "#94a3b8"}"></i> <b>${r.aqi ?? "--"}</b> ${c ? c.name : "no data"}</td><td>${num(r.pm25, 0)} µg/m³</td></tr>`; }).join("");
    const nz = near().map((z) => `<li>${esc(z.name)} <small>${z.d.toFixed(1)} km</small> <b>${z.aqi ?? "--"}</b></li>`).join("");
    el.innerHTML = `<h3>Your device</h3>
      <p class="dev-pos"><b>${p.lat.toFixed(6)}°, ${p.lon.toFixed(6)}°</b> <span class="src ${p.live ? "src-hw" : "src-net"}">${p.live ? "LIVE" : "LAST KNOWN"}</span></p>
      <p class="pl-sub">${esc(p.src)} · position updated ${new Date(p.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}${city ? ` · nearest big city: <b>${esc(city.n)}</b> (${city.d.toFixed(0)} km)` : " · not near a listed city"}</p>
      ${mism ? `<p class="hw-note">The device is in ${esc(city.n)}, but this system's zones are set to ${esc(act.name)}. Restart with <code>--city ${esc(city.n.toLowerCase())}</code> for ${esc(city.n)}'s own zones; the nearby values below already follow the device.</p>` : ""}
      <div class="dev-cols"><div><h4>Nearby areas (about ${RING_KM} km around the device)</h4>${rows ? `<table class="pl-t"><thead><tr><th>Direction</th><th>Distance</th><th>AQI</th><th>PM2.5</th></tr></thead><tbody>${rows}</tbody></table>` : `<p class="muted">${msgNote || "Loading nearby values..."}</p>`}</div>
      <div><h4>Closest Aeronex areas</h4>${nz ? `<ul class="dev-z">${nz}</ul>` : '<p class="muted">None within 40 km.</p>'}<button type="button" class="btn btn-ghost" id="devFly">Show on the map</button></div></div>
      <small>Model estimate (Open-Meteo / CAMS), indicative: the model grid is tens of km wide, so neighbouring values are often similar. Not a reading of the board's own sensors.</small>`;
    const f = $("#devFly"); if (f) f.onclick = () => { if (AX.map) { AX.map.flyTo([p.lat, p.lon], 13); lookup(p.lat, p.lon, "Your device"); } };
  }
  async function refreshDevice(force) {
    if (DEV.busy) return; DEV.busy = true;
    try {
      const p = await devicePosition(); DEV.pos = p;
      if (!p) { drawDevice(); return; }
      const moved = !DEV.last || km(p.lat, p.lon, DEV.last[0], DEV.last[1]) > 0.5;
      if (!force && !moved && Date.now() - DEV.at < 10 * 60000) { drawDevice(); return; }
      DEV.last = [p.lat, p.lon]; DEV.at = Date.now(); drawDevice();
      const pts = [[p.lat, p.lon], ...DIRS.map((_, i) => dest(p.lat, p.lon, i * 45, RING_KM))];
      try {
        const r = [].concat(await getJson(`${AQ}?latitude=${pts.map((x) => x[0].toFixed(4)).join(",")}&longitude=${pts.map((x) => x[1].toFixed(4)).join(",")}&current=pm2_5,pm10&timezone=auto`));
        DEV.ring = r.slice(1).map((x, i) => { const c = (x || {}).current || {}; return { dir: DIRS[i], km: RING_KM, lat: pts[i + 1][0], lon: pts[i + 1][1], pm25: c.pm2_5 ?? null, aqi: aqiFrom(c.pm2_5 ?? null, c.pm10 ?? null) }; });
        const c0 = (r[0] || {}).current || {}; DEV.centre = aqiFrom(c0.pm2_5 ?? null, c0.pm10 ?? null);
        drawDevice(); drawRing();
        if (AX.map && DEV.follow) { DEV.follow = false; AX.map.flyTo([p.lat, p.lon], Math.max(AX.map.getZoom(), 12)); }
        lookup(p.lat, p.lon, "Your device");                                        // name, PIN code, district, weather for the spot
      } catch (e) { drawDevice("Nearby values could not be loaded (" + e.message + ")."); }
    } finally { DEV.busy = false; }
  }
  AX.device = { state: DEV, refresh: (force) => refreshDevice(force !== false), position: devicePosition };      // for the page's own use and for debugging
  function drawRing() {
    if (!AX.map || !window.L) return;
    if (DEV.layer) AX.map.removeLayer(DEV.layer);
    DEV.layer = L.layerGroup(DEV.ring.map((r) => { const c = r.aqi != null ? cpcb(r.aqi) : null;
      return L.marker([r.lat, r.lon], { icon: L.divIcon({ className: "aq-wrap", html: `<div class="aq-pin sm" style="--c:${c ? c.c : "#94a3b8"}">${r.aqi ?? "--"}</div>`, iconSize: [32, 32], iconAnchor: [16, 16] }) }).bindPopup(`${r.dir} of the device, ${r.km} km<br>${c ? `AQI ${r.aqi} (${c.name})` : "No reading"}<br><small>Model value, indicative.</small>`); })).addTo(AX.map);
  }
  window.addEventListener("aeronex:location", () => { if (Date.now() - (refreshDevice.t || 0) > 5000) { refreshDevice.t = Date.now(); refreshDevice(false); } });
  window.addEventListener("aeronex:reading", () => { if (Date.now() - (refreshDevice.t || 0) > 5000) { refreshDevice.t = Date.now(); refreshDevice(false); } });
  window.addEventListener("aeronex:auth", () => { DEV.follow = true; DEV.last = null; refreshDevice(true); });
  window.addEventListener("aeronex:view", (e) => { if (e.detail === "map") refreshDevice(false); });
  setInterval(() => refreshDevice(false), 30000);

  /* =====================================================================
     3. Forecast
     ===================================================================== */
  let hours = [], nowIdx = 0;
  const places = () => [...(AX.selected ? [{ name: "Selected: " + AX.selected.name, lat: AX.selected.lat, lon: AX.selected.lon }] : []), ...ZONES];
  function fillPlaces() {
    const sel = $("#fcPlace"), prev = sel.value, list = places();
    sel.innerHTML = list.map((p, i) => `<option value="${i}">${esc(p.name)}</option>`).join("");
    if (prev && sel.options[prev]) sel.value = prev;
  }
  async function loadFc() {
    const p = places()[+$("#fcPlace").value || 0]; if (!p) return;
    $("#fcInfo").textContent = "Loading...";
    try {
      const j = await getJson(`${AQ}?latitude=${p.lat}&longitude=${p.lon}&hourly=pm2_5,pm10&past_days=2&forecast_days=2&timezone=auto`);
      const off = (j.utc_offset_seconds || 0) * 1000, h = j.hourly;
      hours = h.time.map((t, i) => ({ t, utc: Date.parse(t + "Z") - off, aqi: aqiFrom(h.pm2_5[i] ?? null, h.pm10[i] ?? null) }));
      nowIdx = 0; hours.forEach((x, i) => { if (x.utc <= Date.now()) nowIdx = i; });
      $("#fcInfo").textContent = "Model forecast for " + p.name;
      stamp("#fcUpd", "Last updated " + hms(Date.now()), false);
      renderFc();
    } catch (e) {
      $("#fcInfo").textContent = "Forecast could not be loaded (" + e.message + ")." + (hours.length ? " Showing the previous one." : "");
      stamp("#fcUpd", "Could not refresh" + (hours.length ? ", showing older data" : ""), true);
    }
  }
  function renderFc() {
    const at = (k) => hours[nowIdx + k], next = hours.slice(nowIdx, nowIdx + 25).filter((x) => x.aqi != null);
    const card = (label, x) => { const c = x && x.aqi != null ? cpcb(x.aqi) : null; return `<div class="fc-card" style="--c:${c ? c.c : "#94a3b8"}"><span>${label}</span><b>${x && x.aqi != null ? x.aqi : "--"}</b><em>${c ? c.name : "no data"}</em></div>`; };
    let extra = "";
    if (next.length) {
      const pk = next.reduce((a, b) => (b.aqi > a.aqi ? b : a)), lo = next.reduce((a, b) => (b.aqi < a.aqi ? b : a)), tm = (x) => x.t.slice(11, 16);
      extra = `<div class="fc-card wide"><span>Next 24 h</span><b>Peak ${pk.aqi} at ${tm(pk)}</b><em>Cleanest ${lo.aqi} at ${tm(lo)}</em></div>`;
    }
    $("#fcCards").innerHTML = card("Now", at(0)) + card("In 3 h", at(3)) + card("In 6 h", at(6)) + card("In 12 h", at(12)) + card("In 24 h", at(24)) + extra;
    drawFc();
  }
  function drawFc() {
    const c = $("#fcChart"), W = c.clientWidth, H = c.clientHeight; if (!W || !hours.length) return;
    const dpr = window.devicePixelRatio || 1; c.width = W * dpr; c.height = H * dpr;
    const g = c.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    const L = 38, B = 24, T = 14, vals = hours.map((x) => x.aqi || 0), mx = Math.max(100, ...vals) * 1.1, bw = (W - L - 6) / hours.length;
    const y = (v) => H - B - ((H - B - T) * v) / mx;
    g.font = "11px system-ui,sans-serif"; g.lineWidth = 1;
    for (let i = 0; i <= 4; i++) { const v = (mx * i) / 4; g.strokeStyle = "rgba(255,255,255,.12)"; g.beginPath(); g.moveTo(L, y(v)); g.lineTo(W, y(v)); g.stroke(); g.fillStyle = "#a9c9d4"; g.fillText(Math.round(v), 4, y(v) + 4); }
    hours.forEach((x, i) => { if (x.aqi == null) return; g.globalAlpha = i <= nowIdx ? 0.55 : 0.95; g.fillStyle = cpcb(x.aqi).c; g.fillRect(L + i * bw + 0.5, y(x.aqi), Math.max(1, bw - 1), H - B - y(x.aqi)); });
    g.globalAlpha = 1;
    hours.forEach((x, i) => { if (x.t.slice(11, 13) % 12 === 0 && x.t.slice(14, 16) === "00") { g.fillStyle = "#a9c9d4"; g.fillText(x.t.slice(5, 10) + " " + x.t.slice(11, 16), L + i * bw - 20, H - 6); } });
    const nx = L + (nowIdx + 0.5) * bw; g.strokeStyle = "#fff"; g.setLineDash([4, 4]); g.beginPath(); g.moveTo(nx, T); g.lineTo(nx, H - B); g.stroke(); g.setLineDash([]); g.fillStyle = "#fff"; g.fillText("now", nx + 4, T + 8);
  }
  $("#fcPlace").addEventListener("change", loadFc);
  addEventListener("resize", () => { if (document.body.dataset.view === "forecast") drawFc(); });
  window.addEventListener("aeronex:place", fillPlaces);

  /* ---------- view hooks + start ---------- */
  window.addEventListener("aeronex:view", (e) => {
    if (e.detail === "map") { if (!grid) loadGrid(); }
    if (e.detail === "forecast") { fillPlaces(); if (!hours.length) loadFc(); else setTimeout(drawFc, 30); }
  });
  fillPlaces(); setInterval(() => { if (grid) loadGrid(true); }, 15 * 60000);          // the shading is fetched when the map is first opened
})();
