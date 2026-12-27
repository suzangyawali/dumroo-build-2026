import asyncio
import base64
import hashlib
import json
from copy import deepcopy
from datetime import timedelta
from uuid import uuid4

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from fastapi import HTTPException
from pymongo.errors import DuplicateKeyError

from agenttrust.agents.planner import PlanOutput
from agenttrust.agents.solver import SolverOutput
from agenttrust.agents.writer import WorksheetOutput, WorksheetQuestion
from agenttrust.api.schemas import AgentMessageEnvelope, KeyProof
from agenttrust.api.security import canonical_json, utc_now
from agenttrust.api import service
from agenttrust.api.security import sign_receipt, verify_receipt_signature
from agenttrust.api.service import (
    _solve_question,
    _process_receipt,
    accept_agent_message,
    advance_task,
    approve_task,
    cancel_task,
    create_task,
    create_key_challenge,
    dashboard,
    initialize_demo_data,
    prove_agent_key,
    _recalculate_reputation,
    run_attack,
)
from agenttrust.api.schemas import TaskCreate
from agenttrust.settings import Settings


async def assigned_groq_writer_task(count=1, types=None):
    database = FakeDatabase()
    await initialize_demo_data(database)
    settings = auditor_settings(agent_mode="groq", groq_api_key="test-key")
    task = await create_task(
        database,
        "TEACHER-001",
        TaskCreate(
            topic="algebra equations",
            difficulty="Beginner",
            count=count,
            types=types or ["Linear"],
        ),
    )
    database.tasks.documents[0].update({
        "status": "ASSIGNED",
        "assignments": {"planner": "Planner-001", "writer": "WRITER-001", "solver": "SOLVER-001"},
    })
    return database, settings, task["id"]


class FakeCollection:
    def __init__(self, name):
        self.name = name
        self.documents = []

    @staticmethod
    def matches(document, query):
        if "$and" in query and not all(FakeCollection.matches(document, option) for option in query["$and"]):
            return False
        if "$or" in query and not any(FakeCollection.matches(document, option) for option in query["$or"]):
            return False
        for key, expected in query.items():
            if key in {"$and", "$or"}:
                continue
            value = document.get(key)
            if isinstance(expected, dict):
                if "$gt" in expected and (value is None or not value > expected["$gt"]):
                    return False
                if "$lte" in expected and (value is None or not value <= expected["$lte"]):
                    return False
                if "$ne" in expected and value == expected["$ne"]:
                    return False
                if "$in" in expected and value not in expected["$in"]:
                    return False
            elif value != expected:
                return False
        return True

    async def find_one(self, query, projection=None, sort=None):
        rows = [document for document in self.documents if self.matches(document, query)]
        if sort:
            keys = sort if isinstance(sort, list) else [(sort, 1)]
            for key, direction in reversed(keys):
                rows.sort(key=lambda document: document.get(key), reverse=direction < 0)
        for document in rows:
            if self.matches(document, query):
                return deepcopy(document)
        return None

    def find(self, query):
        return FakeCursor(self, query)

    async def count_documents(self, query):
        return sum(self.matches(document, query) for document in self.documents)

    async def insert_one(self, document):
        unique_keys = {
            "replay_nonces": ("sender_id", "nonce"),
            "receipts": ("receipt_id",),
            "reputation_events": ("source_receipt_id",),
            "agents": ("agent_id",),
            "tasks": ("task_id",),
            "task_assignments": ("task_id", "agent_id"),
            "task_artifacts": ("task_id", "artifact_type"),
            "messages": ("message_id",),
            "audit_events": ("event_id",),
        }.get(self.name, ())
        if unique_keys and any(
            all(item.get(key) == document.get(key) for key in unique_keys)
            for item in self.documents
        ):
            if all(key in document for key in unique_keys):
                raise DuplicateKeyError("duplicate sender nonce")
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
            document = {key: value for key, value in query.items() if not isinstance(value, dict) and key != "$or"}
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


class FakeCursor:
    def __init__(self, collection, query, documents=None):
        source = collection.documents if documents is None else documents
        self.rows = [deepcopy(row) for row in source if collection.matches(row, query)]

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


class FakeDatabase:
    def __init__(self):
        self.collections = {}

    def __getattr__(self, name):
        return self.collections.setdefault(name, FakeCollection(name))


class FakeGroqResponse:
    status_code = 200
    is_success = True

    def __init__(self, content):
        self.content = content

    def json(self):
        return {"choices": [{"message": {"content": self.content}}]}


