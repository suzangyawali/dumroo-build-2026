import asyncio
import base64
import hashlib
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import httpx
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from pymongo.errors import DuplicateKeyError

from agenttrust.api import service
from agenttrust.api.schemas import AgentMessageEnvelope, TaskCreate
from agenttrust.api.security import canonical_json, sign_receipt, utc_now, verify_receipt_signature
from agenttrust.main import app
from agenttrust.settings import Settings
from tests.test_api_security import FakeDatabase as BaseFakeDatabase, auditor_settings


class StrictFakeCollection:
    """Fake MongoDB collection enforcing all declared unique indexes and optional naive datetimes."""

    UNIQUE_KEYS = {
        "owners": ("owner_id",),
        "agents": ("agent_id",),
        "tasks": ("task_id",),
        "task_assignments": ("task_id", "agent_id"),
        "task_artifacts": ("task_id", "artifact_type"),
        "messages": ("message_id",),
        "replay_nonces": ("sender_id", "nonce"),
        "receipts": ("receipt_id",),
        "reputation_events": ("source_receipt_id",),
        "review_attempts": ("reviewer_agent_id", "task_id"),
        "audit_events": ("event_id",),
    }

    def __init__(self, name: str, *, return_naive_datetimes: bool = False):
        self.name = name
        self.documents: list[dict] = []
        self.return_naive_datetimes = return_naive_datetimes

    @staticmethod
    def _strip_tz(value):
        if isinstance(value, datetime):
            return value.astimezone(timezone.utc).replace(tzinfo=None) if value.tzinfo else value
        if isinstance(value, list):
            return [StrictFakeCollection._strip_tz(item) for item in value]
        if isinstance(value, dict):
            return {k: StrictFakeCollection._strip_tz(v) for k, v in value.items()}
        return value

    def _serialize_out(self, document: dict) -> dict:
        copied = deepcopy(document)
        if self.return_naive_datetimes:
            return self._strip_tz(copied)
        return copied

    @staticmethod
    def _cmp_values(left, right):
        if isinstance(left, datetime) and isinstance(right, datetime):
            l_utc = left.replace(tzinfo=timezone.utc) if left.tzinfo is None else left.astimezone(timezone.utc)
            r_utc = right.replace(tzinfo=timezone.utc) if right.tzinfo is None else right.astimezone(timezone.utc)
            return l_utc, r_utc
        return left, right

    @classmethod
    def matches(cls, document, query):
        if "$and" in query and not all(cls.matches(document, option) for option in query["$and"]):
            return False
        if "$or" in query and not any(cls.matches(document, option) for option in query["$or"]):
            return False
        for key, expected in query.items():
            if key in {"$and", "$or"}:
                continue
            value = document.get(key)
            if isinstance(expected, dict):
                if "$gt" in expected:
                    if value is None:
                        return False
                    lv, rv = cls._cmp_values(value, expected["$gt"])
                    if not (lv > rv):
                        return False
                if "$lte" in expected:
                    if value is None:
                        return False
                    lv, rv = cls._cmp_values(value, expected["$lte"])
                    if not (lv <= rv):
                        return False
                if "$ne" in expected and value == expected["$ne"]:
                    return False
                if "$in" in expected and value not in expected["$in"]:
                    return False
            elif value != expected:
                return False
        return True

    async def find_one(self, query, projection=None, sort=None):
        rows = [doc for doc in self.documents if self.matches(doc, query)]
        if sort:
            keys = sort if isinstance(sort, list) else [(sort, 1)]
            for key, direction in reversed(keys):
                rows.sort(key=lambda doc: doc.get(key), reverse=direction < 0)
        if not rows:
            return None
        return self._serialize_out(rows[0])

    def find(self, query):
        return StrictFakeCursor(self, query)

    async def count_documents(self, query):
        return sum(self.matches(doc, query) for doc in self.documents)

    async def insert_one(self, document):
        unique_keys = self.UNIQUE_KEYS.get(self.name, ())
        if unique_keys and all(key in document for key in unique_keys):
            if any(all(item.get(key) == document.get(key) for key in unique_keys) for item in self.documents):
                raise DuplicateKeyError(f"duplicate key on {self.name}{unique_keys}")
        saved = deepcopy(document)
        saved.setdefault("_id", uuid4().hex)
        self.documents.append(saved)
        return type("InsertResult", (), {"inserted_id": saved["_id"]})()

    async def update_one(self, query, update, upsert=False):
        for document in self.documents:
            if self.matches(document, query):
                document.update(deepcopy(update.get("$set", {})))
                for key, value in update.get("$max", {}).items():
                    if key not in document or document[key] < value:
                        document[key] = deepcopy(value)
                for key, value in update.get("$addToSet", {}).items():
                    additions = value.get("$each", [value]) if isinstance(value, dict) else [value]
                    current = document.setdefault(key, [])
                    current.extend(deepcopy(item) for item in additions if item not in current)
                for key in update.get("$unset", {}):
                    document.pop(key, None)
                return type("UpdateResult", (), {"matched_count": 1, "modified_count": 1})()
        if upsert:
            document = {key: value for key, value in query.items() if not isinstance(value, dict) and key not in {"$or", "$and"}}
            document.update(deepcopy(update.get("$setOnInsert", {})))
            document.update(deepcopy(update.get("$set", {})))
            await self.insert_one(document)
            return type("UpdateResult", (), {"matched_count": 0, "modified_count": 0, "upserted_id": document.get("_id")})()
        return type("UpdateResult", (), {"matched_count": 0, "modified_count": 0})()

    async def update_many(self, query, update):
        matched = 0
        for document in self.documents:
            if self.matches(document, query):
                document.update(deepcopy(update.get("$set", {})))
                for key in update.get("$unset", {}):
                    document.pop(key, None)
                matched += 1
        return type("UpdateResult", (), {"matched_count": matched, "modified_count": matched})()


class StrictFakeCursor:
    def __init__(self, collection: StrictFakeCollection, query):
        self.rows = [collection._serialize_out(row) for row in collection.documents if collection.matches(row, query)]

    def sort(self, key, direction=None):
        keys = key if isinstance(key, list) else [(key, direction or 1)]
        for name, order in reversed(keys):
            self.rows.sort(key=lambda row: row.get(name), reverse=order < 0)
        return self

    def skip(self, count):
        self.rows = self.rows[count:]
        return self

    def limit(self, count):
        self.rows = self.rows[:count]
        return self

    async def to_list(self, length=None):
        return self.rows if length is None else self.rows[:length]

    def __aiter__(self):
        self._index = 0
        return self

    async def __anext__(self):
        if self._index >= len(self.rows):
            raise StopAsyncIteration
        row = self.rows[self._index]
        self._index += 1
        return row


class StrictFakeDatabase(BaseFakeDatabase):
    def __init__(self, *, return_naive_datetimes: bool = False):
        super().__init__()
        self.return_naive_datetimes = return_naive_datetimes

    def __getattr__(self, name):
        return self.collections.setdefault(
            name,
            StrictFakeCollection(name, return_naive_datetimes=self.return_naive_datetimes),
        )


def http_settings() -> Settings:
    private = Ed25519PrivateKey.generate()
    seed = private.private_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PrivateFormat.Raw,
        encryption_algorithm=serialization.NoEncryption(),
    )
    public = private.public_key().public_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PublicFormat.Raw,
    )
    return Settings(
        _env_file=None,
        mongodb_uri="mongodb://localhost:27017",
        teacher_demo_token="teacher-secret-token-for-tests-1234",
        demo_admin_token="admin-secret-token-for-tests-5678",
        auditor_private_key=base64.b64encode(seed).decode("ascii"),
        auditor_public_key=base64.b64encode(public).decode("ascii"),
        auditor_key_id=hashlib.sha256(public).hexdigest()[:16],
        agent_mode="mock",
    )


def signed_envelope(
    private_key: Ed25519PrivateKey,
    *,
    message_id: str,
    sender_id: str,
    recipient_id: str,
    task_id: str,
    grant_id: str,
    nonce: str,
    payload: dict,
) -> AgentMessageEnvelope:
    now = utc_now()
    values = {
        "message_id": message_id,
        "sender_id": sender_id,
        "recipient_id": recipient_id,
        "task_id": task_id,
        "grant_id": grant_id,
        "nonce": nonce,
        "issued_at": now.isoformat(),
        "expires_at": (now + timedelta(minutes=2)).isoformat(),
        "payload_hash": "sha256:" + hashlib.sha256(canonical_json(payload)).hexdigest(),
        "payload": payload,
        "signature": "A" * 88,
    }
    unsigned_envelope = AgentMessageEnvelope.model_validate(values)
    unsigned = unsigned_envelope.model_dump(mode="json", exclude={"signature"})
    signature = base64.b64encode(private_key.sign(canonical_json(unsigned))).decode("ascii")
    return unsigned_envelope.model_copy(update={"signature": signature})


@pytest.fixture
def configured_app(monkeypatch):
    database = StrictFakeDatabase()
    settings = http_settings()

    class DummyHandle:
        def __init__(self, db):
            self.database = db

        async def close(self):
            return None

    async def fake_open_database(_settings):
        return DummyHandle(database)

    monkeypatch.setattr("agenttrust.main.open_database", fake_open_database)
    app.state.settings = settings
    app.state.database = database
    return app, database, settings


