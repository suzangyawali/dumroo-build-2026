import os
from uuid import uuid4

import pytest

from agenttrust.database.client import open_database
from agenttrust.database.indexes import COLLECTION_NAMES, INDEXES, ensure_indexes
from agenttrust.settings import Settings


@pytest.mark.asyncio
async def test_mongo_bootstrap_creates_collections_and_indexes_without_seed_data():
    uri = os.getenv("MONGODB_TEST_URI")
    if not uri:
        pytest.skip("Set MONGODB_TEST_URI to run the MongoDB integration test.")

    database_name = f"agenttrust_test_{uuid4().hex}"
    settings = Settings(_env_file=None, mongodb_uri=uri, mongodb_db=database_name)
    handle = await open_database(settings)
    try:
        await ensure_indexes(handle.database)

        assert set(await handle.database.list_collection_names()) == set(COLLECTION_NAMES)
        for spec in INDEXES:
            cursor = await handle.database[spec.collection].list_indexes()
            indexes = await cursor.to_list(length=None)
            actual = next(index for index in indexes if index["name"] == spec.name)
            assert actual.get("unique", False) is spec.unique
            if spec.expire_after_seconds is not None:
                assert actual["expireAfterSeconds"] == spec.expire_after_seconds
        for collection_name in COLLECTION_NAMES:
            assert await handle.database[collection_name].count_documents({}) == 0
    finally:
        await handle.client.drop_database(database_name)
        await handle.close()