class FakeGroqClient:
    def __init__(self, responses):
        self.responses = iter(responses)
        self.requests = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, traceback):
        return None

    async def post(self, url, *, headers, json):
        self.requests.append({"url": url, "headers": headers, "body": json})
        return next(self.responses)


def auditor_settings(private=None, *, agent_mode="mock", groq_api_key=None):
    private = private or Ed25519PrivateKey.generate()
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
        auditor_private_key=base64.b64encode(seed).decode("ascii"),
        auditor_public_key=base64.b64encode(public).decode("ascii"),
        auditor_key_id=hashlib.sha256(public).hexdigest()[:16],
        agent_mode=agent_mode,
        groq_api_key=groq_api_key,
    )


@pytest.mark.parametrize(
    ("question", "expected_type", "expected_answer"),
    [
        ("2*x + 3 = 11", "Linear", "x=4"),
        ("2x+3=11", "Linear", "x=4"),
        ("2 * x + 3 = 11", "Linear", "x=4"),
        ("-x + 3 = 11", "Linear", "x=-8"),
        ("2x + 3 = x + 7", "Linear", "x=4"),
        ("x^2 - 3*x + 2 = 0", "Quadratic", "x=1, x=2"),
        ("x² - 3x + 2 = 0", "Quadratic", "x=1, x=2"),
        ("2x^2 - 10x + 12 = 0", "Quadratic", "x=2, x=3"),
        ("x^2 + 5x + 6 = 0", "Quadratic", "x=-3, x=-2"),
        ("x^2 - 4x + 4 = 0", "Quadratic", "x=2, x=2"),
    ],
)
def test_equation_parser_classifies_and_solves_common_linear_and_quadratic_notation(
    question,
    expected_type,
    expected_answer,
):
    assert service._equation_type(question) == expected_type
    assert _solve_question(question) == expected_answer


@pytest.mark.parametrize(
    ("question", "expected_type", "expected_answer"),
    [
        ("x^3 + 2x + 1 = 0", None, ""),
        ("2x + y = 11", None, ""),
        ("x/2 + 1 = 3", None, ""),
        ("0x + 2 = 3", None, ""),
        ("x^2 + 1 = 0", "Quadratic", ""),
        ("__import__('os').system('whoami')", None, ""),
    ],
)
def test_equation_parser_rejects_unsupported_or_non_integer_solution_equations(
    question,
    expected_type,
    expected_answer,
):
    assert service._equation_type(question) == expected_type
    assert _solve_question(question) == expected_answer


def test_writer_semantic_validation_checks_type_order_answer_and_difficulty():
    worksheet = WorksheetOutput(questions=[
        WorksheetQuestion(kind="Quadratic", question="2*x + 3 = 11", answer="x=5"),
        WorksheetQuestion(kind="Linear", question="3*x + 2 = 32", answer="x=10"),
    ])

    issues = service._validate_writer_output(
        worksheet,
        count=2,
        types=["Linear", "Quadratic"],
        difficulty="Beginner",
    )

    issue_codes = {issue["code"] for issue in issues}
    assert {
        "QUESTION_TYPE_MISMATCH",
        "EQUATION_TYPE_MISMATCH",
        "INCORRECT_ANSWER",
        "DIFFICULTY_MISMATCH",
    } <= issue_codes


def test_auditor_receipt_signature_detects_mutation():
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
    public_b64 = base64.b64encode(public).decode("ascii")
    key_id = hashlib.sha256(public).hexdigest()[:16]
    body = {
        "receipt_id": "REC-001",
        "task_id": "TASK-001",
        "agent_id": "SOLVER-001",
        "skill": "algebra_solving",
        "outcome": "PASS",
        "checks": {"schema_valid": True, "independent_solution_valid": True},
        "evidence_hash": "sha256:" + ("a" * 64),
        "reason": "Answers matched.",
        "auditor_version": "1.0.0",
        "issued_at": utc_now().isoformat(),
        "auditor_key_id": key_id,
        "auditor_public_key": public_b64,
    }
    settings = auditor_settings(private)
    returned_key_id, signature = sign_receipt(settings, body)
    receipt = {**body, "signature": signature, "status": "PENDING_SCORE"}

    assert returned_key_id == key_id
    assert verify_receipt_signature(receipt, settings)
    assert not verify_receipt_signature({**receipt, "outcome": "FAIL"}, settings)


