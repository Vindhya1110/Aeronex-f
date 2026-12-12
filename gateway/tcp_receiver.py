"""Aeronex Wi-Fi receiver: the ESP32 connects over TCP (port 5000); every line is printed as before AND forwarded to the backend.

    python -m gateway.tcp_receiver                              # port 5000, backend http://localhost:8000
    python -m gateway.tcp_receiver --url http://localhost:8000 --device-id ZONE_BKC_90

It is the standalone receiver extended: same "Received: ..." output, but each valid line also reaches the dashboard (live, every ~2.5 s)
and the 30-second window means go through the normal telemetry path. Start the website first (python tools/run_demo.py).
Needs: laptop and ESP32 on the same Wi-Fi (2.4 GHz for the ESP32), and the laptop's firewall must allow inbound TCP 5000.
"""
from __future__ import annotations

import socket
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def local_ips() -> list[str]:
    ips = set()
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ips.add(info[4][0])
    except OSError:
        pass
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:        # the address used to reach the network (no packet is sent)
            s.connect(("10.255.255.255", 1))
            ips.add(s.getsockname()[0])
    except OSError:
        pass
    return sorted(i for i in ips if not i.startswith("127."))


def main(argv=None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    port = 5000
    if "--port" in argv:                                   # keep the old receiver's habit: --port is the TCP port here
        i = argv.index("--port")
        port = int(argv[i + 1])
        del argv[i:i + 2]
    print("AERONEX Wi-Fi Receiver")
    print(f"Listening on port {port}...")
    ips = local_ips()
    print("Laptop IP (put one of these in the firmware as SERVER_IP):", ", ".join(ips) or "unknown")
    from .serial_bridge import main as bridge_main
    return bridge_main(["--tcp-port", str(port), *argv])


if __name__ == "__main__":
    sys.path.insert(0, str(ROOT))
    sys.exit(main())