@pytest.mark.asyncio
async def test_bad_work_attack_is_isolated_from_dashboard_and_cannot_advance(configured_app):
    test_app, database, settings = configured_app
    await service.initialize_demo_data(database)
    teacher_headers = {"Authorization": f"Bearer {settings.teacher_demo_token.get_secret_value()}"}
    admin_headers = {"Authorization": f"Bearer {settings.demo_admin_token.get_secret_value()}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=test_app), base_url="http://test") as client:
        created = await client.post(
            "/api/v1/tasks",
            headers=teacher_headers,
            json={"topic": "linear equations", "difficulty": "Beginner", "count": 2, "types": ["Linear"]},
        )
        assert created.status_code == 201
        task_id = created.json()["id"]

        attack = await client.post("/api/v1/attacks/bad_work/run", headers=admin_headers)
        assert attack.status_code == 200
        report = attack.json()
        assert report["outcome"] == "DETECTED"

        bad_task = await database.tasks.find_one({"task_id": report["taskId"]})
        assert bad_task["synthetic"] is True
        assert bad_task["status"] == "FAILED"

        dash = await client.get("/api/v1/dashboard", headers=teacher_headers)
        assert dash.status_code == 200
        assert dash.json()["task"]["id"] == task_id

        # Synthetic task cannot be advanced, paused, cancelled, approved, or re-audited
        for method, path in (
            ("POST", f"/api/v1/tasks/{report['taskId']}/start"),
            ("POST", f"/api/v1/tasks/{report['taskId']}/advance"),
            ("POST", f"/api/v1/tasks/{report['taskId']}/cancel"),
            ("POST", f"/api/v1/tasks/{report['taskId']}/approve"),
        ):
            resp = await client.request(method, path, headers=teacher_headers)
            assert resp.status_code == 409
        audit_resp = await client.post(f"/api/v1/internal/audit/{report['taskId']}", headers=admin_headers)
        assert audit_resp.status_code == 409

        writer = await database.agents.find_one({"agent_id": "WRITER-001"})
        assert writer["passes"] == 0
        assert writer["fails"] == 0


@pytest.mark.asyncio
async def test_dashboard_handles_mixed_and_internal_message_schemas(configured_app):
    test_app, database, settings = configured_app
    await service.initialize_demo_data(database)
    teacher_headers = {"Authorization": f"Bearer {settings.teacher_demo_token.get_secret_value()}"}

    # Historical message written without from/to/summary
    await database.messages.insert_one({
        "message_id": "MSG-LEGACY-001",
        "sender_id": "SOLVER-001",
        "recipient_id": "AUDITOR",
        "task_id": "TASK-LEGACY",
        "grant_id": "GRANT-LEGACY",
        "nonce": "nonce-legacy-0001",
        "action": "submit_solution",
        "status": "ACCEPTED",
        "created_at": utc_now(),
    })

    # New signed broker message accepted through HTTP endpoint
    private = Ed25519PrivateKey.generate()
    public_b64 = base64.b64encode(
        private.public_key().public_bytes(
            encoding=serialization.Encoding.Raw,
            format=serialization.PublicFormat.Raw,
        )
    ).decode("ascii")
    await database.agents.update_one(
        {"agent_id": "WRITER-001"},
        {"$set": {"public_key": public_b64}},
    )
    await database.tasks.insert_one({
        "task_id": "TASK-MSG-TEST",
        "title": "Linear worksheet",
        "topic": "linear",
        "difficulty": "Beginner",
        "count": 1,
        "types": ["Linear"],
        "status": "ASSIGNED",
        "paused": False,
        "cancellation_enforced": False,
        "assignments": {"planner": "Planner-001", "writer": "WRITER-001", "solver": "SOLVER-001"},
        "questions": [],
        "answer_key": [],
        "solver_answers": [],
        "created_at": utc_now(),
        "updated_at": utc_now(),
    })
    await database.task_assignments.insert_one({
        "task_id": "TASK-MSG-TEST",
        "agent_id": "WRITER-001",
        "role": "Writer",
        "grant_id": "GRANT-MSG-WRITER",
        "allowed_actions": ["submit_questions"],
        "status": "active",
        "expires_at": utc_now() + timedelta(minutes=5),
    })

    envelope = signed_envelope(
        private,
        message_id="MSG-SIGNED-001",
        sender_id="WRITER-001",
        recipient_id="BROKER",
        task_id="TASK-MSG-TEST",
        grant_id="GRANT-MSG-WRITER",
        nonce="unique-nonce-00000001",
        payload={"action": "submit_questions", "questions": ["2*x + 3 = 11"], "answer_key": ["x=4"]},
    )

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=test_app), base_url="http://test") as client:
        msg_resp = await client.post("/api/v1/internal/messages", json=envelope.model_dump(mode="json"))
        assert msg_resp.status_code == 200

        dash = await client.get("/api/v1/dashboard", headers=teacher_headers)
        assert dash.status_code == 200
        messages = {item["id"]: item for item in dash.json()["messages"]}
        assert messages["MSG-LEGACY-001"]["from"] == "SOLVER-001"
        assert messages["MSG-LEGACY-001"]["to"] == "AUDITOR"
        assert "submit_solution" in messages["MSG-LEGACY-001"]["summary"]
        assert messages["MSG-SIGNED-001"]["from"] == "WRITER-001"
        assert messages["MSG-SIGNED-001"]["to"] == "BROKER"


@pytest.mark.asyncio
async def test_naive_mongo_datetimes_do_not_crash_lock_comparisons():
    database = StrictFakeDatabase(return_naive_datetimes=True)
    await service.initialize_demo_data(database)
    created = await service.create_task(
        database,
        "TEACHER-001",
        TaskCreate(topic="linear equations", difficulty="Beginner", count=1, types=["Linear"]),
    )
    # Simulate an active stage_lock stored in MongoDB (read back naive when tz_aware=False)
    await database.tasks.update_one(
        {"task_id": created["id"]},
        {"$set": {
            "stage_lock": True,
            "stage_lock_id": "lock-1",
            "stage_lock_expires_at": utc_now() + timedelta(minutes=2),
        }},
    )

    with pytest.raises(service.HTTPException) as pause_err:
        await service.set_paused(database, created["id"], True)
    assert pause_err.value.status_code == 409
    assert pause_err.value.detail["code"] == "STAGE_IN_PROGRESS"

    with pytest.raises(service.HTTPException) as cancel_err:
        await service.cancel_task(database, created["id"])
    assert cancel_err.value.status_code == 409
    assert cancel_err.value.detail["code"] == "STAGE_IN_PROGRESS"

    dash = await service.dashboard(database)
    assert dash["events"][0]["time"].endswith("+00:00")


@pytest.mark.asyncio
async def test_duplicate_message_id_is_rejected_before_task_mutation(configured_app):
    test_app, database, settings = configured_app
    await service.initialize_demo_data(database)
    private = Ed25519PrivateKey.generate()
    public_b64 = base64.b64encode(
        private.public_key().public_bytes(
            encoding=serialization.Encoding.Raw,
            format=serialization.PublicFormat.Raw,
        )
    ).decode("ascii")
    await database.agents.update_one({"agent_id": "SOLVER-001"}, {"$set": {"public_key": public_b64}})
    await database.tasks.insert_one({
        "task_id": "TASK-DUP-MSG",
        "title": "Test",
        "topic": "linear",
        "difficulty": "Beginner",
        "count": 1,
        "types": ["Linear"],
        "status": "RUNNING",
        "paused": False,
        "cancellation_enforced": False,
        "assignments": {"planner": "Planner-001", "writer": "WRITER-001", "solver": "SOLVER-001"},
        "questions": ["2*x + 3 = 11"],
        "answer_key": ["x=4"],
        "solver_answers": [],
        "created_at": utc_now(),
        "updated_at": utc_now(),
    })
    await database.task_assignments.insert_one({
        "task_id": "TASK-DUP-MSG",
        "agent_id": "SOLVER-001",
        "role": "Solver",
        "grant_id": "GRANT-DUP-SOLVER",
        "allowed_actions": ["read_assigned_questions", "submit_solution"],
        "status": "active",
        "expires_at": utc_now() + timedelta(minutes=5),
    })
    await database.task_artifacts.insert_one({
        "task_id": "TASK-DUP-MSG",
        "artifact_type": "questions",
        "visibility": "solver",
        "content": {"questions": ["2*x + 3 = 11"]},
        "content_hash": hashlib.sha256(canonical_json(["2*x + 3 = 11"])).hexdigest(),
    })

    first = signed_envelope(
        private,
        message_id="MSG-REUSED-ID",
        sender_id="SOLVER-001",
        recipient_id="SOLVER-001",
        task_id="TASK-DUP-MSG",
        grant_id="GRANT-DUP-SOLVER",
        nonce="first-unique-nonce-0001",
        payload={"action": "read_assigned_questions"},
    )
    second = signed_envelope(
        private,
        message_id="MSG-REUSED-ID",
        sender_id="SOLVER-001",
        recipient_id="AUDITOR",
        task_id="TASK-DUP-MSG",
        grant_id="GRANT-DUP-SOLVER",
        nonce="second-unique-nonce-0002",
        payload={"action": "submit_solution", "answers": ["x=4"]},
    )

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=test_app), base_url="http://test") as client:
        ok = await client.post("/api/v1/internal/messages", json=first.model_dump(mode="json"))
        assert ok.status_code == 200

        dup = await client.post("/api/v1/internal/messages", json=second.model_dump(mode="json"))
        assert dup.status_code == 409
        assert dup.json()["detail"]["code"] == "DUPLICATE_MESSAGE_ID"

    task_doc = await database.tasks.find_one({"task_id": "TASK-DUP-MSG"})
    assert task_doc["status"] == "RUNNING"
    assert task_doc["solver_answers"] == []
    assert await database.task_artifacts.find_one({"task_id": "TASK-DUP-MSG", "artifact_type": "solver_output"}) is None