def test_receipt_signed_by_untrusted_embedded_key_is_rejected():
    trusted_private = Ed25519PrivateKey.generate()
    trusted_settings = auditor_settings(trusted_private)
    attacker_private = Ed25519PrivateKey.generate()
    attacker_public = attacker_private.public_key().public_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PublicFormat.Raw,
    )
    attacker_public_b64 = base64.b64encode(attacker_public).decode("ascii")
    attacker_key_id = hashlib.sha256(attacker_public).hexdigest()[:16]
    body = {
        "receipt_id": "REC-FORGED",
        "task_id": "TASK-FORGED",
        "agent_id": "SOLVER-001",
        "skill": "algebra_solving",
        "outcome": "PASS",
        "checks": {"schema_valid": True, "independent_solution_valid": True},
        "evidence_hash": "sha256:" + ("a" * 64),
        "reason": "Forged receipt.",
        "auditor_version": "1.0.0",
        "issued_at": utc_now().isoformat(),
        "auditor_key_id": attacker_key_id,
        "auditor_public_key": attacker_public_b64,
    }
    attacker_settings = auditor_settings(attacker_private)
    _, signature = sign_receipt(attacker_settings, body)

    assert not verify_receipt_signature({**body, "signature": signature}, trusted_settings)


@pytest.mark.asyncio
async def test_validly_signed_receipt_with_unmatched_task_evidence_is_rejected():
    database = FakeDatabase()
    await initialize_demo_data(database)
    settings = auditor_settings()
    task = {
        "task_id": "TASK-PROVENANCE",
        "status": "VERIFYING",
        "cancellation_enforced": False,
        "reputation_eligible": True,
        "count": 1,
        "assignments": {"writer": "WRITER-001", "solver": "SOLVER-001"},
        "questions": ["2*x + 3 = 11"],
        "answer_key": ["x=4"],
        "solver_answers": ["x=6"],
    }
    await database.tasks.insert_one(task)
    for agent_id, role in (("WRITER-001", "Writer"), ("SOLVER-001", "Solver")):
        await database.task_assignments.insert_one({
            "task_id": task["task_id"],
            "agent_id": agent_id,
            "role": role,
            "status": "active",
        })
    for artifact_type, visibility, content, hashed_value in (
        ("questions", "solver", {"questions": task["questions"]}, task["questions"]),
        ("answer_key", "auditor", {"answers": task["answer_key"]}, task["answer_key"]),
        ("solver_output", "auditor", {"answers": task["solver_answers"]}, task["solver_answers"]),
    ):
        await database.task_artifacts.insert_one({
            "task_id": task["task_id"],
            "artifact_type": artifact_type,
            "visibility": visibility,
            "content": content,
            "content_hash": hashlib.sha256(canonical_json(hashed_value)).hexdigest(),
        })
    evidence = {
        "questions": task["questions"],
        "solver_answers": task["solver_answers"],
        "recomputed": ["x=4"],
    }
    body = {
        "receipt_id": "REC-TASK-PROVENANCE-SOLVER-001",
        "task_id": task["task_id"],
        "agent_id": "SOLVER-001",
        "skill": "algebra_solving",
        "outcome": "PASS",
        "checks": {"schema_valid": True, "independent_solution_valid": True},
        "evidence_hash": "sha256:" + hashlib.sha256(canonical_json(evidence)).hexdigest(),
        "reason": "Forged result.",
        "auditor_version": "1.0.0",
        "issued_at": utc_now().isoformat(),
        "auditor_key_id": settings.auditor_key_id,
        "auditor_public_key": settings.auditor_public_key,
    }
    _, signature = sign_receipt(settings, body)
    receipt = {**body, "signature": signature}

    with pytest.raises(HTTPException) as error:
        await _process_receipt(database, settings, task, receipt, "Forged result.")

    assert error.value.detail["code"] == "RECEIPT_EVIDENCE_MISMATCH"
    assert database.reputation_events.documents == []
    assert any(event.get("reason") == "RECEIPT_EVIDENCE_MISMATCH" for event in database.audit_events.documents)


@pytest.mark.asyncio
async def test_key_challenge_proves_possession_once_and_activates_profile():
    database = FakeDatabase()
    private = Ed25519PrivateKey.generate()
    public = private.public_key().public_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PublicFormat.Raw,
    )
    public_b64 = base64.b64encode(public).decode("ascii")
    key_id = hashlib.sha256(public).hexdigest()[:16]
    database.agents.documents.append({
        "_id": "agent-db-id",
        "agent_id": "AGENT-001",
        "owner_id": "OWNER-001",
        "display_name": "Test Agent",
        "capabilities": ["algebra"],
        "permissions": [],
        "key_status": "pending",
        "status": "pending",
        "passes": 0,
        "fails": 0,
    })

    challenge = await create_key_challenge(database, "AGENT-001")
    signature = private.sign(challenge["challenge"].encode())
    proof = KeyProof(
        challenge_id=challenge["challenge_id"],
        key_id=key_id,
        public_key=public_b64,
        signature=base64.b64encode(signature).decode("ascii"),
    )

    profile = await prove_agent_key(database, "AGENT-001", proof)

    assert profile["keyStatus"] == "Active"
    assert profile["availability"] == "Available"
    with pytest.raises(HTTPException) as error:
        await prove_agent_key(database, "AGENT-001", proof)
    assert error.value.status_code == 409
    assert error.value.detail["code"] == "CHALLENGE_EXPIRED"


