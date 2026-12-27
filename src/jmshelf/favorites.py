"""Account-bound JM favorites. A mobile JM write toggles, so never replay it."""
from __future__ import annotations

import re
from fastapi import Body, Query


def _number(value):
    if not re.fullmatch(r"[1-9][0-9]{0,17}", str(value)):
        raise ValueError("无效的 JM 编号")
    return str(value)


def _account(provider, username):
    current = provider.auth_status()
    if not current.get("authenticated") or not username or current["username"] != username:
        raise ValueError("JM 账号已变更，请重新登录")


def _read(client, album_id):
    album = client.get_album_detail(album_id)
    return _number(album.album_id), album.is_favorite


def _invalidate(provider):
    with provider._cache_lock:
        provider._favorites_cache = None
        if hasattr(provider, "_favorites_page_cache"):
            provider._favorites_page_cache.clear()


def set_favorite(provider, album_id, payload):
    album_id = _number(album_id)
    username = payload.get("username")
    desired = payload.get("favorite")
    if not isinstance(desired, bool):
        raise ValueError("请指定收藏状态")
    folder = payload.get("folderId")
    if folder is not None:
        folder = _number(folder)
        if not desired:
            raise ValueError("取消收藏时无法移动分组")
    move_only = payload.get("moveOnly") is True
    if move_only and not folder:
        raise ValueError("请选择收藏夹")

    with provider._favorites_lock:
        _account(provider, username)
        try:
            client = provider._new_query_client()
            album_id, current = _read(client, album_id)
        except Exception as exc:
            raise ValueError("无法确认收藏状态，请检查 JM 登录和网络") from exc
        _account(provider, username)
        if move_only and not current:
            raise ValueError("作品已取消收藏，请刷新后重试")
        changed = current != desired
        result = {"albumId": album_id, "favorite": desired, "changed": changed}
        client.retry_times = 0
        if changed:
            _invalidate(provider)
            try:
                if desired:
                    client.add_favorite_album(album_id)
                else:
                    client.delete_favorite_album(album_id)
            except Exception:
                # A timeout may occur after the server has committed the write.
                _account(provider, username)
                try:
                    _, actual = _read(provider._new_query_client(), album_id)
                except Exception as exc:
                    raise ValueError("收藏状态待确认，请刷新后查看") from exc
                if actual != desired:
                    raise ValueError("JM 收藏未更新，请稍后重试") from None
        if folder:
            _account(provider, username)
            _invalidate(provider)
            try:
                client.move_favorite_album(album_id, folder)
                result["folderId"] = folder
            except Exception:
                result["moveFailed"] = True
        _account(provider, username)
        return result


def install_favorites(app, provider):
    @app.get("/api/provider/favorites/index")
    def favorite_index(username: str, page: int = Query(default=1, ge=1, le=500)):
        _account(provider, username)
        try:
            client = provider._new_query_client()
            result = client.favorite_folder(page=page, folder_id="0", username=username)
        except Exception as exc:
            raise ValueError("暂时无法读取 JM 收藏") from exc
        _account(provider, username)
        return {
            "ids": [str(key) for key, _ in result.content if str(key).isdigit()],
            "total": int(result.total),
            "pages": max(1, result.page_count),
            "folders": [{"id": str(fid), "name": str(name)}
                        for fid, name in result.iter_folder_id_name()
                        if str(fid).isdigit() and str(fid) != "0"],
        }

    @app.get("/api/provider/favorites/{album_id}/status")
    def favorite_status(album_id: str, username: str):
        _account(provider, username)
        try:
            aid, favorite = _read(provider._new_query_client(), _number(album_id))
        except Exception as exc:
            raise ValueError("无法确认 JM 收藏状态，请稍后重试") from exc
        _account(provider, username)
        return {"albumId": aid, "favorite": favorite}

    @app.put("/api/provider/favorites/{album_id}")
    def update_favorite(album_id: str, payload: dict = Body(...)):
        return set_favorite(provider, album_id, payload)