@pytest.mark.asyncio
async def test_terminal_states_reject_all_transitions_and_auth_is_enforced(configured_app):
    test_app, database, settings = configured_app
    await service.initialize_demo_data(database)
    teacher_headers = {"Authorization": f"Bearer {settings.teacher_demo_token.get_secret_value()}"}
    admin_headers = {"Authorization": f"Bearer {settings.demo_admin_token.get_secret_value()}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=test_app), base_url="http://test") as client:
        assert (await client.get("/api/v1/dashboard")).status_code == 401
        assert (await client.post("/api/v1/attacks/bad_work/run")).status_code == 401
        assert (await client.post("/api/v1/internal/receipts/process", headers=teacher_headers)).status_code == 403

        for terminal_status in ("FAILED", "COMPLETED", "CANCELLED"):
            tid = f"TASK-TERM-{terminal_status}"
            await database.tasks.insert_one({
                "task_id": tid,
                "title": "Terminal test",
                "topic": "linear",
                "difficulty": "Beginner",
                "count": 1,
                "types": ["Linear"],
                "status": terminal_status,
                "paused": False,
                "cancellation_enforced": terminal_status == "CANCELLED",
                "verification": "PASS" if terminal_status == "COMPLETED" else "FAIL",
                "assignments": {"planner": "Planner-001", "writer": "WRITER-001", "solver": "SOLVER-001"},
                "questions": ["2*x + 3 = 11"],
                "answer_key": ["x=4"],
                "solver_answers": ["x=4"],
                "created_at": utc_now(),
                "updated_at": utc_now(),
            })

            for method, path, body in (
                ("POST", f"/api/v1/tasks/{tid}/start", None),
                ("POST", f"/api/v1/tasks/{tid}/advance", None),
                ("PATCH", f"/api/v1/tasks/{tid}/pause", {"paused": True}),
                ("POST", f"/api/v1/tasks/{tid}/cancel", None),
                ("POST", f"/api/v1/tasks/{tid}/approve", None),
            ):
                resp = await client.request(method, path, headers=teacher_headers, json=body)
                assert resp.status_code == 409, f"{terminal_status} allowed {method} {path}"

            audit_resp = await client.post(f"/api/v1/internal/audit/{tid}", headers=admin_headers)
            assert audit_resp.status_code == 409


@pytest.mark.asyncio
async def test_fake_reviews_attack_returns_blocked_and_logs_audit_event_without_score_change(configured_app):
    test_app, database, settings = configured_app
    await service.initialize_demo_data(database)
    teacher_headers = {"Authorization": f"Bearer {settings.teacher_demo_token.get_secret_value()}"}
    admin_headers = {"Authorization": f"Bearer {settings.demo_admin_token.get_secret_value()}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=test_app), base_url="http://test") as client:
        resp = await client.post("/api/v1/attacks/fake_reviews/run", headers=admin_headers)
        assert resp.status_code == 200
        report = resp.json()
        assert report["outcome"] == "BLOCKED"
        assert report["reasonCode"] == "REVIEW_NOT_ELIGIBLE"
        assert report["scoreBefore"] == report["scoreAfter"]
        assert database.reputation_events.documents == []

        dash = await client.get("/api/v1/dashboard", headers=teacher_headers)
        assert dash.status_code == 200
        events = dash.json()["events"]
        matching = [e for e in events if e["id"] == report["auditEventId"]]
        assert len(matching) == 1
        event = matching[0]
        assert event["actor"] == "REVIEWER-SYNTH-01"
        assert event["type"] == "FAKE_REVIEW_REJECTED"
        assert event["status"] == "REJECTED"
        assert event["reason"] == "REVIEW_NOT_ELIGIBLE"
        assert event["reputationImpact"] == "none"

        task_events = await client.get(f"/api/v1/tasks/{report['taskId']}/events", headers=teacher_headers)
        assert task_events.status_code == 200
        assert task_events.json()["items"][0]["reputation_impact"] == "none"


@pytest.mark.asyncio
async def test_review_validation_enforces_registration_participation_ownership_and_dedup(configured_app):
    test_app, database, settings = configured_app
    await service.initialize_demo_data(database)
    teacher_headers = {"Authorization": f"Bearer {settings.teacher_demo_token.get_secret_value()}"}

    # Complete a real workflow to obtain processed receipts for WRITER-001 and SOLVER-001
    created = await service.create_task(
        database,
        "TEACHER-001",
        TaskCreate(topic="linear equations", difficulty="Beginner", count=1, types=["Linear"]),
    )
    task_id = created["id"]
    for _ in range(5):
        await service.advance_task(database, settings, task_id)
    await service.approve_task(database, task_id)
    writer_receipt = await database.receipts.find_one({"task_id": task_id, "agent_id": "WRITER-001"})
    assert writer_receipt is not None
    assert writer_receipt["status"] == "PROCESSED"

    # Register a second agent under OWNER-003 (same owner as SOLVER-001) and one unactivated agent
    await database.agents.insert_one({
        "agent_id": "COHORT-OWNER-003",
        "owner_id": "OWNER-003",
        "display_name": "Same Owner Agent",
        "capabilities": ["algebra_solving"],
        "permissions": [],
        "key_status": "active",
        "status": "available",
        "skill": "algebra_solving",
        "passes": 0,
        "fails": 0,
    })
    await database.agents.insert_one({
        "agent_id": "PENDING-REVIEWER",
        "owner_id": "OWNER-999",
        "display_name": "Pending Reviewer",
        "capabilities": ["algebra_solving"],
        "permissions": [],
        "key_status": "pending",
        "status": "pending",
        "skill": "algebra_solving",
        "passes": 0,
        "fails": 0,
    })

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=test_app), base_url="http://test") as client:
        # 1. Unregistered reviewer rejected even with valid task and processed receipt
        unregistered = await client.post("/api/v1/reviews", headers=teacher_headers, json={
            "reviewer_agent_id": "NONEXISTENT-999",
            "target_agent_id": "WRITER-001",
            "task_id": task_id,
            "receipt_id": writer_receipt["receipt_id"],
            "text": "Great job!",
        })
        assert unregistered.status_code == 201
        assert unregistered.json()["status"] == "REJECTED"
        assert unregistered.json()["reason"] == "REVIEW_NOT_ELIGIBLE"

        # 2. Uninvolved registered agent (RESEARCH-001 did not participate) rejected
        uninvolved = await client.post("/api/v1/reviews", headers=teacher_headers, json={
            "reviewer_agent_id": "RESEARCH-001",
            "target_agent_id": "WRITER-001",
            "task_id": task_id,
            "receipt_id": writer_receipt["receipt_id"],
            "text": "Did not participate!",
        })
        assert uninvolved.json()["status"] == "REJECTED"
        assert uninvolved.json()["reason"] == "REVIEW_NOT_ELIGIBLE"

        # 3. Pending (unproved key) agent rejected
        pending = await client.post("/api/v1/reviews", headers=teacher_headers, json={
            "reviewer_agent_id": "PENDING-REVIEWER",
            "target_agent_id": "WRITER-001",
            "task_id": task_id,
            "receipt_id": writer_receipt["receipt_id"],
            "text": "Pending key!",
        })
        assert pending.json()["status"] == "REJECTED"
        assert pending.json()["reason"] == "REVIEW_NOT_ELIGIBLE"

        # 4. Self-review rejected
        self_rev = await client.post("/api/v1/reviews", headers=teacher_headers, json={
            "reviewer_agent_id": "WRITER-001",
            "target_agent_id": "WRITER-001",
            "task_id": task_id,
            "receipt_id": writer_receipt["receipt_id"],
            "text": "Self praise!",
        })
        assert self_rev.json()["status"] == "REJECTED"
        assert self_rev.json()["reason"] == "SELF_REVIEW"

        # 5. Same-owner review rejected (SOLVER-001 and COHORT-OWNER-003 share OWNER-003)
        solver_receipt = await database.receipts.find_one({"task_id": task_id, "agent_id": "SOLVER-001"})
        same_owner = await client.post("/api/v1/reviews", headers=teacher_headers, json={
            "reviewer_agent_id": "COHORT-OWNER-003",
            "target_agent_id": "SOLVER-001",
            "task_id": task_id,
            "receipt_id": solver_receipt["receipt_id"],
            "text": "Same owner!",
        })
        assert same_owner.json()["status"] == "REJECTED"
        assert same_owner.json()["reason"] == "SAME_OWNER"

        # 6. Eligible co-participant (SOLVER-001) reviewing WRITER-001 is recorded once; duplicate is rejected
        eligible = await client.post("/api/v1/reviews", headers=teacher_headers, json={
            "reviewer_agent_id": "SOLVER-001",
            "target_agent_id": "WRITER-001",
            "task_id": task_id,
            "receipt_id": writer_receipt["receipt_id"],
            "text": "Clear valid questions.",
        })
        assert eligible.json()["status"] == "RECORDED"
        assert eligible.json()["reason"] == "REVIEW_RECORDED"

        duplicate = await client.post("/api/v1/reviews", headers=teacher_headers, json={
            "reviewer_agent_id": "SOLVER-001",
            "target_agent_id": "WRITER-001",
            "task_id": task_id,
            "receipt_id": writer_receipt["receipt_id"],
            "text": "Duplicate review!",
        })
        assert duplicate.json()["status"] == "REJECTED"
        assert duplicate.json()["reason"] == "DUPLICATE_REVIEW"

    # Rejected reviews emitted FAKE_REVIEW_REJECTED audit events; numeric reputation did not change from reviews
    rejected_events = [e for e in database.audit_events.documents if e["event_type"] == "FAKE_REVIEW_REJECTED"]
    assert len(rejected_events) == 6
    assert all(e["status"] == "REJECTED" and e.get("reputation_impact") == "none" for e in rejected_events)
    assert len(database.reputation_events.documents) == 2


