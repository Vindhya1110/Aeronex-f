# Aeronex digital twin (3D bus)

Open the site (`http://localhost:8000`), then **Digital twin** in the navbar (`#twin`). Nothing heavy loads until you open it: Three.js (r128, from cdnjs / jsDelivr) is fetched the first time the view opens. If WebGL or the library is unavailable, the 3D area shows an error with a retry button and everything else (component list, readings, data-flow explanation, timeline, map) still works.

## What it is
* A procedural 3D city bus (no image, no external model) with the sensor box on the **roof**, about a third of the way back from the front on the bus's right-hand side (position taken from a photo of the real installation; the box is drawn larger than life; its GNSS antenna sits on top of the box). Every hardware component is its own clickable object with a status light: ESP32-S3, PMS7003 particulate sensor, MQ-131, MQ-135, DHT11, pressure sensor (BMP180 as coded), GPS, power/regulation, enclosure, and a ghosted "proposed" communications slot.
* Data wires (cyan), power (red) and the GNSS signal (amber dashed) can be toggled. Placement inside the enclosure is **illustrative** and the enclosure is drawn larger than life; the shapes are simplified, not CAD.
* Camera: drag to rotate, wheel/pinch to zoom, right-drag to pan, buttons for isometric/front/rear/side/top/sensors, arrow keys + `+`/`-` when the canvas has focus, `Esc` returns to the full bus. Views: Exterior, Hardware inspection (bus ghosted), Exploded.
* **Live hardware** mode shows only what the connected board sends (through the existing Web Serial code in `live.js`, read via `Aeronex.hw`; no second copy of the data). Missing sensors show *No data*, *Disconnected* or *Not available from firmware*; a disconnected board shows the last stored reading with its original time. **Simulation** mode uses deterministic sample data, carries a permanent SIMULATION label, and its timeline/events never mix with live ones.
* "Explain data flow" shows sensor -> ESP32-S3 -> USB serial -> validation and storage -> analysis -> dashboard, with what goes in, what happens, what comes out and who does it. Teal pulses appear only when a real reading arrives; amber pulses are illustrative.
* "Why was this flagged?" lists the evidence, provenance (measured / model estimate / simulated / AI prediction), rule, confidence (only when meaningful) and what to check next for each flagged event.
* MQ sensors show raw ADC only. No ADC value is ever converted to ppm/ppb or an AQI; "change vs baseline" is labelled experimental and relative.

## Files
`site/twin-data.js` (static component knowledge, pin facts), `site/twin3d.js` (Three.js scene), `site/twin.js` (state, UI, simulation), `site/twin.css`; small hooks in `site/live.js` (`Aeronex.hw`, `aeronex:reading`, `aeronex:hwstatus`), `site/routes.js` (`Aeronex.routes`), `site/index.html`. Static checks: `tests/test_site.py` (pin numbers must match the firmware; no ADC-to-ppm conversion).

## What needs real hardware / a firmware change
* The current firmware (original) sends no PM, GPS or MQ-131 data: those components show *Not available from firmware* until the extended firmware in `firmware/` is flashed (PMS5003 + GPS; the GPIO 15/16 numbers are a **draft**) and an MQ-131 is wired and read (no pin is defined for it).
* The installed pressure sensor must be confirmed (BMP180 vs BME280), and the particulate sensor model chosen.
* The 3D scene has been checked in a desktop browser with a mocked serial stream, not with a physical board.
