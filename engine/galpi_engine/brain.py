"""The one place Galpi talks to Claude.

Claude runs through the Claude Code command-line program that the user signed in to with
their own Claude subscription (``claude auth login``, Anthropic's own sign-in page).
Galpi never sees, stores or passes on the user's credentials.
If Anthropic's terms for subscription use change, swapping this module for an API-key
backend is the only change needed.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from collections import deque
from pathlib import Path
from typing import AsyncIterator

log = logging.getLogger("galpi.brain")

MODELS = {"sonnet": "Sonnet", "opus": "Opus", "haiku": "Haiku"}
DEFAULT_MODEL = "sonnet"


class BrainError(Exception):
    def __init__(self, message: str, kind: str = "error"):
        super().__init__(message)
        self.kind = kind  # error | auth | missing_cli | rate_limit


def find_cli() -> str | None:
    """The Claude Code program to run. On Windows only a native claude.exe works:
    the Claude library refuses npm's claude.cmd shim because cmd.exe would re-parse its arguments."""
    env = os.environ.get("GALPI_CLAUDE_CLI")
    if env and Path(env).exists():
        return env
    home = Path.home()
    if os.name == "nt":
        for d in os.environ.get("PATH", "").split(os.pathsep):
            p = Path(d.strip('"')) / "claude.exe"
            if p.is_absolute() and p.exists():
                return str(p)
        local = Path(os.environ.get("LOCALAPPDATA", home / "AppData" / "Local"))
        candidates = [
            home / ".local" / "bin" / "claude.exe",
            home / ".claude" / "local" / "claude.exe",
            local / "Programs" / "claude" / "claude.exe",
            local / "Programs" / "Claude Code" / "claude.exe",
        ]
    else:
        found = shutil.which("claude")
        if found:
            return found
        candidates = [home / ".local" / "bin" / "claude", home / ".claude" / "local" / "claude"]
    for c in candidates:
        if c.exists():
            return str(c)
    # in development the SDK wheel ships its own copy
    try:
        import claude_agent_sdk

        bundled = Path(claude_agent_sdk.__file__).parent / "_bundled" / ("claude.exe" if os.name == "nt" else "claude")
        if bundled.exists():
            return str(bundled)
    except Exception:
        pass
    return None


def npm_shim_only() -> bool:
    """True when Claude Code is installed only through npm (claude.cmd), which Galpi cannot run on Windows."""
    return os.name == "nt" and find_cli() is None and bool(shutil.which("claude"))


# Claude Code writes UTF-8 whatever Windows' own code page is. Read by the code page (cp949 on a
# Korean PC), a Korean name in what it says, such as the user's folder, cannot be decoded.
UTF8 = {"text": True, "encoding": "utf-8", "errors": "replace"}


def _no_window() -> dict:
    if os.name == "nt":
        return {"creationflags": 0x08000000}  # CREATE_NO_WINDOW
    return {}


