"""JM read recovery. Never replay collection changes or login writes."""
import json
import time


def expired(error):
    if type(error).__name__ == "AuthExpiredException" or getattr(error, "status_code", None) == 401:
        return True
    text = str(error).strip()
    if text == "401":
        return True
    if text.startswith("{"):
        try:
            return json.loads(text).get("code") in (401, "401")
        except (ValueError, AttributeError):
            pass
    return False


def missing(error):
    return type(error).__name__ == "MissingAlbumPhotoException"


class DetailUnavailable(ValueError):
    """The metadata endpoint returned no usable details after one retry."""


def session_key(account):
    if not account:
        return None
    token = (account.get("cookies") or {}).get("AVS")
    return (account["username"], token) if token and account.get("username") else None


class SessionRecovery:
    _rejected_session = None
    _checked_session = None
    _probe_after = 0
    _renew_after = 0

    @staticmethod
    def api_identity(client):
        # The API returns these alongside AVS. Never mix identities across logins.
        identity = {"userId": getattr(client, "_user_id", None), "jwtToken": getattr(client, "jwt_token", None)}
        return {key: str(value) for key, value in identity.items() if isinstance(value, (str, int)) and value}

    @staticmethod
    def apply_identity(option, account):
        if callable(getattr(option, "update_auth", None)):
            option.update_auth(cookies=account["cookies"], user_id=account.get("userId"),
                               jwt_token=account.get("jwtToken"))
        else:
            option.update_cookies(account["cookies"])

    def keep_alive(self):
        expected = session_key(self.credentials.load())
        if expected:
            self.ensure_session(expected)

    def ensure_session(self, expected, *, rejected=False, password=None, optional_probe=False):
        """Serialize probes, recheck identity after waiting, and reuse any successful refresh."""
        with self._login_lock:
            account = self.credentials.load()
            current = session_key(account)
            if not current or not expected or current[0] != expected[0]:
                raise DetailUnavailable("JM 账号已变更，请重试")
            if current != expected:
                return account
            now = time.monotonic()
            if not rejected:
                if current == self._checked_session and now < self._probe_after:
                    return account
                try:
                    probe = self._new_query_client()
                    probe.favorite_folder(page=1, folder_id="0", username=current[0])
                except Exception as exc:
                    if not expired(exc):
                        if optional_probe:
                            # A failed favorites probe should not block a read on a second API host.
                            return account
                        raise
                else:
                    self._rejected_session = None
                    self._checked_session = current
                    self._probe_after = time.monotonic() + 300
                    return account
            self._rejected_session = current
            secret = password or account.get("password")
            if not secret or (current == self._checked_session and now < self._renew_after):
                raise DetailUnavailable("JM 登录会话已失效，请重新登录")
            self._checked_session = current
            self._probe_after = 0
            self._renew_after = now + 60
            try:
                self.login(current[0], secret)
            except Exception as exc:
                raise DetailUnavailable("JM 自动续登失败，请检查网络或重新登录") from exc
            saved = self.credentials.load()
            if not session_key(saved) or session_key(saved)[0] != current[0]:
                raise DetailUnavailable("JM 账号已变更，请重试")
            return saved

    def protect_details(self, client, account):
        fetch = getattr(client, "fetch_detail_entity", None)
        if not callable(fetch) or getattr(client, "client_key", None) != "api":
            return client
        expected = session_key(account)

        def read(number, clazz):
            try:
                return fetch(number, clazz)
            except Exception as exc:
                if not missing(exc) and not expired(exc):
                    raise
                active = expected
                if expected:
                    renewed = self.ensure_session(expected, rejected=expired(exc), optional_probe=True)
                    active = session_key(renewed)
                    if active != expected:
                        client["cookies"] = dict(renewed["cookies"])
                        client.jwt_token = renewed.get("jwtToken")
                        client._user_id = renewed.get("userId")
                elif expired(exc):
                    raise DetailUnavailable("请先登录 JM 再查看此作品") from exc
            # Use a fresh API transport for this read only. Keep the user's proxy.
            retry = self._new_query_client()
            domains = list(getattr(retry, "domain_list", ()))
            if len(domains) > 1:
                retry.domain_list = domains[1:] + domains[:1]
            if session_key(self.credentials.load()) != active:
                raise DetailUnavailable("JM 账号已变更，请重试")
            try:
                result = retry._jmshelf_fetch_detail(number, clazz)
                if session_key(self.credentials.load()) != active:
                    raise DetailUnavailable("JM 账号已变更，请重试")
                return result
            except Exception as exc:
                if missing(exc):
                    hint = "请稍后重试或核对访问权限" if expected else "请登录 JM 或稍后重试"
                    raise DetailUnavailable(f"JM{number} 暂未返回详情，{hint}") from exc
                if expired(exc):
                    raise DetailUnavailable("JM 会话已失效，请重新登录") from exc
                raise

        client._jmshelf_fetch_detail = fetch
        client.fetch_detail_entity = read
        return client
