"""Local HTTP API on 127.0.0.1 for the Galpi window. Every request must carry the
session token that the engine printed when it started, so no other program or web page
on the machine can use it."""
from __future__ import annotations

import asyncio
import json
import logging
import re
import secrets
from pathlib import Path

from aiohttp import web

from .brain import MODELS, BrainError
from .remote import on_tailnet, remote_allowed
from .scholar import ScholarError

log = logging.getLogger("galpi.server")


def log_tail(lines: int = 300) -> str:
    """The end of the engine log, for the app's copy-the-error-record button."""
    for h in logging.getLogger().handlers:
        path = getattr(h, "baseFilename", None)
        if path:
            try:
                with open(path, encoding="utf-8", errors="replace") as f:
                    return "".join(f.readlines()[-lines:])
            except OSError:
                return ""
    return ""


TOKEN_KEY = web.AppKey("token", str)

ALLOWED_ORIGINS = {
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "http://localhost:1420",
    "http://127.0.0.1:1420",
}


def is_remote(request: web.Request) -> bool:
    """Whether the request came in on the phone listener (any address but this PC's loopback)."""
    sock = request.transport.get_extra_info("sockname") if request.transport else None
    host = sock[0] if sock else "127.0.0.1"
    return host not in ("127.0.0.1", "::1")


