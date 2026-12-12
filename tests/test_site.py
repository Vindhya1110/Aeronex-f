"""Landing website + public endpoints: open to everyone, coarse, and never shadow the API."""


def test_landing_page_served_at_root(client):
    r = client.get("/")
    assert r.status_code == 200 and "Aeronex" in r.text and "Sign in" in r.text
    assert client.get("/style.css").status_code == 200 and client.get("/app.js").status_code == 200


def test_api_and_docs_not_shadowed_by_site(client):
    assert client.get("/healthz").json()["status"] == "ok"
    assert client.get("/v1/zones").status_code == 200
    assert client.get("/docs").status_code == 200


def test_public_config_points_at_dashboard(make_client):
    c = make_client(dashboard_url="http://example.test:9000")
    cfg = c.get("/v1/public/config").json()
    assert (cfg["product"], cfg["dashboard_url"], cfg["origin"]) == ("Aeronex", "http://example.test:9000", "unspecified")
    assert cfg["city"]["key"] == "hyderabad" and len(cfg["city"]["zones"]) == 6              # the default city; see tests/test_city.py for Mumbai


def test_public_summary_declares_where_the_numbers_come_from(make_client):
    assert make_client(data_origin="simulated").get("/v1/public/summary").json()["origin"] == "simulated"
    assert make_client().get("/v1/public/summary").json()["origin"] == "unspecified"   # never claims "field" unless told
    from backend.config import Settings
    import os
    os.environ["AIRDNA_DATA_ORIGIN"] = "bogus"
    try:
        assert Settings.from_env().data_origin == "unspecified"
    finally:
        del os.environ["AIRDNA_DATA_ORIGIN"]


def test_public_summary_is_coarse_and_open_even_when_login_enforced(make_client):
    c = make_client(require_auth=True)
    assert c.get("/v1/zones").status_code == 401                  # detail stays behind login
    s = c.get("/v1/public/summary")
    assert s.status_code == 200
    body = s.json()
    assert len(body["zones"]) == 6 and set(body["zones"][0]) == {"zone_id", "name", "aqi", "category", "pm25"}
    assert set(body["network"]) == {"zones", "devices", "online"}
    assert "source" not in s.text and "event" not in s.text      # no attribution / events / device ids


def test_dashboard_lives_under_app_on_the_same_origin(make_client):
    c = make_client(dashboard_upstream="http://127.0.0.1:9")      # nothing listens there
    r = c.get("/app", follow_redirects=False)
    assert r.status_code in (301, 302, 307) and r.headers["location"] == "/app/"
    down = c.get("/app/")
    assert down.status_code == 503 and "Dashboard is starting" in down.text    # friendly page, not a stack trace
    assert c.get("/").status_code == 200 and c.get("/healthz").status_code == 200   # the rest of the site is unaffected


def test_login_button_target_is_same_origin(client):
    assert client.get("/v1/public/config").json()["dashboard_url"] == "/app/"


def test_site_has_no_event_branding():
    from pathlib import Path
    root = Path(__file__).resolve().parent.parent
    text = " ".join(p.read_text(encoding="utf-8").lower() for p in (root / "site").glob("*") if p.suffix in (".html", ".js", ".css"))
    text += (root / "dashboard" / "app.py").read_text(encoding="utf-8").lower()
    assert "techfest" not in text and "iit bombay" not in text and "innovatex" not in text


def test_home_page_has_a_login_modal_and_a_signed_in_navbar_hook(client):
    html = client.get("/").text
    assert 'id="loginModal"' in html and 'id="formIn"' in html and 'id="navAuth"' in html
    core, js = client.get("/common.js").text, client.get("/app.js").text
    assert "/v1/auth/me" in core and "/v1/auth/logout" in core and "/v1/auth/login" in core         # one session for the whole site
    assert "core.session" in js and "signOut" in js and "applyRole" in js                           # signed-in state, sign-out, role-based navigation


# ---------------------------------------------------------------------------- digital twin (static checks; the 3D scene itself is checked in a browser)
def _twin_text(name):
    from pathlib import Path
    return (Path(__file__).resolve().parent.parent / "site" / name).read_text(encoding="utf-8")


def test_digital_twin_is_wired_into_the_site_and_loads_three_lazily(client):
    html = client.get("/").text
    assert 'href="#twin"' in html and 'data-view="twin"' in html and 'id="twCanvas"' in html
    for f in ("/twin.js", "/twin3d.js", "/twin-data.js", "/twin.css"):
        assert client.get(f).status_code == 200
    assert "three.min.js" not in html and "three.min.js" in _twin_text("twin3d.js")      # the 3D library is fetched only when the view opens


