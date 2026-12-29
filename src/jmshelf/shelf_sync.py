"""Encrypted per-record deltas. Only the account adapter holds the sync key."""
import base64
import hashlib
import hmac
import json
import re
import threading
import time
import uuid

from Crypto.Cipher import AES
from fastapi import HTTPException


def key_bytes(value):
    if not re.fullmatch(r"[a-zA-Z0-9_-]{43}", value):
        raise HTTPException(400, "同步密钥格式错误")
    return base64.urlsafe_b64decode(value + "=")


def fingerprint(key, name):
    return hmac.digest(key, name.encode(), "sha256").hex()


def seal(key, name, value):
    cipher = AES.new(key, AES.MODE_GCM)
    raw = json.dumps([name, value], ensure_ascii=False, separators=(",", ":")).encode()
    data, tag = cipher.encrypt_and_digest(raw)
    return base64.b64encode(cipher.nonce + tag + data).decode()


def unpack(key, item, content):
    raw = base64.b64decode(content, validate=True)
    cipher = AES.new(key, AES.MODE_GCM, nonce=raw[:16])
    name, value = json.loads(cipher.decrypt_and_verify(raw[32:], raw[16:32]))
    if not hmac.compare_digest(fingerprint(key, name), item):
        raise ValueError("条目校验失败")
    return name, value


def records(db):
    result = {}
    for row in db.execute("""SELECT source_id,series_id,chapter_index,created_at,progress_page,last_read_at
                              FROM comics WHERE source_id IS NOT NULL"""):
        source, album, index, created, page, date = row
        if not source.isdigit():
            continue
        result["book/" + source] = [album, index, created]
        if date:
            result["progress/" + source] = [page, date]
    for cid, name, parent, position, created in db.execute(
            "SELECT id,name,parent_id,sort_order,created_at FROM collections"):
        result["folder/" + cid] = [name, parent, position, created]
    for source, folder in db.execute("""SELECT c.source_id,m.collection_id FROM comic_collections m
                                        JOIN comics c ON c.id=m.comic_id"""):
        if source and source.isdigit():
            result["member/" + folder + "/" + source] = True
    for sid, name, created, source in db.execute("""SELECT s.id,s.custom_name,s.created_at,c.source_id
            FROM library_series s JOIN library_series_members m ON m.series_id=s.id
            JOIN comics c ON c.id=m.comic_id WHERE s.kind='custom' ORDER BY m.position"""):
        if source and source.isdigit():
            result.setdefault("series/" + sid, [name, created, []])[2].append(source)
    for name, rating in db.execute("SELECT key,value FROM settings WHERE key GLOB 'rating.jm:*'"):
        if rating in ("safe", "adult") and name[10:].isdigit():
            result["rating/" + name[10:]] = rating
    return result


def album_key(name, value):
    if name.startswith("book/") and value and value[0] and str(value[0]).isdigit():
        return "album/" + str(value[0])


def indexed(records):
    """One encrypted manifest per JM album, with the first owned chapter first."""
    result = {}
    for name, value in records.items():
        album = album_key(name, value)
        if album:
            result.setdefault(album, []).append([name[5:], value[1], value[2]])
        else:
            result[name] = value
    for name, chapters in result.items():
        if name.startswith("album/"):
            chapters.sort(key=lambda item: (item[1] or 0, item[0]))
    return result


def expanded(wire):
    result = {}
    for name, value in wire.items():
        if name.startswith("album/"):
            for source, position, created in value:
                result["book/" + source] = [name[6:], position, created]
        else:
            result[name] = value
    return result


def advance(wire, delta):
    # A manifest supersedes all legacy chapters for its album in the same commit.
    if any(name.startswith("album/") for name in delta):
        for name, value in list(wire.items()):
            if album_key(name, value) in delta:
                del wire[name]
    for name, value in delta.items():
        if value is None:
            wire.pop(name, None)
        else:
            wire[name] = value


