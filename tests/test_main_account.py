"""Account/replica regression tests with no external network access."""
import threading
import json
import secrets
from unittest.mock import Mock
from urllib.parse import urlsplit

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from jmshelf import __version__
from jmshelf.db import LibraryDatabase
from jmshelf.main_account import install_main_account
from jmshelf.shelf_sync import ShelfReplica


class Cloud:
    binding = None
    verifier = None
    revision = 0

    def __init__(self):
        self.entries = {}
        self.heartbeats = 0

    def __call__(self, path, method="GET", body=None):
        if method == "GET":
            after = int(path.split("=")[1].split("&")[0])
            rows = sorted(((k, v, rev) for k, (v, rev) in self.entries.items() if rev > after),
                          key=lambda row: row[2])
            return dict(binding=self.binding, verifier=self.verifier, revision=self.revision,
                        rows=rows[:500], more=len(rows) > 500)
        if body["base"] != self.revision:
            raise HTTPException(409, "conflict")
        self.verifier = body["verifier"]
        for item in body.get("retire", []):
            self.entries.pop(item, None)
        for item, data in body.get("indexed", body.get("changes")).items():
            self.revision += 1
            self.entries[item] = (data, self.revision)
        return {"revision": self.revision}

    def request(self, method, url, *, body, headers, redirect, retries):
        assert not redirect and not retries
        req = Mock(method=method, data=body, full_url=url, get_header=lambda key: headers.get(key.title()))
        assert req.get_header("User-agent") == f"JmShelf/{__version__} Windows"
        url = urlsplit(req.full_url)
        body = json.loads(req.data or b"{}")
        if url.path == "/v1/sessions":
            data = {"profile": {"id": "u", "email": "qa@example.invalid"}, "token": "fixture"}
        elif url.path == "/v1/me":
            assert req.get_header("Authorization") == "Bearer fixture"
            self.heartbeats += 1
            data = {"profile": {"id": "u", "email": "qa@example.invalid"}}
        elif url.path == "/v1/me/jm":
            assert body["previous"] == (self.binding or "")
            self.binding = body["handle"] or None
            data = {"binding": self.binding}
        elif url.path == "/v1/sessions/current":
            data = {"signedOut": True}
        else:
            data = self(url.path + "?" + url.query, req.method, body)
        return Mock(data=json.dumps(data).encode(), status=200)


def test_session_resume_expiry_logout_and_remote_unlink(tmp_path, monkeypatch):
    cloud = Cloud()
    monkeypatch.setenv("JMSHELF_ACCOUNT_URL", "http://127.0.0.1:18767")
    monkeypatch.setattr("jmshelf.main_account.account_pool", lambda *args: cloud)
    db = LibraryDatabase()
    provider = Mock()
    provider.credentials.load.return_value = None
    provider.login.side_effect = lambda user, password: {"username": user}
    app = FastAPI()
    reverse = lambda raw: raw[::-1]
    disconnect = install_main_account(app, tmp_path, reverse, reverse, "Windows", db, provider)
    client = TestClient(app, headers={"X-JmShelf-Request": "1"})
    root = "/api/account/main"
    assert client.post(root, json={"email": "qa@example.invalid"}).is_success
    app.state.maintain_sessions()
    assert cloud.heartbeats == 1
    provider.keep_alive.assert_called_once()
    creds = {"username": "jm-reader", "password": "fixture-password"}
    assert client.post(root + "/jm", json=creds).json()["linked"] == "jm-reader"
    assert len(cloud.binding) == 64 and "jm-reader" not in cloud.binding
    assert client.post(root + "/jm", json={**creds, "username": "other"}).status_code == 409
    provider.login.reset_mock()
    provider.auth_status.return_value = {"username": "jm-reader"}
    provider.auth_status.return_value = {"username": "another-user"}
    assert client.post(root + "/resume").json()["needsLogin"]
    provider.login.assert_not_called()
    provider.auth_status.return_value = {"username": "jm-reader"}
    query = provider._new_query_client.return_value.favorite_folder
    query.side_effect = TimeoutError()
    assert client.post(root + "/resume").json()["jmOffline"]
    provider.login.assert_not_called()
    query.side_effect = ValueError("401")
    assert client.post(root + "/resume").is_success
    provider.login.assert_called_once_with("jm-reader", "fixture-password")
    disconnect()
    assert client.post(root + "/resume").json()["needsLogin"]
    assert provider.login.call_count == 1
    assert client.post(root + "/jm", json=creds).is_success
    assert client.delete(root).is_success
    app.state.maintain_sessions()
    assert cloud.heartbeats == 1
    assert client.post(root + "/resume").status_code == 401
    assert client.post(root, json={}).is_success
    provider.auth_status.return_value = {"username": ""}
    assert client.post(root + "/resume").json()["linked"] == "jm-reader"
    assert provider.login.call_count == 3
    cloud.binding = None
    assert client.post(root + "/resume").json()["linked"] is None
    assert provider.login.call_count == 3
    db.close()