class SignIn:
    """Anthropic's sign-in, run by Claude Code.

    Claude Code opens the browser on Anthropic's sign-in page and finishes by itself when the page
    hands back to this PC (a localhost address that Claude Code listens on). Galpi only watches for
    it to end. Nothing typed for the sign-in passes through Galpi: when Anthropic's page shows a code
    to paste, the user signs in again in Claude Code's own window (``console``) and pastes it there.
    """

    TIMEOUT = 15 * 60

    def __init__(self):
        self.proc: subprocess.Popen | None = None
        self.console = False
        self.started = 0.0
        self.failed: str | None = None
        self.tail: deque[str] = deque(maxlen=8)

    def start(self, cli: str, console: bool = False) -> dict:
        p = self.proc
        if p and p.poll() is None and self.console == console and time.time() - self.started < self.TIMEOUT:
            # A second click must not end the sign-in whose page is already open in the browser.
            return self.state()
        self.cancel()
        self.failed = None
        self.tail.clear()
        self.console = console
        self.started = time.time()
        if console:
            flags = {"creationflags": 0x00000010} if os.name == "nt" else {}  # CREATE_NEW_CONSOLE
            self.proc = subprocess.Popen([cli, "auth", "login", "--claudeai"], **flags)
            return self.state()
        self.proc = subprocess.Popen(
            [cli, "auth", "login", "--claudeai"],
            # stdin stays an open pipe that Galpi never writes to
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            **_no_window(),
        )
        threading.Thread(target=self._read, args=(self.proc,), daemon=True).start()
        return self.state()

    def _read(self, proc: subprocess.Popen) -> None:
        """Keep Claude Code's last lines, so a failed sign-in can say why (page addresses left out)."""
        assert proc.stdout is not None
        for line in proc.stdout:
            if proc is not self.proc:
                continue
            text = line.split("prompted >", 1)[-1].strip()
            if text and "http" not in text:
                self.tail.append(text[:200])
                log.info("claude auth login: %s", text[:200])

    def _reason(self) -> str:
        if self.console:
            return "Claude Code 창에서 로그인을 마치지 못했어요. 다시 시도해 주세요."
        said = next((t for t in reversed(self.tail) if re.search(r"log in|login|error|fail", t, re.I)), None)
        base = "로그인을 마치지 못했어요. 다시 시도하거나 Claude Code 창에서 로그인해 주세요."
        return f"{base} (Claude Code: {said})" if said else base

    def state(self) -> dict:
        p = self.proc
        if not p:
            return {"state": "failed", "error": self.failed} if self.failed else {"state": "idle"}
        code = p.poll()
        if code is None:
            if time.time() - self.started > self.TIMEOUT:
                self.cancel()
                self.failed = "로그인을 15분 동안 마치지 않아 멈췄어요. 다시 시도해 주세요."
                return {"state": "failed", "error": self.failed}
            return {"state": "waiting", "console": self.console}
        if code == 0:
            return {"state": "done"}
        return {"state": "failed", "error": self.failed or self._reason()}

    def cancel(self) -> None:
        p, self.proc = self.proc, None
        if p and p.poll() is None:
            try:
                p.kill()
            except OSError:
                pass


