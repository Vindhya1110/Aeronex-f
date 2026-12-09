"""Check the demo logins against the RUNNING server and say exactly why one fails:  python tools/check_login.py [--url http://localhost:8000]

Reads data/demo/credentials.txt (the same file you read the passwords from) and tries each account on its own sign-in."""
import argparse
import json
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="http://localhost:8000")
    a = ap.parse_args()
    f = ROOT / "data" / "demo" / "credentials.txt"
    if not f.exists():
        print("data/demo/credentials.txt not found: start the demo once (python tools/run_demo.py) so it is created.")
        return 2
    rows = {p[0]: p[2] for p in (line.split() for line in f.read_text(encoding="utf-8").splitlines()) if len(p) >= 3 and p[0] in ("official.demo", "public.demo")}
    bad = 0
    for user, pw in rows.items():
        portal = "official" if user.startswith("official") else "public"
        req = urllib.request.Request(a.url.rstrip("/") + "/v1/auth/login", data=json.dumps({"username": user, "password": pw, "portal": portal}).encode(), headers={"Content-Type": "application/json"})
        try:
            urllib.request.urlopen(req, timeout=10)
            print(f"OK    {user:14} signs in on the {portal.upper()} sign-in with the password in credentials.txt")
        except urllib.error.HTTPError as e:
            bad += 1
            detail = json.loads(e.read() or b"{}").get("detail", "")
            why = {429: "the account is LOCKED after too many wrong passwords: wait, or restart the demo (it clears the lock)", 401: "the server does not accept that password: restart the demo so it re-syncs the demo accounts",
                   403: "refused: " + str(detail)}.get(e.code, str(detail))
            print(f"FAIL  {user:14} HTTP {e.code}: {why}")
        except OSError as e:
            print(f"FAIL  cannot reach {a.url}: {e}. Is the demo running?")
            return 1
    return 1 if bad else 0


if __name__ == "__main__":
    raise SystemExit(main())