def test_remote_removal_preserves_download_and_new_local_addition(tmp_path):
    cloud = Cloud()
    code = secrets.token_urlsafe(32)
    a, b = LibraryDatabase(), LibraryDatabase()
    left, right = ShelfReplica(a, None), ShelfReplica(b, None)
    left.enable("u", code, cloud)
    right.enable("u", code, cloud)
    marker = tmp_path / "page"
    marker.write_text("local")
    book = {"sourceId": "10001", "title": "test"}
    first = a.upsert_comic(book)
    b.upsert_comic({**book, "rootPath": str(tmp_path)})
    assert left.run("u", code, cloud)["sent"] == 1
    right.run("u", code, cloud)
    assert b.get_comic_by_source("10001")["rootPath"]
    a.delete_comic(first["id"])
    left.run("u", code, cloud)
    assert right.run("u", code, cloud)["received"] == 1
    assert b.get_comic_by_source("10001") is None
    assert marker.read_text() == "local"
    c = LibraryDatabase()
    c.upsert_comic(book)
    third = ShelfReplica(c, None)
    third.enable("u", code, cloud)
    assert third.run("u", code, cloud)["sent"] == 1
    assert c.get_comic_by_source("10001")
    with pytest.raises(HTTPException):
        third.enable("u", secrets.token_urlsafe(32), cloud)
    for database in (a, b, c):
        database.close()


def test_paged_sync_idle_and_racing_progress(monkeypatch):
    cloud = Cloud()
    code = secrets.token_urlsafe(32)
    a, b = LibraryDatabase(), LibraryDatabase()
    left, right = ShelfReplica(a, None), ShelfReplica(b, None)
    monkeypatch.setattr(ShelfReplica, "schedule_details", lambda self: None)
    left.enable("u", code, cloud)
    right.enable("u", code, cloud)
    with a.connection as db:
        db.executemany("INSERT INTO collections(id,name,parent_id,sort_order,created_at) VALUES(?,?,NULL,0,'2026')",
                       [(str(i), str(i)) for i in range(505)])
    book = a.upsert_comic({"sourceId": "10101", "title": "demo"})
    assert left.run("u", code, cloud)["sent"] == 506
    assert right.run("u", code, cloud)["received"] == 506
    assert right.run("u", code, cloud)["sent"] == 0
    a.update_comic(book["id"], {"progressPage": 42, "lastReadAt": "2026-12-21T10:00:00+00:00"})
    b.update_comic(b.get_comic_by_source("10101")["id"],
                   {"progressPage": 5, "lastReadAt": "2026-12-21T11:00:00+00:00"})
    assert left.run("u", code, cloud)["sent"] == 1
    assert right.run("u", code, cloud)["sent"] == 1
    assert left.run("u", code, cloud)["received"] == 1
    assert a.get_comic_by_source("10101")["progressPage"] == 5
    for database in (a, b):
        database.close()