@pytest.mark.asyncio
async def test_signed_solver_question_read_never_returns_answer_key_and_nonce_is_one_use():
    database = FakeDatabase()
    private = Ed25519PrivateKey.generate()
    public = private.public_key().public_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PublicFormat.Raw,
    )
    task_id = "TASK-001"
    grant_id = "GRANT-001"
    database.agents.documents.append({
        "agent_id": "SOLVER-001",
        "key_status": "active",
        "status": "available",
        "public_key": base64.b64encode(public).decode("ascii"),
    })
    database.tasks.documents.append({
        "task_id": task_id,
        "status": "RUNNING",
        "cancellation_enforced": False,
    })
    database.task_assignments.documents.append({
        "task_id": task_id,
        "agent_id": "SOLVER-001",
        "grant_id": grant_id,
        "role": "Solver",
        "allowed_actions": ["read_assigned_questions"],
        "status": "active",
        "expires_at": utc_now() + timedelta(minutes=3),
    })
    database.task_artifacts.documents.append({
        "task_id": task_id,
        "artifact_type": "questions",
        "visibility": "solver",
        "content": {"questions": ["2*x + 3 = 11"]},
    })

    now = utc_now()
    values = {
        "message_id": "MSG-00000001",
        "sender_id": "SOLVER-001",
        "recipient_id": "SOLVER-001",
        "task_id": task_id,
        "grant_id": grant_id,
        "nonce": "single-use-nonce-001",
        "issued_at": now.isoformat(),
        "expires_at": (now + timedelta(minutes=2)).isoformat(),
        "payload_hash": "sha256:" + hashlib.sha256(canonical_json({"action": "read_assigned_questions"})).hexdigest(),
        "payload": {"action": "read_assigned_questions"},
        "signature": "A" * 88,
    }
    unsigned_envelope = AgentMessageEnvelope.model_validate(values)
    unsigned = unsigned_envelope.model_dump(mode="json", exclude={"signature"})
    signature = base64.b64encode(private.sign(canonical_json(unsigned))).decode("ascii")
    message = unsigned_envelope.model_copy(update={"signature": signature})

    routed = await accept_agent_message(database, message)

    assert routed["payload"] == {"questions": ["2*x + 3 = 11"]}
    assert "answer_key" not in routed["payload"]
    with pytest.raises(HTTPException) as error:
        await accept_agent_message(database, message)
    assert error.value.status_code == 409
    assert error.value.detail["code"] == "REPLAY_DETECTED"


@pytest.mark.asyncio
@pytest.mark.parametrize("paused_during_update", [False, True])
async def test_paused_task_rejects_signed_solver_submission(paused_during_update):
    database = FakeDatabase()
    private = Ed25519PrivateKey.generate()
    public = private.public_key().public_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PublicFormat.Raw,
    )
    task_id = "TASK-PAUSED"
    database.agents.documents.append({
        "agent_id": "SOLVER-001",
        "key_status": "active",
        "status": "available",
        "public_key": base64.b64encode(public).decode("ascii"),
    })
    database.tasks.documents.append({
        "task_id": task_id,
        "status": "RUNNING",
        "paused": not paused_during_update,
        "cancellation_enforced": False,
        "count": 1,
        "solver_answers": [],
    })
    database.task_assignments.documents.append({
        "task_id": task_id,
        "agent_id": "SOLVER-001",
        "grant_id": "GRANT-PAUSED",
        "role": "Solver",
        "allowed_actions": ["submit_solution"],
        "status": "active",
        "expires_at": utc_now() + timedelta(minutes=3),
    })

    now = utc_now()
    payload = {"action": "submit_solution", "answers": ["x=4"]}
    values = {
        "message_id": "MSG-PAUSED-001",
        "sender_id": "SOLVER-001",
        "recipient_id": "AUDITOR",
        "task_id": task_id,
        "grant_id": "GRANT-PAUSED",
        "nonce": "single-use-paused-nonce",
        "issued_at": now.isoformat(),
        "expires_at": (now + timedelta(minutes=2)).isoformat(),
        "payload_hash": "sha256:" + hashlib.sha256(canonical_json(payload)).hexdigest(),
        "payload": payload,
        "signature": "A" * 88,
    }
    envelope = AgentMessageEnvelope.model_validate(values)
    unsigned = envelope.model_dump(mode="json", exclude={"signature"})
    signature = base64.b64encode(private.sign(canonical_json(unsigned))).decode("ascii")
    signed_envelope = envelope.model_copy(update={"signature": signature})

    if paused_during_update:
        original_update = database.tasks.update_one

        async def pause_before_update(query, update, upsert=False):
            database.tasks.documents[0]["paused"] = True
            return await original_update(query, update, upsert)

        database.tasks.update_one = pause_before_update

    with pytest.raises(HTTPException) as error:
        await accept_agent_message(database, signed_envelope)

    assert error.value.status_code == 409
    assert error.value.detail["code"] == "TASK_PAUSED"
    assert database.tasks.documents[0]["status"] == "RUNNING"
    assert database.tasks.documents[0]["solver_answers"] == []
    assert database.task_artifacts.documents == []
    assert any(
        event.get("reason") == "TASK_PAUSED"
        for event in database.audit_events.documents
    )


