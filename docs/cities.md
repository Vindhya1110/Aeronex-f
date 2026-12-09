# Cities: Hyderabad and Mumbai

One city is **active** per running system. Pick it with `AIRDNA_CITY` (default `hyderabad`) or the demo launcher flag:

```powershell
.\venv\Scripts\python.exe tools\run_demo.py --city mumbai --hardware sim-ext
```

Everything that names an area comes from `shared/cities.py`, so it all changes together:

| What | Hyderabad | Mumbai |
|---|---|---|
| Backend zones (`shared/zones.py`) | PGPT, CHNAM, HITEC, MGBSEC, SANATH, IDAPASH | BKC, ANDHERI, DADAR, SOBO, MALAD, MAHUL |
| Website **Live AQI** areas, weather point, map pins | HITEC City, Gachibowli, Kukatpally, Secunderabad, Banjara Hills, Charminar | BKC, Andheri-Jogeshwari, Dadar-Parel, South Mumbai, Malad-Kandivali, Mahul-Chembur |
| Map start | all of India, with a "Hyderabad" jump chip and zone pins at city zoom | same, with a "Mumbai" chip |
| Bus-route page (destination + 3 feeder routes) | JNTU Hyderabad | IIT Bombay (Powai) |
| Simulated fleet (7 fixed + 4 bus nodes) | `ZONE_HITEC_01`, `BUS_CHNAM_01` ... | `ZONE_BKC_01`, `BUS_DADAR_01` ... |
| The prototype node (gateway / website upload ID) | `ZONE_HITEC_90` / `ZONE_HITEC_91` | `ZONE_BKC_90` / `ZONE_BKC_91` |
| Alerts: default demo-alert zone, "My alerts" default area | HITEC | BKC |
| Climate in the simulator (temperature, humidity, station pressure) | 540 m, about 952 hPa | sea level, about 1008 hPa |
| Data folder (dataset, database, snapshots, logs) | `data/demo/` | `data/demo_mumbai/` (the demo logins stay shared in `data/demo/`) |

The browser gets the city from `/city.js` (served by the backend from the active city) and `/v1/public/config`. A static copy is in `site/city.js`
(`python tools/make_city_js.py` regenerates it; a test checks it is current). For the **mobile app** build run, after `npm run sync`:
`python tools/make_city_js.py --city mumbai --out mobile/www/city.js`.

## What does not carry over (read before presenting in Mumbai)

* **The sensors are the same; the data is simulated.** Mumbai's fleet is generated like Hyderabad's, with its own hidden per-zone profiles and a scripted
  story (a traffic jam in Dadar, then a smoke episode in Mahul). No Mumbai measurement is involved. The real prototype node reports the zone you give it
  (default `ZONE_BKC_90`) and is placed there by its GPS.
* **Trained ML models were built on Hyderabad's simulated data.** Each Mumbai zone borrows the zone code of the Hyderabad zone of the same kind (BKC for HITEC,
  Andheri for PGPT, Dadar for CHNAM, South Mumbai for MGBSEC, Malad for SANATH, Mahul for IDAPASH). It is an analogy, not a Mumbai-trained model.
* **Hotspot, trend and drift panels, and the OpenStreetMap exposure index, exist for Hyderabad only.** In Mumbai those panels show "unavailable" rather than
  borrowing Hyderabad's numbers.
* **Bus routes are straight lines between landmarks** (the road download from OpenStreetMap failed when they were prepared). Run
  `$env:AIRDNA_CITY="mumbai"; .\venv\Scripts\python.exe -m simulator.routes` with internet to fetch road-following routes.
* **Zone coordinates are rough landmark positions**, good to a few hundred metres, not surveyed corridors.
* The national heat-shading, the city markers, the weather and place lookups are live Open-Meteo / OpenStreetMap values and work for any city.