def test_received_download_and_series_updates_stay_online(tmp_path, monkeypatch):
    from jmshelf.main import create_app

    cloud = Cloud()
    key = secrets.token_urlsafe(32)
    original = LibraryDatabase()
    app = create_app(tmp_path / "device")
    receiver = app.state.database
    provider = Mock()
    provider.inspect_series.side_effect = [
        {"items": [{"sourceId": "12345", "title": "旧索引"}]},
        {"seriesTitle": "测试系列", "tags": ["科幻"], "works": ["测试作品"], "actors": ["读者"],
         "updatedAtSource": "2026-06-10", "items": [
             {"sourceId": "12346", "title": "第二话", "storageKind": "download",
              "sourceStatus": "matched", "rootPath": "/foreign", "progressPage": 99},
             {"sourceId": "12347", "title": "未入库的新话"},
         ]},
    ]
    for queue in [app.state.downloads, getattr(app.state, "caches", None)]:
        if queue is not None:
            monkeypatch.setattr(queue, "enqueue", Mock(side_effect=AssertionError("unexpected download")))
    try:
        left = ShelfReplica(original, provider)
        right = ShelfReplica(receiver, provider)
        left.enable("u", key, cloud)
        right.enable("u", key, cloud)
        original.upsert_comic({"sourceId": "12346", "seriesId": "12345", "chapterIndex": 2,
                               "title": "第二话", "rootPath": "/download", "storageKind": "download",
                               "progressPage": 3, "lastReadAt": "2026-01-01T00:00:00Z"})
        receiver.upsert_comic({"sourceId": "12345", "seriesId": "12345", "chapterIndex": 1,
                               "title": "第一话", "rootPath": "/local", "storageKind": "download"})
        left.run("u", key, cloud)
        receiver.upsert_comic({"sourceId": "20000", "title": "本机已有的作品"})

        def fail_upload(path, method="GET", body=None):
            if method == "PUT":
                raise HTTPException(503, "云端暂时不能上传")
            return cloud(path, method, body)

        with pytest.raises(HTTPException, match="云端暂时不能上传"):
            right.run("u", key, fail_upload)
        assert right.worker is not None
        right.worker.join(2)
        assert right.details_status() == {"revision": 1, "working": False}
        assert provider.inspect_series.call_count == 2
        provider.inspect_series.assert_called_with("12345", fresh=True, background=True)
        assert receiver.get_comic_by_source("12347") is None
        new = receiver.get_comic_by_source("12346")
        assert new["sourceStatus"] == "online" and not new["rootPath"]
        assert new["title"] == "第二话" and new["progressPage"] == 3
        assert new["seriesTitle"] == "测试系列" and new["updatedAtSource"] == "2026-06-10"
        assert new["tags"] == ["科幻"] and new["works"] == ["测试作品"] and new["actors"] == ["读者"]
        # Only the existing first chapter and the standalone book need uploading.
        assert right.run("u", key, cloud)["sent"] == 2
        assert right.run("u", key, cloud)["sent"] == 0
        assert receiver.get_comic_by_source("12345")["rootPath"] == "/local"
        assert new["storageKind"] == "remote" and not new["storageComplete"]
        receiver.update_comic(new["id"], {"storageKind": "cache", "rootPath": "/read-cache",
                                          "sourceStatus": "matched"})
        series = receiver.ensure_source_series("12345")
        result = app.state.series_updates.enqueue_updates({
            "series": series, "newItems": [{"sourceId": "12347", "title": "第三话", "chapterIndex": 3}],
        })
        assert not result
        latest = receiver.get_comic_by_source("12347")
        assert latest["sourceStatus"] == "online" and not latest["rootPath"]
        provider.download.assert_not_called()
        app.state.downloads.enqueue.assert_not_called()
        if hasattr(app.state, "caches"):
            app.state.caches.enqueue.assert_not_called()
    finally:
        app.state.series_updates.close()
        app.state.downloads.close()
        if hasattr(app.state, "caches"):
            app.state.caches.close()
        original.close()
        receiver.close()


def test_first_page_reuse_and_conflicting_local_edit(monkeypatch):
    cloud = Cloud()
    code = secrets.token_urlsafe(32)
    a, b = LibraryDatabase(), LibraryDatabase()
    monkeypatch.setattr(ShelfReplica, "schedule_details", lambda self: None)
    left, right = ShelfReplica(a, None), ShelfReplica(b, None)
    remote = Mock(side_effect=cloud)
    first = left.enable("u", code, remote)
    a.upsert_comic({"sourceId": "11", "title": "left"})
    assert left.run("u", code, remote, first=first)["sent"] == 1
    assert remote.call_count == 3
    remote.reset_mock()
    first = right.enable("u", code, remote)
    assert right.run("u", code, remote, first=first)["received"] == 1
    assert remote.call_count == 1
    remote.reset_mock()
    a.upsert_comic({"sourceId": "12", "title": "left"})
    left.run("u", code, remote, push_first=True)
    assert remote.call_count == 1
    b.upsert_comic({"sourceId": "13", "title": "right"})
    result = right.run("u", code, remote, push_first=True)
    assert result["sent"] == result["received"] == 1
    assert left.run("u", code, cloud)["received"] == 1
    assert len(cloud.entries) == 3
    a.close()
    b.close()