@pytest.mark.asyncio
async def test_cancellation_cannot_race_task_artifact_persistence():
    database = FakeDatabase()
    await initialize_demo_data(database)
    settings = auditor_settings()
    created = await create_task(
        database,
        "TEACHER-001",
        TaskCreate(topic="linear equations", difficulty="Beginner", count=1, types=["Linear"]),
    )
    task_document = database.tasks.documents[0]
    task_document.update({
        "status": "ASSIGNED",
        "assignments": {"planner": "Planner-001", "writer": "WRITER-001", "solver": "SOLVER-001"},
    })
    entered_write = asyncio.Event()
    continue_write = asyncio.Event()
    original_update = database.task_artifacts.update_one

    async def delayed_artifact_write(query, update, upsert=False):
        entered_write.set()
        await continue_write.wait()
        return await original_update(query, update, upsert)

    database.task_artifacts.update_one = delayed_artifact_write
    advancing = asyncio.create_task(advance_task(database, settings, created["id"]))
    await entered_write.wait()

    with pytest.raises(HTTPException) as error:
        await cancel_task(database, created["id"])
    assert error.value.detail["code"] == "STAGE_IN_PROGRESS"

    continue_write.set()
    advanced = await advancing
    assert advanced["status"] == "RUNNING"
    assert {artifact["artifact_type"] for artifact in database.task_artifacts.documents} == {"questions", "answer_key"}

    cancelled = await cancel_task(database, created["id"])
    assert cancelled["status"] == "CANCELLED"
    assert len(database.task_artifacts.documents) == 2
    assert database.reputation_events.documents == []


@pytest.mark.asyncio
async def test_groq_workflow_uses_role_modules_and_audits_results(monkeypatch):
    database = FakeDatabase()
    await initialize_demo_data(database)
    settings = auditor_settings(agent_mode="groq", groq_api_key="test-key")
    task = await create_task(
        database,
        "TEACHER-001",
        TaskCreate(topic="linear equations", difficulty="Beginner", count=1, types=["Linear"]),
        agent_mode="groq",
    )
    solver_received = []

    async def plan(*args, **kwargs):
        return PlanOutput(title="One-variable worksheet", summary="Plan", steps=["Generate", "Verify"])

    async def write(*args, **kwargs):
        return WorksheetOutput(questions=[
            WorksheetQuestion(kind="Linear", question="2*x + 3 = 11", answer="x=4"),
        ])

    async def solve(_settings, questions):
        solver_received.extend(questions)
        return SolverOutput(answers=["x=4"])

    monkeypatch.setattr(service, "plan_task", plan)
    monkeypatch.setattr(service, "generate_worksheet", write)
    monkeypatch.setattr(service, "solve_questions", solve)

    for _ in range(5):
        task = await advance_task(database, settings, task["id"])

    assert task["status"] == "AWAITING_APPROVAL"
    assert task["plan"]["title"] == "One-variable worksheet"
    assert solver_received == ["2*x + 3 = 11"]
    assert len(database.reputation_events.documents) == 2
    assert all(event["outcome"] == "PASS" for event in database.reputation_events.documents)


