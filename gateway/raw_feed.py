"""Live raw feed: every valid firmware line is also posted to the backend (POST /v1/hardware/raw), so the dashboard can show the values
as received every ~2.5 s and the database keeps them. Best effort by design: the 30-second window packets (store-and-forward, in
serial_bridge) remain the guaranteed path; if the backend is down, live lines are dropped and a warning is logged now and then."""
from __future__ import annotations

import logging
import queue
import threading
import time

import requests

log = logging.getLogger("aeronex.rawfeed")


class RawFeed:
    def __init__(self, base_url: str, api_key: str, device_id: str):
        self.url = base_url.rstrip("/") + "/v1/hardware/raw"
        self.headers = {"X-API-Key": api_key}
        self.device_id = device_id
        self.q: "queue.Queue[str]" = queue.Queue(maxsize=500)
        self.sent = self.failed = 0
        self._warned = 0.0
        self._session = requests.Session()
        threading.Thread(target=self._loop, daemon=True, name="raw-feed").start()

    def push(self, line: str) -> None:
        try:
            self.q.put_nowait(line)
        except queue.Full:
            pass                                  # backend too slow: the newest-first display can afford to lose a line

    def _loop(self) -> None:
        while True:
            line = self.q.get()
            try:
                r = self._session.post(self.url, json={"device_id": self.device_id, "line": line}, headers=self.headers, timeout=4)
                if r.status_code == 202:
                    self.sent += 1
                    continue
                err = f"HTTP {r.status_code}"
            except requests.RequestException as e:
                err = e.__class__.__name__
            self.failed += 1
            if time.monotonic() - self._warned > 30:
                self._warned = time.monotonic()
                log.warning("live feed: backend refused or unreachable (%s); %d lines dropped so far", err, self.failed)
