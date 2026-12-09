/* Aeronex digital twin: the Three.js scene (procedural bus, sensor enclosure, wiring, camera, picking, data-flow pulses).
   No external model or image is used: every shape is built from simple geometry. Shapes are simplified and the enclosure is drawn
   larger than life so parts can be seen and clicked; this is NOT a manufacturer-accurate CAD model.
   The scene knows nothing about readings: twin.js tells it which part is selected, each part's status colour, and when to pulse. */
(() => {
  "use strict";
  const AX = (window.Aeronex = window.Aeronex || {});
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const CDN = [
    "https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js",
    "https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/controls/OrbitControls.js",
  ];
  let T = null;                                              // THREE, once loaded

  function loadScript(src) {
    return new Promise((res, rej) => {
      const s = document.createElement("script");
      s.src = src; s.async = false; s.onload = res; s.onerror = () => rej(new Error("could not load " + src));
      document.head.appendChild(s);
    });
  }
  async function loadLibs() {
    if (!window.THREE) await loadScript(CDN[0]);
    if (!window.THREE.OrbitControls) await loadScript(CDN[1]);
    T = window.THREE;
  }

  /* scene geometry constants (metres; x = bus length, front at +x; y up) */
  const ENC = { x: 1.8, y: 3.18, z: 0.55, scale: 0.7 };      // the roof box: ON THE ROOF (top surface y = 3.18), about a third of the way back from the front (front is +x), on the bus's right-hand side (+z); position taken from a photo of the real bus
  const PRESETS = {
    iso: { p: [13, 8.5, 13], t: [0, 1.7, 0] }, front: { p: [17, 2.6, 0], t: [0, 1.7, 0] }, rear: { p: [-17, 2.6, 0], t: [0, 1.7, 0] },
    side: { p: [0, 2.8, 17], t: [0, 1.7, 0] }, top: { p: [0.01, 24, 0.01], t: [0, 1.7, 0] }, wide: { p: [15, 11, 17], t: [-1.5, 4.2, 0] },
    enclosure: { p: [6.6, 6.4, 5.6], t: [1.8, 3.5, 0.55] }, exploded: { p: [6.4, 8.4, 7.4], t: [1.8, 4.6, 0.55] },
  };
  // layout inside the enclosure (local coordinates; y is height above the base plate)
  const LAYOUT = {
    mq131: [-0.5, 0, 0.45], mq135: [-0.05, 0, 0.45],
    pm: [-0.7, 0, -0.45], dht11: [-0.2, 0, -0.45], baro: [0.15, 0, -0.45], gps: [0.6, 0, -0.45],
    esp32: [-0.15, 0, 0], psu: [0.7, 0, 0], comms: [-0.85, 0, 0],
  };
  const EXPLODE = {
    mq131: [0, 0.75, 0.55], mq135: [0, 0.95, 0.55],                                               // local +z points toward the bus's right-hand side; the box is not rotated
    pm: [0, 0.75, 0], dht11: [0, 0.95, 0], baro: [0, 1.15, 0], gps: [0, 1.35, 0],                  // every part only lifts and spreads out above the roof
    esp32: [0, 0.6, 0], psu: [0.35, 0.4, 0], comms: [-0.3, 0.9, 0],
  };
  // invisible hit boxes (w, h, d, centre y): a click anywhere near a small part selects it, so tiny modules are still easy to hit
  const HIT = {
    esp32: [[0.72, 0.28, 0.42, 0.15]], pm: [[0.5, 0.34, 0.36, 0.17]], mq131: [[0.34, 0.34, 0.36, 0.17]], mq135: [[0.34, 0.34, 0.36, 0.17]],
    dht11: [[0.28, 0.3, 0.22, 0.17]], baro: [[0.28, 0.22, 0.28, 0.12]], gps: [[0.36, 0.2, 0.36, 0.1], [0.4, 0.16, 0.4, 0.68]],
    psu: [[0.5, 0.26, 0.36, 0.14]],
  };
  const SENSORS = ["pm", "mq131", "mq135", "dht11", "baro", "gps"];

  function create(wrap, canvas, handlers) {
    const el = (id) => document.getElementById(id);
    const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputEncoding = T.sRGBEncoding;
    const scene = new T.Scene();
    scene.background = new T.Color(0x071e29);
    scene.fog = new T.Fog(0x071e29, 38, 80);
    const camera = new T.PerspectiveCamera(40, 1, 0.1, 200);
    camera.position.set(...PRESETS.iso.p);
    const controls = new T.OrbitControls(camera, canvas);
    controls.enableDamping = !reduce; controls.dampingFactor = 0.08;
    controls.minDistance = 2.2; controls.maxDistance = 45; controls.maxPolarAngle = Math.PI * 0.495; controls.screenSpacePanning = true;
    controls.target.set(...PRESETS.iso.t);

    scene.add(new T.HemisphereLight(0xd8eef5, 0x0a1a22, 0.95));
    const key = new T.DirectionalLight(0xffffff, 0.9); key.position.set(8, 14, 10); scene.add(key);
    const fill = new T.DirectionalLight(0x9fd8e8, 0.35); fill.position.set(-10, 6, -8); scene.add(fill);

    const M = (color, o) => new T.MeshStandardMaterial(Object.assign({ color, roughness: 0.62, metalness: 0.12 }, o || {}));
    const box = (w, h, d, mat, x, y, z) => { const m = new T.Mesh(new T.BoxGeometry(w, h, d), mat); m.position.set(x || 0, y || 0, z || 0); return m; };
    const cyl = (r1, r2, h, mat, seg) => new T.Mesh(new T.CylinderGeometry(r1, r2, h, seg || 24), mat);
    const noPick = (m) => { m.raycast = () => {}; return m; };
    function textTex(lines, w, h, bg, fg, sub) {
      const c = document.createElement("canvas"); c.width = w; c.height = h;
      const g = c.getContext("2d"); g.fillStyle = bg; g.fillRect(0, 0, w, h); g.fillStyle = fg; g.textAlign = "center"; g.textBaseline = "middle";
      g.font = "800 " + Math.round(h * (sub ? 0.46 : 0.6)) + "px Segoe UI, Arial, sans-serif"; g.fillText(lines, w / 2, sub ? h * 0.36 : h / 2);
      if (sub) { g.font = "600 " + Math.round(h * 0.2) + "px Segoe UI, Arial, sans-serif"; g.fillStyle = fg; g.globalAlpha = 0.85; g.fillText(sub, w / 2, h * 0.76); }
      const t = new T.CanvasTexture(c); t.encoding = T.sRGBEncoding; t.anisotropy = 4; return t;
    }

    /* ------------------------------------------------------------------ the bus */
    const bus = new T.Group(); scene.add(bus);
    const bodyMats = [];                                      // materials faded in the hardware-inspection view
    const bm = (color, o) => { const m = M(color, o); m.userData.baseOpacity = m.opacity; bodyMats.push(m); return m; };
    const white = bm(0xeef3f5, { roughness: 0.5 }), grey = bm(0xc9d3d8), stripe = bm(0x14b8a6, { roughness: 0.45 }), dark = bm(0x16232b, { roughness: 0.5 });
    const glass = bm(0x24495b, { roughness: 0.1, metalness: 0.3, transparent: true, opacity: 0.88 });
    const lamp = bm(0xfff4c2, { emissive: 0x665c30 }), tail = bm(0xd62828, { emissive: 0x4a0a0a }), amber = bm(0xf59e0b, { emissive: 0x5a3a05 });
    const busGroup = new T.Group(); bus.add(busGroup);
    busGroup.add(box(10.6, 0.3, 2.3, dark, 0, 0.6, 0));                      // chassis
    busGroup.add(box(11, 1.05, 2.5, grey, 0, 1.175, 0));                      // lower body
    busGroup.add(box(11.02, 0.16, 2.52, stripe, 0, 1.28, 0));                 // AERONEX teal stripe
    busGroup.add(box(11, 1.4, 2.5, white, 0, 2.4, 0));                        // upper body
    busGroup.add(box(10.8, 0.1, 2.4, grey, 0, 3.13, 0));                      // roof
    for (const side of [1, -1]) {
      for (let i = 0; i < 7; i++) busGroup.add(box(1.05, 0.85, 0.02, glass, -4.2 + i * 1.2, 2.55, side * 1.255));   // side windows
      const arch = (x) => busGroup.add(box(1.3, 0.62, 0.02, dark, x, 0.86, side * 1.262));
      arch(3.7); arch(-3.2);
    }
    busGroup.add(box(0.9, 1.75, 0.04, grey, 4.15, 1.62, 1.268)); busGroup.add(box(0.7, 0.9, 0.02, glass, 4.15, 2.05, 1.292));   // door
    busGroup.add(box(0.05, 1.1, 2.25, glass, 5.51, 2.45, 0));                 // windshield
    busGroup.add(box(0.2, 0.28, 2.55, dark, 5.56, 0.62, 0)); busGroup.add(box(0.2, 0.28, 2.55, dark, -5.56, 0.62, 0));   // bumpers
    for (const z of [0.85, -0.85]) { busGroup.add(box(0.06, 0.2, 0.36, lamp, 5.53, 1.0, z)); busGroup.add(box(0.06, 0.2, 0.3, tail, -5.53, 1.0, z * 1.1)); busGroup.add(box(0.06, 0.1, 0.18, amber, 5.53, 1.0, z * 1.35)); }
    busGroup.add(box(0.05, 0.7, 1.8, glass, -5.51, 2.55, 0));                 // rear window
    for (const z of [1.46, -1.46]) { busGroup.add(box(0.07, 0.45, 0.22, dark, 5.2, 2.4, z)); busGroup.add(box(0.05, 0.05, 0.3, dark, 5.2, 2.4, z * 0.92)); }   // mirrors
    const brand = new T.MeshBasicMaterial({ map: textTex("AERONEX", 1024, 160, "#d9eef0", "#0b3b4a", "AIR-QUALITY SENSING BUS  -  illustrative model"), transparent: true });
    for (const side of [1, -1]) { const p = new T.Mesh(new T.PlaneGeometry(5.2, 0.8), brand); p.position.set(-1.6, 1.12, side * 1.262); if (side < 0) p.rotation.y = Math.PI; busGroup.add(noPick(p)); }
    const dest = new T.Mesh(new T.PlaneGeometry(1.9, 0.3), new T.MeshBasicMaterial({ map: textTex("AERONEX", 512, 80, "#06202b", "#5eead4") }));
    dest.position.set(5.525, 3.0, 0); dest.rotation.y = Math.PI / 2; busGroup.add(noPick(dest));
    const wheels = [];
    const tyre = bm(0x10181d, { roughness: 0.9 }), rim = bm(0xaab4ba, { metalness: 0.5, roughness: 0.4 });
    for (const x of [3.7, -3.2]) for (const z of [1.32, -1.32]) {
      const w = new T.Group(); w.position.set(x, 0.52, z);
      const t = new T.Mesh(new T.CylinderGeometry(0.52, 0.52, 0.32, 28), tyre); t.rotation.x = Math.PI / 2; w.add(t);
      const r = new T.Mesh(new T.CylinderGeometry(0.28, 0.28, 0.34, 20), rim); r.rotation.x = Math.PI / 2; w.add(r);
      w.add(box(0.5, 0.05, 0.35, rim, 0, 0, 0)); busGroup.add(w); wheels.push(w);
    }
    const edgeMat = new T.LineBasicMaterial({ color: 0x5eead4, transparent: true, opacity: 0.55 });
    const bodyEdges = new T.Group(); bodyEdges.visible = false;
    for (const [w, h, d, y] of [[11, 1.05, 2.5, 1.175], [11, 1.4, 2.5, 2.4]]) { const e = new T.LineSegments(new T.EdgesGeometry(new T.BoxGeometry(w, h, d)), edgeMat); e.position.y = y; bodyEdges.add(e); }
    bus.add(bodyEdges);
    // ground, road markings, soft shadow
    const road = new T.Mesh(new T.PlaneGeometry(90, 16), new T.MeshBasicMaterial({ color: 0x0b2a37 })); road.rotation.x = -Math.PI / 2; scene.add(noPick(road));
    const laneGroup = new T.Group(); scene.add(laneGroup);
    const laneMat = new T.MeshBasicMaterial({ color: 0x3b5b69 });
    for (let i = -10; i <= 10; i++) { const d = box(1.6, 0.01, 0.12, laneMat, i * 4, 0.012, 3.6); laneGroup.add(noPick(d)); const d2 = box(1.6, 0.01, 0.12, laneMat, i * 4, 0.012, -3.6); laneGroup.add(noPick(d2)); }
    const sh = document.createElement("canvas"); sh.width = sh.height = 128; { const g = sh.getContext("2d"); const gr = g.createRadialGradient(64, 64, 4, 64, 64, 62); gr.addColorStop(0, "rgba(0,0,0,.55)"); gr.addColorStop(1, "rgba(0,0,0,0)"); g.fillStyle = gr; g.fillRect(0, 0, 128, 128); }
    const shadow = new T.Mesh(new T.PlaneGeometry(14, 4.2), new T.MeshBasicMaterial({ map: new T.CanvasTexture(sh), transparent: true, depthWrite: false })); shadow.rotation.x = -Math.PI / 2; shadow.position.y = 0.02; scene.add(noPick(shadow));

    /* ------------------------------------------------------------------ the sensor enclosure and its parts */
    const enc = new T.Group(); enc.position.set(ENC.x, ENC.y, ENC.z); enc.scale.setScalar(ENC.scale); scene.add(enc);      // sits flat on the roof, long side along the bus; drawn at 0.7 scale so it fits the roof (still larger than the real box)
    const parts = {};                                         // id -> { group, home, mats[], led, help }
    const pickables = [];
    const encMat = M(0x2d3f4a, { roughness: 0.6 });
    const plate = box(2.2, 0.06, 1.5, encMat, 0, 0.03, 0); plate.userData.part = "enclosure"; enc.add(plate); pickables.push(plate);
    const shell = noPick(new T.Mesh(new T.BoxGeometry(2.2, 0.58, 1.5), new T.MeshStandardMaterial({ color: 0x9fd8e8, transparent: true, opacity: 0.1, roughness: 0.1, depthWrite: false })));
    shell.position.y = 0.32; enc.add(shell);
    const shellEdges = new T.LineSegments(new T.EdgesGeometry(new T.BoxGeometry(2.2, 0.58, 1.5)), new T.LineBasicMaterial({ color: 0x7fd6e6, transparent: true, opacity: 0.55 })); shellEdges.position.y = 0.32; enc.add(shellEdges);
    const lid = noPick(new T.Mesh(new T.BoxGeometry(2.2, 0.04, 1.5), new T.MeshStandardMaterial({ color: 0x9fd8e8, transparent: true, opacity: 0.16, roughness: 0.1, depthWrite: false })));
    lid.position.y = 0.62; enc.add(lid);
    const lidHome = lid.position.clone();
    const louverMat = M(0x0f1c23);
    for (const z of [0.752, -0.752]) for (let i = 0; i < 9; i++) { const l = noPick(box(0.035, 0.24, 0.02, louverMat, -0.9 + i * 0.225, 0.3, z)); enc.add(l); }   // air inlet louvres (not clickable, so they never block the parts behind them)
    const nozzle = cyl(0.08, 0.08, 0.26, M(0x1a2a33), 16); nozzle.rotation.x = Math.PI / 2; nozzle.position.set(-0.7, 0.2, -0.86); nozzle.userData.part = "enclosure"; enc.add(nozzle); pickables.push(nozzle);   // particulate sample inlet

    function makePart(id, builders, led) {
      const g = new T.Group(); g.position.set(...LAYOUT[id]); g.userData.partId = id;
      const mats = [];
      builders(g, (color, o) => { const m = M(color, o); mats.push(m); return m; });
      (HIT[id] || []).forEach(([w, h, d, y]) => g.add(new T.Mesh(new T.BoxGeometry(w, h, d), new T.MeshBasicMaterial({ visible: false })).translateY(y)));
      g.traverse((o) => { if (o.isMesh) { o.userData.part = id; pickables.push(o); } });
      const ledMat = new T.MeshBasicMaterial({ color: 0x64748b });
      const ledMesh = new T.Mesh(new T.SphereGeometry(0.055, 14, 10), ledMat); ledMesh.position.set(0, led || 0.32, 0); noPick(ledMesh); g.add(ledMesh);
      enc.add(g);
      parts[id] = { group: g, home: g.position.clone(), mats, led: ledMat, ledMesh };
      return g;
    }
    const B = box;
    makePart("esp32", (g, m) => {
      const pcb = m(0x0b7a6f), metal = m(0xb6c0c6, { metalness: 0.5 }), black = m(0x10181d);
      g.add(B(0.62, 0.04, 0.34, pcb, 0, 0.08, 0)); g.add(B(0.24, 0.035, 0.2, metal, -0.06, 0.12, 0)); g.add(B(0.16, 0.045, 0.3, black, 0.21, 0.11, 0));
      g.add(B(0.1, 0.05, 0.12, metal, -0.32, 0.12, 0)); g.add(B(0.5, 0.03, 0.02, black, 0, 0.11, 0.15)); g.add(B(0.5, 0.03, 0.02, black, 0, 0.11, -0.15));
    }, 0.34);
    makePart("pm", (g, m) => {
      const body = m(0x9aa5ad, { metalness: 0.45 }), port = m(0x0d1418), stripe2 = m(0xfbbf24);
      g.add(B(0.44, 0.2, 0.3, body, 0, 0.16, 0)); g.add(B(0.44, 0.02, 0.3, stripe2, 0, 0.27, 0));
      for (const x of [-0.12, 0.12]) { const p = cyl(0.05, 0.05, 0.03, port, 14); p.position.set(x, 0.28, 0); g.add(p); }
    }, 0.4);
    const mqBuilder = (can) => (g, m) => {
      const pcb = m(0x1d4ed8), metal = m(0xb6c0c6, { metalness: 0.55 }), mesh = m(can);
      g.add(B(0.28, 0.03, 0.3, pcb, 0, 0.075, 0)); const c = cyl(0.1, 0.1, 0.12, metal, 24); c.position.y = 0.15; g.add(c);
      const top = cyl(0.092, 0.092, 0.012, mesh, 24); top.position.y = 0.216; g.add(top);
    };
    makePart("mq131", mqBuilder(0x5b21b6), 0.34); makePart("mq135", mqBuilder(0x3b4a52), 0.34);
    makePart("dht11", (g, m) => { const b = m(0x2b9bd6), s = m(0x0c3a52); g.add(B(0.2, 0.22, 0.1, b, 0, 0.17, 0)); for (let i = 0; i < 4; i++) g.add(B(0.14, 0.015, 0.012, s, 0, 0.1 + i * 0.045, 0.056)); }, 0.38);
    makePart("baro", (g, m) => { const pcb = m(0x6d28d9), chip = m(0xcfd8dc, { metalness: 0.5 }); g.add(B(0.18, 0.02, 0.18, pcb, 0, 0.07, 0)); g.add(B(0.07, 0.035, 0.07, chip, 0, 0.1, 0)); }, 0.24);
    makePart("gps", (g, m) => {
      const pcb = m(0x15803d), patch = m(0xe7d9a8), ant = m(0x2a3942), chip = m(0x10181d);
      g.add(B(0.3, 0.02, 0.3, pcb, 0, 0.07, 0)); g.add(B(0.2, 0.04, 0.2, patch, 0, 0.1, 0)); g.add(B(0.07, 0.03, 0.07, chip, 0.09, 0.1, 0.09));
      g.add(B(0.3, 0.07, 0.3, ant, 0, 0.66, 0)); g.add(B(0.2, 0.025, 0.2, patch, 0, 0.71, 0));                       // GNSS antenna on the enclosure lid (sky view)
      const cable = cyl(0.012, 0.012, 0.5, m(0x1b1b1b), 6); cable.position.set(0, 0.36, 0); g.add(cable);
    }, 0.5);
    makePart("psu", (g, m) => {
      const pcb = m(0x334155), term = m(0x16a34a), capm = m(0x111827);
      g.add(B(0.42, 0.04, 0.28, pcb, 0, 0.08, 0)); for (let i = 0; i < 3; i++) g.add(B(0.07, 0.08, 0.06, term, -0.14 + i * 0.1, 0.14, 0.1));
      for (let i = 0; i < 2; i++) { const c = cyl(0.045, 0.045, 0.12, capm, 14); c.position.set(0.08 + i * 0.1, 0.16, -0.05); g.add(c); }
    }, 0.3);
    // proposed communications module: a ghost slot, drawn as an outline only (it does not exist yet)
    { const g = new T.Group(); g.position.set(...LAYOUT.comms); g.userData.partId = "comms";
      const ghost = new T.MeshBasicMaterial({ color: 0x60a5fa, transparent: true, opacity: 0.12, depthWrite: false });
      const body = new T.Mesh(new T.BoxGeometry(0.36, 0.16, 0.26), ghost); body.position.y = 0.1; body.userData.part = "comms"; g.add(body); pickables.push(body);
      const e = new T.LineSegments(new T.EdgesGeometry(new T.BoxGeometry(0.3, 0.06, 0.2)), new T.LineBasicMaterial({ color: 0x60a5fa })); e.position.y = 0.09; noPick(e); g.add(e);
      const ledMat = new T.MeshBasicMaterial({ color: 0x60a5fa }); const ledMesh = new T.Mesh(new T.SphereGeometry(0.05, 12, 8), ledMat); ledMesh.position.y = 0.3; noPick(ledMesh); g.add(ledMesh);
      enc.add(g); parts.comms = { group: g, home: g.position.clone(), mats: [ghost], led: ledMat, ledMesh, ghost: true }; }
    parts.enclosure = { group: enc, home: enc.position.clone(), mats: [encMat], led: null, virtual: true };

    // satellite (illustrates the one-way GNSS signal; not to scale)
    const sat = new T.Group(); sat.position.set(6.5, 11.5, 4.5); noPick(sat);
    { const sm = M(0xcbd5e1, { metalness: 0.5 }), pm2 = M(0x1e40af); sat.add(B(0.4, 0.4, 0.55, sm)); sat.add(B(1.1, 0.02, 0.4, pm2, 0.8, 0, 0)); sat.add(B(1.1, 0.02, 0.4, pm2, -0.8, 0, 0)); sat.traverse((o) => { if (o.isMesh) noPick(o); }); }
    scene.add(sat);

    /* ------------------------------------------------------------------ wiring: power (red), data (cyan), wireless (amber, dashed) */
    const wire = { power: new T.Group(), data: new T.Group(), wireless: new T.Group() };
    Object.values(wire).forEach((g) => scene.add(g));
    const COL = { power: 0xef4444, data: 0x22d3ee, wireless: 0xfbbf24 };
    const lines = [];                                          // { type, comp, a(), b(), lift, mesh, mat, pathId }
    const world = (id, dy) => { const p = parts[id].group; const v = new T.Vector3(0, dy, 0); return p.localToWorld(v); };
    const encPt = (x, y, z) => enc.localToWorld(new T.Vector3(x, y, z));
    const dataAnchorY = { esp32: 0.14, pm: 0.28, mq131: 0.22, mq135: 0.22, dht11: 0.29, baro: 0.1, gps: 0.1 };
    for (const id of SENSORS) lines.push({ type: "data", comp: id, a: () => world(id, dataAnchorY[id]), b: () => world("esp32", 0.14), lift: 0.35 });
    lines.push({ type: "power", comp: "psu", a: () => world("psu", 0.1), b: () => world("esp32", 0.1), lift: 0.12 });
    for (const [rail, z] of [["railN", 0.64], ["railS", -0.64]]) lines.push({ type: "power", comp: "psu", rail: true, a: () => world("psu", 0.1), b: () => encPt(-0.9, 0.09, z), via: () => encPt(0.9, 0.09, z * 0.5), lift: 0.05 });
    for (const id of ["mq131", "mq135"]) lines.push({ type: "power", comp: id, a: () => encPt(LAYOUT[id][0], 0.09, 0.64), b: () => world(id, 0.1), lift: 0.04 });
    for (const id of ["pm", "dht11", "baro", "gps"]) lines.push({ type: "power", comp: id, a: () => encPt(LAYOUT[id][0], 0.09, -0.64), b: () => world(id, 0.1), lift: 0.04 });
    lines.push({ type: "wireless", comp: "gps", a: () => world("gps", 0.72), b: () => sat.position.clone(), dashed: true });
    function buildLine(L) {
      const a = L.a(), b = L.b();
      let curve;
      if (L.via) curve = new T.CatmullRomCurve3([a, L.via(), b]);
      else { const c = a.clone().lerp(b, 0.5); c.y += L.lift || 0; curve = new T.QuadraticBezierCurve3(a, c, b); }
      L.curve = curve;
      if (L.mesh) { if (L.mesh.parent) L.mesh.parent.remove(L.mesh); L.mesh.geometry.dispose(); L.mesh = null; }
      if (L.dashed) {
        const g = new T.BufferGeometry().setFromPoints(curve.getPoints(2)); const m = new T.Line(g, L.mat || (L.mat = new T.LineDashedMaterial({ color: COL.wireless, dashSize: 0.35, gapSize: 0.25 }))); m.computeLineDistances(); L.mesh = m;
      } else {
        const rad = L.type === "power" ? (L.rail ? 0.012 : 0.01) : 0.017;
        L.mat = L.mat || new T.MeshBasicMaterial({ color: COL[L.type], transparent: true, opacity: 0.9 });
        L.mesh = new T.Mesh(new T.TubeGeometry(curve, 18, rad, 6, false), L.mat); noPick(L.mesh);
      }
      wire[L.type].add(L.mesh);
    }
    const rebuildLines = () => lines.forEach((L) => { try { buildLine(L); } catch (e) { if (!rebuildLines.warned) { rebuildLines.warned = true; console.error("twin3d: could not draw a wire", e); } } });
    scene.updateMatrixWorld(true); rebuildLines();

    /* ------------------------------------------------------------------ data-flow pipeline (visible only in "Explain data flow") */
    const pipe = new T.Group(); pipe.visible = false; scene.add(pipe);
    const stageObjs = {};                                      // stage id -> Group (pickable)
    const sy = 8.4;
    function stage(id, x, build) {
      const g = new T.Group(); g.position.set(x, sy, 0); g.userData.stageId = id; build(g); g.traverse((o) => { if (o.isMesh) { o.userData.stage = id; pickables.push(o); } }); pipe.add(g); stageObjs[id] = g;
    }
    const sm = (c, o) => M(c, o);
    stage("link", -7, (g) => { const a = sm(0x334155), s = sm(0x0b3b4a, { emissive: 0x08323d }); g.add(B(1.6, 0.12, 1.1, a, 0, -0.25, 0)); const scr = B(1.5, 0.95, 0.08, a, 0, 0.3, -0.5); scr.rotation.x = -0.15; g.add(scr); g.add(B(1.36, 0.8, 0.02, s, 0, 0.3, -0.45)); });
    stage("store", -3.3, (g) => { const a = sm(0x334155), l = sm(0x22d3ee, { emissive: 0x0b6b7a }); for (let i = 0; i < 3; i++) { g.add(B(1.3, 0.28, 0.9, a, 0, -0.45 + i * 0.36, 0)); g.add(B(0.2, 0.05, 0.02, l, 0.4, -0.45 + i * 0.36, 0.46)); } });
    stage("analysis", 0.4, (g) => { const m1 = sm(0x7c3aed, { emissive: 0x2e1065, metalness: 0.2 }); const ico = new T.Mesh(new T.IcosahedronGeometry(0.62, 1), m1); g.add(ico); const wf = new T.LineSegments(new T.EdgesGeometry(new T.IcosahedronGeometry(0.7, 1)), new T.LineBasicMaterial({ color: 0xc4b5fd })); noPick(wf); g.add(wf); });
    stage("dash", 4.1, (g) => { const a = sm(0x1f2d36), s = new T.MeshBasicMaterial({ map: textTex("AERONEX", 512, 300, "#06202b", "#5eead4", "dashboard + map") }); g.add(B(1.9, 1.2, 0.1, a, 0, 0.1, 0)); const f = new T.Mesh(new T.PlaneGeometry(1.75, 1.05), s); f.position.set(0, 0.1, 0.06); g.add(f); g.add(B(0.2, 0.5, 0.2, a, 0, -0.75, 0)); });
    const flowLines = { link: null, store: null, analysis: null, dash: null };
    const flowMat = new T.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.55 });
    function flowPoints() {
      const e = world("esp32", 0.16);
      return {
        link: new T.QuadraticBezierCurve3(e, new T.Vector3(-3, 6.6, 1.4), new T.Vector3(-7, sy - 0.2, 0)),
        store: new T.LineCurve3(new T.Vector3(-6.2, sy, 0), new T.Vector3(-3.95, sy, 0)),
        analysis: new T.LineCurve3(new T.Vector3(-2.65, sy, 0), new T.Vector3(-0.3, sy, 0)),
        dash: new T.LineCurve3(new T.Vector3(1.1, sy, 0), new T.Vector3(3.15, sy, 0)),
      };
    }
    const flowCurves = flowPoints();
    for (const k of Object.keys(flowCurves)) { const m = new T.Mesh(new T.TubeGeometry(flowCurves[k], 24, 0.02, 6, false), flowMat); noPick(m); pipe.add(m); flowLines[k] = m; }

    /* ------------------------------------------------------------------ pulses (small spheres that travel along a wire) */
    const pulseGeo = new T.SphereGeometry(0.028, 10, 8);
    const pulseMats = { live: new T.MeshBasicMaterial({ color: 0x5eead4 }), sim: new T.MeshBasicMaterial({ color: 0xf59e0b }) };
    const pulses = [];
    function curveFor(pathId) {
      if (pathId.startsWith("data:")) { const L = lines.find((l) => l.type === "data" && l.comp === pathId.slice(5)); return L && L.curve; }
      if (pathId === "gps:sky") { const L = lines.find((l) => l.type === "wireless"); return L && L.curve; }
      return flowCurves[pathId.slice(5)];
    }
    function pulse(pathId, kind, then) {
      if (reduce || pulses.length > 60) return;
      const c = curveFor(pathId); if (!c) return;
      const mesh = new T.Mesh(pulseGeo, pulseMats[kind] || pulseMats.live); mesh.position.copy(c.getPoint(0)); scene.add(mesh);
      pulses.push({ c, mesh, t: 0, dur: 0.9, then });
    }

    /* ------------------------------------------------------------------ selection, hover, status */
    const hl = new T.Box3Helper(new T.Box3(), 0x5eead4); hl.visible = false; scene.add(hl);
    let selected = null, hovered = null, flowOn = false, view = "exterior", exploded = false, expT = 0, expTarget = 0;
    const layers = { power: true, data: true, wireless: true };
    function emissiveFor(id, level) {
      const p = parts[id]; if (!p) return;
      p.mats.forEach((m) => { if (m.emissive) { m.emissive.setHex(level ? 0x22d3ee : 0x000000); m.emissiveIntensity = level; } });
    }
    function refreshHighlight() {
      for (const id of Object.keys(parts)) emissiveFor(id, id === selected ? 0.55 : id === hovered ? 0.28 : 0);
      for (const id of Object.keys(stageObjs)) stageObjs[id].traverse((o) => { if (o.isMesh && o.material.emissive) o.material.emissiveIntensity = id === selected ? 1.2 : id === hovered ? 0.7 : 0.4; });
      const target = parts[selected] && !parts[selected].virtual ? parts[selected].group : stageObjs[selected] || (selected === "enclosure" ? enc : null);
      if (selected === "sensors-all") { const bb = new T.Box3(); SENSORS.forEach((s) => bb.expandByObject(parts[s].group)); hl.box.copy(bb); hl.visible = true; }
      else if (target) { scene.updateMatrixWorld(true); const bb = new T.Box3().setFromObject(target); if (selected === "enclosure") { bb.min.y -= 0.0; } hl.box.copy(bb); hl.visible = true; }
      else hl.visible = false;
      // the selected component's wires stay bright, the others fade back
      lines.forEach((L) => { const on = !selected || L.comp === selected || selected === "esp32" || selected === "sensors-all"; if (L.mat) L.mat.opacity = on ? 0.95 : 0.22; });
      kick();
    }

    /* ------------------------------------------------------------------ camera tween */
    let tween = null;
    function go(p, t, dur) {
      const d = reduce ? 0 : (dur == null ? 0.75 : dur);
      if (!d) { camera.position.set(...p); controls.target.set(...t); controls.update(); kick(); return; }
      tween = { p0: camera.position.clone(), t0: controls.target.clone(), p1: new T.Vector3(...p), t1: new T.Vector3(...t), s: performance.now(), d: d * 1000 };
      kick();
    }
    const ease = (k) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
    function preset(name) { const v = PRESETS[name]; if (v) go(v.p, v.t); }
    function focus(id) {
      if (id === "enclosure" || id === "sensors-all") return preset("enclosure");
      if (stageObjs[id]) { const p = stageObjs[id].position; return go([p.x + 3, p.y + 2.5, p.z + 6], [p.x, p.y, p.z]); }
      const part = parts[id]; if (!part) return;
      scene.updateMatrixWorld(true); const w = part.group.getWorldPosition(new T.Vector3());
      go([w.x + 0.9, w.y + 0.95, w.z + 1.5], [w.x, w.y + 0.1, w.z]);
    }

    /* ------------------------------------------------------------------ modes */
    function setView(v) {
      view = v;
      const ghost = v === "inspect";
      bodyMats.forEach((m) => { m.transparent = ghost || (m.userData.baseOpacity < 1); m.opacity = ghost ? Math.min(m.userData.baseOpacity, 0.09) : m.userData.baseOpacity; m.depthWrite = !ghost; m.needsUpdate = true; });
      bodyEdges.visible = ghost;
      shell.material.opacity = ghost ? 0.05 : 0.1; lid.material.opacity = ghost ? 0.06 : 0.16;
      kick();
    }
    function setExploded(on) { const changed = !!on !== exploded; exploded = !!on; if (changed) preset(exploded ? "exploded" : "enclosure"); expTarget = exploded ? 1 : 0; if (reduce) { expT = expTarget; applyExplode(); } kick(); }
    function applyExplode() {
      for (const id of Object.keys(EXPLODE)) { const p = parts[id]; if (!p) continue; const e = EXPLODE[id]; p.group.position.set(p.home.x + e[0] * expT, p.home.y + e[1] * expT, p.home.z + e[2] * expT); }
      lid.position.y = lidHome.y + 1.7 * expT;
      scene.updateMatrixWorld(true); rebuildLines(); applyLayers(); if (selected) refreshHighlight();
    }
    function applyLayers() { for (const k of Object.keys(wire)) wire[k].visible = !!layers[k]; }
    function setLayers(l) { Object.assign(layers, l); applyLayers(); kick(); }
    function setFlow(on) {
      flowOn = !!on; pipe.visible = flowOn; sat.visible = true;
      if (flowOn) preset("wide"); else preset("iso");
      kick();
    }
    function setStatus(map) {
      for (const id of Object.keys(parts)) {
        const p = parts[id]; if (!p.led) continue; const s = map[id]; if (!s) continue;
        p.led.color.set(s.color); p.ledMesh.scale.setScalar(s.big ? 1.25 : 1);
      }
      kick();
    }
    let roadKmh = 0, wheelKmh = 0;
    function setMotion(kmh) { roadKmh = kmh || 0; wheelKmh = roadKmh; kick(); }

    /* ------------------------------------------------------------------ picking */
    const ray = new T.Raycaster(), ndc = new T.Vector2();
    function pick(e) {
      const r = canvas.getBoundingClientRect();
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      const hits = ray.intersectObjects(pickables.filter((o) => o.visible !== false && (o.userData.part || pipe.visible)), false);
      for (const h of hits) { if (h.object.userData.part) return { kind: "part", id: h.object.userData.part }; if (h.object.userData.stage && pipe.visible) return { kind: "stage", id: h.object.userData.stage }; }
      return null;
    }
    let down = null, hoverQueued = null;
    canvas.addEventListener("pointerdown", (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
    canvas.addEventListener("pointerup", (e) => {
      if (!down) return; const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y), dt = performance.now() - down.t; down = null;
      if (moved < 7 && dt < 700) { const h = pick(e); if (h) handlers.onSelect(h.id, h.kind); }
    });
    canvas.addEventListener("pointermove", (e) => {
      if (e.pointerType === "touch" || down) return;
      hoverQueued = e; if (hoverQueued._q) return; e._q = true;
      requestAnimationFrame(() => {
        const ev = hoverQueued; hoverQueued = null; if (!ev) return;
        const h = pick(ev); const id = h ? h.id : null;
        if (id !== hovered) { hovered = id; canvas.style.cursor = id ? "pointer" : ""; refreshHighlight(); }
        handlers.onHover(h, ev.clientX, ev.clientY);
      });
    });
    canvas.addEventListener("pointerleave", () => { if (hovered) { hovered = null; refreshHighlight(); } handlers.onHover(null); });
    controls.addEventListener("change", () => kick());
    function orbit(dTheta, dPhi) {
      const off = camera.position.clone().sub(controls.target), sph = new T.Spherical().setFromVector3(off);
      sph.theta += dTheta; sph.phi = Math.max(0.12, Math.min(Math.PI * 0.495, sph.phi + dPhi));
      camera.position.copy(controls.target).add(new T.Vector3().setFromSpherical(sph)); camera.lookAt(controls.target); kick();
    }
    function zoom(f) { const off = camera.position.clone().sub(controls.target); off.multiplyScalar(f); const l = off.length(); if (l < controls.minDistance || l > controls.maxDistance) return; camera.position.copy(controls.target).add(off); kick(); }
    canvas.addEventListener("keydown", (e) => {
      const k = e.key; let used = true;
      if (k === "ArrowLeft") orbit(-0.12, 0); else if (k === "ArrowRight") orbit(0.12, 0); else if (k === "ArrowUp") orbit(0, -0.1); else if (k === "ArrowDown") orbit(0, 0.1);
      else if (k === "+" || k === "=") zoom(0.88); else if (k === "-" || k === "_") zoom(1.14); else used = false;
      if (used) e.preventDefault();
    });

    /* ------------------------------------------------------------------ size, loop (runs only while something moves) */
    let active = false, raf = 0, last = performance.now(), roadX = 0, destroyed = false;
    function resize() {
      const w = Math.max(10, wrap.clientWidth), h = Math.max(10, wrap.clientHeight);
      renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); kick();
    }
    const ro = new ResizeObserver(resize); ro.observe(wrap);
    function animating() { return !!tween || Math.abs(expT - expTarget) > 0.001 || pulses.length > 0 || Math.abs(wheelKmh) > 0.1 || flowOn && !reduce; }
    function frame(now) {
      raf = 0; if (destroyed || !active) return;
      try { frameBody(now); } catch (e) { expT = expTarget; tween = null; if (!frame.warned) { frame.warned = true; console.error("twin3d: frame error", e); } }
    }
    function frameBody(now) {
      const dt = Math.min(0.1, (now - last) / 1000); last = now;
      if (tween) { const k = Math.min(1, (now - tween.s) / tween.d), e = ease(k); camera.position.lerpVectors(tween.p0, tween.p1, e); controls.target.lerpVectors(tween.t0, tween.t1, e); if (k >= 1) tween = null; }
      if (Math.abs(expT - expTarget) > 0.001) { expT += (expTarget - expT) * Math.min(1, dt * 7); if (Math.abs(expT - expTarget) < 0.002) expT = expTarget; applyExplode(); }
      if (Math.abs(wheelKmh) > 0.1 && !reduce) { const v = wheelKmh / 3.6; for (const w of wheels) w.rotation.z -= (v * dt) / 0.52; roadX = (roadX + v * dt) % 4; laneGroup.position.x = -roadX; }
      for (let i = pulses.length - 1; i >= 0; i--) { const p = pulses[i]; p.t += dt / p.dur; if (p.t >= 1) { scene.remove(p.mesh); pulses.splice(i, 1); if (p.then) p.then(); } else p.mesh.position.copy(p.c.getPoint(p.t)); }
      if (flowOn && !reduce) { const a = stageObjs.analysis; if (a) a.rotation.y += dt * 0.6; }
      const moved = controls.update();
      renderer.render(scene, camera);
      if (animating() || moved) raf = requestAnimationFrame(frame);
    }
    function kick() { if (active && !raf && !destroyed) { last = performance.now(); raf = requestAnimationFrame(frame); } }
    function setActive(on) { active = on; if (on) { resize(); kick(); } else if (raf) { cancelAnimationFrame(raf); raf = 0; } }

    function destroy() {
      destroyed = true; if (raf) cancelAnimationFrame(raf); ro.disconnect(); controls.dispose();
      scene.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => { if (m.map) m.map.dispose(); m.dispose(); }); });
      renderer.dispose(); if (renderer.forceContextLoss) renderer.forceContextLoss();
    }

    applyExplode(); setView("exterior"); resize();
    return {
      setActive, resize, preset, focus, setView, setExploded, setLayers, setFlow, setStatus, setMotion, pulse, destroy, orbit, zoom,
      select(id) { selected = id; refreshHighlight(); },
      getView: () => view, isExploded: () => exploded,
      setTouchControl(on) { controls.enabled = on; canvas.style.touchAction = on ? "none" : "pan-y"; },
      partIds: () => Object.keys(parts), hasPart: (id) => !!parts[id],
      screenOf(id) { const p = parts[id]; if (!p) return null; scene.updateMatrixWorld(true); const v = p.group.localToWorld(new T.Vector3(0, 0.16, 0)).project(camera); const r = canvas.getBoundingClientRect(); return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height }; },
      stats: () => ({ calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures }),
    };
  }

  AX.twin3d = { loadLibs, create };
})();
