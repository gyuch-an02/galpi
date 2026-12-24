"""The sign-in watcher, run against a stand-in for Claude Code that prints what Claude Code prints."""
import os
import stat
import time

import pytest

from galpi_engine import brain

FAKE_CLI = r"""#!/bin/sh
if [ "$1 $2" = "auth status" ]; then
  echo "A new version of Claude Code is available."
  if [ -f "$FAKE_DIR/signed-in" ]; then echo '{"loggedIn": true, "authMethod": "claude.ai", "email": "a@b.c"}'
  else echo '{"loggedIn": false, "authMethod": "none"}'; fi
  exit 0
fi
if [ "$1 $2" = "auth login" ]; then
  echo "Opening browser to sign in…"
  echo "If the browser didn't open, visit:"
  echo "https://claude.ai/oauth/authorize?z-abc"
  if [ "$FAKE_LOGIN" = "fail" ]; then
    echo "Paste code here if prompted > Couldn't log in: Request failed with status code 400"
    exit 1
  fi
  sleep 30
fi
"""


@pytest.fixture
def cli(tmp_path, monkeypatch):
    path = tmp_path / "claude"
    path.write_text(FAKE_CLI)
    path.chmod(path.stat().st_mode | stat.S_IEXEC)
    monkeypatch.setenv("FAKE_DIR", str(tmp_path))
    monkeypatch.setattr(brain, "find_cli", lambda: str(path))
    return path


def wait_for(fn, seconds=5.0):
    end = time.time() + seconds
    while time.time() < end:
        if fn():
            return True
        time.sleep(0.05)
    return False


def test_a_failed_sign_in_says_what_claude_code_said(cli, monkeypatch):
    monkeypatch.setenv("FAKE_LOGIN", "fail")
    s = brain.SignIn()
    s.start(str(cli))
    assert wait_for(lambda: s.state()["state"] == "failed")
    error = s.state()["error"]
    assert "Couldn't log in: Request failed with status code 400" in error
    assert "Claude Code 창에서 로그인" in error
    assert "http" not in error and "prompted" not in error


def test_a_second_click_keeps_the_sign_in_whose_page_is_open(cli):
    s = brain.SignIn()
    try:
        s.start(str(cli))
        first = s.proc
        assert s.state() == {"state": "waiting", "console": False}
        s.start(str(cli))
        assert s.proc is first and first.poll() is None
    finally:
        s.cancel()


def test_status_reads_the_answer_among_notices_and_ends_a_finished_wait(cli, tmp_path):
    b = brain.ClaudeBrain(tmp_path / "work")
    b.login()
    try:
        st = b.status()
        assert st["loggedIn"] is False and st["signin"]["state"] == "waiting"
        (tmp_path / "signed-in").write_text("")
        st = b.status()
        assert st["loggedIn"] is True and st["account"] == {"email": "a@b.c"}
        assert b.signin.proc is None
    finally:
        b.signin.cancel()


@pytest.mark.skipif(os.name == "nt", reason="the stand-in is a POSIX shell script")
def test_cancel_ends_the_waiting_sign_in(cli):
    s = brain.SignIn()
    s.start(str(cli))
    p = s.proc
    s.cancel()
    assert wait_for(lambda: p.poll() is not None)
    assert s.state() == {"state": "idle"}


@pytest.mark.parametrize("name", ["규찬", "김용락", "박민"])
def test_a_korean_user_folder_does_not_hide_the_sign_in(cli, monkeypatch, tmp_path, name):
    """`claude auth status` names the user's folder in UTF-8, while a Korean Windows reads by cp949."""
    cli.write_text(
        "#!/bin/sh\ncat <<'END'\n"
        '{"loggedIn": true, "authMethod": "claude.ai", "orgName": "안규찬의 조직", "configDirectory": "C:\\\\Users\\\\%s\\\\.claude"}' % name
        + "\nEND\n",
        encoding="utf-8",
    )
    real = brain.subprocess.run

    def korean_windows(*a, **kw):
        if kw.get("text"):
            kw["encoding"] = kw.get("encoding") or "cp949"
        return real(*a, **kw)

    monkeypatch.setattr(brain.subprocess, "run", korean_windows)
    s = brain.ClaudeBrain(tmp_path / "w").status()
    assert s["loggedIn"] and s["account"]["orgName"] == "안규찬의 조직", s