class ClaudeBrain:
    def __init__(self, workdir: Path):
        self.workdir = workdir
        self.workdir.mkdir(parents=True, exist_ok=True)
        self.signin = SignIn()

    # account ----------------------------------------------------------------
    def status(self) -> dict:
        cli = find_cli()
        if not cli:
            return {"cli": None, "loggedIn": False, "reason": "npm_only" if npm_shim_only() else "missing_cli"}
        try:
            out = subprocess.run([cli, "auth", "status", "--json"], capture_output=True, timeout=20, **UTF8, **_no_window())
            raw = out.stdout or ""
            # Claude Code may print a notice around the JSON (an update, a warning); read the object itself.
            a, b = raw.find("{"), raw.rfind("}")
            data = json.loads(raw[a : b + 1]) if 0 <= a < b else {}
        except Exception as e:  # noqa: BLE001
            log.warning("claude auth status could not be read: %s", e)
            return {"cli": cli, "loggedIn": False, "reason": f"status failed: {e}", "signin": self.signin.state()}
        logged = bool(data.get("loggedIn"))
        if logged and self.signin.proc and not self.signin.console:
            self.signin.cancel()  # signed in; a sign-in still waiting (on a pasted code) is no longer needed
        account = {k: data[k] for k in ("email", "emailAddress", "accountEmail", "orgName", "organizationName", "subscriptionType") if data.get(k)}
        return {
            "cli": cli,
            "loggedIn": logged,
            "authMethod": data.get("authMethod"),
            "account": account,
            "reason": None if logged else "logged_out",
            "signin": self.signin.state(),
        }

    def login(self, console: bool = False) -> dict:
        """Start Anthropic's own sign-in; the user finishes it in the browser (or in Claude Code's window)."""
        cli = find_cli()
        if not cli:
            raise BrainError("Claude Code가 설치되어 있지 않아요.", "missing_cli")
        return self.signin.start(cli, console=console)

    def cancel_login(self) -> dict:
        self.signin.cancel()
        return {"state": "idle"}

    def logout(self) -> dict:
        """Sign out of Claude Code on this PC (Galpi has nothing of its own to forget)."""
        cli = find_cli()
        if not cli:
            raise BrainError("Claude Code가 설치되어 있지 않아요.", "missing_cli")
        self.signin.cancel()
        out = subprocess.run([cli, "auth", "logout"], capture_output=True, timeout=30, **UTF8, **_no_window())
        if out.returncode != 0:
            raise BrainError("로그아웃하지 못했어요. 잠시 뒤 다시 시도해 주세요.")
        return {"loggedOut": True}

    # calls --------------------------------------------------------------------
    def _options(self, system: str, model: str, schema: dict | None = None, stream: bool = False, cli: str | None = None):
        from claude_agent_sdk import ClaudeAgentOptions

        cli = cli or find_cli()
        if not cli:
            raise BrainError("Claude Code가 설치되어 있지 않아요.", "missing_cli")
        system_prompt: object = system
        if len(system) > 2000:
            d = self.workdir / "prompts"
            d.mkdir(parents=True, exist_ok=True)
            f = d / f"system-{hashlib.sha256(system.encode()).hexdigest()[:16]}.md"
            if not f.exists():
                f.write_text(system, encoding="utf-8")
            system_prompt = {"type": "file", "path": str(f)}
        kw = dict(
            system_prompt=system_prompt,
            stderr=lambda line: log.info("claude: %s", line.rstrip()),
            model=model or DEFAULT_MODEL,
            tools=[],
            allowed_tools=[],
            setting_sources=[],
            max_turns=3,
            cwd=str(self.workdir),
            cli_path=cli,
            include_partial_messages=stream,
            extra_args={"no-session-persistence": None},
        )
        if schema:
            kw["output_format"] = {"type": "json_schema", "schema": schema}
        return ClaudeAgentOptions(**kw)

    async def json(self, system: str, prompt: str, schema: dict, model: str = DEFAULT_MODEL, images: list[tuple[bytes, str]] | None = None) -> dict:
        from claude_agent_sdk import ResultMessage, query

        result = None
        error = None
        try:
            async for msg in query(prompt=_with_images(prompt, images) if images else prompt, options=self._options(system, model, schema)):
                if isinstance(msg, ResultMessage):
                    if msg.is_error:
                        error = _error_from(msg)
                        continue
                    result = msg.structured_output
                    if result is None and msg.result:
                        result = _loose_json(msg.result)
        except BrainError:
            raise
        except Exception as e:  # noqa: BLE001  the SDK's own errors
            raise _error_from_exc(e) from e
        except BaseExceptionGroup as e:  # noqa: F821  a task group that also held a cancellation
            raise _error_from_exc(e) from e
        if error:
            raise error
        if result is None:
            raise BrainError("Claude가 빈 답을 돌려줬어요.")
        return result

    async def stream(self, system: str, prompt: str, model: str = DEFAULT_MODEL) -> AsyncIterator[str]:
        from claude_agent_sdk import AssistantMessage, ResultMessage, StreamEvent, TextBlock, query

        got_delta = False
        error = None
        try:
            async for msg in query(prompt=prompt, options=self._options(system, model, stream=True)):
                if isinstance(msg, StreamEvent):
                    ev = msg.event or {}
                    if ev.get("type") == "content_block_delta":
                        d = ev.get("delta") or {}
                        if d.get("type") == "text_delta" and d.get("text"):
                            got_delta = True
                            yield d["text"]
                elif isinstance(msg, AssistantMessage) and not got_delta:
                    for b in msg.content:
                        if isinstance(b, TextBlock):
                            yield b.text
                elif isinstance(msg, ResultMessage) and msg.is_error:
                    error = _error_from(msg)
        except BrainError:
            raise
        except Exception as e:  # noqa: BLE001
            raise _error_from_exc(e) from e
        except BaseExceptionGroup as e:  # noqa: F821
            raise _error_from_exc(e) from e
        if error:
            raise error


