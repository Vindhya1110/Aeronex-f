# HexaShield (inside Aeronex)

Construction-site light and air monitoring dashboard, a part of Aeronex. Source: https://github.com/Vindhya1110/HexaShield
Opened by officials from the profile menu ("View HexaShield"); "Back to Aeronex" returns to the control room.

Changes made for the integration: no separate login (the official is already signed in), the empty `index.js` replaced by `hexashield.js`
(charts, simulated values, ESP32 over USB), and two added sensors, MQ-2 (smoke / LPG) and MQ-9 (CO / flammable gas), with a chart.
ESP32 line format (115200 baud, one JSON or key=value line per reading) is documented at the top of `hexashield.js`.
Values are simulated until the ESP32 is connected. MQ-2 / MQ-9 are raw ADC values, not gas concentrations.