def make_app(service, token: str | None = None, remote=None) -> web.Application:
    """`remote` (a remote.Remote) lets paired phones in on the Tailscale address; None keeps it local."""
    token = token or secrets.token_urlsafe(24)

    @web.middleware
    async def guard(request: web.Request, handler):
        origin = request.headers.get("Origin")
        cors = {}
        if origin in ALLOWED_ORIGINS:
            cors = {
                "Access-Control-Allow-Origin": origin,
                "Access-Control-Allow-Headers": "Content-Type, X-Galpi-Token",
                "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
                "Vary": "Origin",
            }
        if request.method == "OPTIONS":
            return web.Response(status=204, headers=cors)
        supplied = request.headers.get("X-Galpi-Token") or request.query.get("token")
        if remote is not None and is_remote(request):
            # a phone: only from a Tailscale address, only with its own token, only what a phone may do
            if not on_tailnet(request.remote):
                return web.json_response({"error": "forbidden"}, status=403, headers=cors)
            if request.path == "/pair" and request.method == "POST":
                try:
                    body = await request.json()
                    return web.json_response(remote.pair(body.get("code", ""), body.get("name", "")), headers=cors)
                except PermissionError as e:
                    return web.json_response({"error": str(e), "kind": "pair"}, status=403, headers=cors)
                except ValueError:
                    return web.json_response({"error": "요청이 잘못됐어요."}, status=400, headers=cors)
            if request.path != "/health":
                if remote.device(supplied) is None:
                    return web.json_response(
                        {"error": "이 폰은 PC와 연결이 끊겼어요. PC의 갈피에서 다시 짝지어 주세요.", "kind": "unpaired"}, status=403, headers=cors
                    )
                if not remote_allowed(request.method, request.path):
                    return web.json_response({"error": "폰에서는 할 수 없는 일이에요. PC에서 해 주세요.", "kind": "denied"}, status=403, headers=cors)
        elif request.path != "/health" and not secrets.compare_digest(supplied or "", token):
            return web.json_response({"error": "forbidden"}, status=403, headers=cors)
        try:
            resp = await handler(request)
        except BrainError as e:
            resp = web.json_response({"error": str(e), "kind": e.kind}, status=502)
        except ScholarError as e:
            resp = web.json_response({"error": str(e), "kind": e.kind}, status=502)
        except FileNotFoundError as e:
            resp = web.json_response({"error": f"파일을 찾을 수 없어요: {e}"}, status=404)
        except KeyError:
            resp = web.json_response({"error": "논문을 먼저 열어 주세요."}, status=404)
        except ValueError as e:
            resp = web.json_response({"error": str(e)}, status=400)
        except web.HTTPException:
            raise
        except Exception as e:  # noqa: BLE001  anything else still reaches the app as a readable error
            log.exception("%s %s failed", request.method, request.path)
            resp = web.json_response({"error": f"엔진 오류가 났어요 ({type(e).__name__}: {str(e)[:200]})", "kind": "engine"}, status=500)
        if isinstance(resp, web.StreamResponse) and not resp.prepared:
            resp.headers.update(cors)
        return resp

    app = web.Application(middlewares=[guard], client_max_size=4 * 1024 * 1024)
    app[TOKEN_KEY] = token
    r = app.router

    async def health(_):
        return web.json_response({"ok": True, "api": 1})

    # ---- phones: set up on the PC, used from the phone ---------------------------------------
    def need_remote():
        if remote is None:
            raise web.HTTPNotFound()
        return remote

    async def remote_status(_):
        return web.json_response(need_remote().status())

    async def remote_set(request):
        body = await request.json()
        return web.json_response(await need_remote().set_enabled(bool(body.get("enabled"))))

    async def remote_code(_):
        return web.json_response(need_remote().new_code())

    async def remote_revoke(request):
        return web.json_response(need_remote().revoke(request.match_info["id"]))

    async def pair_local(_):
        # pairing happens on the phone listener; on this PC there is nothing to pair
        raise web.HTTPNotFound()

    async def open_by_sha(request):
        """The phone opens a paper of the library by its hash; the PC knows where the file is."""
        sha = request.match_info["sha"]
        return web.json_response(service.open_paper(service.paper_path(sha)))

    async def debug_log(_):
        return web.json_response({"log": log_tail()})

    async def auth_status(_):
        st = await asyncio.get_running_loop().run_in_executor(None, service.brain.status)
        return web.json_response({**st, "models": MODELS})

    async def auth_login(request):
        body = await request.json() if request.can_read_body else {}
        return web.json_response(service.brain.login(console=bool(body.get("console"))))

    async def auth_cancel(_):
        return web.json_response(service.brain.cancel_login())

    async def auth_logout(_):
        r = await asyncio.get_running_loop().run_in_executor(None, service.brain.logout)
        return web.json_response(r)

    async def open_paper(request):
        body = await request.json()
        return web.json_response(service.open_paper(body["path"]))

    async def recent(_):
        return web.json_response({"papers": service.store.recent()})

    async def library(_):
        return web.json_response({"papers": service.library()})

    async def library_add(request):
        body = await request.json()
        folder = body.get("folder")
        res = await asyncio.get_running_loop().run_in_executor(
            None, service.add_papers, list(body.get("paths", [])), int(folder) if folder is not None else None
        )
        return web.json_response(res)

    async def library_move(request):
        body = await request.json()
        folder = body.get("folder")
        return web.json_response(service.move_papers(list(body.get("shas", [])), int(folder) if folder is not None else None))

    async def citations(request):
        return web.json_response(await service.citations(request.match_info["sha"]))

    async def refs(request):
        body = await request.json()
        return web.json_response(await service.resolve_refs(request.match_info["sha"], [int(n) for n in body.get("ns", [])]))

    async def ref_add(request):
        body = await request.json() if request.can_read_body else {}
        folder = body.get("folder")
        return web.json_response(
            await service.add_ref(request.match_info["sha"], int(request.match_info["n"]), int(folder) if folder is not None else None)
        )

    async def cite_explain(request):
        body = await request.json()
        res = await service.cite_explain(request.match_info["sha"], [int(n) for n in body.get("ns", [])], body.get("sid"), body.get("model") or "haiku")
        return web.json_response(res)

    async def s2key_get(_):
        return web.json_response({"set": bool(service.scholar and service.scholar.key())})

    async def s2key_put(request):
        body = await request.json()
        if service.scholar:
            service.scholar.set_key(body.get("key"))
        return web.json_response({"set": bool(service.scholar and service.scholar.key())})

    async def feed(_):
        service.feed.maybe_start()
        service.feed.maybe_tell()
        return web.json_response(service.feed.view())

    async def feed_build(request):
        body = await request.json() if request.can_read_body else {}
        started = service.feed.maybe_start(force=bool(body.get("force")))
        return web.json_response({"started": started, **service.feed.view()})

    async def feed_keywords(request):
        body = await request.json()
        return web.json_response({"keywords": service.feed.set_keywords(list(body.get("keywords", [])))})

    async def feed_action(request):
        body = await request.json()
        return web.json_response(await service.feed_action(request.match_info["pid"], body.get("action", "")))

    async def feed_figures(request):
        return web.json_response({"figures": await service.feed_figures(request.match_info["pid"])})

    async def feed_figure_file(request):
        name = request.match_info["name"]
        if not re.fullmatch(r"\d{2}\.(png|jpg|gif|webp)", name):
            raise web.HTTPNotFound()
        path = service.figure_dir(request.match_info["pid"]) / name
        if not path.exists():
            raise web.HTTPNotFound()
        return web.FileResponse(path, headers={"Cache-Control": "max-age=86400"})

    async def folders(_):
        return web.json_response({"folders": service.folders()})

    async def folder_create(request):
        body = await request.json()
        parent = body.get("parent")
        return web.json_response(service.create_folder(body.get("name", ""), int(parent) if parent is not None else None))

    async def folder_update(request):
        body = await request.json()
        kw = {}
        if "name" in body:
            kw["name"] = body["name"]
        if "parent" in body:
            kw["parent"] = int(body["parent"]) if body["parent"] is not None else None
        return web.json_response(service.update_folder(int(request.match_info["id"]), **kw))

    async def folder_delete(request):
        return web.json_response(service.delete_folder(int(request.match_info["id"])))

    async def library_remove(request):
        service.remove_paper(request.match_info["sha"])
        return web.json_response({"ok": True})

    async def library_relocate(request):
        body = await request.json()
        return web.json_response(service.relocate(request.match_info["sha"], body["path"]))

    async def paper_file(request):
        path = Path(service.paper_path(request.match_info["sha"]))
        return web.FileResponse(path, headers={"Content-Type": "application/pdf", "Cache-Control": "no-store"})

    async def analyze(request):
        body = await request.json() if request.can_read_body else {}
        res = await service.analyze(request.match_info["sha"], force=bool(body.get("force")), model=body.get("model") or "sonnet")
        return web.json_response(res)

    async def reading(request):
        body = await request.json()
        return web.json_response(service.set_reading(request.match_info["sha"], body["sid"], bool(body.get("heartbeat"))))

    async def today(_):
        return web.json_response(service.progress.summary())

    async def today_goal(request):
        body = await request.json()
        return web.json_response(service.progress.set_goal(body.get("kind", "section"), body.get("amount", 1), body.get("weekends", False)))

    async def today_pick(request):
        return web.json_response({"pick": service.progress.pick(reroll=True)})

    async def recap_seen(_):
        service.progress.recap_seen()
        return web.json_response({"ok": True})

    async def reviews(_):
        return web.json_response({"items": service.progress.reviews_due()})

    async def review_answer(request):
        body = await request.json()
        return web.json_response(service.progress.review_answer(body["sha"], int(body["qi"]), body["grade"]))

    async def quiz(request):
        body = await request.json()
        return web.json_response(await service.quiz(request.match_info["sha"], body["sec"]))

    async def quiz_answer(request):
        body = await request.json()
        return web.json_response(service.progress.on_quiz(request.match_info["sha"], body["sec"], bool(body.get("correct"))))

    async def guide(request):
        return web.json_response(await service.guide.make(request.match_info["sha"]))

    async def recap(request):
        body = await request.json()
        return web.json_response(await service.guide.recap(request.match_info["sha"], str(body.get("sid", ""))))

    async def finish_state(request):
        return web.json_response(service.finish.state(request.match_info["sha"]))

    async def finish_quiz(request):
        return web.json_response(await service.finish.quiz(request.match_info["sha"]))

    async def finish_answer(request):
        body = await request.json()
        return web.json_response(service.finish.answer(request.match_info["sha"], body.get("picks") or {}))

    async def finish_bookmark(request):
        body = await request.json()
        return web.json_response(service.finish.award(request.match_info["sha"], body.get("memo", "")))

    async def bookmarks(_):
        return web.json_response({"items": service.finish.bookmarks()})

    async def skim(request):
        body = await request.json()
        return web.json_response(service.progress.set_skimmed(request.match_info["sha"], bool(body.get("done", True))))

    async def chat(request):
        body = await request.json()
        resp = web.StreamResponse(headers={"Content-Type": "text/event-stream", "Cache-Control": "no-cache"})
        origin = request.headers.get("Origin")
        if origin in ALLOWED_ORIGINS:
            resp.headers["Access-Control-Allow-Origin"] = origin
            resp.headers["Vary"] = "Origin"
        await resp.prepare(request)
        try:
            async for ev in service.chat(request.match_info["sha"], body["question"], body.get("scope"), body.get("model") or "sonnet"):
                await resp.write(f"data: {json.dumps(ev, ensure_ascii=False)}\n\n".encode())
        except (ConnectionResetError, asyncio.CancelledError):
            raise
        except Exception as e:  # noqa: BLE001  the headers are sent: report the failure in the stream
            log.exception("chat failed")
            ev = {"type": "error", "kind": "engine", "message": f"엔진 오류가 났어요 ({type(e).__name__}: {str(e)[:200]})"}
            await resp.write(f"data: {json.dumps(ev, ensure_ascii=False)}\n\n".encode())
        await resp.write_eof()
        return resp

    async def get_notes(request):
        return web.json_response(service.notes(request.match_info["sha"]))

    async def put_notes(request):
        body = await request.json()
        return web.json_response(service.save_notes(request.match_info["sha"], body.get("notes")))

    async def note_ask(request):
        body = await request.json()
        return web.json_response(
            await service.note_ask(
                request.match_info["sha"], body.get("ids") or [], body.get("base") or "", body.get("thread") or [], body.get("question") or "", body.get("model") or "sonnet"
            )
        )

    async def object_ask(request):
        body = await request.json()
        m = request.match_info
        return web.json_response(
            await service.object_ask(m["sha"], m["kind"], m["n"], body.get("thread") or [], body.get("question") or "", body.get("model") or "sonnet")
        )

    async def clear_chat(request):
        service.clear_chat(request.match_info["sha"])
        return web.json_response({"ok": True})

    async def explain(request):
        body = await request.json()
        return web.json_response(await service.explain(request.match_info["sha"], body["ids"], body.get("model") or "sonnet"))

    async def define(request):
        body = await request.json()
        return web.json_response(await service.define(request.match_info["sha"], body["term"], body["id"]))

    async def explain_section(request):
        return web.json_response(await service.explain_section(request.match_info["sha"], request.match_info["sid"]))

    async def paper_figures(request):
        return web.json_response(await service.paper_figures(request.match_info["sha"]))

    async def explain_figure(request):
        return web.json_response(await service.explain_figure(request.match_info["sha"], request.match_info["n"]))

    async def related(request):
        force = request.query.get("refresh") == "1"
        return web.json_response(await service.related(request.match_info["sha"], force))

    async def related_add(request):
        body = await request.json()
        return web.json_response(await service.add_related(request.match_info["sha"], str(body.get("paperId") or "")))

    async def explain_table(request):
        return web.json_response(await service.explain_table(request.match_info["sha"], request.match_info["n"]))

    async def explain_equation(request):
        return web.json_response(await service.explain_equation(request.match_info["sha"], request.match_info["n"]))

    async def translations(request):
        return web.json_response(service.translations(request.match_info["sha"]))

    async def translate_all(request):
        return web.json_response(service.translate_all(request.match_info["sha"]))

    async def translate(request):
        body = await request.json()
        return web.json_response(await service.translate(request.match_info["sha"], body["ids"]))

    r.add_get("/health", health)
    r.add_get("/remote", remote_status)
    r.add_put("/remote", remote_set)
    r.add_post("/remote/code", remote_code)
    r.add_delete("/remote/devices/{id}", remote_revoke)
    r.add_post("/pair", pair_local)
    r.add_post("/papers/{sha}/open", open_by_sha)
    r.add_get("/debug/log", debug_log)
    r.add_get("/auth/status", auth_status)
    r.add_post("/auth/login", auth_login)
    r.add_post("/auth/login/cancel", auth_cancel)
    r.add_post("/auth/logout", auth_logout)
    r.add_post("/papers/open", open_paper)
    r.add_get("/papers/recent", recent)
    r.add_get("/library", library)
    r.add_post("/library/add", library_add)
    r.add_post("/library/move", library_move)
    r.add_get("/papers/{sha}/citations", citations)
    r.add_post("/papers/{sha}/refs", refs)
    r.add_post("/papers/{sha}/refs/{n}/add", ref_add)
    r.add_post("/papers/{sha}/cite-explain", cite_explain)
    r.add_get("/settings/s2key", s2key_get)
    r.add_put("/settings/s2key", s2key_put)
    r.add_get("/today", today)
    r.add_put("/today/goal", today_goal)
    r.add_post("/today/pick", today_pick)
    r.add_post("/today/recap-seen", recap_seen)
    r.add_get("/reviews", reviews)
    r.add_post("/reviews/answer", review_answer)
    r.add_post("/papers/{sha}/quiz", quiz)
    r.add_post("/papers/{sha}/quiz/answer", quiz_answer)
    r.add_post("/papers/{sha}/guide", guide)
    r.add_post("/papers/{sha}/recap", recap)
    r.add_get("/papers/{sha}/finish", finish_state)
    r.add_post("/papers/{sha}/finish/quiz", finish_quiz)
    r.add_post("/papers/{sha}/finish/answer", finish_answer)
    r.add_post("/papers/{sha}/finish/bookmark", finish_bookmark)
    r.add_get("/bookmarks", bookmarks)
    r.add_post("/papers/{sha}/skim", skim)
    r.add_get("/feed", feed)
    r.add_post("/feed/build", feed_build)
    r.add_put("/feed/keywords", feed_keywords)
    r.add_post("/feed/{pid}", feed_action)
    r.add_post("/feed/{pid}/figures", feed_figures)
    r.add_get("/feed/{pid}/figures/{name}", feed_figure_file)
    r.add_get("/folders", folders)
    r.add_post("/folders", folder_create)
    r.add_patch("/folders/{id}", folder_update)
    r.add_delete("/folders/{id}", folder_delete)
    r.add_delete("/library/{sha}", library_remove)
    r.add_put("/library/{sha}/path", library_relocate)
    r.add_get("/papers/{sha}/file", paper_file)
    r.add_post("/papers/{sha}/analyze", analyze)
    r.add_put("/papers/{sha}/reading", reading)
    r.add_post("/papers/{sha}/chat", chat)
    r.add_delete("/papers/{sha}/chat", clear_chat)
    r.add_get("/papers/{sha}/notes", get_notes)
    r.add_put("/papers/{sha}/notes", put_notes)
    r.add_post("/papers/{sha}/notes/ask", note_ask)
    r.add_post("/papers/{sha}/objects/{kind}/{n}/ask", object_ask)
    r.add_post("/papers/{sha}/explain", explain)
    r.add_post("/papers/{sha}/define", define)
    r.add_post("/papers/{sha}/translate", translate)
    r.add_get("/papers/{sha}/translate-all", translations)
    r.add_get("/papers/{sha}/figures", paper_figures)
    r.add_post("/papers/{sha}/sections/{sid}/explain", explain_section)
    r.add_post("/papers/{sha}/figures/{n}/explain", explain_figure)
    r.add_post("/papers/{sha}/tables/{n}/explain", explain_table)
    r.add_get("/papers/{sha}/related", related)
    r.add_post("/papers/{sha}/related/add", related_add)
    r.add_post("/papers/{sha}/equations/{n}/explain", explain_equation)
    r.add_post("/papers/{sha}/translate-all", translate_all)
    r.add_route("OPTIONS", "/{tail:.*}", health)
    return app