@pytest.mark.asyncio
async def test_groq_writer_retries_semantic_failure_then_persists_private_answer_key(monkeypatch):
    database, settings, task_id = await assigned_groq_writer_task()
    responses = [
        WorksheetOutput(questions=[
            WorksheetQuestion(kind="Linear", question="2x^3 + 3 = 11", answer="x=4"),
        ]),
        WorksheetOutput(questions=[
            WorksheetQuestion(kind="Linear", question="2*x + 3 = 11", answer="x=4"),
        ]),
    ]
    feedback = []

    async def write(_settings, **kwargs):
        feedback.append(kwargs["validation_feedback"])
        return responses.pop(0)

    monkeypatch.setattr(service, "generate_worksheet", write)

    advanced = await advance_task(database, settings, task_id)

    assert feedback[0] is None
    assert "canonical supported equation format" in feedback[1]
    assert advanced["status"] == "RUNNING"
    assert advanced["questions"] == ["2*x + 3 = 11"]
    assert advanced["answerKey"] == []
    artifacts = {artifact["artifact_type"]: artifact for artifact in database.task_artifacts.documents}
    assert artifacts["questions"]["visibility"] == "solver"
    assert artifacts["questions"]["content"] == {"questions": ["2*x + 3 = 11"]}
    assert artifacts["answer_key"]["visibility"] == "auditor"
    assert artifacts["answer_key"]["content"] == {"answers": ["x=4"]}
    assert any(message["summary"] == "Question-only payload routed to Solver" for message in database.messages.documents)


@pytest.mark.asyncio
async def test_groq_writer_accepts_realistic_three_linear_two_quadratic_output(monkeypatch):
    database, settings, task_id = await assigned_groq_writer_task(
        count=5,
        types=["Linear", "Quadratic"],
    )
    content = json.dumps({
        "questions": [
            {"kind": "Linear", "question": "2x + 3 = 11", "answer": "x=4"},
            {"kind": "Quadratic", "question": "x² - 5x + 6 = 0", "answer": "x=2, x=3"},
            {"kind": "Linear", "question": "3 * x - 3 = 6", "answer": "x=3"},
            {"kind": "Quadratic", "question": "2x^2 - 10x + 12 = 0", "answer": "x=2, x=3"},
            {"kind": "Linear", "question": "x + 5 = 9", "answer": "x=4"},
        ],
    })
    client = FakeGroqClient([FakeGroqResponse(content)])
    monkeypatch.setattr("agenttrust.agents.groq.httpx.AsyncClient", lambda **kwargs: client)

    advanced = await advance_task(database, settings, task_id)

    assert len(client.requests) == 1
    schema = client.requests[0]["body"]["response_format"]["json_schema"]["schema"]
    assert schema["properties"]["questions"]["minItems"] == 5
    assert schema["properties"]["questions"]["maxItems"] == 5
    assert advanced["status"] == "RUNNING"
    assert [question["kind"] for question in json.loads(content)["questions"]] == [
        "Linear",
        "Quadratic",
        "Linear",
        "Quadratic",
        "Linear",
    ]
    assert advanced["questions"] == [
        "2x + 3 = 11",
        "x² - 5x + 6 = 0",
        "3 * x - 3 = 6",
        "2x^2 - 10x + 12 = 0",
        "x + 5 = 9",
    ]
    assert advanced["answerKey"] == []
    artifacts = {artifact["artifact_type"]: artifact for artifact in database.task_artifacts.documents}
    assert artifacts["questions"]["visibility"] == "solver"
    assert artifacts["answer_key"]["visibility"] == "auditor"
    assert artifacts["answer_key"]["content"]["answers"] == [
        "x=4",
        "x=2, x=3",
        "x=3",
        "x=2, x=3",
        "x=4",
    ]
    assert any(message["summary"] == "Question-only payload routed to Solver" for message in database.messages.documents)


@pytest.mark.asyncio
async def test_groq_writer_retries_partial_schema_response_with_field_feedback(monkeypatch):
    database, settings, task_id = await assigned_groq_writer_task()
    feedback = []
    calls = 0

    async def write(_settings, **kwargs):
        nonlocal calls
        calls += 1
        feedback.append(kwargs["validation_feedback"])
        if calls == 1:
            raise HTTPException(
                status_code=502,
                detail={
                    "code": "GROQ_INVALID_RESPONSE",
                    "message": "Groq returned structured output that did not match the writer schema.",
                    "validation_errors": [{
                        "path": "questions.0.answer",
                        "type": "missing",
                        "message": "Field required",
                    }],
                },
            )
        return WorksheetOutput(questions=[
            WorksheetQuestion(kind="Linear", question="2*x + 3 = 11", answer="x=4"),
        ])

    monkeypatch.setattr(service, "generate_worksheet", write)

    advanced = await advance_task(database, settings, task_id)

    assert calls == 2
    assert "questions.0.answer: Field required" in feedback[1]
    assert advanced["status"] == "RUNNING"
    assert advanced["questions"] == ["2*x + 3 = 11"]


