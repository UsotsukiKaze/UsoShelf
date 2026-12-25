from datetime import UTC, datetime, timedelta
import time

import pytest

from jmshelf.db import LibraryDatabase
from jmshelf.updates import SeriesUpdateChecker


class StubProvider:
    def __init__(self) -> None:
        self.calls: list[str] = []
        self.fresh_calls: list[bool] = []

    def inspect_series(self, source_id: str, *, fresh: bool = False, background: bool = False):
        self.calls.append(source_id)
        self.fresh_calls.append(fresh)
        return {
            "seriesId": source_id,
            "itemCount": 3,
            "items": [
                {"sourceId": "1019294", "title": "第一话", "chapterIndex": 1},
                {"sourceId": "1096733", "title": "第二话", "chapterIndex": 2},
                {"sourceId": "1200000", "title": "第三话", "chapterIndex": 3},
            ],
        }


def test_series_is_checked_once_per_day_and_records_new_chapters() -> None:
    database = LibraryDatabase()
    first = database.upsert_comic({
        "sourceId": "1019294", "seriesId": "1019294", "chapterIndex": 1, "title": "第一话",
    })
    second = database.upsert_comic({
        "sourceId": "1096733", "seriesId": "1019294", "chapterIndex": 2, "title": "第二话",
    })
    series = database.create_library_series([first["id"], second["id"]], kind="source")
    provider = StubProvider()
    checker = SeriesUpdateChecker(database, provider)  # type: ignore[arg-type]

    assert checker.is_due(series) is True
    checked = checker.check(series["id"])
    assert provider.calls == ["1019294"]
    assert provider.fresh_calls == [True]
    assert checked["newCount"] == 1
    refreshed = checked["series"]
    checked_at = datetime.fromisoformat(refreshed["lastCheckedAt"])
    assert checker.is_due(refreshed, checked_at + timedelta(hours=23)) is False
    assert checker.is_due(refreshed, checked_at + timedelta(days=1, seconds=1)) is True
    assert checked_at.tzinfo is not None and checked_at.tzinfo.utcoffset(checked_at) == UTC.utcoffset(checked_at)
    database.close()


def test_single_source_comic_is_checked_for_its_first_new_chapter() -> None:
    database = LibraryDatabase()
    first = database.upsert_comic({
        "sourceId": "1019294", "seriesId": "1019294", "chapterIndex": 1, "title": "第一话",
    })
    series = database.ensure_source_series("1019294")
    assert series is not None
    provider = StubProvider()
    checker = SeriesUpdateChecker(database, provider)  # type: ignore[arg-type]

    checked = checker.check(series["id"])

    assert checked["newCount"] == 2
    assert provider.fresh_calls == [True]
    assert [item["sourceId"] for item in checked["newItems"]] == ["1096733", "1200000"]
    assert checked["series"]["memberIds"] == [first["id"]]
    checker.close()
    database.close()


def test_failed_remote_check_does_not_claim_series_was_checked() -> None:
    database = LibraryDatabase()
    first = database.upsert_comic({"sourceId": "1019294", "seriesId": "1019294", "title": "第一话"})
    series = database.ensure_source_series("1019294")
    assert series is not None

    class FailingProvider(StubProvider):
        def inspect_series(self, source_id: str, *, fresh: bool = False, background: bool = False):
            assert fresh is True
            raise RuntimeError("JM 网络不可用")

    checker = SeriesUpdateChecker(database, FailingProvider())  # type: ignore[arg-type]
    with pytest.raises(RuntimeError, match="网络不可用"):
        checker.check(series["id"])
    failed = database.get_library_series(series["id"])
    assert failed is not None
    assert failed["lastCheckedAt"] is None
    assert failed["updateError"] == "JM 网络不可用"
    assert checker.is_due(failed)
    assert failed["memberIds"] == [first["id"]]
    database.close()


def test_startup_check_runs_even_when_series_was_checked_recently() -> None:
    database = LibraryDatabase()
    first = database.upsert_comic({
        "sourceId": "1019294", "seriesId": "1019294", "chapterIndex": 1, "title": "第一话",
    })
    second = database.upsert_comic({
        "sourceId": "1096733", "seriesId": "1019294", "chapterIndex": 2, "title": "第二话",
    })
    series = database.create_library_series([first["id"], second["id"]], kind="source")
    database.record_library_series_check(series["id"], [], checked_at=datetime.now(UTC).isoformat())
    provider = StubProvider()
    checker = SeriesUpdateChecker(database, provider)  # type: ignore[arg-type]

    assert checker.check_due() == []
    startup_results = checker.check_all()

    assert len(startup_results) == 1
    assert provider.calls == ["1019294"]
    assert provider.fresh_calls == [True]
    checker.close()
    database.close()


