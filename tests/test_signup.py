"""Sign-up for residents, access requests for officials (invite code or approval), lock-out messages, and upgrading an older database."""
from __future__ import annotations

import pytest
from sqlalchemy import create_engine, inspect, text

from backend.db import ensure_columns
from tests.test_auth import PW, add_user, bearer, login

OFFICIAL = {"username": "officer.k", "password": PW, "display_name": "K. Rao", "email": "k.rao@example.gov.in", "department": "GHMC Environment wing", "employee_id": "E-1042"}


def test_auth_config_tells_the_sign_in_screen_what_to_offer(client, make_client):
    assert client.get("/v1/auth/config").json() == {"allow_signup": True, "official_invite_enabled": False, "min_password_length": 8}
    assert make_client(official_invite_code="X").get("/v1/auth/config").json()["official_invite_enabled"] is True      # the code itself is never exposed


# ---------------------------------------------------------------------------- residents
def test_resident_can_sign_up_then_sign_in_and_is_not_an_official(client):
    r = client.post("/v1/auth/register", json={"username": "asha_r", "password": PW, "display_name": "Asha"})
    assert r.status_code == 201 and r.json()["role"] == "user"
    me = login(client, "asha_r").json()["user"]
    assert me["role"] == "user" and me["display_name"] == "Asha"
    assert client.get("/v1/officials/overview", headers=bearer(client, "asha_r")).status_code == 403          # a resident account opens no official door
    assert client.post("/v1/auth/register", json={"username": "ASHA_R", "password": PW}).status_code == 409   # names are unique, ignoring case


@pytest.mark.parametrize("body", [{"username": "ab", "password": PW}, {"username": "good.name", "password": "short"}, {"username": "bad name!", "password": PW}])
def test_resident_sign_up_rejects_bad_credentials_with_a_readable_reason(client, body):
    r = client.post("/v1/auth/register", json=body)
    assert r.status_code == 422 and ("username" in r.text or "password" in r.text)


def test_resident_sign_up_can_be_switched_off(make_client):
    assert make_client(allow_signup=False).post("/v1/auth/register", json={"username": "someone", "password": PW}).status_code == 403


# ---------------------------------------------------------------------------- officials
def test_official_request_waits_for_approval_and_cannot_sign_in_meanwhile(client):
    r = client.post("/v1/auth/register-official", json=OFFICIAL)
    assert r.status_code == 201 and r.json()["status"] == "pending" and r.json()["approved"] is False
    wrong = login(client, "officer.k", "not-the-password")
    assert wrong.status_code == 401                                                                # the reason is only given to someone who knows the password
    waiting = login(client, "officer.k")
    assert waiting.status_code == 403 and "waiting for approval" in waiting.json()["detail"]


def test_an_existing_official_can_approve_or_decline_and_only_an_official(client):
    add_user(client, "boss", "admin"); add_user(client, "citizen", "user")
    client.post("/v1/auth/register-official", json=OFFICIAL)
    client.post("/v1/auth/register-official", json={**OFFICIAL, "username": "officer.m", "email": "m@example.gov.in"})
    client.cookies.clear()
    assert client.get("/v1/auth/requests").status_code == 401
    assert client.get("/v1/auth/requests", headers=bearer(client, "citizen")).status_code == 403
    h = bearer(client, "boss")
    reqs = client.get("/v1/auth/requests", headers=h).json()["requests"]
    assert {r["username"] for r in reqs} == {"officer.k", "officer.m"} and reqs[0]["department"] and reqs[0]["email"]
    assert client.post("/v1/auth/requests/officer.k/approve", headers=bearer(client, "citizen")).status_code == 403
    assert client.post("/v1/auth/requests/officer.k/approve", headers=h).json()["status"] == "active"
    assert client.post("/v1/auth/requests/officer.m/reject", headers=h).json()["status"] == "rejected"
    assert login(client, "officer.k").json()["user"]["role"] == "admin"                              # approved: a full official
    declined = login(client, "officer.m")
    assert declined.status_code == 403 and "declined" in declined.json()["detail"]
    assert client.post("/v1/auth/requests/officer.k/approve", headers=h).status_code == 404            # already decided
    assert client.get("/v1/auth/requests", headers=h).json()["requests"] == []


