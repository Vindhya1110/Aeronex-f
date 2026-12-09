/* Aeronex runtime configuration (loaded before every script).
   Website: leave AERONEX_API empty: the page talks to the server it was loaded from (same origin, cookie login).
   Mobile app (Capacitor wrapper, see mobile/README.md): the build copies mobile/config.mobile.js over this file and sets
   AERONEX_API to the server address, e.g. "http://192.168.1.20:8000". The app then signs in with a bearer token instead of a cookie.
   A person can also set the address inside the app (Settings link in the portal footer); that value wins and is kept on the device. */
window.AERONEX_API = window.AERONEX_API || "";
