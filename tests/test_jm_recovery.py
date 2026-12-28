"""No live JM credentials or network are used."""
import threading
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace

import pytest

from jmshelf.jm_session import DetailUnavailable, SessionRecovery, expired, session_key


class AuthExpiredException(Exception):
    pass


class MissingAlbumPhotoException(Exception):
    pass


class Recovery(SessionRecovery):
    def __init__(self):
        self._login_lock = threading.RLock()
        self.account = {"username": "reader", "cookies": {"AVS": "old"}, "password": "fixture"}
        self.credentials = SimpleNamespace(load=lambda: self.account)
        self.logins = 0
        self.calls = []
        self.probes = 0
        self.probe_error = None
        self.fail_both = False

    def login(self, username, password):
        self.logins += 1
        self.account = dict(self.account, cookies={"AVS": "new"})

    def _new_query_client(self):
        client = SimpleNamespace(domain_list=["first", "second"], client_key="api")

        def fetch(number, clazz):
            self.calls.append((client.domain_list[0], number))
            if self.fail_both or client.domain_list[0] == "first":
                raise MissingAlbumPhotoException("ambiguous response")
            return number

        def probe(**kwargs):
            self.probes += 1
            if self.probe_error:
                raise self.probe_error

        client.favorite_folder = probe
        client.fetch_detail_entity = fetch
        return self.protect_details(client, self.account)


def test_session_renewal_only_once_and_preserves_account_switch():
    provider = Recovery()
    key = session_key(provider.account)
    assert expired(AuthExpiredException("已失效"))
    assert not expired(RuntimeError("JM401234 暂不可用"))
    with ThreadPoolExecutor(max_workers=8) as pool:
        sessions = list(pool.map(lambda _: provider.ensure_session(key, rejected=True), range(8)))
    assert all(session_key(s) == ("reader", "new") for s in sessions)
    assert provider.logins == 1
    provider.account = dict(provider.account, username="other")
    with pytest.raises(DetailUnavailable):
        provider.ensure_session(key, rejected=True)
    assert provider.logins == 1


def test_valid_probe_is_shared_and_timeouts_do_not_submit_password():
    provider = Recovery()
    key = session_key(provider.account)
    provider.ensure_session(key)
    provider.ensure_session(key)
    assert provider.probes == 1 and not provider.logins
    provider._probe_after = 0
    provider.probe_error = TimeoutError()
    with pytest.raises(TimeoutError):
        provider.ensure_session(key)
    assert provider._new_query_client().fetch_detail_entity("1234", object) == "1234"
    assert provider.calls == [("first", "1234"), ("second", "1234")]
    assert not provider.logins


def test_empty_response_retries_once_and_reports_without_core_trace():
    provider = Recovery()
    provider.fail_both = True
    with pytest.raises(DetailUnavailable, match="JM1234") as caught:
        provider._new_query_client().fetch_detail_entity("1234", object)
    assert "cookies" not in str(caught.value)
    assert len(provider.calls) == 2 and not provider.logins


def test_jm_only_keepalive_recovers_without_cloud_and_stops_on_logout():
    provider = Recovery()
    provider.probe_error = AuthExpiredException("session expired")
    provider.keep_alive()
    assert provider.logins == 1 and provider.probes == 1
    provider.account = None
    provider.keep_alive()
    assert provider.logins == 1 and provider.probes == 1


def test_new_query_clients_restore_complete_api_identity():
    from unittest.mock import Mock
    client = SimpleNamespace(_user_id=42, jwt_token="test-session-token")
    option = Mock()
    account = {"cookies": {"AVS": "live"}, **SessionRecovery.api_identity(client)}
    SessionRecovery.apply_identity(option, account)
    option.update_auth.assert_called_once_with(cookies={"AVS": "live"}, user_id="42",
                                                jwt_token="test-session-token")
