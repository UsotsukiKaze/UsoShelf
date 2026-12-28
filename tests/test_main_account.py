"""Account/replica regression tests with no external network access."""
import io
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
            after = int(path.split("=")[1])
            rows = sorted(((k, v, rev) for k, (v, rev) in self.entries.items() if rev > after),
                          key=lambda row: row[2])
            return dict(binding=self.binding, verifier=self.verifier, revision=self.revision,
                        rows=rows[:500], more=len(rows) > 500)
        assert body["base"] == self.revision
        self.verifier = body["verifier"]
        for item, data in body["changes"].items():
            self.revision += 1
            self.entries[item] = (data, self.revision)
        return {"revision": self.revision}

    def open(self, req, timeout):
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
        return io.BytesIO(json.dumps(data).encode())


def test_session_resume_expiry_logout_and_remote_unlink(tmp_path, monkeypatch):
    cloud = Cloud()
    monkeypatch.setenv("JMSHELF_ACCOUNT_URL", "http://127.0.0.1:18767")
    monkeypatch.setattr("urllib.request.build_opener", lambda *args: cloud)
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
    provider.inspect_series.return_value = {"items": [{
        "sourceId": "12346", "title": "第二话", "storageKind": "download",
        "sourceStatus": "matched", "rootPath": "/foreign", "progressPage": 99,
    }]}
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
        right.run("u", key, cloud)
        right.worker.join(2)
        new = receiver.get_comic_by_source("12346")
        assert new["sourceStatus"] == "online" and not new["rootPath"]
        assert new["title"] == "第二话" and new["progressPage"] == 3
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