def test_startup_worker_exposes_completed_update_summary() -> None:
    database = LibraryDatabase()
    first = database.upsert_comic({
        "sourceId": "1019294", "seriesId": "1019294", "chapterIndex": 1, "title": "第一话",
    })
    second = database.upsert_comic({
        "sourceId": "1096733", "seriesId": "1019294", "chapterIndex": 2, "title": "第二话",
    })
    series = database.create_library_series([first["id"], second["id"]], kind="source")
    provider = StubProvider()
    checker = SeriesUpdateChecker(
        database,
        provider,  # type: ignore[arg-type]
        initial_delay_seconds=0,
        poll_seconds=60,
    )
    checker.start()
    deadline = time.monotonic() + 2
    snapshot = checker.startup_snapshot()
    while snapshot["state"] != "complete" and time.monotonic() < deadline:
        time.sleep(0.01)
        snapshot = checker.startup_snapshot()

    assert snapshot["state"] == "complete"
    assert snapshot["eligibleCount"] == 1
    assert snapshot["checkedCount"] == 1
    assert snapshot["failedCount"] == 0
    assert snapshot["updates"] == [{
        "seriesId": series["id"],
        "displayName": series["displayName"],
        "newCount": 1,
        "items": [{"sourceId": "1200000", "title": "第三话", "chapterIndex": 3}],
        "tasks": [],
        "error": "",
    }]
    checker.close()
    database.close()


def test_startup_auto_updates_before_announcing_new_chapters() -> None:
    database = LibraryDatabase()
    first = database.upsert_comic({"sourceId": "1019294", "seriesId": "1019294", "title": "第一话"})
    series = database.ensure_source_series("1019294")
    assert series is not None
    statuses = {"job-1": "queued", "job-2": "queued"}
    queued: list[str] = []

    def enqueue(result):
        queued.extend(item["sourceId"] for item in result["newItems"])
        return [{"id": "job-1"}, {"id": "job-2"}]

    checker = SeriesUpdateChecker(
        database, StubProvider(),  # type: ignore[arg-type]
        initial_delay_seconds=0,
        poll_seconds=60,
        enqueue_updates=enqueue,
        task_status=lambda task: statuses[task["id"]],
    )
    checker.start()
    deadline = time.monotonic() + 2
    while checker.startup_snapshot()["state"] != "updating" and time.monotonic() < deadline:
        time.sleep(0.01)
    assert checker.startup_snapshot()["state"] == "updating"
    assert checker.startup_snapshot()["updates"][0]["newCount"] == 2
    assert checker.startup_snapshot()["updatePendingCount"] == 2
    assert queued == ["1096733", "1200000"]
    statuses.update({"job-1": "completed", "job-2": "failed"})
    while checker.startup_snapshot()["state"] != "complete" and time.monotonic() < deadline:
        time.sleep(0.01)
    snapshot = checker.startup_snapshot()
    assert snapshot["state"] == "complete"
    assert snapshot["updateCompletedCount"] == 1
    assert snapshot["updateFailedCount"] == 1
    assert snapshot["updates"][0]["tasks"] == [{"id": "job-1"}, {"id": "job-2"}]
    checker.close()
    assert database.get_library_series(series["id"])["memberIds"] == [first["id"]]
    database.close()


def test_daily_refresh_only_checks_source_series_once_and_preserves_reader_data() -> None:
    database = LibraryDatabase()
    database.upsert_comic({"sourceId": "123450", "title": "单行本"})
    custom = [database.upsert_comic({"sourceId": sid, "seriesId": "123451", "title": sid})
              for sid in ("123451", "123452")]
    database.create_library_series([item["id"] for item in custom])
    book = database.upsert_comic({"sourceId": "123456", "seriesId": "123456", "title": "旧标题", "nickname": "别名",
                                  "progressPage": 2, "pageCount": 5})
    database.ensure_source_series("123456")
    calls = []

    class Provider:
        def inspect_series(self, source, *, fresh, background):
            calls.append((source, fresh, background))
            database.upsert_online_metadata({"albumId": source, "title": "新标题", "tags": ["非H"]})
            return {"items": [{"sourceId": source, "title": "新标题"}]}

    for _ in range(2):
        checker = SeriesUpdateChecker(database, Provider(), initial_delay_seconds=0)
        checker.start()
        deadline = time.monotonic() + 2
        while checker.startup_snapshot()["state"] != "complete" and time.monotonic() < deadline:
            time.sleep(0.01)
        assert checker.close()
        assert checker.startup_snapshot()["state"] == "complete"
    assert calls == [("123456", True, True)]
    updated = database.get_comic(book["id"])
    assert updated["title"] == "新标题"
    assert updated["tags"] == ["非H"]
    assert updated["nickname"] == "别名"
    assert updated["progressPage"] == 2
    database.close()