async def _with_images(text: str, images: list[tuple[bytes, str]]):
    """One user turn holding pictures and then the text, for the SDK's streaming input."""
    import base64

    content: list[dict] = [
        {"type": "image", "source": {"type": "base64", "media_type": mt, "data": base64.b64encode(data).decode()}} for data, mt in images
    ]
    content.append({"type": "text", "text": text})
    yield {"type": "user", "message": {"role": "user", "content": content}, "parent_tool_use_id": None, "session_id": "default"}


def _error_from(msg) -> BrainError:
    text = " ".join(msg.errors or []) or (msg.result or "") or msg.subtype
    low = text.lower()
    if msg.api_error_status == 429 or "rate" in low and "limit" in low or "usage limit" in low:
        return BrainError("구독 사용량 한도에 닿았어요. 잠시 뒤 다시 시도해 주세요.", "rate_limit")
    if msg.api_error_status in (401, 403) or "login" in low or "auth" in low:
        return BrainError("Claude 로그인이 필요해요.", "auth")
    return BrainError(f"Claude 호출이 실패했어요: {text[:200]}")


def _error_from_exc(e: BaseException) -> BrainError:
    log.exception("Claude call failed", exc_info=e)
    text = f"{type(e).__name__}: {e}"
    low = text.lower()
    if "not found" in low and "cli" in low:
        return BrainError("Claude Code가 설치되어 있지 않아요.", "missing_cli")
    if "auth" in low or "sign in" in low or "signed in" in low or "login" in low or "401" in low:
        return BrainError("Claude 로그인이 필요해요.", "auth")
    if "429" in low or "rate limit" in low or "usage limit" in low:
        return BrainError("구독 사용량 한도에 닿았어요. 잠시 뒤 다시 시도해 주세요.", "rate_limit")
    return BrainError(f"Claude 호출이 실패했어요: {text[:200]}")


def _loose_json(text: str):
    m = re.search(r"\{.*\}", text, re.S)
    if not m:
        return None
    try:
        return json.loads(m.group(0))
    except json.JSONDecodeError:
        return None


def _fake_terms(prompt: str, body: list[str]) -> list[dict]:
    """Pick a few long words from body sentences so term marks show up in example mode."""
    lines = dict(re.findall(r"^\[(s\d{4})\] (.*)$", prompt, re.M))
    out, seen = [], set()
    for i in body:
        words = [w for w in re.findall(r"[A-Za-z]{10,}", lines.get(i, "")) if w.lower() not in seen]
        if words:
            w = max(words, key=len)
            seen.add(w.lower())
            out.append({"term": w, "id": i, "definition": f"예시 모드의 용어 설명이에요. Claude에 연결하면 '{w}'의 짧은 정의가 나와요."})
        if len(out) == 3:
            break
    return out


