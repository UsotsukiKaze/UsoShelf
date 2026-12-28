from types import SimpleNamespace
from jmshelf.db import LibraryDatabase
from jmshelf.provider import JmcomicProvider
from jmshelf.network import NetworkHealth


def test_health_excludes_failed_host_without_adding_hosts():
    c = SimpleNamespace(_pick_domain=lambda hosts, image: hosts[0],
                        _record_domain_failure=lambda host, image: None,
                        raise_if_resp_should_retry=lambda resp: resp)
    health = NetworkHealth()
    health.attach(c, "direct")
    assert c._pick_domain(["a","b"]) == "a"
    c._record_domain_failure("a")
    assert c._pick_domain(["a","b"]) == "b"
    assert c._pick_domain(["a","b"], True) == "a"
    assert c._pick_domain(["a"]) == "a"


def test_album_missing_tags_uses_first_chapter_without_images(tmp_path):
    db = LibraryDatabase(tmp_path / "db.sqlite")
    provider = JmcomicProvider(db, tmp_path)
    calls = []
    album = SimpleNamespace(id="123", tags=[], episode_list=[("456", 1, "One")])
    def photo(*args):
        calls.append(args)
        return SimpleNamespace(tags=["风景","旅行"])
    c = SimpleNamespace(client_key="api", get_photo_detail=photo, get_album_detail=lambda _: album)
    assert provider._album_with_tags(c, "123").tags == ["风景","旅行"]
    provider._album_with_tags(c, "123")
    assert calls == [("456", False, False)]
    db.close()
