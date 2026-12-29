"""Client-side account adapter. Keep credentials and cloud keys outside the WebView."""
from __future__ import annotations

import hashlib
import json
import os
import secrets
import threading
import time
import urllib.parse
import urllib.request
from pathlib import Path

import urllib3
from fastapi import Body, Depends, HTTPException, Request, APIRouter

from . import __version__
from .shelf_sync import ShelfReplica
from .jm_session import SessionRecovery, expired, session_key


def account_pool(url):
    # Reuse TCP/TLS connections without carrying cookies or auth between requests.
    proxy = urllib.request.getproxies().get(url.scheme)
    options = dict(maxsize=4, cert_reqs="CERT_REQUIRED", timeout=urllib3.Timeout(connect=5, read=14))
    if proxy and url.hostname not in {"localhost", "127.0.0.1", "::1"} and not urllib.request.proxy_bypass(url.hostname):
        return urllib3.ProxyManager(proxy, **options)
    return urllib3.PoolManager(**options)


def install_main_account(app, data_root: Path, protect, unprotect, device_name: str, database, provider):
    endpoint = os.getenv("JMSHELF_ACCOUNT_URL", "https://apps.usotsuki-kaze.com/jmshelf-api").rstrip("/")
    url = urllib.parse.urlsplit(endpoint)
    loopback = url.hostname in {"localhost", "127.0.0.1", "::1"}
    enabled = bool(url.hostname and not url.username and not url.query and not url.fragment
                   and (url.scheme == "https" or (loopback and url.scheme == "http")))
    file = data_root / "main-account.dat"
    lock = threading.RLock()
    pool = account_pool(url) if enabled else None
    current = {}
    binding_checked = 0
    pending = None

    def read(path):
        try:
            return json.loads(unprotect(path.read_bytes()))
        except (ValueError, OSError, RuntimeError):
            return {}

    def save(path, value):
        temp = path.with_suffix(".tmp")
        try:
            temp.write_bytes(protect(json.dumps(value, ensure_ascii=False).encode()))
            if read(temp) != value:
                raise OSError("本机加密存储校验失败")
            temp.replace(path)
        finally:
            temp.unlink(missing_ok=True)

    if enabled and file.is_file():
        saved = read(file)
        if saved.get("endpoint") == endpoint and saved.get("profile", {}).get("email"):
            current = saved

    def guard(request: Request):
        origin = request.headers.get("origin")
        if request.headers.get("x-jmshelf-request") != "1" or request.headers.get("sec-fetch-site") == "cross-site":
            raise HTTPException(403, "请求来源无效")
        if origin and urllib.parse.urlsplit(origin).netloc != request.url.netloc:
            raise HTTPException(403, "请求来源无效")
        if not enabled:
            raise HTTPException(503, "账号服务尚未配置")

    router = APIRouter(prefix="/api/account/main", dependencies=[Depends(guard)])

    def remote(path, method="GET", body=None, claim=None, token=None):
        headers = {
            "Accept": "application/json",
            "User-Agent": f"JmShelf/{__version__} {device_name}",
        }
        data = None if body is None else json.dumps(body).encode()
        if data is not None:
            headers["Content-Type"] = "application/json"
        if claim:
            headers["X-JmShelf-Claim"] = claim
        if token:
            headers["Authorization"] = "Bearer " + token
        try:
            response = pool.request(method, endpoint + path, body=data, headers=headers,
                                    redirect=False, retries=False)
            if 200 <= response.status < 300:
                return json.loads(response.data)
            try:
                error = json.loads(response.data[:8192])
            except ValueError:
                error = None
            message = error.get("detail") if isinstance(error, dict) else None
            if response.status == 403 and isinstance(error, dict) and (
                str(error.get("error_code")) == "1010" or error.get("error_name") == "browser_signature_banned"
            ):
                message = "账号请求被 Cloudflare 拦截（1010）"
                ray = response.headers.get("CF-Ray", "")
                if ray:
                    message += f"。联系维护者时请提供 Ray ID {ray}"
            raise HTTPException(response.status if 400 <= response.status < 500 else 502,
                                message if isinstance(message, str) else "账号服务返回异常") from None
        except (OSError, ValueError, urllib3.exceptions.HTTPError):
            raise HTTPException(503, "暂时无法连接账号服务") from None

    def authorized(path, method="GET", body=None, claim=None):
        if not current:
            raise HTTPException(401, "请先登录 JmShelf")
        return remote(path, method, body, claim, current["token"])

    def uid():
        if not current:
            raise HTTPException(401, "请先登录 JmShelf")
        return current["profile"]["id"]

    def local_file():
        key = hashlib.sha256((endpoint + uid()).encode()).hexdigest()
        return data_root / ("account-" + key + ".dat")

    def local():
        return read(local_file())

    def persist(value):
        current.update(value, endpoint=endpoint)
        try:
            save(file, current)
        except OSError:
            file.unlink(missing_ok=True)
            return False
        return True

    def snapshot():
        prefs = local() if current else {}
        return {"available": enabled, "profile": current.get("profile"),
                "linked": prefs.get("jm", {}).get("username"), "sync": bool(prefs.get("key")),
                "needsLogin": bool(current.get("binding") and (not prefs.get("jm") or prefs.get("paused")))}

    def cancel_pending():
        nonlocal pending
        request, pending = pending, None
        if request:
            try:
                authorized("/v1/challenges/" + request["code"], "DELETE", claim=request["claim"])
            except HTTPException:
                pass

    def active_jm():
        if isinstance(provider, SessionRecovery):
            key = session_key(provider.credentials.load())
            return key[0] if key else ""
        return provider.auth_status().get("username")

    def logout_linked(credentials):
        if credentials and active_jm() == credentials["username"]:
            provider.logout()

    def disconnect():
        nonlocal binding_checked
        binding_checked = 0
        report("idle")
        if current:
            logout_linked(local().get("jm"))
        current.clear()
        file.unlink(missing_ok=True)

    @app.get("/api/account/main")
    def main_account(request: Request, refresh: bool = False):
        with lock:
            if not enabled:
                return snapshot()
            guard(request)
            if refresh and current:
                try:
                    result = authorized("/v1/me")
                    if result["profile"] != current["profile"]:
                        persist(result)
                except HTTPException as exc:
                    if exc.status_code == 401:
                        disconnect()
                    else:
                        return {**snapshot(), "offline": True}
            return snapshot()

    @router.post("/email")
    def email(payload: dict = Body(...)):
        return remote("/v1/email/code", "POST", payload)

    @router.post("")
    def login(payload: dict = Body(...)):
        nonlocal binding_checked
        with lock:
            if current:
                raise HTTPException(409, "请先退出当前账号")
            route = "/v1/email/verify" if payload.get("purpose") else "/v1/sessions"
            result = remote(route, "POST", payload)
            binding_checked = time.monotonic() if "binding" in result else 0
            remembered = persist(result)
            return {**snapshot(), "remembered": remembered}

    @router.post("/challenge")
    def start():
        nonlocal pending
        with lock:
            cancel_pending()
            result = authorized("/v1/challenges", "POST", {"purpose": "bind", "device": device_name})
            pending = {**result, "id": secrets.token_hex(16)}
            return {k: v for k, v in pending.items() if k != "claim"}

    @router.get("/challenge/{request_id}")
    def status(request_id: str):
        nonlocal pending
        with lock:
            if not pending or request_id != pending["id"]:
                raise HTTPException(404, "验证已失效")
            path = "/v1/challenges/" + pending["code"]
            state = authorized(path, claim=pending["claim"])
            if not state["confirmed"]:
                return state
            result = authorized(path + "/redeem", "POST", claim=pending["claim"])
            pending = None
            persist(result)
            return {**state, **snapshot()}

    @router.delete("/challenge/{request_id}")
    def cancel(request_id: str):
        with lock:
            if pending and request_id == pending["id"]:
                cancel_pending()
        return {"cancelled": True}

    @router.delete("/qq")
    def unlink():
        with lock:
            cancel_pending()
            persist(authorized("/v1/me/qq", "DELETE"))
            return snapshot()

    @router.delete("")
    def logout():
        with lock:
            cancel_pending()
            token = current.get("token")
            disconnect()
            if token:
                try:
                    remote("/v1/sessions/current", "DELETE", token=token)
                except HTTPException:
                    return {"signedOut": True, "serverRevoked": False}
        return {"signedOut": True, "serverRevoked": True}

    def handle(name):
        return hashlib.sha256((uid() + "/" + name.casefold()).encode()).hexdigest()

    def shelf_request(path, method="GET", body=None):
        nonlocal binding_checked
        if method == "GET":
            path += "&layout=2"
        info = authorized(path, method, body)
        if "binding" in info:
            current["binding"] = info["binding"]
            binding_checked = time.monotonic()
        return info

    def subscription():
        return shelf_request("/v1/shelf?after=9223372036854775807")

    @router.post("/jm")
    def bind_jm(payload: dict = Body(...)):
        with lock:
            link = subscription()["binding"]
            username = str(payload.get("username") or "").strip()
            password = str(payload.get("password") or "")
            previous = provider.credentials.load()
            if not username or not password:
                raise HTTPException(400, "请填写 JM 账号和密码")
            try:
                result = provider.login(username, password)
                account_name = result["username"]
                new_link = handle(account_name)
                if link and link != new_link:
                    raise HTTPException(409, "已关联其他 JM 账号，请先解除绑定")
                prefs = local()
                prefs["jm"] = {"username": account_name, "password": password}
                prefs["paused"] = False
                path = local_file()
                before = read(path)
                save(path, prefs)
                try:
                    authorized("/v1/me/jm", "PUT", {"previous": link or "", "handle": new_link})
                    current["binding"] = new_link
                except Exception:
                    save(path, before)
                    raise
            except Exception as exc:
                if previous:
                    provider.credentials.save(previous)
                    provider.invalidate_cache()
                else:
                    provider.logout()
                if isinstance(exc, HTTPException):
                    raise
                raise HTTPException(400, "JM 验证或本机凭据保存失败") from None
            return snapshot()

    @router.delete("/jm")
    def unbind():
        with lock:
            link = subscription()["binding"]
            if link:
                authorized("/v1/me/jm", "PUT", {"previous": link, "handle": ""})
                current["binding"] = None
            prefs = local()
            logout_linked(prefs.pop("jm", None))
            save(local_file(), prefs)
            return snapshot()

    def provider_disconnect():
        with lock:
            if current:
                prefs = local()
                if prefs.get("jm"):
                    prefs["paused"] = True
                    save(local_file(), prefs)
            return provider.logout()

    @router.post("/resume")
    def resume(reuse_binding: bool = False):
        with lock:
            link = (current.get("binding") if reuse_binding and binding_checked and time.monotonic() - binding_checked < 5
                    else subscription()["binding"])
            prefs = local()
            credentials = prefs.get("jm")
            if credentials and handle(credentials["username"]) != link:
                prefs.pop("jm")
                save(local_file(), prefs)
                logout_linked(credentials)
                credentials = None
            if not credentials or prefs.get("paused"):
                return {**snapshot(), "needsLogin": bool(link)}
            username = active_jm()
            if username and username != credentials["username"]:
                return {**snapshot(), "needsLogin": True}
            if username == credentials["username"]:
                try:
                    if isinstance(provider, SessionRecovery):
                        provider.ensure_session(session_key(provider.credentials.load()), password=credentials["password"])
                    else:
                        provider._new_query_client().favorite_folder(
                            page=1, folder_id="0", username=credentials["username"])
                    return snapshot()
                except Exception as exc:
                    if isinstance(provider, SessionRecovery) and isinstance(exc, ValueError):
                        raise HTTPException(409, str(exc)) from None
                    if not expired(exc):
                        # A timeout must not trigger a password submission.
                        return {**snapshot(), "jmOffline": True}
            try:
                provider.login(credentials["username"], credentials["password"])
            except Exception:
                raise HTTPException(409, "JM 续登失败，请重新连接") from None
            return snapshot()

    replica = ShelfReplica(database, provider)

    # Status must stay readable while the account lock is held by network I/O.
    progress = {"phase": "idle"}

    def report(phase, done=0, total=0):
        nonlocal progress
        progress = {"phase": phase, "done": done, "total": total}

    @router.get("/sync/status")
    def sync_status():
        return progress

    @router.get("/sync/details")
    def sync_details():
        return replica.details_status()

    @router.post("/sync")
    def sync(payload: dict = Body(default_factory=dict)):
        with lock:
            prefs = local()
            if payload.get("disable"):
                prefs.pop("key", None)
                save(local_file(), prefs)
                report("idle")
                return snapshot()
            report("connect")
            try:
                key = prefs.get("key")
                first = None
                if not key:
                    if not payload.get("enable"):
                        raise HTTPException(409, "请先开启书架同步")
                    supplied = str(payload.get("key") or "").strip()
                    key = supplied or secrets.token_urlsafe(32)
                    first = replica.enable(uid(), key, shelf_request, generated=not supplied)
                    prefs["key"] = key
                    save(local_file(), prefs)
                result = replica.run(uid(), key, shelf_request, first=first, progress=report,
                                     push_first=bool(payload.get("changed")) and first is None)
                report("complete")
                return {**result, **snapshot()}
            except Exception:
                report("failed")
                raise

    @router.get("/key")
    def show_key():
        with lock:
            return {"key": local().get("key", "")}

    def maintain_sessions():
        # One pass for a minimized window or a suspended WebView. Never sign a
        # logged-out user back in. A delayed 401 must not revoke a newer token.
        with lock:
            token = current.get("token") if enabled else None
        if token:
            try:
                remote("/v1/me", token=token)
            except HTTPException as exc:
                if exc.status_code == 401:
                    with lock:
                        if current.get("token") == token:
                            disconnect()
        provider.keep_alive()

    wake = threading.Event()
    app.state.wake_keepalive = wake.set

    def start_keepalive():
        stop = threading.Event()

        def run():
            # A status read on foregrounding wakes a sleep-delayed timer.
            due = time.time() + (5 if device_name == "Android" else 300)
            while not stop.is_set():
                wake.wait(max(0, min(300, due - time.time())))
                wake.clear()
                if stop.is_set():
                    return
                if 0 < due - time.time() <= 300:
                    continue
                try:
                    maintain_sessions()
                except Exception:
                    # Keep local credentials on transport or keystore failure.
                    pass
                due = time.time() + 300

        worker = threading.Thread(target=run, name="account-keepalive", daemon=True)
        worker.start()

        def close():
            stop.set()
            wake.set()
            worker.join(timeout=1)
            if pool is not None:
                pool.clear()
            details_stopped = replica.stop_details()
            return not worker.is_alive() and details_stopped

        return close

    app.state.start_keepalive = start_keepalive
    app.state.maintain_sessions = maintain_sessions
    app.include_router(router)
    return provider_disconnect
