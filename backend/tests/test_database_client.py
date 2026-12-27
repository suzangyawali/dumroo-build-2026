import pytest

from agenttrust.database import client as database
from agenttrust.settings import Settings


class FakeCollection:
    async def create_index(self, keys, **options):
        return options["name"]


class FakeDatabase:
    def __getitem__(self, collection_name: str) -> FakeCollection:
        return FakeCollection()


class FakeAdmin:
    def __init__(self, failure: Exception | None = None) -> None:
        self.failure = failure
        self.commands: list[object] = []

    async def command(self, command):
        self.commands.append(command)
        if self.failure:
            raise self.failure
        return {"ok": 1}


class FakeClient:
    def __init__(self, ping_failure: Exception | None = None) -> None:
        self.admin = FakeAdmin(ping_failure)
        self.database = FakeDatabase()
        self.closed = False

    def __getitem__(self, database_name: str) -> FakeDatabase:
        return self.database

    async def close(self) -> None:
        self.closed = True


def test_settings_load_database_uri_and_name_from_environment(monkeypatch):
    monkeypatch.setenv("MONGODB_URI", "mongodb://agent:secret@localhost:27017")
    monkeypatch.setenv("MONGODB_DB", "agenttrust_test")
    settings = Settings(_env_file=None)

    assert settings.mongodb_uri.get_secret_value() == "mongodb://agent:secret@localhost:27017"
    assert settings.mongodb_db == "agenttrust_test"
    assert "secret" not in repr(settings.mongodb_uri)


@pytest.mark.asyncio
async def test_open_database_pings_bootstraps_indexes_and_closes(monkeypatch):
    client = FakeClient()
    settings = Settings(_env_file=None, mongodb_uri="mongodb://localhost:27017")
    indexes_initialized = False

    def client_factory(uri: str, **options):
        assert uri == "mongodb://localhost:27017"
        assert options["serverSelectionTimeoutMS"] == settings.mongodb_server_selection_timeout_ms
        assert options["tz_aware"] is True
        return client

    async def initialize_indexes(database_handle):
        nonlocal indexes_initialized
        indexes_initialized = True
        assert database_handle is client.database

    monkeypatch.setattr(database, "AsyncMongoClient", client_factory)
    monkeypatch.setattr(database, "ensure_indexes", initialize_indexes)

    handle = await database.open_database(settings)

    assert client.admin.commands == [{"ping": 1}]
    assert indexes_initialized
    assert handle.database is client.database
    await handle.close()
    assert client.closed


@pytest.mark.asyncio
@pytest.mark.parametrize("failure_point", ["ping", "indexes"])
async def test_open_database_closes_client_and_surfaces_startup_errors(monkeypatch, failure_point):
    cause = RuntimeError(f"{failure_point} failed")
    client = FakeClient(cause if failure_point == "ping" else None)
    settings = Settings(_env_file=None, mongodb_uri="mongodb://localhost:27017")

    async def initialize_indexes(database_handle):
        if failure_point == "indexes":
            raise cause

    monkeypatch.setattr(database, "AsyncMongoClient", lambda *args, **kwargs: client)
    monkeypatch.setattr(database, "ensure_indexes", initialize_indexes)

    with pytest.raises(database.DatabaseInitializationError) as exc_info:
        await database.open_database(settings)

    assert exc_info.value.__cause__ is cause
    assert client.closed