def test_twin_pin_numbers_match_the_firmware():
    """The twin may only show GPIO numbers that exist in the sketch (or are labelled draft / not defined)."""
    import re
    from pathlib import Path
    ino = (Path(__file__).resolve().parent.parent / "firmware" / "aeronex_node" / "aeronex_node.ino").read_text(encoding="utf-8")
    pins = {k: int(v) for k, v in re.findall(r"#define\s+(\w+)\s+(\d+)", ino)}
    data = _twin_text("twin-data.js")

    def block(cid):
        m = re.search(r'id: "%s".*?(?=\n    \{\n      id:|\n  \];)' % cid, data, re.S)
        return m.group(0)
    assert f"GPIO {pins['MQ135_PIN']}" in block("mq135") and "MQ2_PIN" not in pins and "MQ9_PIN" not in pins   # MQ-2 / MQ-9 are gone from the node
    assert 'id: "mq2"' not in data and 'id: "mq9"' not in data
    assert f"GPIO {pins['DHT11_PIN']}" in block("dht11")
    assert f"GPIO {pins['BMP180_SDA']} / GPIO {pins['BMP180_SCL']}" in block("baro")
    assert f"SDA {pins['OLED_SDA']}, SCL {pins['OLED_SCL']}" in block("esp32")
    for cid, key in (("pm", "PMS_RX_PIN"), ("gps", "GPS_RX_PIN"), ("mq131", "MQ131_PIN")):   # drafted hardware: labelled as a draft, and the number is the firmware's
        assert f"GPIO {pins[key]}" in block(cid) and "draft" in block(cid)
    assert "GPIO" not in block("comms") and "none defined" in block("comms")                  # no pin is invented for unintegrated hardware


def test_twin_never_converts_gas_adc_to_a_concentration():
    js = _twin_text("twin.js") + _twin_text("twin-data.js")
    assert "ppm" not in js.lower().replace("not a ppm", "")            # no ADC -> ppm conversion anywhere
    assert "Not available: no validated calibration" in js


# ---------------------------------------------------------------------------- one site: guests, residents, officials; installable app; mobile wrapper
def test_there_is_one_site_with_role_gated_views(client):
    html = client.get("/").text
    for view in ("home", "live", "map", "forecast", "routes"):
        assert f'data-view="{view}"' in html and f'data-view="{view}" data-roles' not in html          # the basic views are open to everyone
    assert 'data-view="myalerts" data-roles="user"' in html and 'data-view="control" data-roles="admin"' in html
    assert 'data-view="hardware" data-roles="admin"' in html and 'data-view="twin" data-roles="admin"' in html and 'id="hwDock"' in html
    assert 'id="hwDock" aria-label="Hardware sensor readings" data-roles="admin" hidden' in html
    assert "/public.html" not in html and "/official.html" not in html                              # no second website to link to
    for old, target in (("/public", "/#myalerts"), ("/public.html", "/#myalerts"), ("/official", "/#control"), ("/official.html", "/#control")):
        r = client.get(old, follow_redirects=False)
        assert r.status_code in (301, 302, 307) and r.headers["location"] == target                 # old links and bookmarks land in the right place


def test_sign_in_dialog_has_separate_public_and_official_sign_in_and_one_create_account_with_a_role_choice(client):
    html = client.get("/").text
    for needle in ('id="formIn"', 'id="formInOff"', 'id="formUp"', 'data-tab="in"', 'data-tab="inoff"', 'data-tab="up"', 'name="role" value="public"', 'name="role" value="official"',
                   'id="upCode"', 'id="upPass2"', 'data-showpw="inPass"', 'Public sign in', 'Official sign in'):
        assert needle in html
    js = client.get("/app.js").text
    assert "/v1/auth/register-official" in js and "/v1/auth/register" in js and "HOME" in js and "needlogin" in client.get("/views.js").text + js


def test_portal_scripts_use_the_right_endpoints():
    mine, ctl = _twin_text("myalerts.js"), _twin_text("control.js")
    assert "/v1/public/alerts" in mine and "/v1/public/status" in mine and "/v1/officials" not in mine          # residents never call the officials' API
    assert "/v1/officials/alerts" in ctl and "/v1/officials/overview" in ctl and "/v1/alerts/demo" in ctl
    assert "/v1/auth/requests" not in ctl                                                                       # the access-request list was removed from the control room
    for secret in ("tzSw", "dev-key", "X-API-Key"):
        assert secret not in mine + ctl + _twin_text("common.js") + _twin_text("app.js")                       # the gateway key never reaches a browser


def test_installable_app_assets_exist_and_are_valid(client):
    r = client.get("/manifest.webmanifest")
    assert r.status_code == 200 and "manifest" in r.headers["content-type"]
    m = r.json()
    assert m["display"] == "standalone" and m["start_url"].startswith("/") and {i["purpose"] for i in m["icons"]} >= {"any", "maskable"}
    for icon in m["icons"]:
        assert client.get("/" + icon["src"]).status_code == 200
    assert client.get("/icons/apple-touch-icon.png").status_code == 200
    sw = client.get("/sw.js")
    assert sw.status_code == 200 and "javascript" in sw.headers["content-type"]
    assert '"/v1/"' in sw.text.replace("'", '"') and "notificationclick" in sw.text                  # API responses are never cached; taps open the app


