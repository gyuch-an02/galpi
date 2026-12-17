"""Start the engine. Prints one JSON line {"port": ..., "token": ...} for the app, then serves."""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import secrets
import sys
from pathlib import Path

from aiohttp import web

from .brain import ClaudeBrain, FakeBrain
from .server import make_app
from .service import Service
from .store import Store


def default_data_dir() -> Path:
    if os.name == "nt":
        base = Path(os.environ.get("APPDATA", Path.home() / "AppData" / "Roaming"))
        return base / "Galpi"
    return Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local" / "share")) / "galpi"


async def run(port: int, data: Path, fake: bool, token: str | None):
    store = Store(data)
    brain = (FakeBrain if fake else ClaudeBrain)(data / "work")
    service = Service(store, brain)
    token = token or secrets.token_urlsafe(24)
    app = make_app(service, token)
    runner = web.AppRunner(app, access_log=None)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", port)
    await site.start()
    actual = site._server.sockets[0].getsockname()[1]
    sys.stdout.write(json.dumps({"port": actual, "token": token}) + "\n")
    sys.stdout.flush()
    # stop when the app closes our stdin (the app's lifetime is ours)
    loop = asyncio.get_running_loop()
    if not sys.stdin or sys.stdin.closed or os.environ.get("GALPI_DETACHED"):
        await asyncio.Event().wait()
    else:
        await loop.run_in_executor(None, sys.stdin.read)
    await runner.cleanup()


def main():
    ap = argparse.ArgumentParser(prog="galpi-engine")
    ap.add_argument("--port", type=int, default=0)
    ap.add_argument("--data", type=Path, default=default_data_dir())
    ap.add_argument("--fake", action="store_true", help="answer with canned text instead of calling Claude")
    ap.add_argument("--token", default=None)
    a = ap.parse_args()
    if sys.platform == "win32":
        asyncio.set_event_loop_policy(asyncio.WindowsProactorEventLoopPolicy())
    asyncio.run(run(a.port, a.data, a.fake, a.token))


if __name__ == "__main__":
    main()
