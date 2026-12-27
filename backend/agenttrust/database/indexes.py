from dataclasses import dataclass

from pymongo import ASCENDING
from pymongo.asynchronous.database import AsyncDatabase

CollectionName = str
IndexKeys = tuple[tuple[str, int], ...]

COLLECTION_NAMES: tuple[CollectionName, ...] = (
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
)


@dataclass(frozen=True)
class IndexSpec:
    collection: CollectionName
    keys: IndexKeys
    name: str
    unique: bool = False
    expire_after_seconds: int | None = None


INDEXES: tuple[IndexSpec, ...] = (
    IndexSpec("owners", (("owner_id", ASCENDING),), "uq_owners_owner_id", unique=True),
    IndexSpec("agents", (("agent_id", ASCENDING),), "uq_agents_agent_id", unique=True),
    IndexSpec(
        "agents",
        (("status", ASCENDING), ("capabilities", ASCENDING)),
        "ix_agents_status_capabilities",
    ),
    IndexSpec("tasks", (("task_id", ASCENDING),), "uq_tasks_task_id", unique=True),
    IndexSpec(
        "task_assignments",
        (("task_id", ASCENDING), ("agent_id", ASCENDING)),
        "uq_task_assignments_task_agent",
        unique=True,
    ),
    IndexSpec(
        "task_artifacts",
        (("task_id", ASCENDING), ("artifact_type", ASCENDING), ("visibility", ASCENDING)),
        "ix_task_artifacts_task_type_visibility",
    ),
    IndexSpec(
        "task_artifacts",
        (("task_id", ASCENDING), ("artifact_type", ASCENDING)),
        "uq_task_artifacts_task_type",
        unique=True,
    ),
    IndexSpec("messages", (("message_id", ASCENDING),), "uq_messages_message_id", unique=True),
    IndexSpec(
        "replay_nonces",
        (("sender_id", ASCENDING), ("nonce", ASCENDING)),
        "uq_replay_nonces_sender_nonce",
        unique=True,
    ),
    IndexSpec(
        "replay_nonces",
        (("expires_at", ASCENDING),),
        "ttl_replay_nonces_expires_at",
        expire_after_seconds=0,
    ),
    IndexSpec("receipts", (("receipt_id", ASCENDING),), "uq_receipts_receipt_id", unique=True),
    IndexSpec(
        "reputation_events",
        (("source_receipt_id", ASCENDING),),
        "uq_reputation_events_source_receipt",
        unique=True,
    ),
    IndexSpec(
        "review_attempts",
        (("reviewer_agent_id", ASCENDING), ("task_id", ASCENDING)),
        "uq_review_attempts_reviewer_task",
        unique=True,
    ),
    IndexSpec(
        "review_attempts",
        (("target_agent_id", ASCENDING), ("created_at", ASCENDING)),
        "ix_review_attempts_target_created",
    ),
    IndexSpec(
        "audit_events",
        (("task_id", ASCENDING), ("timestamp", ASCENDING)),
        "ix_audit_events_task_timestamp",
    ),
    IndexSpec("audit_events", (("event_id", ASCENDING),), "uq_audit_events_event_id", unique=True),
)


async def ensure_indexes(database: AsyncDatabase) -> None:
    for spec in INDEXES:
        options: dict[str, object] = {"name": spec.name, "unique": spec.unique}
        if spec.expire_after_seconds is not None:
            options["expireAfterSeconds"] = spec.expire_after_seconds
        await database[spec.collection].create_index(spec.keys, **options)
