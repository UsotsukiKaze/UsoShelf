"""JM account writes must never retry an ambiguous toggle."""
from types import SimpleNamespace
import threading

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from jmshelf.favorites import install_favorites, set_favorite


class Client:
    favorite = False
    writes = 0
    timeout = False
    moved_to = None

    def get_album_detail(self, album_id):
        return SimpleNamespace(album_id="101", is_favorite=self.favorite)

    def add_favorite_album(self, album_id):
        assert album_id == "101" and self.retry_times == 0
        self.writes += 1
        self.favorite = True
        if self.timeout:
            raise TimeoutError()

    def delete_favorite_album(self, album_id):
        assert album_id == "101" and self.retry_times == 0
        self.writes += 1
        self.favorite = False

    def move_favorite_album(self, album_id, folder):
        if folder == "99":
            raise ValueError("missing folder")
        self.moved_to = folder

    def favorite_folder(self, **kwargs):
        return SimpleNamespace(content=[("101", {})], total=1, page_count=1,
                               iter_folder_id_name=lambda: [("9", "Travel")])


@pytest.fixture
def provider():
    client = Client()
    return SimpleNamespace(
        _cache_lock=threading.Lock(), _favorites_lock=threading.Lock(),
        _favorites_cache=object(), _favorites_page_cache={1: object()},
        auth_status=lambda: {"username": "demo", "authenticated": True},
        _new_query_client=lambda: client,
    )


def test_favorite_routes_and_duplicate_requests(provider):
    app = FastAPI()
    install_favorites(app, provider)
    base = "/api/provider/favorites"
    data = {"username": "demo", "favorite": True}
    with TestClient(app) as api:
        page = api.get(base + "/index?username=demo").json()
        assert page["folders"] == [{"id": "9", "name": "Travel"}]
        assert page["ids"] == ["101"]
        assert api.get(base + "/102/status?username=demo").json()["albumId"] == "101"
        assert api.put(base + "/102", json=data).json()["changed"]
        assert not api.put(base + "/102", json=data).json()["changed"]
        assert api.put(base + "/101", json={**data, "moveOnly": True, "folderId": "9"}).json()["folderId"] == "9"
        assert api.put(base + "/101", json={**data, "favorite": False}).json()["favorite"] is False
        assert not api.put(base + "/101", json={**data, "favorite": False}).json()["changed"]
    assert provider._new_query_client().writes == 2
    assert not provider._favorites_page_cache and provider._favorites_cache is None


def test_timeout_and_move_failure_do_not_toggle_twice(provider):
    client = provider._new_query_client()
    client.timeout = True
    result = set_favorite(provider, "102", {"username": "demo", "favorite": True, "folderId": "99"})
    assert result["favorite"] and result["moveFailed"]
    assert client.writes == 1 and client.favorite


def test_stale_account_and_invalid_target(provider):
    for payload in [
        {"username": "other", "favorite": True},
        {"username": "demo", "favorite": "false"},
        {"username": "demo", "favorite": True, "folderId": "0"},
        {"username": "demo", "favorite": True, "folderId": "9", "moveOnly": True},
    ]:
        with pytest.raises(ValueError):
            set_favorite(provider, "101", payload)
    assert provider._new_query_client().writes == 0