@pytest.mark.asyncio
async def test_groq_writer_stops_after_bounded_invalid_output_without_fallback(monkeypatch):
    database, settings, task_id = await assigned_groq_writer_task()
    calls = 0

    async def write(_settings, **kwargs):
        nonlocal calls
        calls += 1
        raise HTTPException(
            status_code=502,
            detail={
                "code": "GROQ_INVALID_RESPONSE",
                "message": "Groq returned malformed structured output.",
                "validation_errors": [{
                    "path": "$",
                    "type": "malformed_response",
                    "message": "Return one valid JSON object matching the requested schema.",
                }],
            },
        )

    monkeypatch.setattr(service, "generate_worksheet", write)

    with pytest.raises(HTTPException) as error:
        await advance_task(database, settings, task_id)

    assert calls == 2
    assert error.value.detail["code"] == "GROQ_INVALID_RESPONSE"
    assert database.tasks.documents[0]["status"] == "ASSIGNED"
    assert database.task_artifacts.documents == []


@pytest.mark.asyncio
async def test_groq_provider_failure_does_not_fall_back_or_create_reputation(monkeypatch):
    database = FakeDatabase()
    await initialize_demo_data(database)
    settings = auditor_settings(agent_mode="groq", groq_api_key="test-key")
    task = await create_task(
        database,
        "TEACHER-001",
        TaskCreate(topic="linear equations", difficulty="Beginner", count=1, types=["Linear"]),
        agent_mode="groq",
    )

    async def fail_provider(*args, **kwargs):
        raise HTTPException(
            status_code=502,
            detail={"code": "GROQ_UNAVAILABLE", "message": "Provider unavailable."},
        )

    monkeypatch.setattr(service, "plan_task", fail_provider)

    with pytest.raises(HTTPException) as error:
        await advance_task(database, settings, task["id"])

    assert error.value.detail["code"] == "GROQ_UNAVAILABLE"
    saved_task = await database.tasks.find_one({"task_id": task["id"]})
    assert saved_task["status"] == "CREATED"
    assert database.task_artifacts.documents == []
    assert database.reputation_events.documents == []


@pytest.mark.asyncio
async def test_bad_work_demo_persists_provenance_and_scores_failure_once():
    database = FakeDatabase()
    await initialize_demo_data(database)
    settings = auditor_settings()

    report = await run_attack(database, settings, "bad_work")

    assert report["outcome"] == "DETECTED"
    task = await database.tasks.find_one({"task_id": report["taskId"]})
    receipt = await database.receipts.find_one({"receipt_id": report["receiptId"]})
    assert task["solver_answers"] == ["x=6"]
    assert verify_receipt_signature(receipt, settings)
    assert len(database.reputation_events.documents) == 1
    await _process_receipt(database, settings, task, receipt, receipt["reason"])
    assert len(database.reputation_events.documents) == 1
    target = await database.agents.find_one({"agent_id": "SOLVER-001"})
    assert target["fails"] == 1


@pytest.mark.asyncio
async def test_stale_reputation_recalculation_cannot_overwrite_newer_totals():
    database = FakeDatabase()
    first_event = {
        "source_receipt_id": "REC-001",
        "task_id": "TASK-001",
        "agent_id": "SOLVER-001",
        "skill": "algebra_solving",
        "outcome": "PASS",
        "score_before": 0.5,
        "score_after": 0.5,
        "created_at": utc_now(),
    }
    second_event = {
        "source_receipt_id": "REC-002",
        "task_id": "TASK-002",
        "agent_id": "SOLVER-001",
        "skill": "algebra_solving",
        "outcome": "FAIL",
        "score_before": 0.5,
        "score_after": 0.5,
        "created_at": utc_now() + timedelta(seconds=1),
    }
    database.reputation_events.documents.extend([first_event, second_event])
    database.agents.documents.append({
        "agent_id": "SOLVER-001",
        "passes": 0,
        "fails": 0,
        "verified_tasks": [],
    })

    await _recalculate_reputation(database, "SOLVER-001", "algebra_solving")

    latest_find = database.reputation_events.find
    stale_snapshot = [deepcopy(first_event)]
    database.reputation_events.find = lambda query: FakeCursor(database.reputation_events, query, stale_snapshot)
    await _recalculate_reputation(database, "SOLVER-001", "algebra_solving")
    database.reputation_events.find = latest_find

    agent = database.agents.documents[0]
    assert agent["passes"] == 1
    assert agent["fails"] == 1
    assert set(agent["verified_tasks"]) == {"TASK-001", "TASK-002"}


