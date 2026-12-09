/* Copies the website (../site) into www/ for Capacitor and swaps in the mobile config. The app is the same single site: guests, residents and officials all start at index.html. */
const fs = require("fs"), path = require("path");
const site = path.resolve(__dirname, "../../site"), www = path.resolve(__dirname, "../www");
if (!fs.existsSync(site)) { console.error("site/ folder not found at " + site); process.exit(1); }
fs.rmSync(www, { recursive: true, force: true });
fs.cpSync(site, www, { recursive: true });
let cfg = fs.readFileSync(path.resolve(__dirname, "../config.mobile.js"), "utf8");
if (process.env.AERONEX_API) cfg = cfg.replace(/window\.AERONEX_API = ".*";/, `window.AERONEX_API = "${process.env.AERONEX_API}";`);
fs.writeFileSync(path.join(www, "config.js"), cfg);
fs.writeFileSync(path.join(www, "sw.js"), "/* the native app does not use a service worker */\n");
console.log("www/ ready. Server address in the app:", (cfg.match(/AERONEX_API = "(.*)"/) || [])[1]);
