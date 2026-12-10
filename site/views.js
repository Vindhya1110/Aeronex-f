/* Aeronex view router: each nav item opens its own screen (no long scroll). One site for everyone: guests see the basic views; after sign-in the
   views marked data-roles (My alerts for residents; Control room, Hardware and Digital twin for officials) become available.
   Asking for a view you may not open sends you home and, if you are signed out, offers the sign-in form. */
(() => {
  "use strict";
  const AX = (window.Aeronex = window.Aeronex || {});
  const views = [...document.querySelectorAll(".view")];
  const links = [...document.querySelectorAll("#links a[href^='#']")];
  const role = () => document.body.dataset.role || "guest";
  const allowed = (v) => !v.dataset.roles || v.dataset.roles.split(" ").includes(role());
  AX.authReady = false;

  function route(fromNavigation) {
    let id = (location.hash || "#home").slice(1) || "home";
    if (id === "heatmap") { id = "map"; history.replaceState(null, "", "#map"); }       // the heatmap now lives on the map itself
    let view = views.find((v) => v.dataset.view === id), target = null;
    if (!view) { target = document.getElementById(id); view = target && target.closest(".view"); }
    if (!view) view = views.find((v) => v.dataset.view === "home");
    if (view.dataset.roles && !AX.authReady) { views.forEach((v) => { v.hidden = true; }); return; }     // still checking who is signed in
    if (!allowed(view)) {
      const wanted = view.dataset.view;
      history.replaceState(null, "", "#home");
      view = views.find((v) => v.dataset.view === "home"); target = null;
      if (fromNavigation) window.dispatchEvent(new CustomEvent("aeronex:needlogin", { detail: { view: wanted } }));
    }
    const name = view.dataset.view;
    views.forEach((v) => { v.hidden = v !== view; });
    document.body.dataset.view = name;
    links.forEach((a) => a.classList.toggle("active", a.getAttribute("href") === "#" + name));
    if (target) target.scrollIntoView(); else window.scrollTo({ top: 0, behavior: "instant" });
    if (name === "hexashield") { const f = document.getElementById("hxFrame"); if (f && !f.src) f.src = f.dataset.src; }      // load HexaShield on first open
    window.dispatchEvent(new CustomEvent("aeronex:view", { detail: name }));
  }
  AX.go = (hash) => { if (location.hash === hash) route(true); else location.hash = hash; };
  addEventListener("hashchange", () => route(true));
  addEventListener("aeronex:auth", () => route(false));            // signing in or out re-checks the current view
  route(true);
})();