def change_batches(local, baseline, key):
    # Migrate even an album whose last member was removed, with an album tombstone.
    retire = {}
    for name, value in baseline.items():
        album = album_key(name, value)
        if album:
            retire.setdefault(album, []).append(name)
    names = {name for name in local.keys() | baseline.keys()
             if local.get(name) != baseline.get(name) and not album_key(name, baseline.get(name))}
    names.update(retire)
    # A chapter converted back to a standalone book must also be written.
    names.update(name for name in local if album_key(name, baseline.get(name)))
    batch, stale, size = {}, [], 0
    for name in sorted(names):
        item = fingerprint(key, name)
        content = seal(key, name, local.get(name))
        old = [fingerprint(key, old) for old in retire.get(name, ())]
        cost = len(content) + 80 + 70 * len(old)
        if batch and (len(batch) >= 500 or size + cost > 3_800_000):
            yield batch, stale, len(names)
            batch, stale, size = {}, [], 0
        batch[name] = (item, content)
        stale.extend(old)
        size += cost
    if batch:
        yield batch, stale, len(names)


# Hydration may fill bibliographic data, never local storage, reading state or queue policy.
DETAIL_FIELDS = (
    "title", "authors", "tags", "works", "actors", "description", "pageCount",
    "publishedAt", "updatedAtSource", "seriesTitle", "coverPath",
)


def apply(db, updates):
    # Parent directories, books and their memberships can arrive in any order.
    db.execute("PRAGMA defer_foreign_keys = ON")
    sources = set()
    has_storage = any(row[1] == "storage_kind" for row in db.execute("PRAGMA table_info(comics)"))
    for name, value in updates.items():
        kind, ident = name.split("/", 1)
        if kind == "book":
            old = db.execute("SELECT series_id FROM comics WHERE source_id=?", (ident,)).fetchone()
            if old and old[0]:
                sources.add(old[0])
            if value is None:
                db.execute("DELETE FROM comics WHERE source_id=?", (ident,))
                continue
            album, index, created = value
            if album:
                sources.add(album)
            db.execute("""INSERT INTO comics(id,source_id,title,series_id,chapter_index,created_at,updated_at,source_status)
                VALUES(?,?,?,?,?,?,?,'online') ON CONFLICT(source_id) DO UPDATE SET
                series_id=excluded.series_id,chapter_index=excluded.chapter_index,created_at=excluded.created_at""",
                       (str(uuid.uuid4()), ident, "JM" + ident, album, index, created, created))
            if not old and has_storage:
                db.execute("UPDATE comics SET storage_kind='remote' WHERE source_id=?", (ident,))
        elif kind == "folder":
            if value is not None:
                db.execute("""INSERT INTO collections(id,name,parent_id,sort_order,created_at) VALUES(?,?,?,?,?)
                    ON CONFLICT(id) DO UPDATE SET name=excluded.name,parent_id=excluded.parent_id,
                    sort_order=excluded.sort_order""", (ident, *value))
        elif kind == "rating":
            if value is None:
                db.execute("DELETE FROM settings WHERE key=?", ("rating.jm:" + ident,))
            elif value in ("safe", "adult"):
                db.execute("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)", ("rating.jm:" + ident, value))
    for name, value in updates.items():
        kind, ident = name.split("/", 1)
        if kind == "folder" and value is None:
            db.execute("DELETE FROM collections WHERE id=?", (ident,))
        elif kind == "progress":
            page, date = value or (0, None)
            db.execute("UPDATE comics SET progress_page=?,last_read_at=? WHERE source_id=?", (page, date, ident))
        elif kind == "member":
            folder, source = ident.split("/", 1)
            if value:
                db.execute("""INSERT OR IGNORE INTO comic_collections(comic_id,collection_id)
                           SELECT c.id,f.id FROM comics c,collections f WHERE c.source_id=? AND f.id=?""", (source, folder))
            else:
                db.execute("""DELETE FROM comic_collections WHERE collection_id=?
                           AND comic_id IN (SELECT id FROM comics WHERE source_id=?)""", (folder, source))
        elif kind == "series":
            if value is None:
                db.execute("DELETE FROM library_series WHERE kind='custom' AND id=?", (ident,))
                continue
            title, created, members = value
            db.execute("""INSERT INTO library_series(id,custom_name,created_at,kind) VALUES(?,?,?,'custom')
                          ON CONFLICT(id) DO UPDATE SET custom_name=excluded.custom_name""", (ident, title, created))
            db.execute("""DELETE FROM library_series_members WHERE series_id=? AND comic_id IN
                          (SELECT id FROM comics WHERE source_id IS NOT NULL)""", (ident,))
            for i, source in enumerate(members):
                db.execute("""INSERT OR IGNORE INTO library_series_members(series_id,comic_id,position)
                           SELECT ?,id,? FROM comics WHERE source_id=?""", (ident, i, source))
    return sources


