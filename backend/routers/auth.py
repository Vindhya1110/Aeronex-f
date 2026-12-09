"""/v1/auth: login, who-am-I, resident sign-up (role 'user'), official access requests (approved by an existing official or an invite code), and account management."""
from __future__ import annotations

import hmac
import re
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..auth import (COOKIE, MIN_PASSWORD_LEN, ROLES, current_user, hash_password, make_token, require_admin, validate_new_credentials,
                    verify_password)
from ..config import Settings
from ..deps import get_db, get_settings
from ..models import User, utcnow
from .devices import iso

import logging

log = logging.getLogger("airdna.auth")
router = APIRouter(prefix="/v1/auth", tags=["auth"])

# a throwaway hash so unknown usernames cost the same time as wrong passwords
_DUMMY = hash_password("not-a-real-password")


class Login(BaseModel):
    username: str = Field(max_length=64)
    password: str = Field(max_length=256)
    portal: Optional[str] = Field(default=None, pattern="^(public|official)$")      # which sign-in the person used; a mismatch is refused without signing them in


class Register(BaseModel):
    username: str
    password: str = Field(max_length=256)
    display_name: str = Field(default="", max_length=80)


class NewAccount(Register):
    role: str = "user"


EMAIL_RE = re.compile(r"^[^@\s]{1,64}@[^@\s]{1,120}\.[^@\s]{2,}$")


class OfficialRegister(Register):
    email: str = Field(max_length=120)
    department: str = Field(min_length=2, max_length=120)
    employee_id: str = Field(default="", max_length=40)
    invite_code: str = Field(default="", max_length=64)


class AccountPatch(BaseModel):
    active: Optional[bool] = None
    role: Optional[str] = None
    password: Optional[str] = Field(default=None, max_length=256)
    display_name: Optional[str] = Field(default=None, max_length=80)


def _public(u: User) -> dict:
    return {"username": u.username, "display_name": u.display_name or u.username, "role": u.role, "status": u.status or "active",
            "active": u.active, "created_at": iso(u.created_at), "last_login_at": iso(u.last_login_at)}


def _request(u: User) -> dict:
    return {**_public(u), "email": u.email, "department": u.department, "employee_id": u.employee_id, "requested_at": iso(u.requested_at)}


@router.post("/login")
def login(body: Login, request: Request, response: Response, settings: Settings = Depends(get_settings), db: Session = Depends(get_db)):
    key = body.username.lower()
    limiter = request.app.state.login_limiter
    who = request.client.host if request.client else "?"
    if limiter.locked(key):
        wait = limiter.retry_after_s(key)
        log.warning("login refused: %r is locked for %ds (from %s)", key, wait, who)
        raise HTTPException(429, detail=f"Too many wrong passwords for this account. It is locked for {max(1, round(wait / 60))} more minute(s); try again then.",
                            headers={"Retry-After": str(wait)})
    user = db.scalar(select(User).where(func.lower(User.username) == key))
    ok = verify_password(body.password, user.password_hash if user else _DUMMY)
    if user and ok and not user.active and (user.status or "active") in ("pending", "rejected"):      # right password, account not usable yet: say why
        log.warning("login refused: %r request is %s (from %s)", key, user.status, who)
        raise HTTPException(403, detail="Your official access request is waiting for approval by an official. You will be able to sign in once it is approved."
                            if user.status == "pending" else "Your official access request was declined. Contact your administrator.")
    if not (user and ok and user.active):
        log.warning("login failed: %r %s (from %s)", key, "unknown username" if not user else "wrong password" if not ok else "account disabled", who)
        limiter.fail(key)
        left = limiter.max_fails - len(limiter._prune(key))
        raise HTTPException(401, detail="Invalid username or password." + (f" {left} attempt(s) left before this account is locked for 5 minutes." if 0 < left <= 3 else ""))
    if body.portal == "official" and user.role != "admin":
        log.warning("login refused: %r is a public account used on the official sign-in (from %s)", key, who)
        raise HTTPException(403, detail="This is a public account. Use the Public sign in tab.")
    if body.portal == "public" and user.role == "admin":
        log.warning("login refused: %r is an official account used on the public sign-in (from %s)", key, who)
        raise HTTPException(403, detail="This is an official account. Use the Official sign in tab.")
    limiter.clear(key)
    user.last_login_at = utcnow()
    db.commit()
    token, exp = make_token(settings.auth_secret, user.username, user.role, settings.token_ttl_s)
    # One browser session shared by the website (/) and the dashboard (/app/): HttpOnly so page scripts cannot read it
    response.set_cookie(COOKIE, token, max_age=settings.token_ttl_s, httponly=True, samesite="lax", path="/")
    return {"token": token, "expires_at": exp, "user": _public(user)}


@router.post("/logout")
def logout(response: Response):
    response.delete_cookie(COOKIE, path="/")
    return {"ok": True}


@router.get("/logout", include_in_schema=False)
def logout_redirect(next: str = "/"):
    """Plain link target for the dashboard's Sign out: clears the session cookie then returns to a SAME-SITE path."""
    target = next if next.startswith("/") and not next.startswith("//") else "/"
    resp = RedirectResponse(target, status_code=303)
    resp.delete_cookie(COOKIE, path="/")
    return resp


@router.get("/me")
def me(user: User = Depends(current_user)):
    return _public(user)


def _create(db: Session, username: str, password: str, display_name: str, role: str) -> dict:
    validate_new_credentials(username, password)
    if role not in ROLES:
        raise HTTPException(422, detail=f"role must be one of {ROLES}")
    if db.scalar(select(User).where(func.lower(User.username) == username.lower())):
        raise HTTPException(409, detail="username already taken")
    u = User(username=username, display_name=display_name, role=role, password_hash=hash_password(password))
    db.add(u)
    db.commit()
    return _public(u)