def test_progress_while_uploading_and_restart(tmp_path, monkeypatch):
    cloud = Cloud()
    start, finish = threading.Event(), threading.Event()
    original = cloud.request

    def delayed(method, url, **kw):
        if method == "PUT" and json.loads(kw["body"]).get("indexed"):
            start.set()
            assert finish.wait(5)
        return original(method, url, **kw)

    cloud.request = delayed
    monkeypatch.setattr("jmshelf.main_account.account_pool", lambda url: cloud)
    monkeypatch.setenv("JMSHELF_ACCOUNT_URL", "http://127.0.0.1:18767")
    db = LibraryDatabase()
    db.upsert_comic({"sourceId": "11", "title": "test"})

    def device():
        app = FastAPI()
        reverse = lambda raw: raw[::-1]
        install_main_account(app, tmp_path, reverse, reverse, "Windows", db, Mock())
        return TestClient(app, headers={"X-JmShelf-Request": "1"})

    client = device()
    root = "/api/account/main"
    assert client.post(root, json={}).is_success
    worker = threading.Thread(target=lambda: client.post(root + "/sync", json={"enable": True}))
    worker.start()
    try:
        assert start.wait(4)
        assert client.get(root + "/sync/status").json() == {"phase": "push", "done": 0, "total": 1}
    finally:
        finish.set()
        worker.join(5)
    assert client.get(root + "/sync/status").json()["phase"] == "complete"
    client = device()
    assert client.get(root).json()["sync"]
    assert client.post(root + "/sync", json={}).json()["sent"] == 0
    assert not client.post(root + "/sync", json={"disable": True}).json()["sync"]
    assert not device().get(root).json()["sync"]
    db.close()


def test_series_index_legacy_migration_progress_and_concurrent_additions(monkeypatch):
    from jmshelf.shelf_sync import fingerprint, key_bytes, seal, unpack
    monkeypatch.setattr(ShelfReplica, "schedule_details", lambda self: None)
    a, b = LibraryDatabase(), LibraryDatabase()
    cloud = Cloud()
    code = secrets.token_urlsafe(32)
    key = key_bytes(code)
    left, right = ShelfReplica(a, None), ShelfReplica(b, None)
    left.enable("u", code, cloud)
    right.enable("u", code, cloud)
    # Legacy account, partial series, no chapter one on this device.
    old = {"book/" + str(9000+i): ["9000", i, "2026"] for i in range(2, 104)}
    old["progress/9002"] = [8, "2026-01-01T00:00:00Z"]
    old["folder/f"] = ["Road", None, 1, "2026"]
    old["member/f/9002"] = True
    cloud("/v1/shelf", "PUT", {"base":0, "verifier":cloud.verifier,
        "changes":{fingerprint(key, k):seal(key,k,v) for k,v in old.items()}})
    assert left.run("u", code, cloud)["sent"] == 1
    assert len(cloud.entries) == 4
    idx = fingerprint(key, "album/9000")
    assert unpack(key,idx,cloud.entries[idx][0])[1][0][0] == "9002"
    assert right.run("u", code, cloud)["sent"] == 0
    assert len(b.get_library_series(b.list_library_series()[0]["id"])["members"]) == 102
    assert b.get_comic_by_source("9002")["progressPage"] == 8
    assert b.connection.execute("SELECT count(*) FROM comic_collections").fetchone()[0] == 1
    old_index = cloud.entries[idx]
    b.update_comic(b.get_comic_by_source("9002")["id"], {"progressPage":9, "lastReadAt":"2026-02-01T00:00:00Z"})
    assert right.run("u",code,cloud,push_first=True)["sent"] == 1
    assert cloud.entries[idx] == old_index
    for db, num in [(a,104),(b,105)]:
        db.upsert_comic({"sourceId":str(9000+num), "seriesId":"9000","chapterIndex":num,"title":"new"})
    left.run("u",code,cloud,push_first=True)
    right.run("u",code,cloud,push_first=True)
    left.run("u",code,cloud)
    for db in (a,b):
        assert db.get_comic_by_source("9104") and db.get_comic_by_source("9105")
    a.delete_comic(a.get_comic_by_source("9003")["id"])
    left.run("u",code,cloud)
    right.run("u",code,cloud)
    assert not b.get_comic_by_source("9003") and b.get_comic_by_source("9002")["progressPage"] == 9
    for db in (a,b):
        db.close()