def test_runtime_config_is_same_origin_by_default_and_apps_use_a_bearer_token(client):
    assert 'AERONEX_API = window.AERONEX_API || ""' in client.get("/config.js").text
    core = client.get("/common.js").text
    assert "Authorization" in core and "aeronex.token" in core and "crossOrigin" in core and "LocalNotifications" in core


def test_mobile_wrapper_files_are_consistent():
    import json
    from pathlib import Path
    mob = Path(__file__).resolve().parent.parent / "mobile"
    cfg = json.loads((mob / "capacitor.config.json").read_text())
    pkg = json.loads((mob / "package.json").read_text())
    assert cfg["webDir"] == "www" and cfg["appId"] and "@capacitor/local-notifications" in pkg["dependencies"]
    assert 'AERONEX_API = "' in (mob / "config.mobile.js").read_text() and (mob / "scripts" / "sync-web.js").exists()
    assert not (mob / "launcher.html").exists()                                                           # the app opens the same single site


def test_twin_device_is_on_the_roof_in_the_front_third_on_the_right():
    """Position taken from the photo of the real bus: a small flat box on the roof, about a third of the way back from the front, on the right-hand side."""
    import re
    js = _twin_text("twin3d.js")
    m = re.search(r"const ENC = \{ x: (-?[\d.]+), y: (-?[\d.]+), z: (-?[\d.]+), scale: ([\d.]+)", js)
    x, y, z, k = (float(v) for v in m.groups())
    assert 0.5 < x < 3.5 and z > 0                                  # front is +x (the body spans -5.5..5.5), right-hand side is +z
    assert abs(y - 3.18) < 0.02                                     # resting on the roof surface, not on the rear panel
    assert z + 0.75 * k <= 1.2 and x + 1.1 * k <= 5.5               # the whole box fits on the roof
    assert "rotation.y = -Math.PI / 2" not in js and "REAR panel" not in js
    data = _twin_text("twin-data.js").lower()
    assert "roof" in data and "rear panel" not in data and "above the rear bumper" not in data


def test_alert_notifications_pop_up_briefly_then_move_into_the_notification_box(client):
    import re
    common = _twin_text("common.js")
    ms = int(re.search(r"const NOTICE_MS = (\d+)", common).group(1))
    assert 5000 <= ms <= 7000                                        # "5 to 7 seconds" at the bottom right, then into the box
    html = client.get("/").text
    assert 'id="nbBell"' in html and 'id="np"' in html and 'id="nbWrap"' in html and 'id="nbN"' in html
    for f in ("myalerts.js", "control.js"):
        js = _twin_text(f)
        assert "C.notice(" in js and "onNew: (a, via) => C.toast" not in js    # alerts go through the notice flow, not a sticky toast


def test_hexashield_is_an_officials_only_part_of_aeronex_with_mq2_and_mq9(client):
    html = client.get("/").text
    assert 'data-view="hexashield" data-roles="admin"' in html                                  # officials only, inside the one site
    assert 'id="hxBack"' in html and "Back to Aeronex" in html and 'allow="serial"' in html
    assert "View HexaShield" in client.get("/app.js").text                                       # the profile menu entry
    page = client.get("/hexashield/index.html")
    assert page.status_code == 200 and 'id="mq2Value"' in page.text and 'id="mq9Value"' in page.text
    assert "loginPage" not in page.text                                                           # no second login: the official is already signed in
    js = client.get("/hexashield/hexashield.js")
    assert js.status_code == 200 and "mq2" in js.text and "mq9" in js.text


def test_gps_cards_come_from_the_browser_geolocation_api_not_from_the_board(client):
    js = client.get("/live.js").text
    assert "watchPosition" in js and "clearWatch" in js and "enableHighAccuracy: true" in js
    assert 'NOCARD = ["sats", "hdop", "kmh"]' in js                                           # no satellites / HDOP / speed cards
    html = client.get("/").text
    assert 'id="locBar"' in html and 'id="locBtn"' in html
    assert "/v1/location" not in js                                                          # nothing is sent to the server


def test_analytics_dashboard_is_replaced_by_panels_inside_the_site(client):
    html = client.get("/").text
    assert ">Analytics</a>" not in html and 'href="/app/"' not in html                       # no Analytics in the nav
    for sec in ('id="opsOverview"', 'id="opsHeat"', 'id="opsForecast"', 'id="ocSourceBody"', 'id="ocNodesBody"'):
        assert sec in html
    for gone in ("ocAccess", "Official access requests"):
        assert gone not in html
    for old in ("Events", "Accounts", "Trends", "Risk"):
        assert f'data-scroll="oc{old}"' not in html
    assert client.get("/ops.js").status_code == 200
    assert 'data-view="live"' in html and html.index("opsOverview") > html.index('data-view="live"')