class ShelfReplica:
    def __init__(self, database, provider):
        self.database = database
        self.provider = provider
        self.worker = None
        self.clean = None
        self.retry = {}
        self.details_revision = 0
        self.details_lock = threading.Lock()
        self.details_stop = threading.Event()
        self.pending_refresh = False
        with database.lock, database.connection as db:
            db.execute("""CREATE TABLE IF NOT EXISTS shelf_replica(
                uid TEXT PRIMARY KEY, cursor INTEGER, baseline TEXT, verifier TEXT)""")

    def enable(self, uid, code, remote, *, generated=False):
        key = key_bytes(code)
        verifier = fingerprint(key, "JmShelf shelf key:" + uid)
        with self.database.lock:
            existing = self.database.connection.execute("SELECT uid,cursor FROM shelf_replica").fetchone()
            if existing and existing[0] != uid:
                raise HTTPException(409, "此本地书架已关联其他账号，请先切回原账号")
        # The first page also carries the verifier. Reuse it during the merge.
        info = remote("/v1/shelf?after=" + str(existing[1] if existing else 0))
        if generated and info["verifier"]:
            raise HTTPException(409, "请在另一台设备查看同步密钥并输入")
        if info["verifier"] not in (None, verifier):
            raise HTTPException(403, "同步密钥与当前账号不匹配")
        if info["verifier"] is None:
            remote("/v1/shelf", "PUT", {"verifier": verifier, "base": info["revision"], "changes": {}})
            info["verifier"] = verifier
        with self.database.lock, self.database.connection as db:
            db.execute("INSERT OR IGNORE INTO shelf_replica VALUES(?,0,'{}',?)", (uid, verifier))
        return info

    def run(self, uid, code, remote, *, first=None, progress=lambda *args: None, push_first=False):
        key = key_bytes(code)
        database = self.database
        verifier = fingerprint(key, "JmShelf shelf key:" + uid)
        with database.lock:
            state = database.connection.execute(
                "SELECT cursor,baseline FROM shelf_replica WHERE uid=? AND verifier=?", (uid, verifier)).fetchone()
        if not state:
            raise HTTPException(409, "请重新开启书架同步")
        cursor = state[0]
        incoming = {}
        # The server atomically checks the base revision before accepting writes.
        # If there is nothing to submit, fall back to a pull below.
        total = 0
        while not push_first:
            progress("pull", len(incoming), total)
            delta = first or remote("/v1/shelf?after=" + str(cursor))
            first = None
            total = delta.get("total") or total
            if delta["verifier"] != verifier or delta["revision"] < cursor:
                raise HTTPException(409, "云端版本或密钥已变化")
            for item, content, cursor in delta["rows"]:
                name, value = unpack(key, item, content)
                incoming[name] = value
            if not delta["more"]:
                break

        progress("merge", len(incoming))
        with database.lock, database.connection as db:
            # Detect edits by this connection and by other connections during network I/O.
            version = db.execute("PRAGMA data_version").fetchone()[0]
            if not push_first and not incoming and not self.pending_refresh and self.clean == (uid, cursor, db.total_changes, version):
                return {"received": 0, "sent": 0, "updated": False, "revision": cursor}
            wire = json.loads(state[1])
            local = records(db)
            accepted = {}
            if incoming:
                before = expanded(wire)
                advance(wire, incoming)
                after = expanded(wire)
                # Merge at chapter granularity. Concurrent additions to the same
                # album survive, and an unchanged sibling cannot undo a local edit.
                for name in before.keys() | after.keys():
                    old, value = before.get(name), after.get(name)
                    mine = local.get(name)
                    if old == value or mine == value:
                        continue
                    if mine != old:
                        if name.startswith("progress/") and mine and value and mine[1] > value[1]:
                            continue
                        if mine is None and old is not None:
                            continue
                    accepted[name] = value
            if accepted:
                db.execute("BEGIN IMMEDIATE")
                sources = apply(db, accepted)
                local = records(db)
            else:
                sources = set()
            if incoming:
                db.execute("UPDATE shelf_replica SET cursor=?,baseline=? WHERE uid=?",
                           (cursor, json.dumps(wire), uid))

            changes_seen = db.total_changes

        # A failed upload must not hide already committed incoming changes on retry.
        self.pending_refresh |= bool(accepted)
        for source in sources:
            database.ensure_source_series(source)
        if any(name.startswith("book/") and value is not None for name, value in accepted.items()):
            self.schedule_details()

        packed = indexed(local)
        sent = 0
        for batch, retired, total_changes in change_batches(packed, wire, key):
            progress("push", sent, total_changes)
            body = {"verifier": verifier, "base": cursor, "indexed": dict(batch.values()), "retire": retired}
            try:
                result = remote("/v1/shelf", "PUT", body)
            except HTTPException as exc:
                if push_first and exc.status_code == 409:
                    retry = self.run(uid, code, remote, progress=progress)
                    retry["sent"] += sent
                    return retry
                raise
            cursor = result["revision"]
            advance(wire, {name: packed.get(name) for name in batch})
            sent += len(batch)
            with database.lock, database.connection as db:
                db.execute("UPDATE shelf_replica SET cursor=?,baseline=? WHERE uid=?",
                           (cursor, json.dumps(wire), uid))
                changes_seen += 1
        if push_first and not sent:
            return self.run(uid, code, remote, progress=progress)
        self.clean = (uid, cursor, changes_seen, version)
        refreshed = self.pending_refresh
        self.pending_refresh = False
        return {"received": len(accepted), "sent": sent, "updated": refreshed, "revision": cursor}

    def schedule_details(self):
        if self.provider is None:
            return
        # No network work while holding this lock or the database lock.
        with self.details_lock:
            if self.details_stop.is_set() or (self.worker and self.worker.is_alive()):
                return
            with self.database.lock:
                rows = self.database.connection.execute("""SELECT coalesce(nullif(series_id,''),source_id) album,
                    source_id FROM comics WHERE title='JM'||source_id AND source_status='online'
                    AND coalesce(root_path,'')='' ORDER BY last_read_at DESC,created_at DESC""").fetchall()
            pending = {}
            for album, source in rows:
                pending.setdefault(album, set()).add(source)
            self.retry = {album: self.retry.get(album, 0) for album in pending}
            now = time.monotonic()
            batch = [(album, pending[album]) for album, due in self.retry.items() if due <= now][:16]
            if batch:
                for album, _ in batch:
                    self.retry[album] = now + 120
                self.worker = threading.Thread(target=self.details, args=(batch,), name="shelf-metadata", daemon=True)
                self.worker.start()

    def details_status(self):
        self.schedule_details()
        with self.details_lock:
            return {"revision": self.details_revision, "working": bool(self.worker and self.worker.is_alive())}

    def stop_details(self):
        with self.details_lock:
            self.details_stop.set()
            worker = self.worker
        if worker:
            worker.join(timeout=1)
        return not worker or not worker.is_alive()

    def details(self, batch):
        for album, wanted in batch:
            if self.details_stop.is_set():
                return
            try:
                data = self.provider.inspect_series(album, background=True)
                items = data.get("items", [])
            except Exception:
                continue
            if not wanted.issubset({str(item.get("sourceId")) for item in items}):
                # A recently synced chapter may be newer than the local manifest.
                try:
                    data = self.provider.inspect_series(album, fresh=True, background=True)
                    items = data.get("items", [])
                except Exception:
                    # Matching chapters can still use the cached manifest.
                    pass
            if self.details_stop.is_set():
                return
            common = {k: data[k] for k in DETAIL_FIELDS if k in data and data[k]}
            # Album page counts describe one work, not each chapter in a series.
            if len(items) != 1:
                common.pop("pageCount", None)
            changed = False
            try:
                with self.database.lock:
                    for item in items:
                        source = str(item.get("sourceId"))
                        if source not in wanted:
                            continue
                        existing = self.database.get_comic_by_source(source)
                        if (not existing or existing["title"] != "JM" + source or existing["rootPath"]
                                or existing["sourceStatus"] != "online" or (existing["seriesId"] or source) != album):
                            continue
                        details = {**common, **{k: item[k] for k in DETAIL_FIELDS if item.get(k)}}
                        if existing["coverPath"]:
                            details.pop("coverPath", None)
                        patch = {k: v for k, v in details.items() if v != existing.get(k)}
                        if patch:
                            self.database.update_comic(existing["id"], patch)
                            changed = True
            finally:
                if changed:
                    with self.details_lock:
                        self.details_revision += 1
