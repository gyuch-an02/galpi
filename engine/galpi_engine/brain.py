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


def _no_window() -> dict:
    if os.name == "nt":
        return {"creationflags": 0x08000000}  # CREATE_NO_WINDOW
    return {}


class ClaudeBrain:
    def __init__(self, workdir: Path):
        self.workdir = workdir
        self.workdir.mkdir(parents=True, exist_ok=True)

    # account ----------------------------------------------------------------
    def status(self) -> dict:
        cli = find_cli()
        if not cli:
            return {"cli": None, "loggedIn": False, "reason": "npm_only" if npm_shim_only() else "missing_cli"}
        try:
            out = subprocess.run([cli, "auth", "status", "--json"], capture_output=True, text=True, timeout=20, **_no_window())
            data = json.loads(out.stdout or "{}")
        except Exception as e:  # noqa: BLE001
            return {"cli": cli, "loggedIn": False, "reason": f"status failed: {e}"}
        return {
            "cli": cli,
            "loggedIn": bool(data.get("loggedIn")),
            "authMethod": data.get("authMethod"),
            "reason": None if data.get("loggedIn") else "logged_out",
        }

    def login(self) -> dict:
        """Open Anthropic's own sign-in in a visible window; the user finishes it there."""
        cli = find_cli()
        if not cli:
            raise BrainError("Claude Code가 설치되어 있지 않아요.", "missing_cli")
        if os.name == "nt":
            subprocess.Popen([cli, "auth", "login", "--claudeai"], creationflags=0x00000010)  # CREATE_NEW_CONSOLE
        else:
            subprocess.Popen([cli, "auth", "login", "--claudeai"])
        return {"started": True}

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

    async def json(self, system: str, prompt: str, schema: dict, model: str = DEFAULT_MODEL) -> dict:
        from claude_agent_sdk import ResultMessage, query

        result = None
        error = None
        try:
            async for msg in query(prompt=prompt, options=self._options(system, model, schema)):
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

    def status(self) -> dict:
        return {"cli": "fake", "loggedIn": True, "authMethod": "fake", "reason": None}

    def login(self) -> dict:
        return {"started": True}

    async def json(self, system: str, prompt: str, schema: dict, model: str = DEFAULT_MODEL) -> dict:
        await asyncio.sleep(0.3)
        ids = re.findall(r"^\[(s\d{4})\] ", prompt, re.M)
        heads = re.findall(r"^\- (s\d{4}) ", prompt, re.M)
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