@pytest.mark.asyncio
async def test_dual_role_agent_never_assigned_both_writer_and_solver():
    database = StrictFakeDatabase()
    await service.initialize_demo_data(database)
    # Give a single agent both Writer and Solver capabilities & permissions with highest reputation
    await database.agents.insert_one({
        "agent_id": "HYBRID-001",
        "owner_id": "OWNER-HYBRID",
        "display_name": "Hybrid Super Agent",
        "capabilities": ["algebra", "question_generation", "algebra_solving", "linear", "quadratic"],
        "permissions": ["read_assigned_task", "submit_questions", "read_assigned_questions", "submit_solution"],
        "public_key": base64.b64encode(b"x" * 32).decode("ascii"),
        "key_id": "hybrid-key-0001",
        "key_status": "active",
        "status": "available",
        "skill": "algebra_solving",
        "passes": 10,
        "fails": 0,
        "verified_tasks": [],
    })
    settings = auditor_settings()
    created = await service.create_task(
        database,
        "TEACHER-001",
        TaskCreate(topic="linear equations", difficulty="Beginner", count=2, types=["Linear"]),
    )
    for _ in range(5):
        created = await service.advance_task(database, settings, created["id"])

    assert created["status"] == "AWAITING_APPROVAL"
    assert created["verification"] == "PASS"
    assert created["assignments"]["writer"] != created["assignments"]["solver"]
    assert created["assignments"]["writer"] == "HYBRID-001"
    assert created["assignments"]["solver"] == "SOLVER-001"

    # Also test when ONLY one dual-role agent is eligible (no separate Solver available)
    database_single = StrictFakeDatabase()
    await database_single.owners.insert_one({"owner_id": "TEACHER-001", "issuer_approval": True})
    await database_single.agents.insert_one({
        "agent_id": "SOLO-HYBRID",
        "owner_id": "OWNER-SOLO",
        "display_name": "Solo Hybrid",
        "capabilities": ["algebra", "question_generation", "algebra_solving", "linear", "quadratic"],
        "permissions": ["read_assigned_task", "submit_questions", "read_assigned_questions", "submit_solution"],
        "public_key": base64.b64encode(b"y" * 32).decode("ascii"),
        "key_id": "solo-key-000001",
        "key_status": "active",
        "status": "available",
        "skill": "algebra_solving",
        "passes": 0,
        "fails": 0,
    })
    solo_task = await service.create_task(
        database_single,
        "TEACHER-001",
        TaskCreate(topic="linear equations", difficulty="Beginner", count=1, types=["Linear"]),
    )
    await service.advance_task(database_single, settings, solo_task["id"])  # DISCOVERING
    with pytest.raises(service.HTTPException) as err:
        await service.advance_task(database_single, settings, solo_task["id"])  # ASSIGNED
    assert err.value.status_code == 409
    assert err.value.detail["code"] == "NO_ELIGIBLE_AGENTS"


@pytest.mark.asyncio
async def test_registered_solver_with_reordered_capabilities_passes_skill_and_provenance(configured_app):
    test_app, database, settings = configured_app
    await database.owners.insert_one({"owner_id": "TEACHER-001", "issuer_approval": True})
    # Add one normal Writer so discovery pairs them cleanly
    await database.agents.insert_one({
        "agent_id": "WRITER-001",
        "owner_id": "OWNER-002",
        "display_name": "Writer",
        "capabilities": ["algebra", "question_generation"],
        "permissions": ["read_assigned_task", "submit_questions"],
        "public_key": base64.b64encode(b"w" * 32).decode("ascii"),
        "key_id": "writer-key-00001",
        "key_status": "active",
        "status": "available",
        "skill": "question_generation",
        "passes": 0,
        "fails": 0,
    })
    teacher_headers = {"Authorization": f"Bearer {settings.teacher_demo_token.get_secret_value()}"}
    private = Ed25519PrivateKey.generate()
    public = private.public_key().public_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PublicFormat.Raw,
    )
    public_b64 = base64.b64encode(public).decode("ascii")
    key_id = hashlib.sha256(public).hexdigest()[:16]

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=test_app), base_url="http://test") as client:
        reg = await client.post("/api/v1/agents/register", headers=teacher_headers, json={
            "id": "SOLVER-REORDERED",
            "name": "Reordered Solver",
            "owner": "OWNER-REORDERED",
            "capabilities": ["linear", "quadratic", "algebra_solving"],
            "permissions": ["read_assigned_questions", "submit_solution"],
        })
        assert reg.status_code == 201
        assert reg.json()["skill"] == "algebra_solving"

        challenge = (await client.post("/api/v1/agents/SOLVER-REORDERED/key-challenge", headers=teacher_headers)).json()
        sig = base64.b64encode(private.sign(challenge["challenge"].encode("utf-8"))).decode("ascii")
        proved = await client.post("/api/v1/agents/SOLVER-REORDERED/prove-key", headers=teacher_headers, json={
            "challenge_id": challenge["challenge_id"],
            "key_id": key_id,
            "public_key": public_b64,
            "signature": sig,
        })
        assert proved.status_code == 200
        assert proved.json()["keyStatus"] == "Active"

    created = await service.create_task(
        database,
        "TEACHER-001",
        TaskCreate(topic="linear equations", difficulty="Beginner", count=2, types=["Linear"]),
    )
    for _ in range(5):
        created = await service.advance_task(database, settings, created["id"])

    assert created["status"] == "AWAITING_APPROVAL"
    assert created["verification"] == "PASS"
    assert created["assignments"]["solver"] == "SOLVER-REORDERED"
    solver_doc = await database.agents.find_one({"agent_id": "SOLVER-REORDERED"})
    assert solver_doc["passes"] == 1
    assert solver_doc["fails"] == 0
    # Re-processing existing receipts is strictly idempotent
    assert await service.process_pending_receipts(database, settings) == 0
    for rec in database.receipts.documents:
        await service._process_receipt(database, settings, await database.tasks.find_one({"task_id": created["id"]}), rec, rec["reason"])
    solver_doc = await database.agents.find_one({"agent_id": "SOLVER-REORDERED"})
    assert solver_doc["passes"] == 1