def test_a_valid_invite_code_approves_at_once_and_a_wrong_one_is_refused(make_client):
    c = make_client(official_invite_code="amber-river-stone42")
    bad = c.post("/v1/auth/register-official", json={**OFFICIAL, "invite_code": "guess"})
    assert bad.status_code == 403 and "invite code" in bad.json()["detail"]
    ok = c.post("/v1/auth/register-official", json={**OFFICIAL, "invite_code": "amber-river-stone42"})
    assert ok.status_code == 201 and ok.json()["approved"] is True
    assert login(c, "officer.k").json()["user"]["role"] == "admin"


def test_an_invite_code_is_refused_when_none_is_configured(client):
    assert client.post("/v1/auth/register-official", json={**OFFICIAL, "invite_code": "anything"}).status_code == 403
    assert login(client, "officer.k").status_code == 401                                              # nothing was created


def test_official_request_needs_a_real_email_a_department_and_a_good_password(client):
    assert client.post("/v1/auth/register-official", json={**OFFICIAL, "email": "not-an-email"}).status_code == 422
    assert client.post("/v1/auth/register-official", json={**OFFICIAL, "department": ""}).status_code == 422
    assert client.post("/v1/auth/register-official", json={**OFFICIAL, "password": "short"}).status_code == 422
    assert client.post("/v1/auth/register-official", json=OFFICIAL).status_code == 201
    assert client.post("/v1/auth/register-official", json=OFFICIAL).status_code == 409


def test_nobody_can_make_themselves_an_official_through_the_resident_sign_up(client):
    client.post("/v1/auth/register", json={"username": "sneaky", "password": PW, "role": "admin"})            # an extra 'role' field is ignored
    assert login(client, "sneaky").json()["user"]["role"] == "user"


def test_sign_ups_are_rate_limited_per_address(client):
    codes = [client.post("/v1/auth/register", json={"username": f"user{i:02d}", "password": PW}).status_code for i in range(14)]
    assert codes[:12] == [201] * 12 and codes[12] == 429


# ---------------------------------------------------------------------------- lock-out messages
def test_wrong_passwords_warn_then_lock_with_a_clear_message(client):
    add_user(client, "boss", "admin")
    msgs = [login(client, "boss", "wrong-password").json()["detail"] for _ in range(5)]
    assert "attempt(s) left" in msgs[2] and "attempt(s) left" in msgs[3]
    locked = login(client, "boss")                                                                     # even the right password: the account is locked
    assert locked.status_code == 429 and "locked" in locked.json()["detail"] and "minute" in locked.json()["detail"] and int(locked.headers["retry-after"]) > 0


# ---------------------------------------------------------------------------- older databases keep working
def test_ensure_columns_upgrades_a_users_table_made_before_access_requests(tmp_path):
    eng = create_engine(f"sqlite:///{(tmp_path / 'old.db').as_posix()}")
    with eng.begin() as c:
        c.execute(text("CREATE TABLE users (id INTEGER PRIMARY KEY, username VARCHAR(32), display_name VARCHAR(80), role VARCHAR(8), password_hash VARCHAR(200), active BOOLEAN, created_at DATETIME, last_login_at DATETIME)"))
        c.execute(text("INSERT INTO users (username, display_name, role, password_hash, active) VALUES ('old', 'Old', 'admin', 'x', 1)"))
    added = ensure_columns(eng)
    assert {"users.status", "users.email", "users.department", "users.employee_id", "users.requested_at"} <= set(added)
    assert {c["name"] for c in inspect(eng).get_columns("users")} >= {"status", "email", "department"}
    with eng.connect() as c:
        assert c.execute(text("SELECT status FROM users WHERE username='old'")).scalar() == "active"        # existing accounts stay active
    assert ensure_columns(eng) == []                                                                       # idempotent