@pytest.mark.asyncio
async def test_backend_mock_workflow_persists_audits_and_releases_only_after_approval():
    database = FakeDatabase()
    await initialize_demo_data(database)
    settings = auditor_settings()
    task = await create_task(
        database,
        "TEACHER-001",
        TaskCreate(topic="linear equations", difficulty="Beginner", count=3, types=["Linear", "Quadratic"]),
    )

    for _ in range(5):
        task = await advance_task(database, settings, task["id"])
        if task["status"] == "RUNNING":
            assert task["answerKey"] == []

    assert task["status"] == "AWAITING_APPROVAL"
    assert task["verification"] == "PASS"
    assert len(task["questions"]) == len(task["solverAnswers"]) == 3
    assert len(await database.receipts.find({}).to_list(length=None)) == 2
    assert len(await database.reputation_events.find({}).to_list(length=None)) == 2
    assert all(
        verify_receipt_signature(receipt, settings)
        for receipt in await database.receipts.find({}).to_list(length=None)
    )
    existing_receipt = (await database.receipts.find({}).to_list(length=None))[0]
    saved_task = await database.tasks.find_one({"task_id": task["id"]})
    await _process_receipt(database, settings, saved_task, existing_receipt, existing_receipt["reason"])
    assert len(await database.reputation_events.find({}).to_list(length=None)) == 2
    assert (await dashboard(database))["completed"] == 0

    released = await approve_task(database, task["id"])
    snapshot = await dashboard(database)

    assert released["status"] == "COMPLETED"
    assert released["answerKey"]
    assert snapshot["completed"] == 1
    assert len(snapshot["events"]) >= 8
    assert any("question-only" in message["details"] for message in snapshot["messages"])


@pytest.mark.parametrize(
    ("answer", "expected"),
    [
        ("x=2,3", (2, 3)),
        ("x=2, x=3", (2, 3)),
        ("x=3, x=2", (2, 3)),
        ("x=2,2", (2, 2)),
        ("x=-3, x=2", (-3, 2)),
        ("x=2", (2,)),
    ],
)
def test_integer_answer_normalization_accepts_equivalent_formats_and_preserves_multiplicity(answer, expected):
    assert service._normalize_integer_answer(answer) == expected


@pytest.mark.parametrize("answer", [
    "2,3", "x=2, y=3", "x=2,3,4", "x=2 or x=3", "x=2.0", "x=", "", "x=2; x=3",
])
def test_integer_answer_normalization_rejects_malformed_or_unsupported_answers(answer):
    assert service._normalize_integer_answer(answer) is None


@pytest.mark.parametrize(
    ("question", "answer", "expected_status"),
    [
        ("x^2-5x+6=0", "x=2,3", "PASS"),
        ("x^2-5x+6=0", "x=3, x=2", "PASS"),
        ("x^2-5x+6=0", "x=2, x=3", "PASS"),
        ("x^2-4x+4=0", "x=2,2", "PASS"),
        ("x^2-4x+4=0", "x=2", "FAIL"),
        ("x^2-5x+6=0", "x=2,4", "FAIL"),
        ("x^2-5x+6=0", "x=2,3,4", "FAIL"),
        ("2x+3=7", "x=2", "PASS"),
        ("2x+3=7", "x=3", "FAIL"),
        ("2x+3=7", "answer is x=2", "FAIL"),
    ],
)
def test_auditor_compares_mathematical_solution_multisets(question, answer, expected_status):
    assert service._compare_answer(question, answer)["status"] == expected_status


def test_receipt_material_uses_same_mathematical_comparison_for_solver_and_writer():
    task = {
        "count": 2,
        "questions": ["2x+3=7", "x^2-5x+6=0"],
        "answer_key": ["x=2", "x=2, x=3"],
        "solver_answers": ["x=2", "x=3,2"],
    }
    writer_outcome, writer_checks, _ = service._expected_receipt_material(task, "question_generation")
    solver_outcome, solver_checks, _ = service._expected_receipt_material(task, "algebra_solving")
    assert writer_outcome == "PASS"
    assert solver_outcome == "PASS"
    assert writer_checks["independent_solution_valid"] is True
    assert solver_checks["independent_solution_valid"] is True


def test_receipt_material_rejects_missing_or_extra_roots():
    task = {
        "count": 1,
        "questions": ["x^2-5x+6=0"],
        "answer_key": ["x=2, x=3"],
        "solver_answers": ["x=2"],
    }
    outcome, checks, _ = service._expected_receipt_material(task, "algebra_solving")
    assert outcome == "FAIL"
    assert checks["independent_solution_valid"] is False
