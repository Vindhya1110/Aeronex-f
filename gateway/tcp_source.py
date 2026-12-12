"""Wi-Fi line source: the ESP32 connects to this laptop over TCP and sends one firmware line per ~2.5 s.

    node (WiFiClient)  --TCP :5000-->  TcpSource  -->  the same bridge loop as the USB serial source

Robust to what real TCP does: a line split across two packets, several lines in one packet, the node dropping off (hotspot sleeps, reset) and
reconnecting, two connections at once (a stale one is replaced by the newer), bytes that are not UTF-8, and a peer that never sends a newline.
A malformed line is passed on and rejected by the parser; it never stops the listener.
"""
from __future__ import annotations

import logging
import queue
import socket
import threading
from typing import Iterator, Optional

log = logging.getLogger("aeronex.tcp")
MAX_LINE = 4000                                  # bytes without a newline before the buffer is discarded


class TcpSource:
    def __init__(self, port: int = 5000, host: str = "0.0.0.0", echo: bool = False):
        self.port, self.host, self.echo = port, host, echo
        self.q: "queue.Queue[str]" = queue.Queue(maxsize=2000)
        self.peer: Optional[tuple] = None        # address of the connected node, None while nobody is connected
        self.received = 0
        self._srv: Optional[socket.socket] = None
        self._stop = threading.Event()
        self._conns: set[socket.socket] = set()
        self._lock = threading.Lock()

    # ------------------------------------------------------------------ server side
    def start(self) -> "TcpSource":
        srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        srv.bind((self.host, self.port))
        srv.listen(5)
        srv.settimeout(1.0)
        self._srv = srv
        self.port = srv.getsockname()[1]         # lets port 0 (tests) report the real port
        threading.Thread(target=self._accept_loop, daemon=True, name="tcp-accept").start()
        log.info("listening for the ESP32 on %s:%d", self.host, self.port)
        return self

    def close(self) -> None:
        self._stop.set()
        with self._lock:
            for c in list(self._conns):
                try:
                    c.close()
                except OSError:
                    pass
        if self._srv:
            try:
                self._srv.close()
            except OSError:
                pass

    def _accept_loop(self) -> None:
        while not self._stop.is_set():
            try:
                conn, addr = self._srv.accept()
            except socket.timeout:
                continue
            except OSError:
                return
            with self._lock:                     # one node, one connection: a new connection replaces a stale old one
                for old in list(self._conns):
                    try:
                        old.close()
                    except OSError:
                        pass
                self._conns.add(conn)
            conn.settimeout(30.0)                # no byte for 30 s = the node is gone (it sends every ~2.5 s)
            self.peer = addr
            log.info("ESP32 connected: %s", addr)
            threading.Thread(target=self._client_loop, args=(conn, addr), daemon=True, name="tcp-client").start()

    def _client_loop(self, conn: socket.socket, addr) -> None:
        buf = b""
        try:
            while not self._stop.is_set():
                data = conn.recv(1024)
                if not data:
                    break
                buf += data
                while b"\n" in buf:
                    raw, buf = buf.split(b"\n", 1)
                    line = raw.decode("utf-8", errors="replace").strip()
                    if line:
                        self._put(line)
                if len(buf) > MAX_LINE:
                    log.warning("discarding %d bytes without a newline from %s", len(buf), addr)
                    buf = b""
        except (socket.timeout, OSError):
            pass
        finally:
            with self._lock:
                self._conns.discard(conn)
            try:
                conn.close()
            except OSError:
                pass
            if self.peer == addr:
                self.peer = None
            log.info("ESP32 disconnected: %s", addr)

    def _put(self, line: str) -> None:
        self.received += 1
        if self.echo:
            print("Received:", line, flush=True)
        try:
            self.q.put_nowait(line)
        except queue.Full:                       # the bridge fell behind: drop the oldest, keep the newest
            try:
                self.q.get_nowait()
            except queue.Empty:
                pass
            self.q.put_nowait(line)

    # ------------------------------------------------------------------ the bridge's source interface
    def lines(self) -> Iterator[Optional[str]]:
        while not self._stop.is_set():
            try:
                yield self.q.get(timeout=1.0)
            except queue.Empty:
                yield None                       # lets the bridge run its timers / warn about silence

    def write(self, text: str) -> None:           # the current firmware has no command channel back
        log.debug("not sent to the node (no command channel over Wi-Fi): %s", text.strip())
