import pytest

from agenttrust.database.indexes import COLLECTION_NAMES, INDEXES, ensure_indexes


EXPECTED_COLLECTIONS = {
    "owners",
    "agents",
    "tasks",
    "task_assignments",
    "task_artifacts",
    "messages",
    "replay_nonces",
    "receipts",
    "reputation_events",
    "review_attempts",
    "audit_events",
}


class FakeCollection:
    def __init__(self) -> None:
        self.created_indexes: list[tuple[tuple[tuple[str, int], ...], dict[str, object]]] = []

    async def create_index(self, keys, **options):
        self.created_indexes.append((tuple(keys), options))
        return options["name"]


class FakeDatabase:
    def __init__(self) -> None:
        self.collections: dict[str, FakeCollection] = {}

    def __getitem__(self, collection_name: str) -> FakeCollection:
        return self.collections.setdefault(collection_name, FakeCollection())


def test_collection_names_match_system_design():
    assert set(COLLECTION_NAMES) == EXPECTED_COLLECTIONS
    assert len(COLLECTION_NAMES) == len(EXPECTED_COLLECTIONS)


def test_required_unique_and_ttl_indexes_are_declared():
    declared = {(spec.collection, spec.keys): spec for spec in INDEXES}
    required_unique = {
        ("owners", (("owner_id", 1),)),
        ("agents", (("agent_id", 1),)),
        ("tasks", (("task_id", 1),)),
        ("task_assignments", (("task_id", 1), ("agent_id", 1))),
        ("messages", (("message_id", 1),)),
        ("replay_nonces", (("sender_id", 1), ("nonce", 1))),
        ("receipts", (("receipt_id", 1),)),
        ("reputation_events", (("source_receipt_id", 1),)),
        ("review_attempts", (("reviewer_agent_id", 1), ("task_id", 1))),
    }

    assert required_unique <= declared.keys()
    assert all(declared[key].unique for key in required_unique)
    assert declared[("replay_nonces", (("expires_at", 1),))].expire_after_seconds == 0


@pytest.mark.asyncio
async def test_ensure_indexes_applies_every_spec_with_stable_names():
    database = FakeDatabase()

    await ensure_indexes(database)

    calls = [
        (collection_name, keys, options)
        for collection_name, collection in database.collections.items()
        for keys, options in collection.created_indexes
    ]
    assert len(calls) == len(INDEXES)
    assert {options["name"] for _, _, options in calls} == {spec.name for spec in INDEXES}
    assert {collection_name for collection_name, _, _ in calls} == EXPECTED_COLLECTIONS
