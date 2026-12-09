/* Smoke-like fog behind the signed-in pages. A tileable fractal-noise texture is drawn once on a canvas
   (domain-warped, so it swirls like smoke) and two big layers of it drift across the page at different
   speeds and directions. Pure transforms (GPU), no per-frame JavaScript. */
(function () {
  "use strict";
  const N = 256, P = 4;                                  // texture size, base period (cells) -> seamless tile
  const hash = (x, y, s) => { let h = (x * 374761393 + y * 668265263 + s * 144665) | 0; h = (h ^ (h >>> 13)) * 1274126177 | 0; return ((h ^ (h >>> 16)) >>> 0) / 4294967295; };
  const fade = (t) => t * t * (3 - 2 * t);
  function vnoise(x, y, per, s) {                        // value noise that repeats every `per` cells
    const xi = Math.floor(x), yi = Math.floor(y), fx = fade(x - xi), fy = fade(y - yi);
    const w = (v) => ((v % per) + per) % per;
    const a = hash(w(xi), w(yi), s), b = hash(w(xi + 1), w(yi), s), c = hash(w(xi), w(yi + 1), s), d = hash(w(xi + 1), w(yi + 1), s);
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  }
  function fbm(u, v, s) {                                // u, v in 0..1 over the tile
    let sum = 0, amp = 0.5, tot = 0;
    for (let o = 0; o < 6; o++) { const per = P << o; sum += amp * vnoise(u * per, v * per, per, s + o); tot += amp; amp *= 0.5; }
    return sum / tot;
  }
  function texture(seed) {
    const cv = document.createElement("canvas"); cv.width = cv.height = N;
    const ctx = cv.getContext("2d"), img = ctx.createImageData(N, N), d = img.data;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const u = x / N, v = y / N;
      const qx = fbm(u, v, seed), qy = fbm(u + 0.37, v + 0.71, seed + 9);
      const rx = fbm(u + 0.9 * qx, v + 0.9 * qy, seed + 20);          // warp twice: wisps and curls
      let t = (rx - 0.36) / 0.40; t = Math.max(0, Math.min(1, t)); t = t * t * (3 - 2 * t);
      const i = (y * N + x) * 4;
      const g = 0.9 + 0.2 * hash(x, y, 7);   // fine grain, like real smoke footage
      d[i] = (22 + 58 * t) * g; d[i + 1] = (72 + 78 * t) * g; d[i + 2] = (120 + 80 * t) * g; d[i + 3] = 255 * 0.62 * t;   // bright azure haze, denser = lighter
    }
    ctx.putImageData(img, 0, 0);
    return cv.toDataURL("image/png");
  }
  function mount() {
    if (document.getElementById("fogA")) return;
    const root = document.documentElement.style;
    root.setProperty("--fog1", `url(${texture(3)})`); root.setProperty("--fog2", `url(${texture(41)})`);
    const wrap = document.createElement("div"); wrap.id = "fogWrap"; wrap.setAttribute("aria-hidden", "true");
    ["fogA", "fogB"].forEach((id) => { const e = document.createElement("div"); e.id = id; e.className = "fog"; wrap.appendChild(e); });
    document.body.prepend(wrap);
  }
  if (document.body) mount(); else addEventListener("DOMContentLoaded", mount);
})();