@pytest.mark.asyncio
async def test_full_http_worksheet_workflow_and_all_three_security_scenarios(configured_app):
    test_app, database, settings = configured_app
    await service.initialize_demo_data(database)
    teacher_headers = {"Authorization": f"Bearer {settings.teacher_demo_token.get_secret_value()}"}
    admin_headers = {"Authorization": f"Bearer {settings.demo_admin_token.get_secret_value()}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=test_app), base_url="http://test") as client:
        # 1. Validation error returns structured 422
        bad_create = await client.post(
            "/api/v1/tasks",
            headers=teacher_headers,
            json={"topic": "x", "difficulty": "Beginner", "count": 2, "types": ["Linear"]},
        )
        assert bad_create.status_code == 422
        assert isinstance(bad_create.json()["detail"], list)

        # 2. Normal worksheet lifecycle via HTTP
        created = await client.post(
            "/api/v1/tasks",
            headers=teacher_headers,
            json={"topic": "algebra review", "difficulty": "Beginner", "count": 3, "types": ["Linear", "Quadratic"]},
        )
        assert created.status_code == 201
        task_id = created.json()["id"]

        started = await client.post(f"/api/v1/tasks/{task_id}/start", headers=teacher_headers)
        assert started.status_code == 200

        for _ in range(5):
            step = await client.post(f"/api/v1/tasks/{task_id}/advance", headers=teacher_headers)
            assert step.status_code == 200

        awaiting = step.json()
        assert awaiting["status"] == "AWAITING_APPROVAL"
        assert awaiting["verification"] == "PASS"
        assert len(awaiting["verificationResults"]) == 3
        assert all(item["status"] == "PASS" for item in awaiting["verificationResults"])

        approved = await client.post(f"/api/v1/tasks/{task_id}/approve", headers=teacher_headers)
        assert approved.status_code == 200
        assert approved.json()["status"] == "COMPLETED"
        assert len(approved.json()["answerKey"]) == 3

        # 3. Verify all three attack scenarios via HTTP
        imp = await client.post("/api/v1/attacks/impersonation/run", headers=admin_headers)
        assert imp.status_code == 200
        assert imp.json()["outcome"] == "BLOCKED"
        assert imp.json()["reasonCode"] == "INVALID_SIGNATURE"

        fake_rev = await client.post("/api/v1/attacks/fake_reviews/run", headers=admin_headers)
        assert fake_rev.status_code == 200
        assert fake_rev.json()["outcome"] == "BLOCKED"
        assert fake_rev.json()["reasonCode"] == "REVIEW_NOT_ELIGIBLE"

        bad_work = await client.post("/api/v1/attacks/bad_work/run", headers=admin_headers)
        assert bad_work.status_code == 200
        assert bad_work.json()["outcome"] == "DETECTED"
        assert bad_work.json()["reasonCode"] == "VERIFICATION_FAILED"

        # 4. Dashboard keeps normal completed task as active/latest task, exposes all 3 attack reports and fake review audit event
        dash = await client.get("/api/v1/dashboard", headers=teacher_headers)
        assert dash.status_code == 200
        body = dash.json()
        assert body["task"]["id"] == task_id
        assert body["task"]["status"] == "COMPLETED"
        assert body["completed"] == 1
        assert {r["name"] for r in body["attackReports"]} == {"Impersonation", "Fake reviews", "Bad work"}
        assert any(
            e["id"] == fake_rev.json()["auditEventId"]
            and e["type"] == "FAKE_REVIEW_REJECTED"
            and e["status"] == "REJECTED"
            and e["reason"] == "REVIEW_NOT_ELIGIBLE"
            and e["reputationImpact"] == "none"
            for e in body["events"]
        )


@pytest.mark.asyncio
async def test_mongo_semantics_unique_indexes_and_naive_datetime_isolation():
    db = StrictFakeDatabase(return_naive_datetimes=True)
    await service.initialize_demo_data(db)

    # Unique index enforcement across owners, review_attempts, and messages
    with pytest.raises(DuplicateKeyError):
        await db.owners.insert_one({"owner_id": "TEACHER-001"})
    await db.review_attempts.insert_one({"reviewer_agent_id": "SOLVER-001", "task_id": "T-1"})
    with pytest.raises(DuplicateKeyError):
        await db.review_attempts.insert_one({"reviewer_agent_id": "SOLVER-001", "task_id": "T-1"})

    # Naive datetime comparisons in _as_utc and dashboard/task_assignments
    task = await service.create_task(
        db,
        "TEACHER-001",
        TaskCreate(topic="linear", difficulty="Beginner", count=1, types=["Linear"]),
    )
    for _ in range(5):
        task = await service.advance_task(db, auditor_settings(), task["id"])
    assert task["status"] == "AWAITING_APPROVAL"
    dash = await service.dashboard(db)
    assert all(e["time"].endswith("+00:00") for e in dash["events"])
    assert all(e["time"].endswith("+00:00") for e in dash["reputationEvents"])


def _build_signed_receipt(settings: Settings, *, task: dict, agent_id: str, skill: str, outcome: str, answers_key: str, answers: list[str]) -> dict:
    recomputed = [service._solve_question(q) for q in task["questions"]]
    evidence = {
        "questions": task["questions"],
        answers_key: answers,
        "recomputed": recomputed,
    }
    body = {
        "receipt_id": f"REC-{task['task_id']}-{agent_id}",
        "task_id": task["task_id"],
        "agent_id": agent_id,
        "skill": skill,
        "outcome": outcome,
        "checks": {"schema_valid": True, "independent_solution_valid": outcome == "PASS"},
        "evidence_hash": "sha256:" + hashlib.sha256(canonical_json(evidence)).hexdigest(),
        "reason": "Independent check.",
        "auditor_version": "1.0.0",
        "issued_at": utc_now().isoformat(),
        "auditor_key_id": settings.auditor_key_id,
        "auditor_public_key": settings.auditor_public_key,
    }
    _, signature = sign_receipt(settings, body)
    return {**body, "signature": signature}


@pytest.mark.asyncio
async def test_receipt_replay_concurrency_cross_task_and_invalid_signature(configured_app):
    test_app, database, settings = configured_app
    await service.initialize_demo_data(database)
    admin_headers = {"Authorization": f"Bearer {settings.demo_admin_token.get_secret_value()}"}

    task = {
        "task_id": "TASK-REC-001",
        "title": "Receipt replay test",
        "topic": "linear",
        "difficulty": "Beginner",
        "count": 1,
        "types": ["Linear"],
        "status": "VERIFYING",
        "paused": False,
        "cancellation_enforced": False,
        "reputation_eligible": True,
        "assignments": {"planner": "Planner-001", "writer": "WRITER-001", "solver": "SOLVER-001"},
        "questions": ["2*x + 3 = 11"],
        "answer_key": ["x=4"],
        "solver_answers": ["x=4"],
        "created_at": utc_now(),
        "updated_at": utc_now(),
    }
    await database.tasks.insert_one(task)
    other_task = {**deepcopy(task), "task_id": "TASK-REC-OTHER"}
    await database.tasks.insert_one(other_task)
    for t_id in ("TASK-REC-001", "TASK-REC-OTHER"):
        for ag, role in (("WRITER-001", "Writer"), ("SOLVER-001", "Solver")):
            await database.task_assignments.insert_one({
                "task_id": t_id, "agent_id": ag, "role": role, "status": "active",
            })
        for art_type, vis, content, val in (
            ("questions", "solver", {"questions": ["2*x + 3 = 11"]}, ["2*x + 3 = 11"]),
            ("answer_key", "auditor", {"answers": ["x=4"]}, ["x=4"]),
            ("solver_output", "auditor", {"answers": ["x=4"]}, ["x=4"]),
        ):
            await database.task_artifacts.insert_one({
                "task_id": t_id,
                "artifact_type": art_type,
                "visibility": vis,
                "content": content,
                "content_hash": hashlib.sha256(canonical_json(val)).hexdigest(),
            })

    valid_receipt = _build_signed_receipt(
        settings, task=task, agent_id="SOLVER-001", skill="algebra_solving",
        outcome="PASS", answers_key="solver_answers", answers=["x=4"],
    )

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=test_app), base_url="http://test") as client:
        # 1. Invalid signature rejected without touching reputation
        tampered = {**valid_receipt, "outcome": "FAIL"}
        bad_sig = await client.post("/api/v1/internal/receipts/process", headers=admin_headers, json=tampered)
        assert bad_sig.status_code == 422
        assert bad_sig.json()["detail"]["code"] == "INVALID_SIGNATURE"
        assert database.reputation_events.documents == []

        # 2. Receipt signed for another agent/role not assigned to task is rejected
        wrong_agent_receipt = _build_signed_receipt(
            settings, task=task, agent_id="SOLVER-002", skill="algebra_solving",
            outcome="PASS", answers_key="solver_answers", answers=["x=4"],
        )
        wrong_agent = await client.post("/api/v1/internal/receipts/process", headers=admin_headers, json=wrong_agent_receipt)
        assert wrong_agent.status_code == 422
        assert wrong_agent.json()["detail"]["code"] == "RECEIPT_ASSIGNMENT_INVALID"

        # 3. Receipt referencing wrong task_id for persisted task is rejected
        mismatched = {**valid_receipt, "task_id": "TASK-REC-OTHER"}
        # Re-sign with mismatched task_id vs receipt_id for TASK-REC-001
        _, mismatched_sig = sign_receipt(settings, mismatched)
        mismatched_signed = {**mismatched, "signature": mismatched_sig}
        await database.receipts.insert_one({**mismatched_signed, "receipt_id": "REC-CROSS-TASK", "status": "PENDING_SCORE"})
        # Tampering receipt_id breaks signature -> 422 INVALID_SIGNATURE
        cross_res = await client.post("/api/v1/internal/receipts/REC-CROSS-TASK/process", headers=admin_headers)
        assert cross_res.status_code == 422

        # 4. Concurrent submissions of valid_receipt produce ONLY ONE reputation event
        r1, r2 = await asyncio.gather(
            client.post("/api/v1/internal/receipts/process", headers=admin_headers, json=valid_receipt),
            client.post("/api/v1/internal/receipts/process", headers=admin_headers, json=valid_receipt),
        )
        assert r1.status_code == 200 and r2.status_code == 200
        statuses = {r1.json()["status"], r2.json()["status"]}
        assert statuses == {"PROCESSED", "ALREADY_PROCESSED"}
        assert len(database.reputation_events.documents) == 1
        solver = await database.agents.find_one({"agent_id": "SOLVER-001"})
        assert solver["passes"] == 1 and solver["fails"] == 0

        # 5. Re-submitting same receipt again returns ALREADY_PROCESSED and does not rewrite processed_at
        stored_before = (await database.receipts.find_one({"receipt_id": valid_receipt["receipt_id"]}))["processed_at"]
        dup = await client.post(f"/api/v1/internal/receipts/{valid_receipt['receipt_id']}/process", headers=admin_headers)
        assert dup.status_code == 200
        assert dup.json()["status"] == "ALREADY_PROCESSED"
        assert dup.json()["duplicate"] is True
        assert dup.json()["reputation_updated"] is False
        stored_after = (await database.receipts.find_one({"receipt_id": valid_receipt["receipt_id"]}))["processed_at"]
        assert stored_before == stored_after
        assert len(database.reputation_events.documents) == 1
        assert len([e for e in database.audit_events.documents if e["event_type"] == "REPUTATION_EVENT"]) == 1


