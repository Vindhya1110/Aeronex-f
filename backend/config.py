"""Runtime settings, read from environment variables (see backend/README.md)."""
from __future__ import annotations

import os
import secrets
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_API_KEY = "dev-key"          # same default the simulator gateway uses


@dataclass(frozen=True)
class Settings:
    api_key: str = DEFAULT_API_KEY
    database_url: str = f"sqlite:///{(ROOT / 'data' / 'airdna.db').as_posix()}"
    offline_after_s: int = 300       # device with no packet received for this long => offline/stale
    current_window_min: int = 10     # "current" zone PM = mean of samples in the last N min of data
    auto_create_db: bool = True      # create tables at startup (dev). Use alembic for Postgres.
    auth_secret: str = ""            # signs login tokens; empty => random per process (sessions end on restart)
    token_ttl_s: int = 8 * 3600
    require_auth: bool = False       # True: read API needs a bearer token (zones: any account; devices/events: admin)
    login_max_fails: int = 5                       # wrong passwords before an account is locked ...
    login_lock_s: int = 300                        # ... and for how long (seconds)
    demo_logins: str = ""                          # JSON {"public": {...}, "official": {...}} set ONLY by the demo launchers; offered to this computer's own browser (see /v1/auth/demo-logins)
    official_invite_code: str = ""                 # empty: official sign-ups always wait for approval; set: a matching code approves at once
    allow_signup: bool = True        # public /v1/auth/register (creates role 'user' only)
    dashboard_url: str = "/app/"                   # where the website's Login button points (same origin, via the proxy)
    dashboard_upstream: str = "http://127.0.0.1:8501"   # the Streamlit process the backend proxies /app/ to
    cors_origins: tuple = ("http://localhost", "https://localhost", "capacitor://localhost", "ionic://localhost")   # origins a wrapped mobile app calls from
    data_origin: str = "unspecified"               # "simulated" | "field" | "unspecified": what the stored readings are, shown on the website

    @classmethod
    def from_env(cls) -> "Settings":
        d = cls()
        return cls(
            api_key=os.getenv("AIRDNA_API_KEY", d.api_key),
            database_url=os.getenv("AIRDNA_DATABASE_URL", d.database_url),
            offline_after_s=int(os.getenv("AIRDNA_OFFLINE_AFTER_S", d.offline_after_s)),
            current_window_min=int(os.getenv("AIRDNA_CURRENT_WINDOW_MIN", d.current_window_min)),
            auto_create_db=os.getenv("AIRDNA_AUTO_CREATE_DB", "1") not in ("0", "false", "False"),
            auth_secret=os.getenv("AIRDNA_AUTH_SECRET") or secrets.token_urlsafe(32),
            token_ttl_s=int(os.getenv("AIRDNA_TOKEN_TTL_S", d.token_ttl_s)),
            require_auth=os.getenv("AIRDNA_REQUIRE_AUTH", "0") in ("1", "true", "True"),
            login_max_fails=int(os.getenv("AIRDNA_LOGIN_MAX_FAILS", d.login_max_fails)),
            login_lock_s=int(os.getenv("AIRDNA_LOGIN_LOCK_S", d.login_lock_s)),
            demo_logins=os.getenv("AIRDNA_DEMO_LOGINS", "").strip(),
            official_invite_code=os.getenv("AIRDNA_OFFICIAL_INVITE_CODE", "").strip(),
            allow_signup=os.getenv("AIRDNA_ALLOW_SIGNUP", "1") not in ("0", "false", "False"),
            dashboard_url=os.getenv("AIRDNA_DASHBOARD_URL", d.dashboard_url),
            dashboard_upstream=os.getenv("AIRDNA_DASHBOARD_UPSTREAM", d.dashboard_upstream),
            cors_origins=tuple(x.strip() for x in os.getenv("AIRDNA_CORS_ORIGINS", ",".join(d.cors_origins)).split(",") if x.strip()),
            data_origin=os.getenv("AIRDNA_DATA_ORIGIN", d.data_origin) if os.getenv("AIRDNA_DATA_ORIGIN", d.data_origin) in ("simulated", "field", "unspecified") else d.data_origin,
        )