class FakeBrain:
    """Canned answers for development and screenshots, so the app can run without Claude."""

    def __init__(self, workdir: Path):
        self.workdir = workdir

    logged_in = os.environ.get("GALPI_FAKE_LOGGED_OUT") != "1"
    # GALPI_FAKE_SIGNIN=stuck: a sign-in in the browser never comes back; only Claude Code's window finishes
    _stuck = os.environ.get("GALPI_FAKE_SIGNIN") == "stuck"
    _signin_at = 0.0
    _console = False

    def status(self) -> dict:
        finishes = FakeBrain._console or not FakeBrain._stuck
        if not self.logged_in and self._signin_at and finishes and time.time() - self._signin_at > 3:
            FakeBrain.logged_in = True
            FakeBrain._signin_at = 0.0
        if self.logged_in:
            return {"cli": "fake", "loggedIn": True, "authMethod": "claude.ai", "account": {"email": "you@example.com"}, "reason": None, "signin": {"state": "idle"}}
        waiting = {"state": "waiting", "console": FakeBrain._console} if self._signin_at else {"state": "idle"}
        return {"cli": "fake", "loggedIn": False, "authMethod": "none", "account": {}, "reason": "logged_out", "signin": waiting}

    def login(self, console: bool = False) -> dict:
        FakeBrain._signin_at = time.time()
        FakeBrain._console = console
        return {"state": "waiting", "console": console}

    def cancel_login(self) -> dict:
        FakeBrain._signin_at = 0.0
        return {"state": "idle"}

    def logout(self) -> dict:
        FakeBrain.logged_in = False
        return {"loggedOut": True}

    async def json(self, system: str, prompt: str, schema: dict, model: str = DEFAULT_MODEL, images: list[tuple[bytes, str]] | None = None) -> dict:
        await asyncio.sleep(0.3)
        if '"watch"' in json.dumps(schema):
            await asyncio.sleep(0.6)
            sids = re.findall(r"^\[(s\d{4})\] ", prompt, re.M)
            return {
                "role": "예시 모드예요. Claude에 연결하면 이 절이 논문의 논증에서 맡은 일이 여기에 나와요.",
                "points": [
                    {"text": "예시 요점: 이 절에서 가져갈 첫 번째 내용이에요.", "ids": sids[:1]},
                    {"text": "예시 요점: 두 번째 내용이 여기에 나와요.", "ids": sids[2:3]},
                    {"text": "예시 요점: 세 번째 내용이에요.", "ids": sids[-1:]},
                ],
                "watch": "예시: 읽으면서 눈여겨볼 곳이 여기에 나와요.",
            }
        if list((schema.get("properties") or {}).keys()) == ["answer"]:
            await asyncio.sleep(0.6)
            sid = re.findall(r"\[(s\d{4})\] ", prompt, re.M)[:1]
            return {"answer": f"예시 모드의 답이에요. Claude에 연결하면 그림을 다시 보고 이 질문에 답해요. (그림 {len(images or [])}장을 받았어요.)" + "".join(f" [{i}]" for i in sid)}
        if '"symbols"' in json.dumps(schema):
            await asyncio.sleep(0.9)
            sid = re.findall(r"^\[(s\d{4})\] ", prompt, re.M)[:1]
            return {
                "what": f"예시 모드예요. Claude에 연결하면 이 식이 무엇을 계산하는지 여기에 나와요. (그림 {len(images or [])}장을 받았어요.)",
                "symbols": [
                    {"symbol": "x", "meaning": "예시: 입력을 나타내는 기호의 뜻이 여기에 나와요."},
                    {"symbol": "W_q", "meaning": "예시: 학습되는 가중치 행렬처럼 기호마다 한 줄씩 나와요."},
                    {"symbol": "d_k", "meaning": "예시: 논문에 정의가 없으면 없다고 알려 줘요."},
                ],
                "read": "예시 설명: 식의 각 부분이 하는 일과 왜 이런 꼴인지가 여기에 나와요." + "".join(f" [{i}]" for i in sid),
                "role": "예시 설명: 논문에서 이 식을 어디에 쓰는지가 여기에 나와요.",
            }
        if '"finding"' in json.dumps(schema) and "stories" not in schema.get("properties", {}):
            await asyncio.sleep(0.9)
            return {
                "what": f"예시 모드예요. Claude에 연결하면 {'이 표가' if 'Table' in prompt[:40] else '이 그림이'} 무엇을 비교하는지 여기에 나와요. (그림 {len(images or [])}장을 받았어요.)",
                "read": "예시 설명: 축과 색, 기호가 무엇을 뜻하는지 여기에 나와요.",
                "finding": "예시 설명: 이 그림이 뒷받침하는 핵심 결과가 여기에 나와요." + "".join(f" [{i}]" for i in re.findall(r"^\[(s\d{4})\] ", prompt, re.M)[:1]),
                "caveat": "예시 설명: 읽을 때 조심할 점이 여기에 나와요.",
            }
        ids = re.findall(r"^\[(s\d{4})\] ", prompt, re.M)
        heads = re.findall(r"^\- (s\d{4}) ", prompt, re.M)
        keys = list((schema.get("properties") or {}).keys())
        if keys == ["stories"]:
            pids = re.findall(r"^(P\d+)\. ", prompt, re.M)
            covers = ["(예시) 다들 큰 모델이 답이라고 했는데, 정말 그럴까요?", "(예시) 절반만 배웠는데 더 잘 맞혔어요", "(예시) 아무도 의심하지 않던 가정을 뒤집었어요"]
            return {
                "stories": [
                    {
                        "id": c,
                        "cover": covers[n % 3],
                        "problem": {"head": "작은 팀은 비교조차 못 했어요", "text": "(예시) 지금까지의 증거는 대부분 자원이 넉넉한 환경에서 나왔어요. 작은 데이터에서는 어떤지 알 수 없었죠."},
                        "approach": {"head": "같은 조건에서 나란히 세웠어요", "text": "(예시) 세 구조를 같은 데이터와 같은 크기로 학습시켜 차이만 남겼어요."},
                        "finding": {"head": "차이는 생각보다 작았어요", "text": "(예시) 실제 결과가 한두 문장으로 여기에 나와요. Claude에 연결하면 초록의 숫자도 함께 보여 줘요."},
                        "approach_figure": 0,
                        "finding_figure": 1,
                    }
                    for n, c in enumerate(pids)
                ]
            }
        if keys == ["story", "next"]:
            return {"story": "예시 모드의 지난 이야기예요. Claude에 연결하면 지난번까지 읽은 내용이 두세 문장으로 여기에 나와요.", "next": "이제부터는 다음 내용이 이어져요."}
        if keys == ["cards", "predict"]:
            body = ids[len(ids) // 40 :]
            step = max(1, len(body) // 14)
            says = [
                "연구자들은 이렇게 생각했어요. 꼭 이렇게 복잡해야 할까? 거기서 이 연구가 시작돼요.",
                "여기부터는 방법 얘기예요. 처음엔 큰 흐름만 잡고 넘어가도 괜찮아요.",
                "아, 이 부분은 중요해요! 뒤에 나오는 결과가 전부 이 설정 위에 서 있거든요.",
                "앞에서 던진 그 질문 기억나세요?" + (f" [{body[0]}]" if body else "") + " 여기가 그 답이에요.",
            ]
            cards = [
                {"id": sid, "part": ["question", "method", "method", "result", "other"][min(4, i * 5 // 13)], "text": f"(예시) {says[i % 4]}"}
                for i, sid in enumerate(body[::step][:13])
            ]
            return {
                "cards": cards,
                "predict": {
                    "before": body[len(body) // 2 + 1] if body else "",
                    "question": "(예시) 기존 방법과 견주면 어떤 결과가 나왔을 것 같아요?",
                    "options": ["더 좋아졌다", "비슷했다", "오히려 나빠졌다"],
                    "answer": 0,
                    "result": body[len(body) * 2 // 3] if body else "",
                    "reveal": "실제로는 더 좋아졌어요. 예시 모드의 풀이예요.",
                },
            }
        if keys == ["questions"]:
            sids = re.findall(r"^\[(s\d{4})\] ", prompt, re.M)
            topics = ["이 논문이 풀려는 문제", "이 논문의 방법", "이 논문의 주요 결과", "결과를 보인 실험", "이 논문의 한계"]
            return {
                "questions": [
                    {
                        "question": f"(예시) {t}로 가장 알맞은 것은?",
                        "options": [f"(예시) {'맞는' if j == i % 4 else '틀린'} 보기 {j + 1}" for j in range(4)],
                        "answer": i % 4,
                        "explanation": "예시 모드의 해설이에요. Claude에 연결하면 왜 이 답이 맞는지 한두 문장으로 나와요.",
                        "evidence": sids[i * 7 : i * 7 + 1],
                    }
                    for i, t in enumerate(topics)
                ]
            }
        if '"options"' in json.dumps(schema):
            sids = re.findall(r"^\[(s\d{4})\] ", prompt, re.M)
            return {
                "question": "(예시) 이 절의 핵심은 무엇일까요?",
                "options": ["(예시) 맞는 보기예요", "(예시) 틀린 보기 하나", "(예시) 틀린 보기 둘", "(예시) 틀린 보기 셋"],
                "answer": 0,
                "explanation": "예시 모드의 해설이에요. Claude에 연결하면 왜 이 답이 맞는지 두 문장으로 나와요.",
                "evidence": sids[:1],
            }
        if '"picks"' in json.dumps(schema):
            cids = re.findall(r"^(C\d+)\. ", prompt, re.M)
            return {
                "profile": "예시 모드예요. Claude에 연결하면 라이브러리와 키워드로 추정한 관심사가 이 자리에 두세 문장으로 나와요.",
                "picks": [
                    {"id": c, "hook": f"(예시) {c} 논문이 무엇을 했는지 한 문장으로 여기에 나와요.", "reason": "(예시) 라이브러리의 어떤 논문과 이어지는지가 여기에 나와요.", "topic": "예시 주제", "explore": n % 5 == 4}
                    for n, c in enumerate(cids[:10])
                ],
            }
        if '"ko"' in json.dumps(schema):
            return {"items": [{"id": i, "ko": f"(번역 예시) {i} 문장의 한국어 번역이에요."} for i in ids]}
        body = [i for i in ids if i not in heads]
        facets = ["result", "method", "novelty", "limitation"]
        hl = [{"id": i, "facet": facets[n % 4], "level": 1 + (n % 3)} for n, i in enumerate(body[3::5])]
        return {
            "core_claim": "예시 모드예요. Claude에 연결하면 이 자리에 논문의 핵심 주장이 한 문장으로 나와요.",
            "summary": {
                "problem": "예시 요약: 이 논문이 해결하려는 문제가 여기에 나와요.",
                "method": "예시 요약: 어떤 방법을 썼는지가 여기에 나와요.",
                "findings": "예시 요약: 무엇을 찾았는지가 여기에 나와요.",
                "limits": "예시 요약: 어디까지 믿을 수 있는지가 여기에 나와요.",
            },
            "sections": [{"id": h, "gist": "이 절의 핵심 한 줄", "summary": "이 절의 요약이 두세 문장으로 나와요."} for h in heads],
            "questions": [
                {"question": "이 논문이 메우려는 빈틈은 무엇일까?", "answer_ids": body[1:2]},
                {"question": "핵심 방법은 어떻게 작동할까?", "answer_ids": body[len(body) // 2: len(body) // 2 + 1]},
                {"question": "결과는 얼마나 믿을 만할까?", "answer_ids": body[-3:-2]},
            ],
            "highlights": hl,
            "terms": _fake_terms(prompt, body),
        }

    async def stream(self, system: str, prompt: str, model: str = DEFAULT_MODEL) -> AsyncIterator[str]:
        ids = re.findall(r"\[(s\d{4})\]", system)
        a, b = (ids[10] if len(ids) > 10 else "s0001"), (ids[12] if len(ids) > 12 else "s0002")
        if "<followups>" not in system:
            # sentence tools (plain language, term definitions) answer in plain text
            text = "예시 모드의 풀이예요. Claude에 연결하면 고른 문장을 쉬운 말로 풀어 쓴 설명이 이 자리에 나와요."
            for i in range(0, len(text), 12):
                await asyncio.sleep(0.02)
                yield text[i : i + 12]
            return
        text = (
            f"예시 모드의 답이에요. 실제로는 Claude가 논문 문장을 근거로 답하고, 근거 문장 번호를 이렇게 붙여요 [{a}]. "
            f"번호를 누르면 그 문장으로 넘어가요 [{b}].\n\n"
            "<followups>\n이 방법의 한계는 뭐야?\n비슷한 선행 연구는?\n결과를 한 줄로 줄이면?\n</followups>"
        )
        for i in range(0, len(text), 12):
            await asyncio.sleep(0.02)
            yield text[i : i + 12]