@router.post("/register", status_code=201)
def register(body: Register, request: Request, settings: Settings = Depends(get_settings), db: Session = Depends(get_db)):
    """Public sign-up. Always creates a plain 'user'; officials/admins are created by an admin only."""
    if not settings.allow_signup:
        raise HTTPException(403, detail="self sign-up is disabled")
    _signup_guard(request)
    return _create(db, body.username, body.password, body.display_name, "user")


@router.get("/demo-logins")
def demo_logins(request: Request, settings: Settings = Depends(get_settings)):
    """Click-to-fill demo accounts for the presenter. Exists only when a demo launcher sets AIRDNA_DEMO_LOGINS, and is answered only to a browser on
    the same computer as the server (a phone or another machine on the network gets a 404), so it cannot leak the passwords over the network."""
    import json
    host = request.client.host if request.client else ""
    if not settings.demo_logins or host not in ("127.0.0.1", "::1", "localhost", "testclient"):
        raise HTTPException(404, detail="not available")
    try:
        return json.loads(settings.demo_logins)
    except ValueError:
        raise HTTPException(404, detail="not available")


@router.get("/config")
def auth_config(settings: Settings = Depends(get_settings)):
    """What the sign-in screen may offer (no secrets)."""
    return {"allow_signup": settings.allow_signup, "official_invite_enabled": bool(settings.official_invite_code), "min_password_length": MIN_PASSWORD_LEN}


def _signup_guard(request: Request, limit: int = 12, window_s: int = 3600) -> None:
    """A small per-address brake on sign-up spam (per process)."""
    import time
    hits = request.app.state.__dict__.setdefault("signup_hits", {})
    ip, now = (request.client.host if request.client else "?"), time.time()
    q = [t for t in hits.get(ip, []) if now - t < window_s]
    if len(q) >= limit:
        raise HTTPException(429, detail="Too many sign-ups from this address. Try again later.")
    hits[ip] = q + [now]


@router.post("/register-official", status_code=201)
def register_official(body: OfficialRegister, request: Request, settings: Settings = Depends(get_settings), db: Session = Depends(get_db)):
    """Request an OFFICIAL account. A valid invite code activates it immediately; otherwise it stays pending until an existing official approves it.
    Nobody can make themselves an official without one of those two."""
    _signup_guard(request)
    if not EMAIL_RE.match(body.email.strip()):
        raise HTTPException(422, detail="enter a valid official email address")
    approved = False
    if body.invite_code.strip():
        if not settings.official_invite_code or not hmac.compare_digest(body.invite_code.strip().encode(), settings.official_invite_code.encode()):
            raise HTTPException(403, detail="that invite code is not valid; leave it empty to request approval instead")
        approved = True
    validate_new_credentials(body.username, body.password)
    if db.scalar(select(User).where(func.lower(User.username) == body.username.lower())):
        raise HTTPException(409, detail="username already taken")
    u = User(username=body.username, display_name=body.display_name.strip() or body.username, role="admin", password_hash=hash_password(body.password),
             active=approved, status="active" if approved else "pending", email=body.email.strip(), department=body.department.strip(),
             employee_id=body.employee_id.strip() or None, requested_at=utcnow())
    db.add(u)
    db.commit()
    return {"status": u.status, "approved": approved, "username": u.username,
            "message": "Official account created: you can sign in now." if approved else "Request received. An existing official must approve it before you can sign in."}


@router.get("/requests")
def list_requests(_: User = Depends(require_admin), db: Session = Depends(get_db)):
    """Pending official access requests (officials only)."""
    rows = db.scalars(select(User).where(User.status == "pending").order_by(User.requested_at))
    return {"requests": [_request(u) for u in rows]}


def _decide(username: str, approve: bool, admin: User, db: Session) -> dict:
    u = db.scalar(select(User).where(User.username == username))
    if not u or u.status != "pending":
        raise HTTPException(404, detail="no pending request for that username")
    u.status, u.active = ("active", True) if approve else ("rejected", False)
    db.commit()
    return _request(u)


@router.post("/requests/{username}/approve")
def approve_request(username: str, admin: User = Depends(require_admin), db: Session = Depends(get_db)):
    return _decide(username, True, admin, db)


@router.post("/requests/{username}/reject")
def reject_request(username: str, admin: User = Depends(require_admin), db: Session = Depends(get_db)):
    return _decide(username, False, admin, db)


@router.get("/users")
def list_users(_: User = Depends(require_admin), db: Session = Depends(get_db)):
    return {"users": [_public(u) for u in db.scalars(select(User).order_by(User.created_at))]}


@router.post("/users", status_code=201)
def create_user(body: NewAccount, _: User = Depends(require_admin), db: Session = Depends(get_db)):
    return _create(db, body.username, body.password, body.display_name, body.role)


@router.patch("/users/{username}")
def update_user(username: str, body: AccountPatch, admin: User = Depends(require_admin), db: Session = Depends(get_db)):
    u = db.scalar(select(User).where(User.username == username))
    if not u:
        raise HTTPException(404, detail="no such user")
    if u.username == admin.username and (body.active is False or (body.role and body.role != "admin")):
        raise HTTPException(409, detail="admins cannot deactivate or demote themselves")
    if body.role is not None:
        if body.role not in ROLES:
            raise HTTPException(422, detail=f"role must be one of {ROLES}")
        u.role = body.role
    if body.active is not None:
        u.active = body.active
    if body.display_name is not None:
        u.display_name = body.display_name
    if body.password is not None:
        validate_new_credentials(u.username, body.password)
        u.password_hash = hash_password(body.password)
    db.commit()
    return _public(u)
