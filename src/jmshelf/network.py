"""Only rank hosts already supplied by the JM client. Never cache request data."""
import threading
import time


class NetworkHealth:
    def __init__(self):
        self.lock = threading.Lock()
        self.times = {}
        self.local = threading.local()
        self.next_discovery = 0

    def discover(self, module, proxy):
        config = getattr(module, "JmModuleConfig", None)
        if not getattr(config, "FLAG_API_CLIENT_AUTO_UPDATE_DOMAIN", False):
            return
        with self.lock:
            if config.DOMAIN_API_UPDATED_LIST is None:
                # Prevent synchronous discovery inside every first client constructor.
                config.DOMAIN_API_UPDATED_LIST = []
            if self.next_discovery > time.monotonic():
                return
            self.next_discovery = time.monotonic() + 300

        def refresh():
            try:
                option = module.JmOption.default()
                if proxy:
                    option.client.postman.meta_data.proxies = proxy
                option.update_cookies({"jmshelf_client": "1"})
                client = option.new_jm_client(timeout=4)
                for url in config.API_URL_DOMAIN_SERVER_LIST:
                    try:
                        hosts = client.req_api_domain_server(url)
                        if isinstance(hosts, list) and hosts and all(isinstance(h, str) for h in hosts):
                            config.DOMAIN_API_UPDATED_LIST = hosts
                            with self.lock:
                                self.next_discovery = time.monotonic() + 3600
                            break
                    except Exception:
                        continue
            except Exception:
                pass  # Built-in host list stays available even when offline.

        threading.Thread(target=refresh, name="jm-domain-refresh", daemon=True).start()

    def attach(self, client, route):
        if not hasattr(client, "_pick_domain") or not hasattr(client, "raise_if_resp_should_retry"):
            return client
        pick, validate, fail = client._pick_domain, client.raise_if_resp_should_retry, client._record_domain_failure

        def choose(candidates, use_image_domains=False):
            now = time.monotonic()
            def score(host):
                latency, updated, until = self.times.get((route, use_image_domains, host), (1.5, 0, 0))
                return (until > now, latency if now - updated < 300 else 1.5)
            with self.lock:
                ordered = sorted(candidates, key=score)
                ready = [h for h in ordered if not score(h)[0]]
            host = pick(ready or ordered, use_image_domains)
            self.local.request = ((route, use_image_domains, host), now)
            return host

        def validated(*args, **kwargs):
            pending = getattr(self.local, "request", None)
            self.local.request = None
            result = validate(*args, **kwargs)
            if pending:
                key, start = pending
                now = time.monotonic()
                elapsed = now - start
                with self.lock:
                    old = self.times.get(key, (elapsed,))[0]
                    self.times[key] = (.7 * old + .3 * elapsed, now, 0)
            return result

        def failed(domain, use_image_domains=False):
            self.local.request = None
            now = time.monotonic()
            with self.lock:
                self.times[route, use_image_domains, domain] = (5, now, now + 30)
            return fail(domain, use_image_domains)

        client._pick_domain = choose
        client.raise_if_resp_should_retry = validated
        client._record_domain_failure = failed
        return client
