# Aeronex mobile app (Android / iOS) - ready to build

The website (`site/`: one main page that shows the basic views to everyone, then **My alerts** for residents or the **Control room** for officials after sign-in) is a mobile-ready web app. This folder wraps it with
[Capacitor](https://capacitorjs.com) so they run as a real app with **native notifications**. Nothing here is built yet: it needs Node and Android Studio on your machine.

## What already works without any build
* **Installable web app (PWA):** open the site on a phone over **https** (or on the same computer via `localhost`) and use *Install app* / *Add to Home Screen*.
* Phones only allow web notifications and service workers on **https** pages. A plain `http://192.168...` address will show alerts on screen (with sound and vibration) but not system notifications. Two ways round that:
  1. the Capacitor app below (recommended for the jury demo), or
  2. an https tunnel to the demo, e.g. `cloudflared tunnel --url http://localhost:8000` or `ngrok http 8000`, then open the printed https address on the phone.

## Build the Android app (one time)
Prerequisites: Node.js 18+, Android Studio (with an emulator or a USB-debugging phone).

```powershell
cd E:\PROJECTS\Aeronex-main\mobile
npm install
npm run add:android              # creates the android/ project (once)
$env:AERONEX_API = "http://<computer-LAN-address>:8000"      # real phone; use http://10.0.2.2:8000 for the Android emulator
npm run sync                     # copies ../site into www/, applies the server address, syncs to android/
npm run open:android             # opens Android Studio: press Run
```
Find the LAN address with `ipconfig` (the IPv4 address of your Wi-Fi). The phone and computer must be on the same network, and Windows Firewall must allow Python.

## Start the server so the phone can reach it
```powershell
cd E:\PROJECTS\Aeronex-main
.\venv\Scripts\python.exe tools\run_demo.py --lan
```
`--lan` listens on all network interfaces (use only on a network you trust). It prints the address to type on the phone. Accounts: residents can create their own account in the app; an official signs up with the invite code from `data\demo\credentials.txt` (approved at once) or waits for an existing official to approve the request.

## Demonstrate the notification system (jury script)
1. Phone: open the app, tap **Create account** (or sign in as the demo resident), go to **My alerts**, press **Turn on alerts** and allow notifications. Pick your area.
2. Laptop: open `http://localhost:8000`, sign in as the official account (`data\demo\credentials.txt`): you land in the **Control room**.
3. Laptop, *Show the notification flow*: pick a scenario (for example *Smoke / open burning*) and press **Send demo alert**.
4. Within about 10 seconds the phone shows a notification with the AQI, the likely cause and the mask advice; open it for the full precautions. The officials page shows the matching alert with evidence and recommended actions. The *High vehicle emissions* scenario shows the adaptive-traffic-control alert.
5. The demo alerts are labelled **DEMO** everywhere. Real alerts come from the live simulated data (Poor air or worse; vehicle-emission signature) and are labelled **SIMULATED DATA**.

## Honest limits
* **No push server yet.** Notifications are fetched by the app polling every ~10 seconds, so they arrive while the app is open or running in the background (Android may pause background apps to save battery). Alerts that happen while the app is fully closed are shown when it is reopened. Real background push needs Firebase Cloud Messaging / Apple Push and a server component, which is not built.
* The API uses **plain http** on the local network for the demo (`cleartext` is enabled in `capacitor.config.json`). A deployment should use https and per-device credentials.
* The app signs in with a bearer token stored on the device (a cookie cannot cross origins). Use test accounts on shared phones.
* iOS: `npm run add:ios` then `npm run open:ios` (needs a Mac with Xcode); not tested here.
* I could not build or run the Android project in the environment where this was prepared, so the wrapper itself is untested on a device. The website side (both portals, the API, CORS, token sign-in, polling, the notification layer) is tested.

## Files
`package.json`, `capacitor.config.json`, `config.mobile.js` (server address), `scripts/sync-web.js`. The app opens the same single site as the browser.
Website changes made for the app: `site/config.js` (API base), `site/common.js` (token login, polling, native/browser/in-page notifications), CORS in the backend (`AIRDNA_CORS_ORIGINS`).
