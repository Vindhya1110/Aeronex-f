# Aeronex: one site, three kinds of visitor, alerts and notifications

There is **one website** (`/`). What you see depends on who you are:

| Visitor | How | Sees |
|---|---|---|
| Guest | nothing | Home, **Live AQI** (with what each AQI level means), **Map** (with weather), **Heatmap**, **Forecast**, **Bus routes** |
| Resident | *Create account* (free) or sign in | everything above + **My alerts**: AQI for your area, the **likely cause**, **what to do** (mask, precautions), alerts feed, notifications, causes of pollution and what you can do, health guide |
| Official | *Official access* (invite code, or approval by an existing official) | everything above + **Control room** (alert centre with vehicle-emission alerts for adaptive traffic control, causes of AQI increase, ways to reduce it, reports, access requests), **Hardware**, **Digital twin**, **Analytics** (Streamlit dashboard) |

The hardware readings bar, the hardware view and the digital twin only exist for officials. Old links `/public`, `/public.html`, `/official`, `/official.html` redirect to the right view.

## Accounts
The sign-in dialog has three tabs: **Public sign in**, **Official sign in** and **Create account** (where you choose *Resident (public)* or *Government official*). Each sign-in only admits its own kind of account: a public account on the Official tab is told to use the Public tab, and the other way round (nothing is signed in when that happens).
* **Demo logins on the presenter's computer:** when the demo is started with `tools/run_demo.py`, the sign-in tabs show a "fill the demo login" link (only to a browser on the same computer as the server, never to a phone on the network), so nobody has to type or mistype a password. The passwords are also in `data/demo/credentials.txt`, and the demo keeps the two demo accounts' passwords in step with that file on every start.
* **Resident sign-up** is open: name, username (3-32 letters/digits/`._-`), password (8+). It creates a `user` account only.
* **Official access** (`POST /v1/auth/register-official`): name, official email, department, optional employee ID, username, password, optional **invite code**.
  * With the right invite code (`AIRDNA_OFFICIAL_INVITE_CODE`; the demo prints one in `data/demo/credentials.txt`) the account is approved at once.
  * Without it the account is created **inactive (pending)**. It cannot sign in ("waiting for approval") until an existing official approves it in *Control room > Official access requests*, or declines it.
  * Nobody can become an official any other way: the resident sign-up ignores a requested role, and a wrong invite code is refused.
* Wrong passwords: the account locks for 5 minutes after 5 tries; the message says how many tries are left and how long the lock lasts. Restarting the demo clears the lock. Sign-ups are rate-limited per address.
* Passwords are stored as salted scrypt hashes; sessions are signed tokens in an HttpOnly cookie (browser) or a bearer token (mobile app).
* Older databases are upgraded automatically (`backend/db.py: ensure_columns`); Alembic migrations `0006` (alerts) and `0007` (access requests) cover Postgres.

## Alert rules (`backend/alerting.py`, called by the worker after each new data window)
| Audience | Kind | Fires when | Repeats |
|---|---|---|---|
| Public | air quality | AQI reaches **Poor** (201+): warning; **Very Poor / Severe**: critical | at once if the category worsens, else every 2 h of data time; one "air quality has improved" note when it drops below Poor |
| Official | traffic | a **traffic/combustion signature** (PM up and MQ-9 proxy up faster than MQ-2/MQ-135) with at least Moderate AQI | 60 min, or at once if severity rises |
| Official | air quality | AQI Poor or worse, any cause, with the matching mitigation actions | 2 h, or at once if worse |

* The **cause** comes from the existing source hypothesis (rules + trained classifier agreement is shown as evidence). Below 40% evidence strength an alert says "cause not yet clear" instead of guessing.
* Public alert text always carries the mask guidance (N95/FFP2 from Poor upwards) and cause-specific precautions; official alerts carry the evidence (PM, MQ rises vs own baseline, rush hour, rule fired), a *verify first* note and recommended actions (signal timing, diverting heavy vehicles, no-idling enforcement, bus priority, PUC checks for traffic; dust control; open-burning inspection).
* All wording lives in `shared/advice.py`: general guidance in line with commonly published CPCB/WHO-style advice, **not medical advice**, and official actions are decision support, not commands.
* Every alert carries its `origin`: `simulated`, `field`, `unspecified` or `demo`. The demo launchers set `simulated`.

## Endpoints
Public (open): `GET /v1/public/alerts?since_id=`, `/v1/public/status`, `/v1/public/guidance`.
Officials (always require an admin login): `GET /v1/officials/alerts`, `/overview`, `/causes?hours=`, `/report?hours=`, `/report.csv?part=zones|alerts`; `POST /v1/alerts/demo`; `GET /v1/auth/requests`, `POST /v1/auth/requests/{username}/approve|reject`. Sign-in: `GET /v1/auth/config`, `POST /v1/auth/login|register|register-official`.
Clients **poll** (every 10 s) with the last `latest_id`; there is no push server.

## Notifications
`site/common.js` picks the best channel: native app notification (Capacitor LocalNotifications) -> service worker -> browser Notification -> in-page toast with sound and vibration (always shown as well). At most the two most serious alerts of a burst notify; the rest appear on the page. System notifications on phones need https or the app; plain http still shows alerts on screen.

## Demo for a jury
Control room -> *Show the notification flow* -> choose a scenario -> **Send demo alert**. The alert is labelled DEMO, appears on the phone within ~10 s and on the officials page. It is stored with origin `demo`, never feeds analytics and never changes real alert cool-downs.

## Reports
`/v1/officials/report` summarises the chosen period: per-area current/mean/peak AQI, share of time Poor or worse, **share of windows by likely cause** (traffic, dust, smoke, not determined), alert counts and recommended actions, plus the graded response and the cause/measure knowledge base. CSV exports: zone report and alert log. The causes are a sensor-pattern estimate on low-cost sensors, not a laboratory source apportionment, and the report says so and states whether the data is simulated.

## Mobile compatibility changes
`site/config.js` (server address), bearer-token sign-in when the server is another origin, CORS (`AIRDNA_CORS_ORIGINS`), web app manifests + service worker + icons (`tools/make_icons.py`), safe-area/touch-friendly layout, `python tools/run_demo.py --lan` to reach the demo from a phone.
