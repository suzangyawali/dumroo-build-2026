from dataclasses import dataclass
from typing import Any

from pymongo import AsyncMongoClient
from pymongo.asynchronous.database import AsyncDatabase

from agenttrust.database.indexes import ensure_indexes
from agenttrust.settings import Settings


class DatabaseInitializationError(RuntimeError):
    """MongoDB could not be reached or prepared for this backend process."""


@dataclass(slots=True)
class DatabaseHandle:
    client: AsyncMongoClient[dict[str, Any]]
    database: AsyncDatabase[dict[str, Any]]

    async def close(self) -> None:
        await self.client.close()


async def open_database(settings: Settings) -> DatabaseHandle:
    client: AsyncMongoClient[dict[str, Any]] = AsyncMongoClient(
        settings.mongodb_uri.get_secret_value(),
        serverSelectionTimeoutMS=settings.mongodb_server_selection_timeout_ms,
        tz_aware=True,
    )
    try:
        await client.admin.command({"ping": 1})
        database = client[settings.mongodb_db]
        await ensure_indexes(database)
    except Exception as error:
        await client.close()
        raise DatabaseInitializationError(
            "MongoDB ping or index initialization failed"
        ) from error
    return DatabaseHandle(client=client, database=database)
