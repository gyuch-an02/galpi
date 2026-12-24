"""Reading on the phone. When the person turns it on, the engine also listens on this PC's
Tailscale address, and only phones that were paired with a one-time code may use it.

The phone never gets the PC's own session token: each phone gets a token of its own, which the
PC keeps only as a hash and can revoke. Requests must come from a Tailscale address, and a phone
cannot sign in or out of Claude, read the engine log, change settings or open paths on the PC.
"""
from __future__ import annotations

import hashlib
import ipaddress
import json
import logging
import secrets
import socket
import subprocess
import time
from pathlib import Path

log = logging.getLogger("galpi.remote")

DEFAULT_PORT = 47900
CODE_MINUTES = 10
TAILNET = [ipaddress.ip_network("100.64.0.0/10"), ipaddress.ip_network("fd7a:115c:a1e0::/48")]


def on_tailnet(ip: str | None) -> bool:
    try:
        a = ipaddress.ip_address((ip or "").split("%")[0])
    except ValueError:
        return False
    if isinstance(a, ipaddress.IPv6Address) and a.ipv4_mapped:
        a = a.ipv4_mapped
    return any(a in n for n in TAILNET)


def _no_window() -> dict:
    import os

    return {"creationflags": 0x08000000} if os.name == "nt" else {}


def tailscale_ip() -> str | None:
    """This PC's Tailscale IPv4 address, or None when Tailscale is not running."""
    for exe in ("tailscale", r"C:\Program Files\Tailscale\tailscale.exe"):
        try:
            out = subprocess.run([exe, "ip", "-4"], capture_output=True, text=True, errors="replace", timeout=6, **_no_window()).stdout
        except (OSError, subprocess.SubprocessError):
            continue
        for ip in out.split():
            if on_tailnet(ip):
                return ip
    # no CLI on the PATH: the address this PC would use to reach Tailscale's own service address
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.connect(("100.100.100.100", 53))
            ip = s.getsockname()[0]
        finally:
            s.close()
        if on_tailnet(ip):
            return ip
    except OSError:
        pass
    return None


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class Remote:
    def __init__(self, data: Path, find_ip=tailscale_ip):
        self.path = data / "remote.json"
        self.find_ip = find_ip
        self.state = {"enabled": False, "port": DEFAULT_PORT, "devices": []}
        try:
            self.state.update(json.loads(self.path.read_text(encoding="utf-8")))
        except (OSError, ValueError):
            pass
        self.code: dict | None = None
        self.runner = None
        self.site = None
        self.address: str | None = None
        self.error: str | None = None
        self._seen_saved = 0.0

    # ---- what the PC's settings show ---------------------------------------------------
    def save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.state, ensure_ascii=False, indent=1), encoding="utf-8")
        tmp.replace(self.path)

    def status(self) -> dict:
        code = self.code if self.code and self.code["until"] > time.time() else None
        return {
            "enabled": bool(self.state["enabled"]),
            "listening": self.site is not None,
            "address": self.address,
            "port": int(self.state["port"]),
            "error": self.error,
            "pc": socket.gethostname(),
            "devices": [{k: d.get(k) for k in ("id", "name", "created", "lastSeen")} for d in self.state["devices"]],
            "code": code and {"code": code["code"], "until": code["until"]},
        }

    async def set_enabled(self, on: bool) -> dict:
        self.state["enabled"] = bool(on)
        self.save()
        if not on:
            self.code = None
        await self.apply()
        return self.status()

    def new_code(self) -> dict:
        """A one-time pairing code, good for 10 minutes, shown on the PC as a QR code."""
        if not self.state["enabled"]:
            raise ValueError("먼저 폰에서 접속을 켜 주세요.")
        self.code = {"code": secrets.token_urlsafe(9), "until": time.time() + CODE_MINUTES * 60, "misses": 0}
        return self.status()

    def revoke(self, device_id: str) -> dict:
        self.state["devices"] = [d for d in self.state["devices"] if d.get("id") != device_id]
        self.save()
        return self.status()

    # ---- what a phone does ---------------------------------------------------------------
    def pair(self, code: str, name: str) -> dict:
        c = self.code
        if not c or c["until"] < time.time():
            raise PermissionError("코드가 지났어요. PC의 갈피에서 새 코드를 띄워 주세요.")
        if not secrets.compare_digest(str(code or ""), c["code"]):
            c["misses"] += 1
            if c["misses"] >= 5:
                self.code = None
            raise PermissionError("코드가 맞지 않아요.")
        self.code = None  # one use only
        token = secrets.token_urlsafe(32)
        device = {
            "id": secrets.token_hex(4),
            "name": (str(name or "").strip() or "폰")[:40],
            "hash": _hash(token),
            "created": int(time.time()),
            "lastSeen": int(time.time()),
        }
        self.state["devices"].append(device)
        self.save()
        log.info("paired a phone: %s", device["name"])
        return {"token": token, "id": device["id"], "pc": socket.gethostname()}

    def device(self, token: str | None) -> dict | None:
        if not token:
            return None
        h = _hash(token)
        for d in self.state["devices"]:
            if secrets.compare_digest(d.get("hash", ""), h):
                now = time.time()
                d["lastSeen"] = int(now)
                if now - self._seen_saved > 300:
                    self._seen_saved = now
                    self.save()
                return d
        return None

    # ---- the second listener ----------------------------------------------------------------
    def attach(self, runner) -> None:
        self.runner = runner

    async def apply(self) -> None:
        """Start or stop listening on the Tailscale address to match the setting."""
        from aiohttp import web

        if not self.state["enabled"]:
            if self.site:
                await self.site.stop()
                self.site = None
            self.error = None
            return
        import asyncio

        # finding the address may run the Tailscale command: keep it off the event loop
        ip = await asyncio.get_running_loop().run_in_executor(None, self.find_ip)
        if self.site and ip == self.address:
            return
        if self.site:
            await self.site.stop()
            self.site = None
        self.address = ip
        if not ip:
            self.error = "Tailscale 주소를 찾지 못했어요. 이 PC에서 Tailscale을 켜고 로그인해 주세요."
            return
        if self.runner is None:
            self.error = None
            return
        try:
            site = web.TCPSite(self.runner, ip, int(self.state["port"]))
            await site.start()
        except OSError as e:
            self.error = f"{ip}:{self.state['port']}에서 기다리지 못했어요 ({e.strerror or e})."
            return
        self.site = site
        self.error = None
        log.info("listening for phones on %s:%s", ip, self.state["port"])


# What a paired phone may not do on the PC.
REMOTE_DENY = (
    ("*", "/auth/login"),
    ("*", "/auth/logout"),
    ("*", "/debug"),
    ("*", "/settings"),
    ("*", "/remote"),
    ("POST", "/papers/open"),
    ("POST", "/library/add"),
)


def remote_allowed(method: str, path: str) -> bool:
    for m, prefix in REMOTE_DENY:
        if (m == "*" or m == method) and (path == prefix or path.startswith(prefix + "/")):
            return False
    # moving a paper to another path on the PC
    if method == "PUT" and path.startswith("/library/") and path.endswith("/path"):
        return False
    return True