# ---------------------------------------------------------------------------- separate public / official sign-in
def test_each_sign_in_only_admits_its_own_kind_of_account(client):
    add_user(client, "citizen", "user"); add_user(client, "boss", "admin")

    def go(user, portal):
        client.cookies.clear()
        return client.post("/v1/auth/login", json={"username": user, "password": PW, "portal": portal} if portal else {"username": user, "password": PW})
    assert go("citizen", "public").status_code == 200 and go("boss", "official").status_code == 200
    wrong1, wrong2 = go("citizen", "official"), go("boss", "public")
    assert wrong1.status_code == 403 and "Public sign in" in wrong1.json()["detail"] and "token" not in wrong1.text
    assert wrong2.status_code == 403 and "Official sign in" in wrong2.json()["detail"]
    client.cookies.clear()
    client.post("/v1/auth/login", json={"username": "citizen", "password": PW, "portal": "official"})
    assert client.get("/v1/auth/me").status_code == 401                                     # a refused sign-in leaves no session behind
    assert go("citizen", None).status_code == 200 and go("boss", None).status_code == 200      # clients that send no portal (the dashboard, scripts) still work
    assert client.post("/v1/auth/login", json={"username": "boss", "password": PW, "portal": "everyone"}).status_code == 422


def test_a_wrong_portal_does_not_reveal_whether_the_password_was_right(client):
    add_user(client, "boss", "admin")
    r = client.post("/v1/auth/login", json={"username": "boss", "password": "not-it", "portal": "public"})
    assert r.status_code == 401 and "Official" not in r.json()["detail"]                    # the account type is only mentioned to someone who knows the password


# ---------------------------------------------------------------------------- demo logins for the presenter
def test_demo_logins_exist_only_when_a_launcher_sets_them(client, make_client):
    assert client.get("/v1/auth/demo-logins").status_code == 404
    c = make_client(demo_logins='{"public": {"username": "public.demo", "password": "x"}, "official": {"username": "official.demo", "password": "y"}}')
    assert c.get("/v1/auth/demo-logins").json()["official"]["username"] == "official.demo"
    assert make_client(demo_logins="not json").get("/v1/auth/demo-logins").status_code == 404


def test_demo_logins_are_never_sent_to_another_machine(make_client):
    from fastapi.testclient import TestClient
    c = make_client(demo_logins='{"public": {"username": "a", "password": "b"}}')
    other = TestClient(c.app, client=("192.168.1.55", 50000))                              # a phone on the same Wi-Fi
    assert other.get("/v1/auth/demo-logins").status_code == 404
    assert TestClient(c.app, client=("127.0.0.1", 50000)).get("/v1/auth/demo-logins").status_code == 200


def test_demo_accounts_are_resynced_when_a_snapshot_holds_an_old_password(tmp_path, monkeypatch):
    import tools.demo_data as dd
    from backend.auth import hash_password, verify_password
    from backend.db import init_db, make_engine, make_session_factory
    from backend.models import User
    monkeypatch.setattr(dd, "DEMO", tmp_path); monkeypatch.setattr(dd, "CREDS", tmp_path / "credentials.json")
    db = tmp_path / "d.db"
    eng = make_engine(f"sqlite:///{db.as_posix()}"); fac = make_session_factory(eng); init_db(eng, fac, True)
    with fac() as s:
        s.add(User(username="official.demo", display_name="Demo Official", role="admin", password_hash=hash_password("an-old-password-1")))
        s.add(User(username="public.demo", display_name="Demo Citizen", role="user", password_hash=hash_password("another-old-one-2"), active=False))
        s.commit()
    eng.dispose()
    dd.ensure_accounts(db)
    creds = dd.credentials()["accounts"]
    eng = make_engine(f"sqlite:///{db.as_posix()}"); fac = make_session_factory(eng)
    with fac() as s:
        for name in ("official.demo", "public.demo"):
            u = s.query(User).filter_by(username=name).one()
            assert verify_password(creds[name]["password"], u.password_hash) and u.active           # the file and the database agree again
    eng.dispose()
