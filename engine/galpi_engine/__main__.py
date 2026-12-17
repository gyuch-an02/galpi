"""Start the engine. Prints one JSON line {"port": ..., "token": ...} for the app, then serves."""
from __future__ import annotations

import argparse
import asyncio
import json
import logging
import logging.handlers
import os
import secrets
import signal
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


def documents_dir() -> Path:
    """The user's Documents folder (wherever Windows has moved it, OneDrive included)."""
    if os.name == "nt":
        try:
            import ctypes
            from ctypes import wintypes
            import uuid

            class GUID(ctypes.Structure):
                _fields_ = [("Data1", wintypes.DWORD), ("Data2", wintypes.WORD), ("Data3", wintypes.WORD), ("Data4", ctypes.c_ubyte * 8)]

            u = uuid.UUID("{FDD39AD0-238F-46AF-ADB4-6C85480369C7}")  # FOLDERID_Documents
            g = GUID(u.fields[0], u.fields[1], u.fields[2], (ctypes.c_ubyte * 8)(*u.bytes[8:]))
            out = ctypes.c_wchar_p()
            if ctypes.windll.shell32.SHGetKnownFolderPath(ctypes.byref(g), 0, None, ctypes.byref(out)) == 0:
                path = Path(out.value)
                ctypes.windll.ole32.CoTaskMemFree(out)
                return path
        except Exception:  # noqa: BLE001  fall back to the usual place
            pass
    return Path.home() / "Documents"


async def run(port: int, data: Path, fake: bool, token: str | None):
    from .scholar import Scholar

    store = Store(data)
    brain = (FakeBrain if fake else ClaudeBrain)(data / "work")
    scholar = Scholar(store, data / "s2key.txt")
    service = Service(store, brain, scholar, documents_dir() / "Galpi")
    token = token or secrets.token_urlsafe(24)
    from .remote import Remote

    # in the fake mode (development) a stand-in address lets the phone screens be tried without Tailscale
    fake_ip = os.environ.get("GALPI_FAKE_TAILSCALE") if fake else None
    remote = Remote(data, find_ip=(lambda: fake_ip)) if fake_ip else Remote(data)
    app = make_app(service, token, remote)
    runner = web.AppRunner(app, access_log=None)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", port)
    await site.start()
    actual = site._server.sockets[0].getsockname()[1]
    sys.stdout.write(json.dumps({"port": actual, "token": token}) + "\n")
    sys.stdout.flush()
    # phones: listen on the Tailscale address when the person turned it on, and follow Tailscale
    # coming up later or changing its address
    remote.attach(runner)

    async def keep_remote():
        while True:
            try:
                await remote.apply()
            except Exception:  # noqa: BLE001  the phone listener must never stop the engine
                logging.getLogger("galpi").exception("phone listener")
            await asyncio.sleep(60)

    remote_task = asyncio.get_running_loop().create_task(keep_remote())
    # stop when the app closes our stdin (the app's lifetime is ours)
    loop = asyncio.get_running_loop()
    loop.set_exception_handler(lambda _l, ctx: logging.getLogger("galpi").error("event loop: %s", ctx.get("message"), exc_info=ctx.get("exception")))
    if not sys.stdin or sys.stdin.closed or os.environ.get("GALPI_DETACHED"):
        await asyncio.Event().wait()
    else:
        await loop.run_in_executor(None, sys.stdin.read)
    remote_task.cancel()
    await scholar.close()
    await runner.cleanup()


def setup_logging(data: Path):
    data.mkdir(parents=True, exist_ok=True)
    handler = logging.handlers.RotatingFileHandler(data / "galpi-engine.log", maxBytes=1_000_000, backupCount=2, encoding="utf-8")
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    root = logging.getLogger()
    root.setLevel(logging.INFO)
    root.addHandler(handler)
    sys.excepthook = lambda t, v, tb: logging.getLogger("galpi").critical("uncaught", exc_info=(t, v, tb))


def selftest():
    """Fail loudly if the bundled engine is missing a module that a Claude call or a PDF needs."""
    import pymupdf  # noqa: F401
    from claude_agent_sdk import AssistantMessage, ClaudeAgentOptions, ResultMessage, StreamEvent, query  # noqa: F401
    from claude_agent_sdk._internal.transport.subprocess_cli import SubprocessCLITransport  # noqa: F401

    from .brain import ClaudeBrain
    from .feed import Feed  # noqa: F401
    from .figures import fetch  # noqa: F401
    from .progress import Progress  # noqa: F401
    from .refs import find_citations  # noqa: F401
    from .scholar import Scholar  # noqa: F401

    brain = ClaudeBrain(Path(os.environ.get("TEMP", "/tmp")) / "galpi-selftest")
    # the build machine has no Claude Code, so a stand-in path checks everything up to starting it
    brain._options("x" * 3000, "sonnet", {"type": "object"}, cli=sys.executable)
    print("selftest ok")


def main():
    ap = argparse.ArgumentParser(prog="galpi-engine")
    ap.add_argument("--port", type=int, default=0)
    ap.add_argument("--data", type=Path, default=default_data_dir())
    ap.add_argument("--fake", action="store_true", help="answer with canned text instead of calling Claude")
    ap.add_argument("--token", default=None)
    ap.add_argument("--selftest", action="store_true", help="import everything a Claude call needs, then exit")
    a = ap.parse_args()
    if a.selftest:
        selftest()
        return
    setup_logging(a.data)
    from .brain import find_cli

    logging.getLogger("galpi").info("engine starting, data=%s, claude=%s", a.data, find_cli())
    # The app owns this process: a console Ctrl+C or Ctrl+Break meant for Claude Code must not stop it.
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    if hasattr(signal, "SIGBREAK"):
        signal.signal(signal.SIGBREAK, signal.SIG_IGN)
    try:
        asyncio.run(run(a.port, a.data, a.fake, a.token))
    except BaseException:
        logging.getLogger("galpi").exception("engine stopped")
        raise
    logging.getLogger("galpi").info("engine stopped: the app closed it")


if __name__ == "__main__":
    main()