@pytest.mark.asyncio
async def test_pause_resume_cancel_and_post_cancellation_enforcement(configured_app):
    test_app, database, settings = configured_app
    await service.initialize_demo_data(database)
    teacher_headers = {"Authorization": f"Bearer {settings.teacher_demo_token.get_secret_value()}"}
    admin_headers = {"Authorization": f"Bearer {settings.demo_admin_token.get_secret_value()}"}

    private = Ed25519PrivateKey.generate()
    public_b64 = base64.b64encode(
        private.public_key().public_bytes(
            encoding=serialization.Encoding.Raw,
            format=serialization.PublicFormat.Raw,
        )
    ).decode("ascii")
    await database.agents.update_one({"agent_id": "SOLVER-001"}, {"$set": {"public_key": public_b64}})

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=test_app), base_url="http://test") as client:
        created = await client.post(
            "/api/v1/tasks", headers=teacher_headers,
            json={"topic": "linear equations", "difficulty": "Beginner", "count": 1, "types": ["Linear"]},
        )
        task_id = created.json()["id"]
        await client.post(f"/api/v1/tasks/{task_id}/start", headers=teacher_headers)
        for _ in range(3):  # DISCOVERING -> ASSIGNED -> RUNNING
            res = await client.post(f"/api/v1/tasks/{task_id}/advance", headers=teacher_headers)
            assert res.status_code == 200
        assert res.json()["status"] == "RUNNING"

        # Pause running task
        paused = await client.patch(f"/api/v1/tasks/{task_id}/pause", headers=teacher_headers, json={"paused": True})
        assert paused.status_code == 200
        assert paused.json()["paused"] is True

        # Attempt signed solution while paused -> 409 TASK_PAUSED
        paused_msg = signed_envelope(
            private,
            message_id="MSG-PAUSED-REJECT",
            sender_id="SOLVER-001",
            recipient_id="AUDITOR",
            task_id=task_id,
            grant_id=f"GRANT-{task_id}-SOLVER",
            nonce="paused-nonce-00000001",
            payload={"action": "submit_solution", "answers": ["x=4"]},
        )
        paused_submit = await client.post("/api/v1/internal/messages", json=paused_msg.model_dump(mode="json"))
        assert paused_submit.status_code == 409
        assert paused_submit.json()["detail"]["code"] == "TASK_PAUSED"

        # Resume task
        resumed = await client.patch(f"/api/v1/tasks/{task_id}/pause", headers=teacher_headers, json={"paused": False})
        assert resumed.status_code == 200
        assert resumed.json()["paused"] is False

        # Cancel running task
        cancelled = await client.post(f"/api/v1/tasks/{task_id}/cancel", headers=teacher_headers)
        assert cancelled.status_code == 200
        assert cancelled.json()["status"] == "CANCELLED"
        assert cancelled.json()["cancellationEnforced"] is True

        # Repeated cancellation handled safely (409, no duplicate cancel event)
        cancel_events_before = len([e for e in database.audit_events.documents if e["event_type"] == "TASK_CANCELLED"])
        cancelled_again = await client.post(f"/api/v1/tasks/{task_id}/cancel", headers=teacher_headers)
        assert cancelled_again.status_code == 409
        cancel_events_after = len([e for e in database.audit_events.documents if e["event_type"] == "TASK_CANCELLED"])
        assert cancel_events_before == cancel_events_after == 1

        # Submit result after cancellation -> 409 TASK_CANCELLED
        after_cancel_msg = signed_envelope(
            private,
            message_id="MSG-CANCELLED-REJECT",
            sender_id="SOLVER-001",
            recipient_id="AUDITOR",
            task_id=task_id,
            grant_id=f"GRANT-{task_id}-SOLVER",
            nonce="cancelled-nonce-00001",
            payload={"action": "submit_solution", "answers": ["x=4"]},
        )
        cancel_submit = await client.post("/api/v1/internal/messages", json=after_cancel_msg.model_dump(mode="json"))
        assert cancel_submit.status_code == 409
        assert cancel_submit.json()["detail"]["code"] == "TASK_CANCELLED"

        # Attempt to release cancelled task -> 409 RELEASE_NOT_ALLOWED
        approve_cancelled = await client.post(f"/api/v1/tasks/{task_id}/approve", headers=teacher_headers)
        assert approve_cancelled.status_code == 409

        # Attempt to process a signed receipt for the cancelled task -> 409 TASK_NOT_ELIGIBLE, 0 reputation events
        task_doc = await database.tasks.find_one({"task_id": task_id})
        forged_after_cancel = _build_signed_receipt(
            settings, task={**task_doc, "solver_answers": ["x=4"]}, agent_id="SOLVER-001",
            skill="algebra_solving", outcome="PASS", answers_key="solver_answers", answers=["x=4"],
        )
        receipt_cancel = await client.post("/api/v1/internal/receipts/process", headers=admin_headers, json=forged_after_cancel)
        assert receipt_cancel.status_code == 409
        assert receipt_cancel.json()["detail"]["code"] == "TASK_NOT_ELIGIBLE"
        assert database.reputation_events.documents == []


@pytest.mark.asyncio
async def test_deliberate_wrong_solver_answer_rejects_and_attributes_failure_only_to_solver(configured_app):
    test_app, database, settings = configured_app
    await service.initialize_demo_data(database)
    teacher_headers = {"Authorization": f"Bearer {settings.teacher_demo_token.get_secret_value()}"}

    private = Ed25519PrivateKey.generate()
    public_b64 = base64.b64encode(
        private.public_key().public_bytes(
            encoding=serialization.Encoding.Raw,
            format=serialization.PublicFormat.Raw,
        )
    ).decode("ascii")
    await database.agents.update_one({"agent_id": "SOLVER-001"}, {"$set": {"public_key": public_b64}})

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=test_app), base_url="http://test") as client:
        created = await client.post(
            "/api/v1/tasks", headers=teacher_headers,
            json={"topic": "intermediate algebra", "difficulty": "Intermediate", "count": 2, "types": ["Linear", "Quadratic"]},
        )
        task_id = created.json()["id"]
        await client.post(f"/api/v1/tasks/{task_id}/start", headers=teacher_headers)
        for _ in range(3):  # DISCOVERING -> ASSIGNED -> RUNNING
            await client.post(f"/api/v1/tasks/{task_id}/advance", headers=teacher_headers)

        # Solver reads question-only artifact via signed broker message (never receives answer key)
        read_msg = signed_envelope(
            private,
            message_id="MSG-READ-Q-ONLY",
            sender_id="SOLVER-001",
            recipient_id="SOLVER-001",
            task_id=task_id,
            grant_id=f"GRANT-{task_id}-SOLVER",
            nonce="read-nonce-000000001",
            payload={"action": "read_assigned_questions"},
        )
        read_res = await client.post("/api/v1/internal/messages", json=read_msg.model_dump(mode="json"))
        assert read_res.status_code == 200
        questions = read_res.json()["payload"]["questions"]
        assert "answer_key" not in read_res.json()["payload"]

        # Verify Intermediate difficulty generated roots in 10..25
        for q in questions:
            roots = [int(v) for v in service.re.findall(r"x=(-?\d+)", service._solve_question(q))]
            assert all(10 <= r <= 25 for r in roots)

        # Solver submits Q1 correct, Q2 deliberately wrong
        correct_q1 = service._solve_question(questions[0])
        submit_msg = signed_envelope(
            private,
            message_id="MSG-WRONG-ANS",
            sender_id="SOLVER-001",
            recipient_id="AUDITOR",
            task_id=task_id,
            grant_id=f"GRANT-{task_id}-SOLVER",
            nonce="submit-nonce-0000001",
            payload={"action": "submit_solution", "answers": [correct_q1, "x=999, x=1000"]},
        )
        sub_res = await client.post("/api/v1/internal/messages", json=submit_msg.model_dump(mode="json"))
        assert sub_res.status_code == 200

        # Advance VERIFYING -> FAILED
        audited = await client.post(f"/api/v1/tasks/{task_id}/advance", headers=teacher_headers)
        assert audited.status_code == 200
        body = audited.json()
        assert body["status"] == "FAILED"
        assert body["verification"] == "FAIL"
        assert body["verificationResults"][0]["status"] == "PASS"
        assert body["verificationResults"][1]["status"] == "FAIL"
        assert body["verificationResults"][1]["reason"] == "SOLUTION_SET_MISMATCH"
        assert body["verificationResults"][1]["writerStatus"] == "PASS"

        # Writer passed; Solver failed -> attributed accurately
        writer = await database.agents.find_one({"agent_id": "WRITER-001"})
        solver = await database.agents.find_one({"agent_id": "SOLVER-001"})
        assert writer["passes"] == 1 and writer["fails"] == 0
        assert solver["passes"] == 0 and solver["fails"] == 1

        # Approval blocked on failed task
        approve_fail = await client.post(f"/api/v1/tasks/{task_id}/approve", headers=teacher_headers)
        assert approve_fail.status_code == 409

        # Review submitted before completion (FAILED) is rejected
        rev_failed = await client.post("/api/v1/reviews", headers=teacher_headers, json={
            "reviewer_agent_id": "WRITER-001",
            "target_agent_id": "SOLVER-001",
            "task_id": task_id,
            "receipt_id": f"REC-{task_id}-SOLVER-001",
            "text": "Review on failed task.",
        })
        assert rev_failed.json()["status"] == "REJECTED"
        assert rev_failed.json()["reason"] == "REVIEW_NOT_ELIGIBLE"


@pytest.mark.asyncio
async def test_task_type_aware_discovery_planner_selection_and_dashboard_artifacts(configured_app):
    test_app, database, settings = configured_app
    await service.initialize_demo_data(database)
    teacher_headers = {"Authorization": f"Bearer {settings.teacher_demo_token.get_secret_value()}"}

    # Add a Linear-only solver with higher score than SOLVER-001 and a second higher-ranked Planner
    await database.agents.insert_one({
        "agent_id": "SOLVER-LINEAR-PRO",
        "owner_id": "OWNER-LIN",
        "display_name": "Linear Specialist",
        "capabilities": ["algebra_solving", "linear"],
        "permissions": ["read_assigned_questions", "submit_solution"],
        "public_key": base64.b64encode(b"l" * 32).decode("ascii"),
        "key_id": "lin-key-00000001",
        "key_status": "active",
        "status": "available",
        "skill": "algebra_solving",
        "passes": 5,
        "fails": 0,
        "verified_tasks": [],
    })
    await database.agents.insert_one({
        "agent_id": "PLANNER-PRO",
        "owner_id": "OWNER-PLN",
        "display_name": "Lead Planner",
        "capabilities": ["task_planning", "agent_discovery"],
        "permissions": ["read_task", "discover_agents"],
        "public_key": base64.b64encode(b"p" * 32).decode("ascii"),
        "key_id": "pln-key-00000001",
        "key_status": "active",
        "status": "available",
        "skill": "planning",
        "passes": 3,
        "fails": 0,
        "verified_tasks": [],
    })

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=test_app), base_url="http://test") as client:
        # Linear-only task matches SOLVER-LINEAR-PRO even though it lacks 'quadratic'
        created = await client.post(
            "/api/v1/tasks", headers=teacher_headers,
            json={"topic": "linear practice", "difficulty": "Beginner", "count": 2, "types": ["Linear"]},
        )
        assert created.status_code == 201
        task_id = created.json()["id"]
        for _ in range(5):
            step = await client.post(f"/api/v1/tasks/{task_id}/advance", headers=teacher_headers)
            assert step.status_code == 200
        final_view = step.json()
        assert final_view["plan"] is not None
        assert final_view["assignments"]["planner"] == "PLANNER-PRO"
        assert final_view["assignments"]["solver"] == "SOLVER-LINEAR-PRO"
        assert isinstance(final_view["discoverySnapshot"], list)

        receipts_res = await client.get(f"/api/v1/tasks/{task_id}/receipts", headers=teacher_headers)
        assert receipts_res.status_code == 200
        assert len(receipts_res.json()["items"]) == 2

        dash = (await client.get("/api/v1/dashboard", headers=teacher_headers)).json()
        assert len(dash["taskReceipts"]) == 2
        assert len(dash["taskAssignments"]) == 3
        assert {item["role"] for item in dash["taskAssignments"]} == {"Planner", "Writer", "Solver"}
        assert any(o["id"] == "TEACHER-001" for o in dash["owners"])
        solver_profile = next(a for a in dash["agents"] if a["id"] == "SOLVER-LINEAR-PRO")
        assert solver_profile["skillReputation"]["algebra_solving"]["passes"] == 1
        assert all(m["channel"] == "backend-orchestration" for m in dash["messages"])
        assert all(not m["nonce"].startswith("mock-") for m in dash["messages"])


