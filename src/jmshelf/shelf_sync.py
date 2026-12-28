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
        self.hydrated = False
        with database.lock, database.connection as db:
            db.execute("""CREATE TABLE IF NOT EXISTS shelf_replica(
                uid TEXT PRIMARY KEY, cursor INTEGER, baseline TEXT, verifier TEXT)""")

    def enable(self, uid, code, remote):
        key = key_bytes(code)
        verifier = fingerprint(key, "JmShelf shelf key:" + uid)
        info = remote("/v1/shelf?after=9223372036854775807")
        if info["verifier"] not in (None, verifier):
            raise HTTPException(403, "同步密钥与当前账号不匹配")
        with self.database.lock, self.database.connection as db:
            existing = db.execute("SELECT uid FROM shelf_replica").fetchone()
            if existing and existing[0] != uid:
                raise HTTPException(409, "此本地书架已关联其他账号，请先切回原账号")
        remote("/v1/shelf", "PUT", {"verifier": verifier, "base": info["revision"], "changes": {}})
        with self.database.lock, self.database.connection as db:
            db.execute("INSERT OR IGNORE INTO shelf_replica VALUES(?,0,'{}',?)", (uid, verifier))

    def run(self, uid, code, remote):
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
        while True:
            delta = remote("/v1/shelf?after=" + str(cursor))
            if delta["verifier"] != verifier or delta["revision"] < cursor:
                raise HTTPException(409, "云端版本或密钥已变化")
            for item, content, cursor in delta["rows"]:
                name, value = unpack(key, item, content)
                incoming[name] = value
            if not delta["more"]:
                break

        with database.lock, database.connection as db:
            # Detect edits by this connection and by other connections during network I/O.
            version = db.execute("PRAGMA data_version").fetchone()[0]
            if not incoming and self.clean == (uid, cursor, db.total_changes, version):
                if self.retry:
                    self.schedule_details()
                return {"received": 0, "sent": 0, "updated": False, "revision": cursor}
            baseline = json.loads(state[1])
            local = records(db)
            accepted = {}
            for name, value in incoming.items():
                old = baseline.get(name)
                mine = local.get(name)
                if mine != old and mine != value:
                    if old is None and value is None:
                        # A tombstone predating the first merge must not erase a new local addition.
                        continue
                    if name.startswith("progress/") and mine and value and mine[1] > value[1]:
                        baseline[name] = value
                        continue
                    if mine is None and old is not None:
                        baseline[name] = value
                        continue
                if mine != value:
                    accepted[name] = value
                if value is None:
                    baseline.pop(name, None)
                else:
                    baseline[name] = value
            if accepted:
                db.execute("BEGIN IMMEDIATE")
                sources = apply(db, accepted)
                local = records(db)
            else:
                sources = set()
            if incoming:
                db.execute("UPDATE shelf_replica SET cursor=?,baseline=? WHERE uid=?",
                           (cursor, json.dumps(baseline), uid))

            changes_seen = db.total_changes

        for source in sources:
            database.ensure_source_series(source)

        changed = [name for name in sorted(local.keys() | baseline.keys()) if local.get(name) != baseline.get(name)]
        for offset in range(0, len(changed), 500):
            names = changed[offset:offset + 500]
            batch = {fingerprint(key, name): seal(key, name, local.get(name)) for name in names}
            result = remote("/v1/shelf", "PUT", {"verifier": verifier, "base": cursor, "changes": batch})
            cursor = result["revision"]
            for name in names:
                if name in local:
                    baseline[name] = local[name]
                else:
                    baseline.pop(name, None)
            with database.lock, database.connection as db:
                db.execute("UPDATE shelf_replica SET cursor=?,baseline=? WHERE uid=?",
                           (cursor, json.dumps(baseline), uid))
                changes_seen += 1
        self.clean = (uid, cursor, changes_seen, version)
        refreshed = self.hydrated
        self.hydrated = False
        self.schedule_details()
        return {"received": len(accepted), "sent": len(changed), "updated": refreshed, "revision": cursor}

    def schedule_details(self):
        if self.worker and self.worker.is_alive():
            return
        with self.database.lock:
            rows = self.database.connection.execute("""SELECT DISTINCT coalesce(series_id,source_id) FROM comics
                WHERE title='JM'||source_id AND source_status='online' ORDER BY last_read_at DESC,created_at DESC""").fetchall()
        self.retry = {r[0]: self.retry.get(r[0], 0) for r in rows}
        ids = [album for album, due in self.retry.items() if due < time.monotonic()]
        if ids:
            self.worker = threading.Thread(target=self.details, args=(ids[:16],), daemon=True)
            self.worker.start()

    def details(self, ids):
        for album in ids:
            try:
                self.retry[album] = time.monotonic() + 120
                if hasattr(self.provider, "inspect_series"):
                    data = self.provider.inspect_series(album, background=True)
                    common = {k: data[k] for k in DETAIL_FIELDS if k in data}
                    data = {"items": [{**common, **chapter} for chapter in data["items"]]}
                else:
                    data = self.provider.lookup(album, defer_covers=True)
                for item in data.get("items") or [data]:
                    source = str(item["sourceId"])
                    with self.database.lock:
                        existing = self.database.get_comic_by_source(source)
                        if existing and existing["title"] == "JM" + source and not existing["rootPath"]:
                            details = {k: item[k] for k in DETAIL_FIELDS if k in item}
                            self.database.update_comic(existing["id"], details)
                            self.hydrated = True
            except Exception:
                self.retry[album] = time.monotonic() + 120