@pytest.mark.asyncio
async def test_revoked_grant_and_disallowed_action_log_rejections(configured_app):
    test_app, database, settings = configured_app
    await service.initialize_demo_data(database)
    private = Ed25519PrivateKey.generate()
    public_b64 = base64.b64encode(
        private.public_key().public_bytes(
            encoding=serialization.Encoding.Raw,
            format=serialization.PublicFormat.Raw,
        )
    ).decode("ascii")
    await database.agents.update_one({"agent_id": "SOLVER-001"}, {"$set": {"public_key": public_b64}})
    await database.tasks.insert_one({
        "task_id": "TASK-GRANT-TEST",
        "title": "Grant test",
        "topic": "linear",
        "difficulty": "Beginner",
        "count": 1,
        "types": ["Linear"],
        "status": "RUNNING",
        "paused": False,
        "cancellation_enforced": False,
        "assignments": {"planner": "Planner-001", "writer": "WRITER-001", "solver": "SOLVER-001"},
        "questions": ["2*x + 3 = 11"],
        "answer_key": ["x=4"],
        "solver_answers": [],
        "created_at": utc_now(),
        "updated_at": utc_now(),
    })
    await database.tasks.insert_one({
        "task_id": "TASK-GRANT-ACTIVE",
        "title": "Active grant test",
        "topic": "linear",
        "difficulty": "Beginner",
        "count": 1,
        "types": ["Linear"],
        "status": "RUNNING",
        "paused": False,
        "cancellation_enforced": False,
        "assignments": {"planner": "Planner-001", "writer": "WRITER-001", "solver": "SOLVER-001"},
        "questions": ["2*x + 3 = 11"],
        "answer_key": ["x=4"],
        "solver_answers": [],
        "created_at": utc_now(),
        "updated_at": utc_now(),
    })
    await database.task_assignments.insert_one({
        "task_id": "TASK-GRANT-TEST",
        "agent_id": "SOLVER-001",
        "role": "Solver",
        "grant_id": "GRANT-REVOKED-01",
        "allowed_actions": ["read_assigned_questions"],
        "status": "revoked",
        "expires_at": utc_now() + timedelta(minutes=5),
    })
    await database.task_assignments.insert_one({
        "task_id": "TASK-GRANT-ACTIVE",
        "agent_id": "SOLVER-001",
        "role": "Solver",
        "grant_id": "GRANT-ACTIVE-01",
        "allowed_actions": ["read_assigned_questions"],
        "status": "active",
        "expires_at": utc_now() + timedelta(minutes=5),
    })

    revoked_msg = signed_envelope(
        private,
        message_id="MSG-REV-GRANT-01",
        sender_id="SOLVER-001",
        recipient_id="SOLVER-001",
        task_id="TASK-GRANT-TEST",
        grant_id="GRANT-REVOKED-01",
        nonce="revoked-nonce-00000001",
        payload={"action": "read_assigned_questions"},
    )
    denied_msg = signed_envelope(
        private,
        message_id="MSG-DENIED-ACT-01",
        sender_id="SOLVER-001",
        recipient_id="AUDITOR",
        task_id="TASK-GRANT-ACTIVE",
        grant_id="GRANT-ACTIVE-01",
        nonce="denied-nonce-000000001",
        payload={"action": "submit_solution", "answers": ["x=4"]},
    )

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=test_app), base_url="http://test") as client:
        rev_res = await client.post("/api/v1/internal/messages", json=revoked_msg.model_dump(mode="json"))
        assert rev_res.status_code == 403
        assert rev_res.json()["detail"]["code"] == "GRANT_REVOKED"

        den_res = await client.post("/api/v1/internal/messages", json=denied_msg.model_dump(mode="json"))
        assert den_res.status_code == 403
        assert den_res.json()["detail"]["code"] == "ACCESS_DENIED"

    reasons = [e.get("reason") for e in database.audit_events.documents if e["event_type"] == "MESSAGE_REJECTED"]
    assert "GRANT_REVOKED" in reasons
    assert "ACCESS_DENIED" in reasons


@pytest.mark.asyncio
async def test_demo_tokens_must_be_distinct(configured_app):
    with pytest.raises(ValueError, match="distinct"):
        Settings(
            _env_file=None,
            mongodb_uri="mongodb://localhost:27017",
            teacher_demo_token="identical-secret-token-value",
            demo_admin_token="identical-secret-token-value",
        )

    test_app, database, settings = configured_app
    await service.initialize_demo_data(database)
    settings.expose_demo_credentials = True
    settings.demo_admin_token = settings.teacher_demo_token
    headers = {"Authorization": f"Bearer {settings.teacher_demo_token.get_secret_value()}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=test_app), base_url="http://test") as client:
        assert (await client.get("/api/v1/auth/session", headers=headers)).status_code == 503
        assert (await client.post("/api/v1/internal/receipts/process", headers=headers)).status_code == 503
        assert (await client.get("/api/v1/demo/credentials")).status_code == 503


@pytest.mark.asyncio
async def test_demo_credentials_endpoint_is_opt_in_and_never_leaks_secrets(configured_app):
    test_app, database, settings = configured_app
    await service.initialize_demo_data(database)
    settings.groq_api_key = settings.auditor_private_key  # simulate configured production secret

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=test_app), base_url="http://test") as client:
        health_off = await client.get("/health")
        assert health_off.status_code == 200
        assert health_off.json()["demo_credentials_exposed"] is False

        disabled_res = await client.get("/api/v1/demo/credentials")
        assert disabled_res.status_code == 404
        assert disabled_res.headers.get("cache-control") == "no-store"
        assert disabled_res.json()["detail"]["code"] == "DEMO_CREDENTIALS_DISABLED"

        settings.expose_demo_credentials = True
        health_on = await client.get("/health")
        assert health_on.status_code == 200
        assert health_on.json()["demo_credentials_exposed"] is True

        enabled_res = await client.get("/api/v1/demo/credentials")
        assert enabled_res.status_code == 200
        assert enabled_res.headers.get("cache-control") == "no-store"
        body = enabled_res.json()
        assert body == {
            "enabled": True,
            "teacher_demo_token": settings.teacher_demo_token.get_secret_value(),
            "demo_admin_token": settings.demo_admin_token.get_secret_value(),
        }
        serialized = enabled_res.text
        assert settings.groq_api_key.get_secret_value() not in serialized
        assert settings.auditor_private_key.get_secret_value() not in serialized
        assert settings.mongodb_uri.get_secret_value() not in serialized
        for key in ("groq_api_key", "auditor_private_key", "mongodb_uri", "private_key"):
            assert key not in body


@pytest.mark.asyncio
async def test_unified_two_role_authorization_hierarchy_and_shared_network(configured_app):
    test_app, database, settings = configured_app
    await service.initialize_demo_data(database)
    demo_user_headers = {"Authorization": f"Bearer {settings.teacher_demo_token.get_secret_value()}"}
    demo_admin_headers = {"Authorization": f"Bearer {settings.demo_admin_token.get_secret_value()}"}
    invalid_headers = {"Authorization": "Bearer wrong-token-value"}

    async def prove_registered_agent(client: httpx.AsyncClient, headers: dict[str, str], agent_id: str, owner_id: str) -> None:
        reg = await client.post(
            "/api/v1/agents/register",
            headers=headers,
            json={
                "id": agent_id,
                "name": f"Agent {agent_id}",
                "owner": owner_id,
                "capabilities": ["algebra_solving", "linear_equations"],
                "permissions": ["read_assigned_questions", "submit_solution"],
            },
        )
        assert reg.status_code == 201
        challenge = await client.post(f"/api/v1/agents/{agent_id}/key-challenge", headers=headers)
        assert challenge.status_code == 200
        private_key = Ed25519PrivateKey.generate()
        public_bytes = private_key.public_key().public_bytes(
            encoding=serialization.Encoding.Raw,
            format=serialization.PublicFormat.Raw,
        )
        proof_res = await client.post(
            f"/api/v1/agents/{agent_id}/prove-key",
            headers=headers,
            json={
                "challenge_id": challenge.json()["challenge_id"],
                "key_id": hashlib.sha256(public_bytes).hexdigest()[:16],
                "public_key": base64.b64encode(public_bytes).decode("ascii"),
                "signature": base64.b64encode(
                    private_key.sign(challenge.json()["challenge"].encode("utf-8"))
                ).decode("ascii"),
            },
        )
        assert proof_res.status_code == 200
        assert proof_res.json()["keyStatus"] == "Active"

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=test_app), base_url="http://test") as client:
        # Unauthenticated and invalid tokens are rejected with 401 across all protected routes.
        for bad_headers in (None, invalid_headers):
            kwargs = {"headers": bad_headers} if bad_headers else {}
            assert (await client.get("/api/v1/auth/session", **kwargs)).status_code == 401
            assert (await client.get("/api/v1/dashboard", **kwargs)).status_code == 401
            assert (await client.post("/api/v1/tasks", json={"topic": "algebra", "difficulty": "Beginner", "count": 1, "types": ["Linear"]}, **kwargs)).status_code == 401
            assert (await client.post("/api/v1/attacks/impersonation/run", **kwargs)).status_code == 401
            assert (await client.post("/api/v1/internal/receipts/process", **kwargs)).status_code == 401

        # 1. Demo User session, reads, agent registration, full lifecycle, reviews, attacks, and admin 403 boundary.
        user_session = await client.get("/api/v1/auth/session", headers=demo_user_headers)
        assert user_session.status_code == 200
        assert user_session.json() == {
            "actor": "TEACHER-001",
            "role": "demo_user",
            "role_label": "Demo User",
            "permissions": ["read", "tasks", "attacks"],
        }

        await prove_registered_agent(client, demo_user_headers, "USER-SOLVER-01", "TEACHER-001")

        user_task = await client.post(
            "/api/v1/tasks",
            headers=demo_user_headers,
            json={"topic": "demo user shared task", "difficulty": "Beginner", "count": 1, "types": ["Linear"]},
        )
        assert user_task.status_code == 201
        user_tid = user_task.json()["id"]
        assert user_task.json()["issuerId"] == "TEACHER-001"
        assert (await client.post(f"/api/v1/tasks/{user_tid}/start", headers=demo_user_headers)).status_code == 200
        for _ in range(5):
            step = await client.post(f"/api/v1/tasks/{user_tid}/advance", headers=demo_user_headers)
            assert step.status_code == 200
            if step.json()["status"] == "AWAITING_APPROVAL":
                break
        assert (await client.post(f"/api/v1/tasks/{user_tid}/approve", headers=demo_user_headers)).status_code == 200

        pause_task = await client.post(
            "/api/v1/tasks",
            headers=demo_user_headers,
            json={"topic": "demo user pause cancel", "difficulty": "Beginner", "count": 1, "types": ["Linear"]},
        )
        pause_tid = pause_task.json()["id"]
        assert (await client.patch(f"/api/v1/tasks/{pause_tid}/pause", headers=demo_user_headers, json={"paused": True})).status_code == 200
        assert (await client.patch(f"/api/v1/tasks/{pause_tid}/pause", headers=demo_user_headers, json={"paused": False})).status_code == 200
        assert (await client.post(f"/api/v1/tasks/{pause_tid}/cancel", headers=demo_user_headers)).status_code == 200

        user_receipts = (await client.get(f"/api/v1/tasks/{user_tid}/receipts", headers=demo_user_headers)).json()["items"]
        solver_receipt = next(item for item in user_receipts if item["agent_id"] != "WRITER-001")
        review_res = await client.post(
            "/api/v1/reviews",
            headers=demo_user_headers,
            json={
                "reviewer_agent_id": "Planner-001",
                "target_agent_id": solver_receipt["agent_id"],
                "task_id": user_tid,
                "receipt_id": solver_receipt["receipt_id"],
                "text": "Verified collaboration partner.",
            },
        )
        assert review_res.status_code == 201
        assert review_res.json()["status"] == "RECORDED"
        assert review_res.json()["reason"] == "REVIEW_RECORDED"

        for scenario in ("impersonation", "fake_reviews", "bad_work"):
            assert (await client.post(f"/api/v1/attacks/{scenario}/run", headers=demo_user_headers)).status_code == 200

        assert (await client.post("/api/v1/internal/receipts/process", headers=demo_user_headers)).status_code == 403
        assert (await client.post("/api/v1/internal/receipts/REC-MISSING/process", headers=demo_user_headers)).status_code == 403
        assert (await client.post(f"/api/v1/internal/audit/{user_tid}", headers=demo_user_headers)).status_code == 403

        # 2. Demo Admin sees the exact same unified network/dashboard/tasks and inherits every Demo User permission.
        admin_session = await client.get("/api/v1/auth/session", headers=demo_admin_headers)
        assert admin_session.status_code == 200
        assert admin_session.json() == {
            "actor": "DEMO-ADMIN",
            "role": "demo_admin",
            "role_label": "Demo Admin",
            "permissions": ["read", "tasks", "attacks", "admin"],
        }

        user_dash = (await client.get("/api/v1/dashboard", headers=demo_user_headers)).json()
        admin_dash = (await client.get("/api/v1/dashboard", headers=demo_admin_headers)).json()
        assert admin_dash["task"]["id"] == user_dash["task"]["id"]
        assert [a["id"] for a in admin_dash["agents"]] == [a["id"] for a in user_dash["agents"]]
        assert len(admin_dash["events"]) == len(user_dash["events"])
        assert [r["id"] for r in admin_dash["attackReports"]] == [r["id"] for r in user_dash["attackReports"]]

        # Cross-role visibility on the task and receipts created by Demo User.
        for path in (
            "/api/v1/agents",
            "/api/v1/agents/USER-SOLVER-01",
            "/api/v1/agents/WRITER-001/reputation",
            "/api/v1/agents/WRITER-001/reputation/history",
            "/api/v1/agents/SOLVER-001/reviews",
            f"/api/v1/tasks/{user_tid}",
            f"/api/v1/tasks/{user_tid}/assignments",
            f"/api/v1/tasks/{user_tid}/receipts",
            f"/api/v1/tasks/{user_tid}/events",
        ):
            assert (await client.get(path, headers=demo_admin_headers)).status_code == 200

        # Demo Admin can also create and advance a task up to VERIFYING, then trigger internal admin audit & receipt endpoints.
        await prove_registered_agent(client, demo_admin_headers, "ADMIN-SOLVER-01", "DEMO-ADMIN")
        admin_task = await client.post(
            "/api/v1/tasks",
            headers=demo_admin_headers,
            json={"topic": "admin unified task", "difficulty": "Beginner", "count": 1, "types": ["Linear"]},
        )
        assert admin_task.status_code == 201
        admin_tid = admin_task.json()["id"]
        assert admin_task.json()["issuerId"] == "DEMO-ADMIN"
        assert (await client.post(f"/api/v1/tasks/{admin_tid}/start", headers=demo_admin_headers)).status_code == 200
        for _ in range(4):
            step = await client.post(f"/api/v1/tasks/{admin_tid}/advance", headers=demo_admin_headers)
            assert step.status_code == 200
            if step.json()["status"] == "VERIFYING":
                break
        assert (await client.post(f"/api/v1/internal/audit/{admin_tid}", headers=demo_admin_headers)).status_code == 200
        assert (await client.post(f"/api/v1/tasks/{admin_tid}/approve", headers=demo_admin_headers)).status_code == 200

        # Demo User sees the Demo Admin's task on the same unified dashboard!
        shared_user_dash = (await client.get("/api/v1/dashboard", headers=demo_user_headers)).json()
        assert shared_user_dash["task"]["id"] == admin_tid
        assert shared_user_dash["task"]["issuerId"] == "DEMO-ADMIN"

        # Demo Admin retains full attack execution plus internal receipt processing endpoints.
        for scenario in ("impersonation", "fake_reviews", "bad_work"):
            assert (await client.post(f"/api/v1/attacks/{scenario}/run", headers=demo_admin_headers)).status_code == 200
        assert (await client.post("/api/v1/internal/receipts/process", headers=demo_admin_headers)).status_code == 200
        receipt_id = (await client.get(f"/api/v1/tasks/{admin_tid}/receipts", headers=demo_admin_headers)).json()["items"][0]["receipt_id"]
        single_proc = await client.post(f"/api/v1/internal/receipts/{receipt_id}/process", headers=demo_admin_headers)
        assert single_proc.status_code == 200
        assert single_proc.json()["duplicate"] is True

        # Token configuration 503 check when both tokens are unset.
        settings.teacher_demo_token = None
        settings.demo_admin_token = None
        assert (await client.get("/api/v1/auth/session")).status_code == 503
        assert (await client.post("/api/v1/internal/receipts/process")).status_code == 503


@pytest.mark.asyncio
async def test_unified_dual_token_session_endpoint_validates_both_credentials(configured_app):
    test_app, database, settings = configured_app
    await service.initialize_demo_data(database)
    teacher_tok = settings.teacher_demo_token.get_secret_value()
    admin_tok = settings.demo_admin_token.get_secret_value()

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=test_app), base_url="http://test") as client:
        # Reject invalid, missing, empty, or swapped credentials with 401.
        for payload in (
            {"teacher_demo_token": "wrong", "demo_admin_token": admin_tok},
            {"teacher_demo_token": teacher_tok, "demo_admin_token": "wrong"},
            {"teacher_demo_token": admin_tok, "demo_admin_token": teacher_tok},
            {"teacher_demo_token": admin_tok, "demo_admin_token": admin_tok},
            {"teacher_demo_token": "", "demo_admin_token": admin_tok},
        ):
            bad_res = await client.post("/api/v1/auth/session", json=payload)
            assert bad_res.status_code == 401

        ok_res = await client.post(
            "/api/v1/auth/session",
            json={"teacher_demo_token": teacher_tok, "demo_admin_token": admin_tok},
        )
        assert ok_res.status_code == 200
        assert ok_res.headers.get("cache-control") == "no-store"
        assert ok_res.json() == {
            "authenticated": True,
            "actor": "TEACHER-001",
            "admin_actor": "DEMO-ADMIN",
            "role": "demo_user_and_admin",
            "role_label": "Demo User + Admin",
            "permissions": ["read", "tasks", "attacks", "admin"],
        }
        assert teacher_tok not in ok_res.text
        assert admin_tok not in ok_res.text

        settings.demo_admin_token = settings.teacher_demo_token
        assert (
            await client.post(
                "/api/v1/auth/session",
                json={"teacher_demo_token": teacher_tok, "demo_admin_token": teacher_tok},
            )
        ).status_code == 503


