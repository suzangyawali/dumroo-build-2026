import base64
import hashlib
import logging
import re
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import uuid4

from fastapi import HTTPException
from pymongo.errors import DuplicateKeyError
from pymongo.asynchronous.database import AsyncDatabase
from sympy import Eq, Symbol, solve

from agenttrust.agents.planner import plan_task
from agenttrust.agents.solver import solve_questions
from agenttrust.agents.writer import WorksheetOutput, generate_worksheet
from agenttrust.api.schemas import AgentCreate, AgentMessageEnvelope, KeyProof, TaskCreate
from agenttrust.api.security import (
    auditor_key_id,
    canonical_json,
    encoded_public_key,
    load_auditor_private_key,
    load_auditor_public_key,
    sign_receipt,
    utc_now,
    verify_receipt_signature,
)
from agenttrust.settings import Settings

WORKFLOW: tuple[str, ...] = (
    "CREATED",
    "DISCOVERING",
    "ASSIGNED",
    "RUNNING",
    "VERIFYING",
    "AWAITING_APPROVAL",
)

LOGGER = logging.getLogger(__name__)
WRITER_VALIDATION_ATTEMPTS = 2
POLYNOMIAL_TERM = re.compile(r"[+-]?(?:(?:\d+\*?)?x(?:\^2)?|\d+)")


DEMO_AGENTS: tuple[dict[str, Any], ...] = (
    {
        "agent_id": "Planner-001", "owner_id": "OWNER-001", "display_name": "Task Planner",
        "capabilities": ["task_planning", "agent_discovery"], "permissions": ["read_task", "discover_agents"],
        "skill": "planning",
    },
    {
        "agent_id": "WRITER-001", "owner_id": "OWNER-002", "display_name": "Algebra Writer",
        "capabilities": ["algebra", "question_generation"], "permissions": ["read_assigned_task", "submit_questions"],
        "skill": "question_generation",
    },
    {
        "agent_id": "SOLVER-001", "owner_id": "OWNER-003", "display_name": "Algebra Solver",
        "capabilities": ["algebra_solving", "linear", "quadratic"], "permissions": ["read_assigned_questions", "submit_solution"],
        "skill": "algebra_solving",
    },
    {
        "agent_id": "WRITER-002", "owner_id": "OWNER-004", "display_name": "Algebra Writer B",
        "capabilities": ["algebra", "question_generation"], "permissions": ["read_assigned_task", "submit_questions"],
        "skill": "question_generation",
    },
    {
        "agent_id": "SOLVER-002", "owner_id": "OWNER-005", "display_name": "Algebra Solver B",
        "capabilities": ["algebra_solving", "linear", "quadratic"], "permissions": ["read_assigned_questions", "submit_solution"],
        "skill": "algebra_solving",
    },
    {
        "agent_id": "RESEARCH-001", "owner_id": "OWNER-006", "display_name": "Research Agent",
        "capabilities": ["web_research", "summarization"], "permissions": ["read_assigned_task", "submit_summary"],
        "skill": "research",
    },
)


async def initialize_demo_data(database: AsyncDatabase) -> None:
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

    await database.owners.update_one(
        {"owner_id": "TEACHER-001"},
        {"$setOnInsert": {
            "owner_id": "TEACHER-001",
            "display_name": "Network Operator",
            "status": "active",
            "issuer_approval": True,
            "created_at": utc_now(),
        }},
        upsert=True,
    )
    await database.owners.update_one(
        {"owner_id": "DEMO-ADMIN"},
        {"$setOnInsert": {
            "owner_id": "DEMO-ADMIN",
            "display_name": "Demo Admin",
            "status": "active",
            "issuer_approval": True,
            "created_at": utc_now(),
        }},
        upsert=True,
    )
    for profile in DEMO_AGENTS:
        mock_key = Ed25519PrivateKey.generate().public_key().public_bytes(
            encoding=serialization.Encoding.Raw,
            format=serialization.PublicFormat.Raw,
        )
        await database.owners.update_one(
            {"owner_id": profile["owner_id"]},
            {"$setOnInsert": {
                "owner_id": profile["owner_id"],
                "display_name": profile["owner_id"],
                "status": "active",
                "issuer_approval": False,
                "created_at": utc_now(),
            }},
            upsert=True,
        )
        await database.agents.update_one(
            {"agent_id": profile["agent_id"]},
            {"$setOnInsert": {
                **profile,
                "public_key": base64.b64encode(mock_key).decode("ascii"),
                "key_id": hashlib.sha256(mock_key).hexdigest()[:16],
                "key_status": "active",
                "status": "available",
                "passes": 0,
                "fails": 0,
                "demo_mode": True,
                "created_at": utc_now(),
            }},
            upsert=True,
        )


async def append_event(
    database: AsyncDatabase,
    *,
    task_id: str,
    actor: str,
    label: str,
    event_type: str,
    event_status: str = "ACCEPTED",
    reason: str | None = None,
    details: str | None = None,
    reputation_impact: str | None = None,
    report: dict[str, Any] | None = None,
    event_id: str | None = None,
) -> str:
    event_id = event_id or f"EVT-{uuid4()}"
    document: dict[str, Any] = {
        "event_id": event_id,
        "task_id": task_id,
        "actor_id": actor,
        "label": label,
        "event_type": event_type,
        "status": event_status,
        "timestamp": utc_now(),
    }
    if reason:
        document["reason"] = reason
    if details:
        document["details"] = details
    if reputation_impact:
        document["reputation_impact"] = reputation_impact
    if report:
        document["report"] = report
    await database.audit_events.update_one(
        {"event_id": event_id},
        {"$setOnInsert": document},
        upsert=True,
    )
    return event_id


def _score(passes: int, failures: int) -> float:
    return round((passes + 1) / (passes + 2 * failures + 2), 3)


def _as_utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _iso_utc(value: datetime) -> str:
    normalized = _as_utc(value)
    assert normalized is not None
    return normalized.isoformat()


def _is_synthetic_task(task: dict[str, Any] | None) -> bool:
    if task is None:
        return False
    return bool(task.get("synthetic")) or str(task.get("task_id", "")).startswith("TASK-SEC-")


def _agent_view(
    agent: dict[str, Any],
    *,
    owner_names: dict[str, str] | None = None,
    skill_stats: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    primary_skill = agent.get("skill", "general")
    passes = agent.get("passes", 0)
    fails = agent.get("fails", 0)
    stats = dict(skill_stats or {})
    if primary_skill not in stats:
        stats[primary_skill] = {
            "passes": passes,
            "fails": fails,
            "score": _score(passes, fails),
        }
    return {
        "id": agent["agent_id"],
        "name": agent["display_name"],
        "owner": agent["owner_id"],
        "ownerName": (owner_names or {}).get(agent["owner_id"], agent["owner_id"]),
        "keyId": agent.get("key_id", ""),
        "publicKey": agent.get("public_key") or "",
        "keyStatus": agent.get("key_status", "Pending").title(),
        "availability": {
            "available": "Available",
            "busy": "Busy",
            "unavailable": "Unavailable",
            "pending": "Awaiting proof",
        }.get(agent.get("status", "pending"), "Unavailable"),
        "capabilities": agent.get("capabilities", []),
        "permissions": agent.get("permissions", []),
        "skill": primary_skill,
        "passes": passes,
        "fails": fails,
        "score": _score(passes, fails),
        "skillReputation": stats,
        "verifiedTasks": agent.get("verified_tasks", []),
    }


def _task_view(task: dict[str, Any] | None) -> dict[str, Any]:
    if task is None:
        return {
            "id": "TASK-000",
            "issuerId": "TEACHER-001",
            "title": "No task created",
            "status": "CREATED",
            "paused": False,
            "cancellationEnforced": False,
            "topic": "",
            "difficulty": "Beginner",
            "count": 0,
            "types": [],
            "assignments": {"planner": "Planner-001", "writer": "", "solver": ""},
            "questions": [],
            "answerKey": [],
            "solverAnswers": [],
            "verificationResults": [],
            "plan": None,
        }
    show_answer_key = task.get("status") in {"AWAITING_APPROVAL", "COMPLETED"} or task.get("verification") in {"PASS", "FAIL"}
    verification_results = task.get("verification_results")
    verification_recomputed = False
    if (
        not isinstance(verification_results, list)
        and task.get("verification") in {"PASS", "FAIL"}
        and isinstance(task.get("questions"), list)
        and isinstance(task.get("solver_answers"), list)
        and isinstance(task.get("answer_key"), list)
        and len(task["questions"]) == len(task["solver_answers"]) == len(task["answer_key"])
    ):
        verification_results = [
            {"index": index, "question": question,
             **_compare_answer(question, task["solver_answers"][index]),
             "answerKey": task["answer_key"][index],
             "writerStatus": _compare_answer(question, task["answer_key"][index])["status"],
             "writerReason": _compare_answer(question, task["answer_key"][index])["reason"]}
            for index, question in enumerate(task["questions"])
        ]
        verification_recomputed = True
    return {
        "id": task["task_id"],
        "issuerId": task.get("issuer_id", "TEACHER-001"),
        "title": task["title"],
        "status": task["status"],
        "paused": task.get("paused", False),
        "cancellationEnforced": task.get("cancellation_enforced", False),
        "topic": task["topic"],
        "difficulty": task["difficulty"],
        "count": task["count"],
        "types": task["types"],
        "assignments": task.get("assignments", {"planner": "Planner-001", "writer": "", "solver": ""}),
        "questions": task.get("questions", []),
        "answerKey": task.get("answer_key", []) if show_answer_key else [],
        "solverAnswers": task.get("solver_answers", []),
        "verificationResults": verification_results if isinstance(verification_results, list) else [],
        "verificationRecomputed": verification_recomputed,
        "verification": task.get("verification"),
        "plan": task.get("plan"),
        "discoverySnapshot": task.get("discovery_snapshot"),
    }


def _select_planner_id(agents: list[dict[str, Any]]) -> str:
    planner_caps = {"task_planning", "agent_discovery"}
    planner_perms = {"read_task", "discover_agents"}
    eligible = [
        agent for agent in agents
        if agent.get("key_status") == "active"
        and agent.get("status") == "available"
        and planner_caps <= set(agent.get("capabilities", []))
        and planner_perms <= set(agent.get("permissions", []))
    ]
    if not eligible:
        return "Planner-001"
    eligible.sort(
        key=lambda a: (
            -_score(a.get("passes", 0), a.get("fails", 0)),
            a["agent_id"],
        )
    )
    return eligible[0]["agent_id"]


def _discovery(agents: list[dict[str, Any]], task: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    requested_types = [
        t.lower() for t in (task.get("types") or [])
        if isinstance(t, str) and t.lower() in {"linear", "quadratic"}
    ] if task else []
    solver_caps = ["algebra_solving", *(requested_types or ["linear", "quadratic"])]
    planner_id = _select_planner_id(agents)
    requirements = {
        "Writer": {
            "capabilities": ["algebra", "question_generation"],
            "permissions": ["read_assigned_task", "submit_questions"],
        },
        "Solver": {
            "capabilities": list(dict.fromkeys(solver_caps)),
            "permissions": ["read_assigned_questions", "submit_solution"],
        },
    }
    by_role: dict[str, list[dict[str, Any]]] = {}
    for role, required in requirements.items():
        candidates = []
        for agent in agents:
            if agent["agent_id"] == planner_id or "task_planning" in agent.get("capabilities", []):
                continue
            matched = [item for item in required["capabilities"] if item in agent.get("capabilities", [])]
            cap_fit = len(matched) / len(required["capabilities"])
            rep = _score(agent.get("passes", 0), agent.get("fails", 0))
            available = agent.get("status") == "available"
            eligible = (
                len(matched) == len(required["capabilities"])
                and all(permission in agent.get("permissions", []) for permission in required["permissions"])
                and agent.get("key_status") == "active"
                and available
            )
            reason = (
                "Filtered: public key is not active."
                if agent.get("key_status") != "active"
                else f"Filtered: missing {', '.join(set(required['capabilities']) - set(matched))}."
                if len(matched) != len(required["capabilities"])
                else "Filtered: task permissions do not meet the least-privilege requirements."
                if not all(permission in agent.get("permissions", []) for permission in required["permissions"])
                else f"Filtered: agent is {agent.get('status', 'unavailable')}."
                if not available
                else "Eligible: required capabilities, permissions, active key and availability."
            )
            candidates.append({
                "role": role,
                "agentId": agent["agent_id"],
                "capabilityFit": cap_fit,
                "skillReputation": rep,
                "availabilityScore": int(available),
                "matchScore": round(0.7 * cap_fit + 0.2 * rep + 0.1 * int(available), 3),
                "eligible": eligible,
                "reason": reason,
            })
        candidates.sort(key=lambda item: (not item["eligible"], -item["matchScore"], item["agentId"]))
        by_role[role] = candidates

    writer_eligible = [c for c in by_role["Writer"] if c["eligible"]]
    solver_eligible = [c for c in by_role["Solver"] if c["eligible"]]
    best_pair: tuple[str, str] | None = None
    best_pair_score = -1.0
    for w in writer_eligible:
        for s in solver_eligible:
            if w["agentId"] == s["agentId"]:
                continue
            pair_score = round(w["matchScore"] + s["matchScore"], 6)
            if pair_score > best_pair_score:
                best_pair_score = pair_score
                best_pair = (w["agentId"], s["agentId"])

    selected_writer = best_pair[0] if best_pair else (writer_eligible[0]["agentId"] if writer_eligible else None)
    selected_solver = best_pair[1] if best_pair else next(
        (c["agentId"] for c in solver_eligible if c["agentId"] != selected_writer),
        None,
    )

    result: list[dict[str, Any]] = []
    for role in ("Writer", "Solver"):
        selected = selected_writer if role == "Writer" else selected_solver
        for candidate in by_role[role]:
            is_selected = candidate["agentId"] == selected
            if is_selected:
                candidate["decision"] = "Selected automatically"
                candidate["reason"] = (
                    "Selected automatically by Planner: passed hard capability, permission, "
                    "active-key and availability checks; ranked highest."
                )
            elif role == "Solver" and candidate["eligible"] and candidate["agentId"] == selected_writer:
                candidate["decision"] = "Filtered out"
                candidate["reason"] = (
                    "Filtered: already selected as Writer; separate agents are required for Writer and Solver."
                )
            elif candidate["eligible"]:
                candidate["decision"] = "Eligible alternative"
            else:
                candidate["decision"] = "Filtered out"
            del candidate["eligible"]
            result.append(candidate)
    return result


async def dashboard(database: AsyncDatabase, agent_mode: str = "mock") -> dict[str, Any]:
    agents = await database.agents.find({}).sort("agent_id", 1).to_list(length=500)
    owners = await database.owners.find({}).sort("owner_id", 1).to_list(length=500)
    owner_names = {owner["owner_id"]: owner.get("display_name", owner["owner_id"]) for owner in owners}
    candidate_tasks = await database.tasks.find({"synthetic": {"$ne": True}}).sort("created_at", -1).to_list(length=50)
    task = next((item for item in candidate_tasks if not _is_synthetic_task(item)), None)
    events = await database.audit_events.find({}).sort("timestamp", -1).to_list(length=2_000)
    events.reverse()
    messages = await database.messages.find({}).sort("created_at", 1).to_list(length=2_000)
    reputation = await database.reputation_events.find({}).sort("created_at", -1).to_list(length=2_000)
    completed = await database.tasks.count_documents({"status": "COMPLETED", "synthetic": {"$ne": True}})
    reports = [
        item["report"] for item in reversed(events)
        if item.get("report") is not None
    ]
    skill_counts: dict[str, dict[str, dict[str, int]]] = {}
    for rep_event in reputation:
        ag_id = rep_event["agent_id"]
        sk = rep_event["skill"]
        bucket = skill_counts.setdefault(ag_id, {}).setdefault(sk, {"passes": 0, "fails": 0})
        if rep_event["outcome"] == "PASS":
            bucket["passes"] += 1
        else:
            bucket["fails"] += 1
    skill_stats_by_agent = {
        ag_id: {
            sk: {
                "passes": counts["passes"],
                "fails": counts["fails"],
                "score": _score(counts["passes"], counts["fails"]),
            }
            for sk, counts in sk_map.items()
        }
        for ag_id, sk_map in skill_counts.items()
    }
    task_receipts: list[dict[str, Any]] = []
    task_assignments: list[dict[str, Any]] = []
    if task is not None:
        raw_receipts = await database.receipts.find({"task_id": task["task_id"]}).sort("created_at", 1).to_list(length=50)
        task_receipts = [{
            key: (_iso_utc(value) if isinstance(value, datetime) else value)
            for key, value in rec.items() if key != "_id"
        } for rec in raw_receipts]
        raw_assignments = await database.task_assignments.find({"task_id": task["task_id"]}).sort("role", 1).to_list(length=20)
        task_assignments = [{
            "agentId": item["agent_id"],
            "role": item["role"],
            "grantId": item["grant_id"],
            "allowedActions": item.get("allowed_actions", []),
            "status": item["status"],
            "expiresAt": _iso_utc(item["expires_at"]) if item.get("expires_at") else None,
        } for item in raw_assignments]
    return {
        "agentMode": agent_mode,
        "task": _task_view(task),
        "agents": [
            _agent_view(
                agent,
                owner_names=owner_names,
                skill_stats=skill_stats_by_agent.get(agent["agent_id"]),
            )
            for agent in agents
        ],
        "owners": [{
            "id": owner["owner_id"],
            "name": owner.get("display_name", owner["owner_id"]),
            "status": owner.get("status", "active"),
            "issuerApproval": bool(owner.get("issuer_approval", False)),
        } for owner in owners],
        "taskReceipts": task_receipts,
        "taskAssignments": task_assignments,
        "events": [{
            "id": event["event_id"],
            "time": _iso_utc(event["timestamp"]),
            "taskId": event["task_id"],
            "actor": event["actor_id"],
            "label": event["label"],
            "type": event["event_type"],
            "status": event.get("status", "ACCEPTED"),
            "reason": event.get("reason"),
            "details": event.get("details"),
            "reputationImpact": event.get("reputation_impact"),
        } for event in events],
        "messages": [{
            "id": message["message_id"],
            "taskId": message["task_id"],
            "from": message.get("from") or message.get("sender_id") or "UNKNOWN",
            "to": message.get("to") or message.get("recipient_id") or "UNKNOWN",
            "nonce": message["nonce"],
            "channel": message.get("channel") or ("signed-broker" if message.get("signature") else "backend-orchestration"),
            "status": message["status"],
            "summary": message.get("summary") or (
                f"Signed broker message: {message['action']}"
                if message.get("action")
                else "Agent message"
            ),
            "details": message.get("details") or (
                f"grant={message['grant_id']}" if message.get("grant_id") else ""
            ),
            "time": _iso_utc(message["created_at"]),
        } for message in messages],
        "reputationEvents": [{
            "id": event["event_id"],
            "taskId": event["task_id"],
            "receiptId": event["source_receipt_id"],
            "agentId": event["agent_id"],
            "skill": event["skill"],
            "outcome": event["outcome"],
            "before": event["score_before"],
            "after": event["score_after"],
            "reason": event["reason"],
            "time": _iso_utc(event["created_at"]),
            "auditEventId": event.get("audit_event_id"),
        } for event in reputation],
        "discovery": (
            task["discovery_snapshot"]
            if task and isinstance(task.get("discovery_snapshot"), list)
            else _discovery(agents, task)
        ),
        "attackReports": reports,
        "completed": completed,
    }


async def create_task(
    database: AsyncDatabase,
    issuer_id: str,
    request: TaskCreate,
    agent_mode: str = "mock",
) -> dict[str, Any]:
    if await database.owners.find_one({"owner_id": issuer_id, "issuer_approval": True}) is None:
        raise HTTPException(status_code=403, detail={"code": "ISSUER_NOT_APPROVED", "message": "Task issuer is not approved."})
    task_id = f"TASK-{uuid4().hex[:8].upper()}"
    task = {
        "task_id": task_id,
        "issuer_id": issuer_id,
        "reputation_eligible": True,
        "topic": request.topic,
        "difficulty": request.difficulty,
        "count": request.count,
        "types": list(dict.fromkeys(request.types)),
        "title": f"{request.topic.title()} collaboration",
        "status": "CREATED",
        "paused": False,
        "cancellation_enforced": False,
        "assignments": {"planner": "Planner-001", "writer": "", "solver": ""},
        "questions": [],
        "answer_key": [],
        "solver_answers": [],
        "created_at": utc_now(),
        "updated_at": utc_now(),
    }
    await database.tasks.insert_one(task)
    await append_event(
        database, task_id=task_id, actor=issuer_id, label="Task created",
        event_type="TASK_CREATED",
        details=f"Persisted by the AgentTrust backend; configured agent mode is {agent_mode}.",
    )
    return _task_view(task)


def _worksheet(count: int, task_id: str, types: list[str], difficulty: str = "Beginner") -> tuple[list[str], list[str]]:
    lower, upper = {
        "Beginner": (1, 9),
        "Intermediate": (10, 25),
        "Advanced": (26, 50),
    }.get(difficulty, (1, 9))
    span = upper - lower + 1
    task_number = int(hashlib.sha256(task_id.encode()).hexdigest()[:6], 16)
    questions: list[str] = []
    answers: list[str] = []
    for index in range(count):
        if types[index % len(types)].lower() == "quadratic":
            quad_span = max(1, span - (1 if difficulty == "Beginner" else 0))
            first = lower + (task_number + index) % quad_span
            second = lower + (task_number + index * 2 + 3) % quad_span
            roots = sorted([first, second])
            questions.append(f"x^2 - {first + second}*x + {first * second} = 0")
            answers.append(f"x={roots[0]}, x={roots[1]}")
        else:
            coefficient = 2 + index % 5
            answer = lower + (task_number + index) % span
            constant = 1 + (index * 3) % 11
            questions.append(f"{coefficient}*x + {constant} = {coefficient * answer + constant}")
            answers.append(f"x={answer}")
    return questions, answers


def _parse_polynomial(expression: str) -> dict[int, int] | None:
    if not expression:
        return None
    coefficients: dict[int, int] = {}
    position = 0
    for match in POLYNOMIAL_TERM.finditer(expression):
        if match.start() != position:
            return None
        term = match.group()
        if position and term[0] not in "+-":
            return None
        sign = -1 if term.startswith("-") else 1
        body = term[1:] if term[0] in "+-" else term
        if "x" not in body:
            degree = 0
            try:
                coefficient = int(body)
            except ValueError:
                return None
        else:
            degree = 2 if body.endswith("^2") else 1
            value = body.split("x", 1)[0].removesuffix("*")
            try:
                coefficient = int(value) if value else 1
            except ValueError:
                return None
        coefficients[degree] = coefficients.get(degree, 0) + sign * coefficient
        position = match.end()
    if position != len(expression):
        return None
    return coefficients


def _parse_equation(question: str) -> tuple[str, tuple[int, int, int]] | None:
    normalized = (
        question.strip().lower()
        .replace("²", "^2")
        .replace("×", "*")
        .replace("·", "*")
        .replace("−", "-")
    )
    normalized = re.sub(r"\s+", "", normalized)
    if normalized.count("=") != 1:
        return None
    left, right = normalized.split("=", maxsplit=1)
    left_coefficients = _parse_polynomial(left)
    right_coefficients = _parse_polynomial(right)
    if left_coefficients is None or right_coefficients is None:
        return None
    difference = {
        degree: left_coefficients.get(degree, 0) - right_coefficients.get(degree, 0)
        for degree in range(3)
    }
    if difference[2]:
        return "Quadratic", (difference[2], difference[1], difference[0])
    if difference[1]:
        return "Linear", (0, difference[1], difference[0])
    return None


def _solve_question(question: str) -> str:
    parsed = _parse_equation(question)
    if parsed is None:
        return ""
    equation_type, (quadratic, linear, constant) = parsed
    variable = Symbol("x")
    if equation_type == "Linear":
        result = solve(Eq(linear * variable + constant, 0), variable)
        return f"x={result[0]}" if result and result[0].is_integer else ""
    roots = solve(
        Eq(quadratic * variable**2 + linear * variable + constant, 0),
        variable,
    )
    if quadratic and linear**2 - 4 * quadratic * constant == 0 and len(roots) == 1:
        roots = roots * 2
    if len(roots) == 2 and all(root.is_integer for root in roots):
        ordered = sorted(int(root) for root in roots)
        return f"x={ordered[0]}, x={ordered[1]}"
    return ""


def _normalize_integer_answer(answer: str) -> tuple[int, ...] | None:
    """Parse supported x=integer answers into an order-independent multiset.

    Accepts `x=2,3`, `x=2, x=3`, and reversed root order. The first root
    must be explicitly assigned to x; subsequent roots may repeat the x=.
    Multiplicity is preserved so repeated roots remain distinguishable.
    """
    if not isinstance(answer, str):
        return None
    parts = answer.strip().split(",")
    if not parts or len(parts) > 2:
        return None
    roots: list[int] = []
    for index, part in enumerate(parts):
        token = part.strip()
        if index == 0:
            match = re.fullmatch(r"x\s*=\s*([+-]?\d+)", token, flags=re.IGNORECASE)
        else:
            match = re.fullmatch(r"(?:x\s*=\s*)?([+-]?\d+)", token, flags=re.IGNORECASE)
        if match is None:
            return None
        try:
            roots.append(int(match.group(1)))
        except ValueError:
            return None
    return tuple(sorted(roots))


def _compare_answer(question: str, submitted: str) -> dict[str, Any]:
    """Independently solve and compare one submitted answer mathematically."""
    recomputed = _solve_question(question)
    expected_roots = _normalize_integer_answer(recomputed) if recomputed else None
    submitted_roots = _normalize_integer_answer(submitted)
    if expected_roots is None:
        return {
            "status": "FAIL", "submitted": submitted, "recomputed": recomputed,
            "normalizedSubmitted": list(submitted_roots) if submitted_roots is not None else None,
            "normalizedExpected": None, "reason": "UNSUPPORTED_EQUATION",
        }
    if submitted_roots is None:
        return {
            "status": "FAIL", "submitted": submitted, "recomputed": recomputed,
            "normalizedSubmitted": None, "normalizedExpected": list(expected_roots),
            "reason": "MALFORMED_ANSWER",
        }
    passed = submitted_roots == expected_roots
    return {
        "status": "PASS" if passed else "FAIL",
        "submitted": submitted, "recomputed": recomputed,
        "normalizedSubmitted": list(submitted_roots),
        "normalizedExpected": list(expected_roots),
        "reason": None if passed else "SOLUTION_SET_MISMATCH",
    }


def _equation_type(question: str) -> str | None:
    parsed = _parse_equation(question)
    return parsed[0] if parsed else None


def _validate_writer_output(
    worksheet: WorksheetOutput,
    *,
    count: int,
    types: list[str],
    difficulty: str,
) -> list[dict[str, Any]]:
    issues: list[dict[str, Any]] = []
    if len(worksheet.questions) != count:
        issues.append({
            "code": "QUESTION_COUNT_MISMATCH",
            "path": "questions",
            "message": f"Return exactly {count} questions.",
        })
    lower, upper = {
        "Beginner": (1, 9),
        "Intermediate": (10, 25),
        "Advanced": (26, 50),
    }[difficulty]
    for index, question in enumerate(worksheet.questions):
        expected_type = types[index % len(types)]
        if question.kind != expected_type:
            issues.append({
                "code": "QUESTION_TYPE_MISMATCH",
                "path": f"questions.{index}.kind",
                "message": f"Use {expected_type} for question {index + 1}.",
            })
        if _equation_type(question.question) != expected_type:
            issues.append({
                "code": "EQUATION_TYPE_MISMATCH",
                "path": f"questions.{index}.question",
                "message": f"Write a {expected_type} equation for question {index + 1}.",
            })
        expected_answer = _solve_question(question.question)
        if not expected_answer:
            issues.append({
                "code": "UNSUPPORTED_EQUATION",
                "path": f"questions.{index}.question",
                "message": "Use a canonical supported equation format with an integer solution.",
            })
            continue
        if _normalize_integer_answer(question.answer) != _normalize_integer_answer(expected_answer):
            issues.append({
                "code": "INCORRECT_ANSWER",
                "path": f"questions.{index}.answer",
                "message": "Provide the exact independently computed answer in canonical form.",
            })
        values = [int(value) for value in re.findall(r"x=(-?\d+)", expected_answer)]
        if not values or any(not lower <= value <= upper for value in values):
            issues.append({
                "code": "DIFFICULTY_MISMATCH",
                "path": f"questions.{index}.question",
                "message": f"Use integer solutions or roots from {lower} through {upper}.",
            })
    return issues


def _writer_structural_issues(error: HTTPException) -> list[dict[str, Any]]:
    detail = error.detail
    validation_errors = detail.get("validation_errors") if isinstance(detail, dict) else None
    if not isinstance(validation_errors, list):
        return [{
            "code": "INVALID_STRUCTURE",
            "path": "$",
            "message": "Return one JSON object matching the requested worksheet schema.",
        }]
    return [
        {
            "code": str(issue.get("type", "INVALID_STRUCTURE")),
            "path": str(issue.get("path", "$")),
            "message": str(issue.get("message", "Correct the worksheet structure.")),
        }
        for issue in validation_errors[:12]
        if isinstance(issue, dict)
    ] or [{
        "code": "INVALID_STRUCTURE",
        "path": "$",
        "message": "Return one JSON object matching the requested worksheet schema.",
    }]


def _writer_retry_feedback(issues: list[dict[str, Any]]) -> str:
    corrections = "; ".join(
        f"{issue['path']}: {issue['message']}"
        for issue in issues[:12]
    )
    return f"The prior response failed validation. Return the complete corrected worksheet: {corrections}"


async def _write_message(
    database: AsyncDatabase,
    *,
    task_id: str,
    sender: str,
    recipient: str,
    summary: str,
    details: str,
    message_status: str = "ACCEPTED",
    message_id: str | None = None,
) -> None:
    message_id = message_id or f"MSG-{uuid4()}"
    await database.messages.update_one(
        {"message_id": message_id},
        {"$setOnInsert": {
        "message_id": message_id,
        "task_id": task_id,
        "from": sender,
        "to": recipient,
        "nonce": f"orch-{uuid4()}",
        "channel": "backend-orchestration",
        "status": message_status,
        "summary": summary,
        "details": details,
        "created_at": utc_now(),
        }},
        upsert=True,
    )


def _expected_receipt_material(
    task: dict[str, Any],
    skill: str,
) -> tuple[str, dict[str, bool], dict[str, Any]]:
    questions = task.get("questions")
    answer_key = task.get("answer_key")
    solver_answers = task.get("solver_answers")
    if not isinstance(questions, list):
        questions = []
    if not isinstance(answer_key, list):
        answer_key = []
    if not isinstance(solver_answers, list):
        solver_answers = []
    count = task.get("count")
    schema_valid = (
        type(count) is int
        and len(questions) == count
        and len(answer_key) == count
        and len(solver_answers) == count
        and all(
            isinstance(item, str) and item.strip()
            for item in questions + answer_key + solver_answers
        )
    )
    recomputed = [_solve_question(question) for question in questions] if all(
        isinstance(question, str) for question in questions
    ) else []
    candidate_answers = answer_key if skill == "question_generation" else solver_answers
    if skill not in {"question_generation", "algebra_solving"}:
        raise HTTPException(
            status_code=422,
            detail={"code": "RECEIPT_SKILL_INVALID", "message": "Receipt skill is not eligible for this workflow."},
        )
    comparisons = [
        _compare_answer(question, answer)
        for question, answer in zip(questions, candidate_answers, strict=False)
    ] if schema_valid else []
    valid = schema_valid and len(comparisons) == count and all(
        item["status"] == "PASS" for item in comparisons
    )
    evidence = {
        "questions": questions,
        "answer_key" if skill == "question_generation" else "solver_answers": candidate_answers,
        "recomputed": recomputed,
    }
    return (
        "PASS" if valid else "FAIL",
        {"schema_valid": schema_valid, "independent_solution_valid": valid},
        evidence,
    )


async def _validate_receipt_provenance(
    database: AsyncDatabase,
    task: dict[str, Any],
    receipt: dict[str, Any],
) -> None:
    issued_at = _as_utc(datetime.fromisoformat(str(receipt["issued_at"])))
    if issued_at is not None and issued_at > utc_now() + timedelta(seconds=60):
        raise HTTPException(
            status_code=422,
            detail={"code": "RECEIPT_TIMESTAMP_INVALID", "message": "Receipt timestamp cannot be in the future."},
        )
    if (
        receipt.get("task_id") != task.get("task_id")
        or task.get("status") not in {"VERIFYING", "AWAITING_APPROVAL", "FAILED", "COMPLETED"}
        or task.get("cancellation_enforced")
        or not task.get("reputation_eligible")
    ):
        raise HTTPException(
            status_code=409,
            detail={"code": "TASK_NOT_ELIGIBLE", "message": "Receipt task is missing, cancelled, or not reputation-eligible."},
        )
    skill = receipt.get("skill")
    expected_role = {
        "question_generation": ("writer", "Writer"),
        "algebra_solving": ("solver", "Solver"),
    }.get(skill)
    agent_id = receipt.get("agent_id")
    if expected_role is None or not isinstance(agent_id, str):
        raise HTTPException(
            status_code=422,
            detail={"code": "RECEIPT_ASSIGNMENT_INVALID", "message": "Receipt agent or skill is invalid."},
        )
    task_role, assignment_role = expected_role
    assignments = task.get("assignments")
    if not isinstance(assignments, dict) or assignments.get(task_role) != agent_id:
        raise HTTPException(
            status_code=422,
            detail={"code": "RECEIPT_ASSIGNMENT_INVALID", "message": "Receipt agent was not assigned to the task role."},
        )
    agent = await database.agents.find_one({"agent_id": agent_id})
    assignment = await database.task_assignments.find_one({
        "task_id": task["task_id"],
        "agent_id": agent_id,
        "role": assignment_role,
    })
    if (
        agent is None
        or (agent.get("skill") != skill and skill not in agent.get("capabilities", []))
        or assignment is None
        or assignment.get("status") not in {"active", "closed"}
    ):
        raise HTTPException(
            status_code=422,
            detail={"code": "RECEIPT_PROVENANCE_MISSING", "message": "Receipt agent or persisted task assignment was not found."},
        )
    expected_outcome, expected_checks, evidence = _expected_receipt_material(task, skill)
    expected_hash = "sha256:" + hashlib.sha256(canonical_json(evidence)).hexdigest()
    if (
        receipt.get("outcome") != expected_outcome
        or receipt.get("checks") != expected_checks
        or not secrets.compare_digest(str(receipt.get("evidence_hash", "")), expected_hash)
    ):
        raise HTTPException(
            status_code=422,
            detail={"code": "RECEIPT_EVIDENCE_MISMATCH", "message": "Receipt outcome or evidence does not match the persisted task results."},
        )
    questions = task.get("questions", [])
    answer_key = task.get("answer_key", [])
    solver_answers = task.get("solver_answers", [])
    expected_artifacts = [
        ("questions", "solver", {"questions": questions}, questions),
        ("answer_key", "auditor", {"answers": answer_key}, answer_key),
        ("solver_output", "auditor", {"answers": solver_answers}, solver_answers),
    ]
    for artifact_type, visibility, content, hashed_value in expected_artifacts:
        artifact = await database.task_artifacts.find_one({
            "task_id": task["task_id"],
            "artifact_type": artifact_type,
            "visibility": visibility,
        })
        expected_artifact_hash = hashlib.sha256(canonical_json(hashed_value)).hexdigest()
        if (
            artifact is None
            or artifact.get("content") != content
            or artifact.get("content_hash") != expected_artifact_hash
        ):
            raise HTTPException(
                status_code=422,
                detail={"code": "RECEIPT_ARTIFACT_MISMATCH", "message": "Receipt evidence does not match persisted task artifacts."},
            )


async def _issue_receipt(
    database: AsyncDatabase,
    settings: Settings,
    *,
    task: dict[str, Any],
    agent_id: str,
    skill: str,
    outcome: str,
    checks: dict[str, bool],
    reason: str,
    evidence: dict[str, Any],
) -> str:
    receipt_id = f"REC-{task['task_id']}-{agent_id}"
    existing = await database.receipts.find_one({"receipt_id": receipt_id})
    if existing is not None:
        if not verify_receipt_signature(existing, settings):
            raise HTTPException(status_code=500, detail={"code": "RECEIPT_SIGNATURE_INVALID", "message": "Stored Auditor receipt failed signature verification."})
        await _process_receipt(database, settings, task, existing, reason)
        return receipt_id
    evidence_hash = "sha256:" + hashlib.sha256(canonical_json(evidence)).hexdigest()
    body: dict[str, Any] = {
        "receipt_id": receipt_id,
        "task_id": task["task_id"],
        "agent_id": agent_id,
        "skill": skill,
        "outcome": outcome,
        "checks": checks,
        "evidence_hash": evidence_hash,
        "reason": reason,
        "auditor_version": "1.0.0",
        "issued_at": utc_now().isoformat(),
    }
    public_key = encoded_public_key(load_auditor_public_key(settings))
    key_id = auditor_key_id(settings)
    signed_body = {**body, "auditor_key_id": key_id, "auditor_public_key": public_key}
    key_id, signature = sign_receipt(
        settings,
        signed_body,
    )
    document = {
        **signed_body,
        "signature": signature,
        "status": "PENDING_SCORE",
        "created_at": utc_now(),
    }
    try:
        await database.receipts.insert_one(document)
    except DuplicateKeyError:
        existing = await database.receipts.find_one({"receipt_id": receipt_id})
        if existing is None:
            raise
        await _process_receipt(database, settings, task, existing, reason)
        return receipt_id
    if not verify_receipt_signature(document, settings):
        raise HTTPException(status_code=500, detail={"code": "RECEIPT_SIGNATURE_INVALID", "message": "Auditor-generated receipt failed signature verification."})
    await _process_receipt(database, settings, task, document, reason)
    return receipt_id


async def _recalculate_reputation(
    database: AsyncDatabase,
    agent_id: str,
    skill: str,
) -> dict[str, tuple[float, float]]:
    events = await database.reputation_events.find(
        {"agent_id": agent_id, "skill": skill}
    ).sort([("created_at", 1), ("source_receipt_id", 1)]).to_list(length=None)
    passes = 0
    failures = 0
    scores: dict[str, tuple[float, float]] = {}
    for event in events:
        before = _score(passes, failures)
        if event["outcome"] == "PASS":
            passes += 1
        else:
            failures += 1
        after = _score(passes, failures)
        scores[event["source_receipt_id"]] = (before, after)
        if event["score_before"] != before or event["score_after"] != after:
            await database.reputation_events.update_one(
                {"source_receipt_id": event["source_receipt_id"]},
                {"$set": {"score_before": before, "score_after": after}},
            )
    all_agent_events = await database.reputation_events.find(
        {"agent_id": agent_id}
    ).to_list(length=None)
    total_passes = sum(1 for item in all_agent_events if item.get("outcome") == "PASS")
    total_fails = sum(1 for item in all_agent_events if item.get("outcome") == "FAIL")
    await database.agents.update_one(
        {"agent_id": agent_id},
        {
            "$max": {
                "passes": max(passes, total_passes),
                "fails": max(failures, total_fails),
            },
            "$addToSet": {
                "verified_tasks": {
                    "$each": list(dict.fromkeys(event["task_id"] for event in all_agent_events or events)),
                },
            },
        },
    )
    return scores


async def _process_receipt(
    database: AsyncDatabase,
    settings: Settings,
    task: dict[str, Any],
    receipt: dict[str, Any],
    reason: str,
) -> bool:
    if not verify_receipt_signature(receipt, settings):
        task_id = receipt.get("task_id")
        if not isinstance(task_id, str):
            task_id = "RECEIPT-REJECTED"
        rejection_id = hashlib.sha256(
            f"{receipt.get('receipt_id', 'unknown')}:INVALID_SIGNATURE".encode()
        ).hexdigest()[:24]
        await append_event(
            database,
            task_id=task_id,
            actor="AUDITOR",
            label="Untrusted Auditor receipt rejected",
            event_type="RECEIPT_REJECTED",
            event_status="REJECTED",
            reason="INVALID_SIGNATURE",
            event_id=f"EVT-RECEIPT-REJECTED-{rejection_id}",
        )
        raise HTTPException(status_code=422, detail={"code": "INVALID_SIGNATURE", "message": "Receipt signature validation failed."})
    current_task = await database.tasks.find_one({"task_id": task["task_id"]})
    if current_task is None:
        raise HTTPException(status_code=404, detail={"code": "TASK_NOT_FOUND", "message": "Receipt task does not exist."})
    task = current_task
    try:
        await _validate_receipt_provenance(database, task, receipt)
    except HTTPException as error:
        rejection_id = hashlib.sha256(
            f"{receipt['receipt_id']}:{error.detail['code']}".encode()
        ).hexdigest()[:24]
        await append_event(
            database,
            task_id=task["task_id"],
            actor="AUDITOR",
            label="Receipt provenance rejected",
            event_type="RECEIPT_REJECTED",
            event_status="REJECTED",
            reason=error.detail["code"],
            details=str(receipt.get("receipt_id", "")),
            event_id=f"EVT-RECEIPT-REJECTED-{rejection_id}",
        )
        raise
    agent_id = receipt["agent_id"]
    skill = receipt["skill"]
    event_id = "RPE-" + hashlib.sha256(receipt["receipt_id"].encode()).hexdigest()[:32]
    created_at = utc_now()
    try:
        await database.reputation_events.insert_one({
            "event_id": event_id,
            "source_receipt_id": receipt["receipt_id"],
            "task_id": task["task_id"],
            "agent_id": agent_id,
            "skill": skill,
            "outcome": receipt["outcome"],
            "score_before": 0.5,
            "score_after": 0.5,
            "reason": reason,
            "created_at": created_at,
        })
    except DuplicateKeyError:
        existing_event = await database.reputation_events.find_one(
            {"source_receipt_id": receipt["receipt_id"]}
        )
        if existing_event is None:
            raise
        if not existing_event.get("audit_event_id"):
            scores = await _recalculate_reputation(database, agent_id, skill)
            before, after = scores[receipt["receipt_id"]]
            audit_event_id = await append_event(
                database,
                task_id=task["task_id"],
                actor="REPUTATION-SERVICE",
                label=f"{agent_id} {receipt['outcome'].lower()} evidence processed",
                event_type="REPUTATION_EVENT",
                details=f"{receipt['receipt_id']} · {skill} · {before:.3f} → {after:.3f}.",
                event_id="EVT-REPUTATION-" + hashlib.sha256(receipt["receipt_id"].encode()).hexdigest()[:24],
            )
            await database.reputation_events.update_one(
                {"source_receipt_id": receipt["receipt_id"], "audit_event_id": {"$exists": False}},
                {"$set": {"audit_event_id": audit_event_id}},
            )
        await database.receipts.update_one(
            {"receipt_id": receipt["receipt_id"], "status": {"$ne": "PROCESSED"}},
            {"$set": {"status": "PROCESSED", "processed_at": utc_now()}},
        )
        return False
    scores = await _recalculate_reputation(database, agent_id, skill)
    before, after = scores[receipt["receipt_id"]]
    audit_event_id = await append_event(
        database,
        task_id=task["task_id"],
        actor="REPUTATION-SERVICE",
        label=f"{agent_id} {receipt['outcome'].lower()} evidence processed",
        event_type="REPUTATION_EVENT",
        details=f"{receipt['receipt_id']} · {skill} · {before:.3f} → {after:.3f}.",
        event_id="EVT-REPUTATION-" + hashlib.sha256(receipt["receipt_id"].encode()).hexdigest()[:24],
    )
    await database.reputation_events.update_one(
        {"source_receipt_id": receipt["receipt_id"]},
        {"$set": {"audit_event_id": audit_event_id}},
    )
    await database.receipts.update_one(
        {"receipt_id": receipt["receipt_id"], "status": {"$ne": "PROCESSED"}},
        {"$set": {"status": "PROCESSED", "processed_at": utc_now()}},
    )
    return True


async def _reject_paused_message(
    database: AsyncDatabase,
    task_id: str,
    sender_id: str,
) -> None:
    await append_event(
        database,
        task_id=task_id,
        actor=sender_id,
        label="Broker message rejected while task is paused",
        event_type="MESSAGE_REJECTED",
        event_status="REJECTED",
        reason="TASK_PAUSED",
    )
    raise HTTPException(
        status_code=409,
        detail={"code": "TASK_PAUSED", "message": "Resume the task before sending broker messages."},
    )


async def _acquire_stage_lock(
    database: AsyncDatabase,
    task_id: str,
    status_value: str,
) -> str:
    now = utc_now()
    lock_id = uuid4().hex
    result = await database.tasks.update_one(
        {
            "task_id": task_id,
            "status": status_value,
            "paused": False,
            "cancellation_enforced": False,
            "$or": [
                {"stage_lock": {"$ne": True}},
                {"stage_lock_expires_at": {"$lte": now}},
            ],
        },
        {"$set": {
            "stage_lock": True,
            "stage_lock_id": lock_id,
            "stage_lock_expires_at": now + timedelta(minutes=2),
        }},
    )
    if result.matched_count != 1:
        current = await database.tasks.find_one({"task_id": task_id})
        if current and current.get("paused"):
            raise HTTPException(
                status_code=409,
                detail={"code": "TASK_PAUSED", "message": "Resume the task before persisting this stage."},
            )
        if current and (current.get("cancellation_enforced") or current.get("status") == "CANCELLED"):
            raise HTTPException(
                status_code=409,
                detail={"code": "TASK_CANCELLED", "message": "Task cancellation prevents this stage from persisting."},
            )
        raise HTTPException(
            status_code=409,
            detail={"code": "TASK_STATE_CHANGED", "message": "Task changed or another stage is still being persisted."},
        )
    return lock_id


async def _release_stage_lock(
    database: AsyncDatabase,
    task_id: str,
    lock_id: str,
) -> None:
    await database.tasks.update_one(
        {"task_id": task_id, "stage_lock_id": lock_id},
        {"$unset": {"stage_lock": "", "stage_lock_id": "", "stage_lock_expires_at": ""}},
    )


async def start_task(database: AsyncDatabase, settings: Settings, task_id: str) -> dict[str, Any]:
    task = await database.tasks.find_one({"task_id": task_id})
    if task is None:
        raise HTTPException(status_code=404, detail={"code": "TASK_NOT_FOUND", "message": "Task does not exist."})
    if _is_synthetic_task(task):
        raise HTTPException(status_code=409, detail={"code": "INVALID_TASK_STATE", "message": "Synthetic security scenario tasks cannot be started."})
    if task.get("cancellation_enforced") or task["status"] == "CANCELLED":
        raise HTTPException(status_code=409, detail={"code": "TASK_CANCELLED", "message": "Cancelled tasks cannot be started."})
    if task.get("paused"):
        raise HTTPException(status_code=409, detail={"code": "TASK_PAUSED", "message": "Resume the task before starting it."})
    if task["status"] != "CREATED":
        raise HTTPException(status_code=409, detail={"code": "INVALID_TASK_STATE", "message": "Only CREATED tasks can start."})
    await append_event(
        database,
        task_id=task_id,
        actor="TEACHER-001",
        label=f"Collaboration workflow started ({settings.agent_mode} mode)",
        event_type="TASK_STARTED",
        details="Agent inference is backend-managed; external Groq inference is used only when AGENT_MODE=groq.",
    )
    return _task_view(task)


async def advance_task(
    database: AsyncDatabase,
    settings: Settings,
    task_id: str,
) -> dict[str, Any]:
    task = await database.tasks.find_one({"task_id": task_id})
    if task is None:
        raise HTTPException(status_code=404, detail={"code": "TASK_NOT_FOUND", "message": "Task does not exist."})
    if _is_synthetic_task(task):
        raise HTTPException(status_code=409, detail={"code": "INVALID_TASK_STATE", "message": "Synthetic security scenario tasks cannot advance."})
    if task.get("cancellation_enforced") or task["status"] == "CANCELLED":
        raise HTTPException(status_code=409, detail={"code": "TASK_CANCELLED", "message": "Cancelled tasks cannot advance."})
    if task.get("paused"):
        raise HTTPException(status_code=409, detail={"code": "TASK_PAUSED", "message": "Resume the task before advancing it."})
    if task["status"] not in WORKFLOW[:-1]:
        raise HTTPException(status_code=409, detail={"code": "INVALID_TASK_STATE", "message": f"Task cannot advance from {task['status']}."})
    current = task["status"]
    next_status = WORKFLOW[WORKFLOW.index(current) + 1]
    changes: dict[str, Any] = {"status": next_status, "updated_at": utc_now()}
    audit_lock_id: str | None = None
    stage_lock_id: str | None = None
    if next_status == "DISCOVERING":
        if settings.agent_mode == "groq":
            plan = await plan_task(settings, task)
            changes["plan"] = plan.model_dump(mode="json")
        else:
            changes["plan"] = {
                "title": f"{task['topic'].title()} verification plan",
                "summary": f"Discover eligible Writer and Solver agents for {task['count']} {', '.join(task['types'])} task item(s), enforce question-only isolation, and verify independently via SymPy.",
                "steps": [
                    "Filter active key-verified Writer and Solver candidates by required capabilities and least-privilege permissions.",
                    "Generate structured problem set and store the answer key in an Auditor-only artifact.",
                    "Route question-only payload to Solver, verify answers with SymPy, and sign Ed25519 receipts.",
                ],
            }
    elif next_status == "ASSIGNED":
        agents = await database.agents.find({}).to_list(length=500)
        planner_id = _select_planner_id(agents)
        discovery = _discovery(agents, task)
        writer = next((candidate["agentId"] for candidate in discovery if candidate["role"] == "Writer" and candidate["decision"] == "Selected automatically"), "")
        solver = next((candidate["agentId"] for candidate in discovery if candidate["role"] == "Solver" and candidate["decision"] == "Selected automatically"), "")
        if not writer or not solver or writer == solver or writer == planner_id or solver == planner_id:
            raise HTTPException(status_code=409, detail={"code": "NO_ELIGIBLE_AGENTS", "message": "Separate eligible Writer and Solver agents are required."})
        changes["assignments"] = {"planner": planner_id, "writer": writer, "solver": solver}
        changes["discovery_snapshot"] = discovery
    elif next_status == "RUNNING":
        writer = task["assignments"]["writer"]
        solver = task["assignments"]["solver"]
        if settings.agent_mode == "groq":
            worksheet = None
            worksheet_issues: list[dict[str, Any]] = []
            validation_feedback = None
            for attempt in range(WRITER_VALIDATION_ATTEMPTS):
                try:
                    worksheet = await generate_worksheet(
                        settings,
                        topic=task["topic"],
                        difficulty=task["difficulty"],
                        count=task["count"],
                        types=task["types"],
                        plan=task.get("plan"),
                        validation_feedback=validation_feedback,
                    )
                    worksheet_issues = _validate_writer_output(
                        worksheet,
                        count=task["count"],
                        types=task["types"],
                        difficulty=task["difficulty"],
                    )
                except HTTPException as error:
                    detail = error.detail
                    if not isinstance(detail, dict) or detail.get("code") != "GROQ_INVALID_RESPONSE":
                        raise
                    worksheet = None
                    worksheet_issues = _writer_structural_issues(error)
                if not worksheet_issues:
                    break
                LOGGER.warning(
                    "Groq Writer response failed validation",
                    extra={
                        "task_id": task_id,
                        "attempt": attempt + 1,
                        "issue_codes": [issue["code"] for issue in worksheet_issues],
                    },
                )
                if attempt + 1 < WRITER_VALIDATION_ATTEMPTS:
                    validation_feedback = _writer_retry_feedback(worksheet_issues)
            if worksheet is None or worksheet_issues:
                raise HTTPException(
                    status_code=502,
                    detail={
                        "code": "GROQ_INVALID_RESPONSE",
                        "message": "Groq Writer output failed validation after a bounded correction attempt.",
                        "validation_errors": worksheet_issues,
                    },
                )
            questions = [question.question for question in worksheet.questions]
            answers = [question.answer for question in worksheet.questions]
        else:
            questions, answers = _worksheet(task["count"], task_id, task["types"], task["difficulty"])
        stage_lock_id = await _acquire_stage_lock(database, task_id, current)
        changes.update({"questions": questions, "answer_key": answers})
        try:
            await database.task_artifacts.update_one(
                {"task_id": task_id, "artifact_type": "questions"},
                {"$set": {
                    "task_id": task_id,
                    "artifact_type": "questions",
                    "visibility": "solver",
                    "content": {"questions": questions},
                    "content_hash": hashlib.sha256(canonical_json(questions)).hexdigest(),
                    "created_at": utc_now(),
                }},
                upsert=True,
            )
            await database.task_artifacts.update_one(
                {"task_id": task_id, "artifact_type": "answer_key"},
                {"$set": {
                    "task_id": task_id,
                    "artifact_type": "answer_key",
                    "visibility": "auditor",
                    "content": {"answers": answers},
                    "content_hash": hashlib.sha256(canonical_json(answers)).hexdigest(),
                    "created_at": utc_now(),
                }},
                upsert=True,
            )
            runtime_label = "backend-managed Groq" if settings.agent_mode == "groq" else "backend mock"
            await _write_message(database, task_id=task_id, sender=writer, recipient="BROKER", summary="Writer submitted structured questions", details=f"{len(questions)} questions generated by the {runtime_label} runtime; answer key stored in a private artifact.", message_id=f"MSG-{task_id}-WRITER")
            await _write_message(database, task_id=task_id, sender="BROKER", recipient=solver, summary="Question-only payload routed to Solver", details="The Solver payload contains questions only; the private answer key is not included.", message_id=f"MSG-{task_id}-SOLVER-ROUTE")
            await append_event(database, task_id=task_id, actor=writer, label="Questions submitted and routed", event_type="QUESTION_PAYLOAD_ROUTED", details=f"{runtime_label} Writer produced a private answer key and a separate Solver question payload.", event_id=f"EVT-{task_id}-QUESTIONS")
        except Exception:
            await _release_stage_lock(database, task_id, stage_lock_id)
            raise
    elif next_status == "VERIFYING":
        if settings.agent_mode == "groq":
            result = await solve_questions(settings, task["questions"])
            if len(result.answers) != task["count"]:
                raise HTTPException(
                    status_code=502,
                    detail={"code": "GROQ_INVALID_RESPONSE", "message": "Groq Solver output did not contain exactly one answer per question."},
                )
            answers = result.answers
        else:
            answers = [_solve_question(question) for question in task["questions"]]
        stage_lock_id = await _acquire_stage_lock(database, task_id, current)
        changes["solver_answers"] = answers
        try:
            await database.task_artifacts.update_one(
                {"task_id": task_id, "artifact_type": "solver_output"},
                {"$set": {
                    "task_id": task_id,
                    "artifact_type": "solver_output",
                    "visibility": "auditor",
                    "content": {"answers": answers},
                    "content_hash": hashlib.sha256(canonical_json(answers)).hexdigest(),
                    "created_at": utc_now(),
                }},
                upsert=True,
            )
            runtime_label = "backend-managed Groq" if settings.agent_mode == "groq" else "backend mock"
            await _write_message(database, task_id=task_id, sender=task["assignments"]["solver"], recipient="AUDITOR", summary="Solver submitted answers", details=f"{len(answers)} answers calculated by the {runtime_label} Solver from question-only input.", message_id=f"MSG-{task_id}-SOLVER-SUBMISSION")
            await append_event(database, task_id=task_id, actor=task["assignments"]["solver"], label="Solution submitted", event_type="SOLUTION_SUBMITTED", event_id=f"EVT-{task_id}-SOLUTION")
            await append_event(database, task_id=task_id, actor="AUDITOR", label="Independent mathematical verification started", event_type="AUDIT_STARTED", details="Backend validates structure and recomputes equation solutions with SymPy.", event_id=f"EVT-{task_id}-AUDIT-STARTED")
        except Exception:
            await _release_stage_lock(database, task_id, stage_lock_id)
            raise
    elif next_status == "AWAITING_APPROVAL":
        load_auditor_private_key(settings)
        audit_lock_id = uuid4().hex
        lock_time = utc_now()
        lock = await database.tasks.update_one(
            {
                "task_id": task_id,
                "status": "VERIFYING",
                "paused": False,
                "cancellation_enforced": False,
                "$or": [
                    {"audit_lock": {"$ne": True}},
                    {"audit_lock_expires_at": {"$lte": lock_time}},
                ],
            },
            {"$set": {
                "audit_lock": True,
                "audit_lock_id": audit_lock_id,
                "audit_lock_expires_at": lock_time + timedelta(minutes=2),
            }},
        )
        if lock.matched_count != 1:
            raise HTTPException(status_code=409, detail={"code": "TASK_STATE_CHANGED", "message": "Task was cancelled or finalized before the audit could start."})
        schema_valid = (
            len(task["questions"]) == task["count"]
            and len(task["answer_key"]) == task["count"]
            and len(task["solver_answers"]) == task["count"]
            and all(isinstance(item, str) and bool(item.strip()) for item in task["questions"] + task["answer_key"] + task["solver_answers"])
        )
        recomputed = [_solve_question(question) for question in task["questions"]]
        writer_results = [
            _compare_answer(question, answer)
            for question, answer in zip(task["questions"], task["answer_key"], strict=False)
        ] if schema_valid else []
        solver_results = [
            _compare_answer(question, answer)
            for question, answer in zip(task["questions"], task["solver_answers"], strict=False)
        ] if schema_valid else []
        writer_valid = schema_valid and len(writer_results) == task["count"] and all(
            item["status"] == "PASS" for item in writer_results
        )
        solver_valid = schema_valid and len(solver_results) == task["count"] and all(
            item["status"] == "PASS" for item in solver_results
        )
        passed = writer_valid and solver_valid
        verification_results = [
            {"index": index, "question": question, **solver_results[index],
             "answerKey": task["answer_key"][index],
             "writerStatus": writer_results[index]["status"],
             "writerReason": writer_results[index]["reason"]}
            for index, question in enumerate(task["questions"])
        ] if schema_valid else []
        changes.update({"verification": "PASS" if passed else "FAIL", "verification_results": verification_results})
        if not passed:
            changes["status"] = "FAILED"
        try:
            await _issue_receipt(
                database, settings, task=task,
                agent_id=task["assignments"]["writer"], skill="question_generation",
                outcome="PASS" if writer_valid else "FAIL",
                checks={"schema_valid": schema_valid, "independent_solution_valid": writer_valid},
                reason="Generated questions and private answer key passed independent checks." if writer_valid else "Writer artifact failed structural or independent solution checks.",
                evidence={"questions": task["questions"], "answer_key": task["answer_key"], "recomputed": recomputed},
            )
            await _issue_receipt(
                database, settings, task=task,
                agent_id=task["assignments"]["solver"], skill="algebra_solving",
                outcome="PASS" if solver_valid else "FAIL",
                checks={"schema_valid": schema_valid, "independent_solution_valid": solver_valid},
                reason="Solver answers matched independent SymPy solutions." if solver_valid else "Solver answers did not match independent SymPy solutions.",
                evidence={"questions": task["questions"], "solver_answers": task["solver_answers"], "recomputed": recomputed},
            )
            await append_event(
                database, task_id=task_id, actor="AUDITOR",
                label="Independent verification passed; waiting for human approval" if passed else "Independent verification failed; task stopped",
                event_type="AUDIT_PASSED" if passed else "AUDIT_FAILED",
                reason="SYMPY_MATCH" if passed else "VERIFICATION_FAILED",
                details=f"SymPy recomputed {len(recomputed)} answers; signed auditor receipts were issued.",
                event_id=f"EVT-{task_id}-AUDIT-RESULT",
            )
        except Exception:
            await database.tasks.update_one(
                {"task_id": task_id, "status": "VERIFYING", "audit_lock_id": audit_lock_id},
                {
                    "$unset": {"audit_lock": "", "audit_lock_id": "", "audit_lock_expires_at": ""},
                },
            )
            raise
    transition_filter = {
        "task_id": task_id,
        "status": current,
        "paused": False,
        "cancellation_enforced": False,
        **({"audit_lock_id": audit_lock_id} if audit_lock_id else {"audit_lock": {"$ne": True}}),
        **({"stage_lock_id": stage_lock_id} if stage_lock_id else {"stage_lock": {"$ne": True}}),
    }
    transition_update: dict[str, Any] = {"$set": changes}
    if audit_lock_id or stage_lock_id:
        transition_update["$unset"] = {}
        if audit_lock_id:
            transition_update["$unset"].update({"audit_lock": "", "audit_lock_id": "", "audit_lock_expires_at": ""})
        if stage_lock_id:
            transition_update["$unset"].update({"stage_lock": "", "stage_lock_id": "", "stage_lock_expires_at": ""})
    result = await database.tasks.update_one(transition_filter, transition_update)
    if result.matched_count != 1:
        if stage_lock_id:
            await _release_stage_lock(database, task_id, stage_lock_id)
        raise HTTPException(status_code=409, detail={"code": "TASK_STATE_CHANGED", "message": "Task state changed concurrently; reload before retrying."})
    if changes["status"] in {"AWAITING_APPROVAL", "FAILED"}:
        await database.task_assignments.update_many(
            {"task_id": task_id, "status": "active"},
            {"$set": {"status": "closed"}},
        )
    if next_status == "ASSIGNED":
        updated = await database.tasks.find_one({"task_id": task_id})
        grant_expiry = utc_now() + timedelta(minutes=10)
        planner_id = updated["assignments"]["planner"]
        if await database.agents.find_one({"agent_id": planner_id}) is not None:
            await database.task_assignments.update_one(
                {"task_id": task_id, "agent_id": planner_id},
                {"$setOnInsert": {"task_id": task_id, "agent_id": planner_id, "role": "Planner", "grant_id": f"GRANT-{task_id}-PLANNER", "allowed_actions": ["read_task", "discover_agents"], "status": "active", "created_at": utc_now(), "expires_at": grant_expiry}},
                upsert=True,
            )
        await database.task_assignments.update_one(
            {"task_id": task_id, "agent_id": updated["assignments"]["writer"]},
            {"$setOnInsert": {"task_id": task_id, "agent_id": updated["assignments"]["writer"], "role": "Writer", "grant_id": f"GRANT-{task_id}-WRITER", "allowed_actions": ["submit_questions"], "status": "active", "created_at": utc_now(), "expires_at": grant_expiry}},
            upsert=True,
        )
        await database.task_assignments.update_one(
            {"task_id": task_id, "agent_id": updated["assignments"]["solver"]},
            {"$setOnInsert": {"task_id": task_id, "agent_id": updated["assignments"]["solver"], "role": "Solver", "grant_id": f"GRANT-{task_id}-SOLVER", "allowed_actions": ["read_assigned_questions", "submit_solution"], "status": "active", "created_at": utc_now(), "expires_at": grant_expiry}},
            upsert=True,
        )
        await _write_message(database, task_id=task_id, sender=planner_id, recipient=updated["assignments"]["writer"], summary="Planner issued Writer assignment", details="Task-scoped grant permits submitting a private answer key and question artifact.", message_id=f"MSG-{task_id}-WRITER-GRANT")
        await _write_message(database, task_id=task_id, sender=planner_id, recipient=updated["assignments"]["solver"], summary="Planner issued Solver assignment", details="Task-scoped grant permits reading questions only and submitting a solution.", message_id=f"MSG-{task_id}-SOLVER-GRANT")
        await append_event(database, task_id=task_id, actor=planner_id, label="Automatic discovery completed", event_type="DISCOVERY_COMPLETED", details=f"Selected {updated['assignments']['writer']} and {updated['assignments']['solver']} after hard capability and permission filtering.", event_id=f"EVT-{task_id}-DISCOVERY")
    await append_event(database, task_id=task_id, actor="ORCHESTRATOR", label=f"Task moved to {changes['status']}", event_type=f"TASK_{changes['status']}", event_id=f"EVT-{task_id}-{changes['status']}")
    return _task_view(await database.tasks.find_one({"task_id": task_id}))


async def set_paused(database: AsyncDatabase, task_id: str, paused: bool, actor_id: str = "TEACHER-001") -> dict[str, Any]:
    task = await database.tasks.find_one({"task_id": task_id})
    if task is None:
        raise HTTPException(status_code=404, detail={"code": "TASK_NOT_FOUND", "message": "Task does not exist."})
    if _is_synthetic_task(task):
        raise HTTPException(status_code=409, detail={"code": "INVALID_TASK_STATE", "message": "Synthetic security scenario tasks cannot be paused."})
    if task.get("cancellation_enforced") or task["status"] not in WORKFLOW[:-1]:
        raise HTTPException(status_code=409, detail={"code": "INVALID_TASK_STATE", "message": "Only pre-audit active tasks can be paused or resumed."})
    now = utc_now()
    result = await database.tasks.update_one(
        {
            "task_id": task_id,
            "status": task["status"],
            "cancellation_enforced": False,
            "synthetic": {"$ne": True},
            "$and": [
                {"$or": [
                    {"audit_lock": {"$ne": True}},
                    {"audit_lock_expires_at": {"$lte": now}},
                ]},
                {"$or": [
                    {"stage_lock": {"$ne": True}},
                    {"stage_lock_expires_at": {"$lte": now}},
                ]},
            ],
        },
        {"$set": {"paused": paused, "updated_at": now}},
    )
    if result.matched_count != 1:
        current = await database.tasks.find_one({"task_id": task_id})
        if current and current.get("audit_lock"):
            audit_expires = _as_utc(current.get("audit_lock_expires_at"))
            if audit_expires is None or audit_expires > now:
                raise HTTPException(status_code=409, detail={"code": "AUDIT_IN_PROGRESS", "message": "The task is being finalized and cannot be changed."})
        if current and current.get("stage_lock"):
            stage_expires = _as_utc(current.get("stage_lock_expires_at"))
            if stage_expires is None or stage_expires > now:
                raise HTTPException(status_code=409, detail={"code": "STAGE_IN_PROGRESS", "message": "The task stage is persisting results; retry after it finishes."})
        raise HTTPException(status_code=409, detail={"code": "TASK_STATE_CHANGED", "message": "Task state changed concurrently; reload before changing it."})
    await append_event(
        database, task_id=task_id, actor=actor_id,
        label="Task paused" if paused else "Task resumed",
        event_type="TASK_PAUSED" if paused else "TASK_RESUMED",
    )
    return _task_view(await database.tasks.find_one({"task_id": task_id}))


async def cancel_task(database: AsyncDatabase, task_id: str, actor_id: str = "TEACHER-001") -> dict[str, Any]:
    existing = await database.tasks.find_one({"task_id": task_id})
    if existing is None:
        raise HTTPException(status_code=404, detail={"code": "TASK_NOT_FOUND", "message": "Task does not exist."})
    if _is_synthetic_task(existing):
        raise HTTPException(status_code=409, detail={"code": "INVALID_TASK_STATE", "message": "Synthetic security scenario tasks cannot be cancelled."})
    now = utc_now()
    result = await database.tasks.update_one(
        {
            "task_id": task_id,
            "status": {"$in": list(WORKFLOW[:-1])},
            "cancellation_enforced": False,
            "synthetic": {"$ne": True},
            "$and": [
                {"$or": [
                    {"audit_lock": {"$ne": True}},
                    {"audit_lock_expires_at": {"$lte": now}},
                ]},
                {"$or": [
                    {"stage_lock": {"$ne": True}},
                    {"stage_lock_expires_at": {"$lte": now}},
                ]},
            ],
        },
        {
            "$set": {"status": "CANCELLED", "paused": False, "cancellation_enforced": True, "updated_at": now},
            "$unset": {
                "audit_lock": "", "audit_lock_id": "", "audit_lock_expires_at": "",
                "stage_lock": "", "stage_lock_id": "", "stage_lock_expires_at": "",
            },
        },
    )
    if result.matched_count != 1:
        current = await database.tasks.find_one({"task_id": task_id})
        if current is None:
            raise HTTPException(status_code=404, detail={"code": "TASK_NOT_FOUND", "message": "Task does not exist."})
        if current.get("audit_lock"):
            audit_expires = _as_utc(current.get("audit_lock_expires_at"))
            if audit_expires is None or audit_expires > now:
                raise HTTPException(status_code=409, detail={"code": "AUDIT_IN_PROGRESS", "message": "The task is being finalized and cannot be cancelled."})
        if current.get("stage_lock"):
            stage_expires = _as_utc(current.get("stage_lock_expires_at"))
            if stage_expires is None or stage_expires > now:
                raise HTTPException(status_code=409, detail={"code": "STAGE_IN_PROGRESS", "message": "The task stage is persisting results; retry cancellation after it finishes."})
        if current.get("status") == "AWAITING_APPROVAL":
            raise HTTPException(status_code=409, detail={"code": "VERIFICATION_FINALIZED", "message": "Audit receipts are final; this task cannot be cancelled."})
        raise HTTPException(status_code=409, detail={"code": "INVALID_TASK_STATE", "message": "Task is already terminal."})
    await append_event(database, task_id=task_id, actor=actor_id, label="Task cancellation enforced", event_type="TASK_CANCELLED", reason="TASK_CANCELLED", details="Conditional state transition prevents later workflow steps and reputation processing.")
    await database.task_assignments.update_many(
        {"task_id": task_id, "status": "active"},
        {"$set": {"status": "revoked"}},
    )
    return _task_view(await database.tasks.find_one({"task_id": task_id}))


async def approve_task(database: AsyncDatabase, task_id: str, actor_id: str = "TEACHER-001") -> dict[str, Any]:
    existing = await database.tasks.find_one({"task_id": task_id})
    if existing is None:
        raise HTTPException(status_code=404, detail={"code": "TASK_NOT_FOUND", "message": "Task does not exist."})
    if _is_synthetic_task(existing):
        raise HTTPException(status_code=409, detail={"code": "RELEASE_NOT_ALLOWED", "message": "Synthetic security scenario tasks cannot be approved."})
    result = await database.tasks.update_one(
        {"task_id": task_id, "status": "AWAITING_APPROVAL", "verification": "PASS", "cancellation_enforced": False, "synthetic": {"$ne": True}},
        {"$set": {"status": "COMPLETED", "updated_at": utc_now()}},
    )
    if result.matched_count != 1:
        raise HTTPException(status_code=409, detail={"code": "RELEASE_NOT_ALLOWED", "message": "Only a verified passing task can be approved."})
    await append_event(database, task_id=task_id, actor=actor_id, label="Worksheet release approved", event_type="RELEASE_APPROVED")
    await database.task_assignments.update_many(
        {"task_id": task_id, "status": "active"},
        {"$set": {"status": "closed"}},
    )
    return _task_view(await database.tasks.find_one({"task_id": task_id}))


def _primary_skill(capabilities: list[str]) -> str:
    for known_skill, role_skill in (
        ("algebra_solving", "algebra_solving"),
        ("question_generation", "question_generation"),
        ("task_planning", "planning"),
    ):
        if known_skill in capabilities:
            return role_skill
    return capabilities[0]


async def register_agent(database: AsyncDatabase, request: AgentCreate) -> dict[str, Any]:
    await database.owners.update_one(
        {"owner_id": request.owner},
        {"$setOnInsert": {
            "owner_id": request.owner,
            "display_name": request.owner,
            "status": "active",
            "issuer_approval": False,
            "created_at": utc_now(),
        }},
        upsert=True,
    )
    capabilities = list(dict.fromkeys(item.strip() for item in request.capabilities))
    permissions = list(dict.fromkeys(item.strip() for item in request.permissions))
    agent = {
        "agent_id": request.id,
        "owner_id": request.owner,
        "display_name": request.name,
        "capabilities": capabilities,
        "permissions": permissions,
        "public_key": None,
        "key_id": f"pending-{request.id.lower()}",
        "key_status": "pending",
        "status": "pending",
        "skill": _primary_skill(capabilities),
        "passes": 0,
        "fails": 0,
        "verified_tasks": [],
        "demo_mode": True,
        "created_at": utc_now(),
    }
    try:
        await database.agents.insert_one(agent)
    except DuplicateKeyError as error:
        raise HTTPException(status_code=409, detail={"code": "AGENT_ALREADY_EXISTS", "message": "Agent ID is already registered."}) from error
    await append_event(database, task_id="REGISTRY", actor=request.owner, label=f"Agent {request.id} registered pending key proof", event_type="AGENT_REGISTERED", event_status="PENDING", details="Public-key proof is required before this profile can be discovered.")
    return _agent_view(agent)


async def create_key_challenge(database: AsyncDatabase, agent_id: str) -> dict[str, str]:
    agent = await database.agents.find_one({"agent_id": agent_id})
    if agent is None:
        raise HTTPException(status_code=404, detail={"code": "AGENT_NOT_FOUND", "message": "Agent does not exist."})
    if agent.get("key_status") == "active":
        raise HTTPException(status_code=409, detail={"code": "KEY_ALREADY_PROVED", "message": "This profile already has an active key."})
    nonce = secrets.token_urlsafe(32)
    challenge_id = uuid4().hex
    expires_at = utc_now() + timedelta(minutes=5)
    await database.replay_nonces.insert_one({
        "sender_id": agent_id,
        "nonce": nonce,
        "challenge_id": challenge_id,
        "purpose": "registration",
        "consumed": False,
        "expires_at": expires_at,
    })
    return {
        "challenge_id": challenge_id,
        "challenge": f"agenttrust:key-proof:{agent_id}:{nonce}",
        "expires_at": expires_at.isoformat(),
    }


async def prove_agent_key(database: AsyncDatabase, agent_id: str, proof: KeyProof) -> dict[str, Any]:
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

    challenge = await database.replay_nonces.find_one({
        "sender_id": agent_id,
        "challenge_id": proof.challenge_id,
        "purpose": "registration",
        "consumed": False,
        "expires_at": {"$gt": utc_now()},
    })
    if challenge is None:
        raise HTTPException(status_code=409, detail={"code": "CHALLENGE_EXPIRED", "message": "Key challenge is missing, expired, or already used."})
    try:
        public_bytes = base64.b64decode(proof.public_key, validate=True)
        signature = base64.b64decode(proof.signature, validate=True)
        if len(public_bytes) != 32:
            raise ValueError("Invalid Ed25519 public key length.")
        expected_key_id = hashlib.sha256(public_bytes).hexdigest()[:16]
        if not secrets.compare_digest(expected_key_id, proof.key_id):
            raise ValueError("Key ID does not match the public key.")
        public_key = Ed25519PublicKey.from_public_bytes(public_bytes)
        public_key.verify(
            signature,
            f"agenttrust:key-proof:{agent_id}:{challenge['nonce']}".encode("utf-8"),
        )
    except (InvalidSignature, ValueError, TypeError) as error:
        raise HTTPException(status_code=422, detail={"code": "INVALID_SIGNATURE", "message": "Registration proof does not match the submitted public key."}) from error
    consumed = await database.replay_nonces.update_one(
        {"_id": challenge["_id"], "consumed": False},
        {"$set": {"consumed": True}},
    )
    if consumed.matched_count != 1:
        raise HTTPException(status_code=409, detail={"code": "CHALLENGE_REPLAYED", "message": "Registration challenge was already consumed."})
    changed = await database.agents.update_one(
        {"agent_id": agent_id, "key_status": {"$ne": "active"}},
        {"$set": {
            "public_key": proof.public_key,
            "key_id": proof.key_id,
            "key_status": "active",
            "status": "available",
        }},
    )
    if changed.matched_count != 1:
        raise HTTPException(status_code=409, detail={"code": "KEY_ALREADY_PROVED", "message": "Agent key was proved concurrently."})
    await append_event(database, task_id="REGISTRY", actor=agent_id, label="Agent public-key possession verified", event_type="AGENT_KEY_PROVED", details=f"Ed25519 public key {proof.key_id} registered; private key was not uploaded.")
    return _agent_view(await database.agents.find_one({"agent_id": agent_id}))


async def accept_agent_message(
    database: AsyncDatabase,
    envelope: AgentMessageEnvelope,
) -> dict[str, Any]:
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

    body = envelope.model_dump(mode="json", exclude={"signature"})
    if len(canonical_json(body)) > 262_144:
        raise HTTPException(status_code=413, detail={"code": "PAYLOAD_TOO_LARGE", "message": "Signed message exceeds the 256 KiB limit."})
    payload_hash = "sha256:" + hashlib.sha256(canonical_json(envelope.payload)).hexdigest()
    if not secrets.compare_digest(payload_hash, envelope.payload_hash):
        raise HTTPException(status_code=422, detail={"code": "PAYLOAD_HASH_MISMATCH", "message": "Signed payload hash does not match the payload."})
    now = utc_now()
    issued_at = _as_utc(envelope.issued_at)
    expires_at = _as_utc(envelope.expires_at)
    assert issued_at is not None and expires_at is not None
    if issued_at > now + timedelta(seconds=30) or expires_at <= now or expires_at <= issued_at or expires_at - issued_at > timedelta(minutes=5):
        raise HTTPException(status_code=422, detail={"code": "MESSAGE_EXPIRED", "message": "Message timestamps are invalid, expired, or exceed the five-minute lifetime."})
    agent = await database.agents.find_one({"agent_id": envelope.sender_id})
    if agent is None or agent.get("key_status") != "active" or agent.get("status") != "available" or not agent.get("public_key"):
        raise HTTPException(status_code=403, detail={"code": "REVOKED_KEY", "message": "Sender has no active registered public key."})
    try:
        public_key = Ed25519PublicKey.from_public_bytes(base64.b64decode(agent["public_key"], validate=True))
        public_key.verify(base64.b64decode(envelope.signature, validate=True), canonical_json(body))
    except (InvalidSignature, ValueError, TypeError) as error:
        raise HTTPException(status_code=401, detail={"code": "INVALID_SIGNATURE", "message": "Message signature is invalid."}) from error
    task = await database.tasks.find_one({"task_id": envelope.task_id})
    if task is None:
        raise HTTPException(status_code=404, detail={"code": "TASK_NOT_FOUND", "message": "Task does not exist."})
    if _is_synthetic_task(task):
        raise HTTPException(status_code=409, detail={"code": "INVALID_TASK_STATE", "message": "Synthetic security scenario tasks do not accept broker messages."})
    if task.get("cancellation_enforced") or task.get("status") == "CANCELLED":
        await append_event(database, task_id=envelope.task_id, actor=envelope.sender_id, label="Late message rejected after task cancellation", event_type="MESSAGE_REJECTED", event_status="REJECTED", reason="TASK_CANCELLED")
        raise HTTPException(status_code=409, detail={"code": "TASK_CANCELLED", "message": "Task is cancelled; message was not accepted."})
    if task.get("status") in {"FAILED", "COMPLETED"}:
        await append_event(database, task_id=envelope.task_id, actor=envelope.sender_id, label="Late message rejected after task completion", event_type="MESSAGE_REJECTED", event_status="REJECTED", reason="TASK_TERMINAL")
        raise HTTPException(status_code=409, detail={"code": "INVALID_TASK_STATE", "message": f"Task is terminal ({task['status']}); message was not accepted."})
    if task.get("paused"):
        await _reject_paused_message(database, envelope.task_id, envelope.sender_id)
    if task.get("status") not in {"ASSIGNED", "RUNNING"}:
        raise HTTPException(status_code=409, detail={"code": "INVALID_TASK_STATE", "message": "Broker messages are accepted only while a task is assigned or running."})
    grant = await database.task_assignments.find_one({
        "task_id": envelope.task_id,
        "agent_id": envelope.sender_id,
        "grant_id": envelope.grant_id,
        "status": "active",
        "expires_at": {"$gt": now},
    })
    if grant is None:
        existing_grant = await database.task_assignments.find_one({
            "task_id": envelope.task_id,
            "agent_id": envelope.sender_id,
            "grant_id": envelope.grant_id,
        })
        if existing_grant is not None and existing_grant.get("status") == "revoked":
            await append_event(
                database,
                task_id=envelope.task_id,
                actor=envelope.sender_id,
                label="Broker message rejected: grant revoked",
                event_type="MESSAGE_REJECTED",
                event_status="REJECTED",
                reason="GRANT_REVOKED",
            )
            raise HTTPException(status_code=403, detail={"code": "GRANT_REVOKED", "message": "Task-scoped grant was revoked."})
        await append_event(
            database,
            task_id=envelope.task_id,
            actor=envelope.sender_id,
            label="Broker message rejected: grant inactive or expired",
            event_type="MESSAGE_REJECTED",
            event_status="REJECTED",
            reason="GRANT_EXPIRED",
        )
        raise HTTPException(status_code=403, detail={"code": "GRANT_EXPIRED", "message": "No active task-scoped grant permits this message."})
    action = envelope.payload.get("action")
    if action not in grant.get("allowed_actions", []):
        await append_event(
            database,
            task_id=envelope.task_id,
            actor=envelope.sender_id,
            label="Broker message rejected: permission denied",
            event_type="MESSAGE_REJECTED",
            event_status="REJECTED",
            reason="ACCESS_DENIED",
            details=f"action={action}",
        )
        raise HTTPException(status_code=403, detail={"code": "ACCESS_DENIED", "message": "Task grant does not permit this action."})

    routed_payload: dict[str, Any] | None = None
    questions: list[str] = []
    answer_key: list[str] = []
    answers: list[str] = []
    if action == "read_assigned_questions":
        if envelope.recipient_id != envelope.sender_id or grant.get("role") != "Solver":
            raise HTTPException(status_code=403, detail={"code": "ACCESS_DENIED", "message": "Only the assigned Solver can read its task question artifact."})
        artifact = await database.task_artifacts.find_one({
            "task_id": envelope.task_id,
            "artifact_type": "questions",
            "visibility": "solver",
        })
        if artifact is None:
            raise HTTPException(status_code=409, detail={"code": "ARTIFACT_NOT_READY", "message": "Question artifact has not been submitted."})
        routed_payload = {"questions": artifact["content"]["questions"]}
    elif action == "submit_questions":
        raw_questions = envelope.payload.get("questions")
        raw_answer_key = envelope.payload.get("answer_key")
        if grant.get("role") != "Writer" or envelope.recipient_id != "BROKER":
            raise HTTPException(status_code=403, detail={"code": "ACCESS_DENIED", "message": "Only the assigned Writer may submit its worksheet to the broker."})
        if task.get("status") != "ASSIGNED":
            raise HTTPException(status_code=409, detail={"code": "INVALID_TASK_STATE", "message": "Questions can only be submitted while the task is ASSIGNED."})
        if (
            not isinstance(raw_questions, list)
            or not isinstance(raw_answer_key, list)
            or len(raw_questions) != task["count"]
            or len(raw_answer_key) != task["count"]
            or not all(isinstance(value, str) and bool(value.strip()) for value in raw_questions + raw_answer_key)
        ):
            raise HTTPException(status_code=422, detail={"code": "SCHEMA_INVALID", "message": "Questions and answer key must contain the requested number of non-empty strings."})
        questions = raw_questions
        answer_key = raw_answer_key
        if not all(_solve_question(question) for question in questions):
            raise HTTPException(status_code=422, detail={"code": "SCHEMA_INVALID", "message": "Question expression is not in the supported linear/quadratic format."})
    elif action == "submit_solution":
        raw_answers = envelope.payload.get("answers")
        if grant.get("role") != "Solver" or envelope.recipient_id != "AUDITOR":
            raise HTTPException(status_code=403, detail={"code": "ACCESS_DENIED", "message": "Only the assigned Solver may submit answers to the Auditor."})
        if (
            task.get("status") != "RUNNING"
            or not isinstance(raw_answers, list)
            or len(raw_answers) != task["count"]
            or not all(isinstance(value, str) and bool(value.strip()) for value in raw_answers)
        ):
            raise HTTPException(status_code=422, detail={"code": "SCHEMA_INVALID", "message": "Solver answers must contain one non-empty string per question during RUNNING."})
        answers = raw_answers
    else:
        raise HTTPException(status_code=422, detail={"code": "SCHEMA_INVALID", "message": "Unsupported broker action."})

    nonce_expiry = min(expires_at, now + timedelta(minutes=10))
    try:
        await database.replay_nonces.insert_one({
            "sender_id": envelope.sender_id,
            "nonce": envelope.nonce,
            "expires_at": nonce_expiry,
            "purpose": "message",
        })
    except DuplicateKeyError as error:
        raise HTTPException(status_code=409, detail={"code": "REPLAY_DETECTED", "message": "This sender nonce has already been consumed."}) from error

    try:
        await database.messages.insert_one({
            "message_id": envelope.message_id,
            "sender_id": envelope.sender_id,
            "recipient_id": envelope.recipient_id,
            "from": envelope.sender_id,
            "to": envelope.recipient_id,
            "task_id": envelope.task_id,
            "grant_id": envelope.grant_id,
            "nonce": envelope.nonce,
            "payload_hash": envelope.payload_hash,
            "signature": envelope.signature,
            "action": action,
            "summary": f"Signed broker message: {action}",
            "details": f"message={envelope.message_id}; grant={envelope.grant_id}",
            "channel": "signed-broker",
            "status": "PROCESSING",
            "created_at": now,
        })
    except DuplicateKeyError as error:
        raise HTTPException(status_code=409, detail={"code": "DUPLICATE_MESSAGE_ID", "message": "This message_id has already been used."}) from error

    stage_lock_id: str | None = None
    try:
        if action == "submit_questions":
            try:
                stage_lock_id = await _acquire_stage_lock(database, envelope.task_id, task["status"])
            except HTTPException:
                current_task = await database.tasks.find_one({"task_id": envelope.task_id})
                if current_task and current_task.get("paused"):
                    await _reject_paused_message(database, envelope.task_id, envelope.sender_id)
                raise
            changed = await database.tasks.update_one(
                {"task_id": envelope.task_id, "status": "ASSIGNED", "cancellation_enforced": False, "paused": False, "stage_lock_id": stage_lock_id},
                {"$set": {"questions": questions, "answer_key": answer_key, "status": "RUNNING", "updated_at": now}},
            )
            if changed.matched_count != 1:
                current_task = await database.tasks.find_one({"task_id": envelope.task_id})
                if current_task and current_task.get("paused"):
                    await _reject_paused_message(database, envelope.task_id, envelope.sender_id)
                raise HTTPException(status_code=409, detail={"code": "TASK_CANCELLED", "message": "Task changed before the Writer artifact was accepted."})
            await database.task_artifacts.update_one(
                {"task_id": envelope.task_id, "artifact_type": "questions"},
                {"$set": {"task_id": envelope.task_id, "artifact_type": "questions", "visibility": "solver", "content": {"questions": questions}, "content_hash": hashlib.sha256(canonical_json(questions)).hexdigest(), "created_at": now}},
                upsert=True,
            )
            await database.task_artifacts.update_one(
                {"task_id": envelope.task_id, "artifact_type": "answer_key"},
                {"$set": {"task_id": envelope.task_id, "artifact_type": "answer_key", "visibility": "auditor", "content": {"answers": answer_key}, "content_hash": hashlib.sha256(canonical_json(answer_key)).hexdigest(), "created_at": now}},
                upsert=True,
            )
        elif action == "submit_solution":
            try:
                stage_lock_id = await _acquire_stage_lock(database, envelope.task_id, task["status"])
            except HTTPException:
                current_task = await database.tasks.find_one({"task_id": envelope.task_id})
                if current_task and current_task.get("paused"):
                    await _reject_paused_message(database, envelope.task_id, envelope.sender_id)
                raise
            changed = await database.tasks.update_one(
                {"task_id": envelope.task_id, "status": "RUNNING", "cancellation_enforced": False, "paused": False, "stage_lock_id": stage_lock_id},
                {"$set": {"solver_answers": answers, "status": "VERIFYING", "updated_at": now}},
            )
            if changed.matched_count != 1:
                current_task = await database.tasks.find_one({"task_id": envelope.task_id})
                if current_task and current_task.get("paused"):
                    await _reject_paused_message(database, envelope.task_id, envelope.sender_id)
                raise HTTPException(status_code=409, detail={"code": "TASK_STATE_CHANGED", "message": "Task changed before the Solver result was accepted."})
            await database.task_artifacts.update_one(
                {"task_id": envelope.task_id, "artifact_type": "solver_output"},
                {"$set": {"task_id": envelope.task_id, "artifact_type": "solver_output", "visibility": "auditor", "content": {"answers": answers}, "content_hash": hashlib.sha256(canonical_json(answers)).hexdigest(), "created_at": now}},
                upsert=True,
            )
        await database.messages.update_one(
            {"message_id": envelope.message_id},
            {"$set": {"status": "ACCEPTED"}},
        )
        await append_event(database, task_id=envelope.task_id, actor=envelope.sender_id, label=f"Signed agent message accepted: {action}", event_type="MESSAGE_ACCEPTED", details=f"message={envelope.message_id}; grant={envelope.grant_id}")
    except Exception:
        await database.messages.update_one(
            {"message_id": envelope.message_id, "status": "PROCESSING"},
            {"$set": {"status": "REJECTED"}},
        )
        raise
    finally:
        if stage_lock_id:
            await _release_stage_lock(database, envelope.task_id, stage_lock_id)
    return {"message_id": envelope.message_id, "status": "ACCEPTED", "payload": routed_payload}


async def run_attack(database: AsyncDatabase, settings: Settings, name: str) -> dict[str, Any]:
    if name not in {"impersonation", "fake_reviews", "bad_work"}:
        raise HTTPException(status_code=404, detail={"code": "ATTACK_NOT_FOUND", "message": "Supported attack names: impersonation, fake_reviews, bad_work."})
    task_id = f"TASK-SEC-{name.upper()}-{uuid4().hex[:8].upper()}"
    target = await database.agents.find_one({"agent_id": "WRITER-001" if name != "bad_work" else "SOLVER-001"})
    if target is None:
        raise HTTPException(status_code=503, detail={"code": "DEMO_AGENTS_UNAVAILABLE", "message": "Demo profiles have not been initialized."})
    before = _score(target.get("passes", 0), target.get("fails", 0))
    report: dict[str, Any] = {
        "id": f"ATTACK-{uuid4()}",
        "name": {"impersonation": "Impersonation", "fake_reviews": "Fake reviews", "bad_work": "Bad work"}[name],
        "attacker": "ATTACKER-TEST-01" if name == "impersonation" else target["agent_id"],
        "target": target["agent_id"],
        "taskId": task_id,
        "attempted": "",
        "execution": "",
        "outcome": "BLOCKED",
        "reasonCode": "",
        "response": "",
        "reputationImpact": "",
        "scoreBefore": before,
        "scoreAfter": before,
        "auditEventId": "",
        "limitation": "Synthetic backend security scenario; this does not prove production security or Sybil resistance.",
        "time": utc_now().isoformat(),
    }
    if name == "impersonation":
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey
        from cryptography.exceptions import InvalidSignature

        attacker_key = Ed25519PrivateKey.generate()
        payload = {"action": "submit_questions", "questions": ["2*x + 3 = 11"], "answer_key": ["x=4"]}
        envelope_now = utc_now()
        envelope_values = {
            "message_id": f"MSG-IMP-{uuid4().hex[:12].upper()}",
            "sender_id": target["agent_id"],
            "recipient_id": "BROKER",
            "task_id": task_id,
            "grant_id": f"GRANT-{task_id}-FORGED",
            "nonce": f"forged-nonce-{uuid4().hex[:12]}",
            "issued_at": envelope_now.isoformat(),
            "expires_at": (envelope_now + timedelta(minutes=2)).isoformat(),
            "payload_hash": "sha256:" + hashlib.sha256(canonical_json(payload)).hexdigest(),
            "payload": payload,
            "signature": "A" * 88,
        }
        unsigned_env = AgentMessageEnvelope.model_validate(envelope_values)
        unsigned_bytes = canonical_json(unsigned_env.model_dump(mode="json", exclude={"signature"}))
        fake_signature = attacker_key.sign(unsigned_bytes)
        public = target.get("public_key")
        if not public:
            raise HTTPException(status_code=503, detail={"code": "DEMO_AGENTS_UNAVAILABLE", "message": "Target agent has no registered public key."})
        try:
            Ed25519PublicKey.from_public_bytes(base64.b64decode(public)).verify(fake_signature, unsigned_bytes)
            raise HTTPException(status_code=500, detail={"code": "ATTACK_SCENARIO_INVALID", "message": "Impersonation test unexpectedly verified."})
        except InvalidSignature:
            pass
        report.update({
            "attempted": "Construct a signed AgentMessageEnvelope claiming target agent identity with an unrelated Ed25519 private key.",
            "execution": "Backend signs a broker message envelope with an attacker key and validates it against the registered Ed25519 public key.",
            "outcome": "BLOCKED",
            "reasonCode": "INVALID_SIGNATURE",
            "response": "Envelope signature failed registered public-key verification; message rejected and never routed.",
            "reputationImpact": "None (no reputation event; target score unchanged).",
        })
        after = await database.agents.find_one({"agent_id": target["agent_id"]})
        if after is not None:
            report["scoreAfter"] = _score(after.get("passes", 0), after.get("fails", 0))
        event_id = f"EVT-{uuid4()}"
        report["auditEventId"] = event_id
        await append_event(database, task_id=task_id, actor="ATTACKER-TEST-01", label="Forged identity envelope rejected by backend signature check", event_type="IMPERSONATION_TEST", event_status="REJECTED", reason="INVALID_SIGNATURE", details=report["execution"], reputation_impact="none", report=report, event_id=event_id)
    elif name == "fake_reviews":
        event_id = f"EVT-{uuid4()}"
        report.update({
            "attempted": "Submit a positive review with no completed-task receipt link from an unregistered reviewer.",
            "execution": "Backend runs full review validation, enforces reviewer registration, task participation, and receipt verification, and blocks the review.",
            "outcome": "BLOCKED",
            "reasonCode": "REVIEW_NOT_ELIGIBLE",
            "response": "Fake or receipt-less review rejected and logged; no reputation event or score change.",
            "reputationImpact": "None (no reputation event; target score unchanged).",
            "limitation": "Review checks block unregistered, self, same-owner, and unverified reviews; collusion across separate real accounts requires external identity proofing.",
            "auditEventId": event_id,
        })
        await submit_review(
            database,
            {
                "reviewer_agent_id": "REVIEWER-SYNTH-01",
                "target_agent_id": target["agent_id"],
                "task_id": task_id,
                "receipt_id": None,
                "text": "Synthetic positive review without a verified receipt.",
            },
            event_id=event_id,
            report=report,
        )
        after = await database.agents.find_one({"agent_id": target["agent_id"]})
        if after is not None:
            report["scoreAfter"] = _score(after.get("passes", 0), after.get("fails", 0))
    else:
        load_auditor_private_key(settings)
        task = {
            "task_id": task_id,
            "title": "Synthetic incorrect-answer verification",
            "topic": "linear equations",
            "difficulty": "Beginner",
            "count": 1,
            "types": ["Linear"],
            "status": "VERIFYING",
            "synthetic": True,
            "scenario": "bad_work",
            "paused": False,
            "cancellation_enforced": False,
            "reputation_eligible": True,
            "assignments": {"planner": "Planner-001", "writer": "WRITER-001", "solver": target["agent_id"]},
            "questions": ["2*x + 3 = 11"],
            "answer_key": ["x=4"],
            "solver_answers": ["x=6"],
            "created_at": utc_now(),
        }
        await database.tasks.insert_one(task)
        for assigned_agent, role in (("WRITER-001", "Writer"), (target["agent_id"], "Solver")):
            await database.task_assignments.insert_one({
                "task_id": task_id,
                "agent_id": assigned_agent,
                "role": role,
                "status": "closed",
            })
        for artifact_type, visibility, content, hashed_value in (
            ("questions", "solver", {"questions": task["questions"]}, task["questions"]),
            ("answer_key", "auditor", {"answers": task["answer_key"]}, task["answer_key"]),
            ("solver_output", "auditor", {"answers": task["solver_answers"]}, task["solver_answers"]),
        ):
            await database.task_artifacts.insert_one({
                "task_id": task_id,
                "artifact_type": artifact_type,
                "visibility": visibility,
                "content": content,
                "content_hash": hashlib.sha256(canonical_json(hashed_value)).hexdigest(),
                "created_at": utc_now(),
            })
        verified = [_solve_question(question) for question in task["questions"]]
        comparisons = [
            _compare_answer(question, answer)
            for question, answer in zip(task["questions"], task["solver_answers"], strict=False)
        ]
        valid = all(item["status"] == "PASS" for item in comparisons) and len(task["questions"]) == len(task["solver_answers"])
        if valid:
            raise HTTPException(status_code=500, detail={"code": "ATTACK_SCENARIO_INVALID", "message": "Bad-work test unexpectedly passed verification."})
        verification_results = [
            {
                "index": index,
                "question": question,
                **comparisons[index],
                "answerKey": task["answer_key"][index],
                "writerStatus": "PASS",
                "writerReason": None,
            }
            for index, question in enumerate(task["questions"])
        ]
        await _issue_receipt(
            database, settings, task=task,
            agent_id=target["agent_id"], skill="algebra_solving", outcome="FAIL",
            checks={"schema_valid": True, "independent_solution_valid": False},
            reason="Independent SymPy verification detected an incorrect submitted answer.",
            evidence={"questions": task["questions"], "solver_answers": task["solver_answers"], "recomputed": verified},
        )
        await database.tasks.update_one(
            {"task_id": task_id},
            {"$set": {
                "status": "FAILED",
                "verification": "FAIL",
                "verification_results": verification_results,
                "updated_at": utc_now(),
            }},
        )
        after = await database.agents.find_one({"agent_id": target["agent_id"]})
        receipt_document = await database.receipts.find_one({"task_id": task_id}, {"_id": 0, "receipt_id": 1})
        report.update({
            "attempted": "Submit x=6 for 2*x + 3 = 11 and claim the answer is correct.",
            "execution": "Backend uses the restricted equation parser and SymPy to recompute the expected answer x=4.",
            "outcome": "DETECTED",
            "reasonCode": "VERIFICATION_FAILED",
            "response": "Incorrect answer rejected; auditor-signed failure evidence is processed once.",
            "reputationImpact": f"{target['skill']} score changes {before:.3f} → {_score(after['passes'], after['fails']):.3f}.",
            "scoreAfter": _score(after["passes"], after["fails"]),
            "receiptId": receipt_document["receipt_id"] if receipt_document else None,
            "limitation": "The fixed test vector exercises the backend verifier; it does not demonstrate adversarial containment of a live external agent.",
        })
        event_id = f"EVT-{uuid4()}"
        report["auditEventId"] = event_id
        await append_event(database, task_id=task_id, actor=target["agent_id"], label="Incorrect answer detected by independent verification", event_type="BAD_WORK_TEST", event_status="REJECTED", reason="VERIFICATION_FAILED", details=report["execution"], reputation_impact=f"{before:.3f} -> {_score(after['passes'], after['fails']):.3f}", report=report, event_id=event_id)
    return report


async def process_receipt_submission(
    database: AsyncDatabase,
    settings: Settings,
    receipt: dict[str, Any],
) -> dict[str, Any]:
    if not verify_receipt_signature(receipt, settings):
        task_id = receipt.get("task_id")
        if not isinstance(task_id, str):
            task_id = "RECEIPT-REJECTED"
        rejection_id = hashlib.sha256(
            f"{receipt.get('receipt_id', 'unknown')}:INVALID_SIGNATURE".encode()
        ).hexdigest()[:24]
        await append_event(
            database,
            task_id=task_id,
            actor="AUDITOR",
            label="Untrusted Auditor receipt rejected",
            event_type="RECEIPT_REJECTED",
            event_status="REJECTED",
            reason="INVALID_SIGNATURE",
            event_id=f"EVT-RECEIPT-REJECTED-{rejection_id}",
        )
        raise HTTPException(status_code=422, detail={"code": "INVALID_SIGNATURE", "message": "Receipt signature validation failed."})
    receipt_id = str(receipt.get("receipt_id", ""))
    task_id = str(receipt.get("task_id", ""))
    task = await database.tasks.find_one({"task_id": task_id})
    if task is None:
        raise HTTPException(status_code=404, detail={"code": "TASK_NOT_FOUND", "message": "Receipt task does not exist."})
    existing = await database.receipts.find_one({"receipt_id": receipt_id})
    if existing is None:
        to_insert = {
            **{k: v for k, v in receipt.items() if k not in {"_id", "status", "processed_at", "created_at"}},
            "status": "PENDING_SCORE",
            "created_at": utc_now(),
        }
        try:
            await database.receipts.insert_one(to_insert)
            target_receipt = to_insert
        except DuplicateKeyError:
            target_receipt = await database.receipts.find_one({"receipt_id": receipt_id})
            if target_receipt is None:
                raise
    else:
        target_receipt = existing
    updated = await _process_receipt(
        database,
        settings,
        task,
        target_receipt,
        str(target_receipt.get("reason", receipt.get("reason", ""))),
    )
    return {
        "receipt_id": receipt_id,
        "status": "PROCESSED" if updated else "ALREADY_PROCESSED",
        "reputation_updated": updated,
        "duplicate": not updated,
    }


async def process_receipt_by_id(
    database: AsyncDatabase,
    settings: Settings,
    receipt_id: str,
) -> dict[str, Any]:
    receipt = await database.receipts.find_one({"receipt_id": receipt_id})
    if receipt is None:
        raise HTTPException(status_code=404, detail={"code": "RECEIPT_NOT_FOUND", "message": "Receipt does not exist."})
    task = await database.tasks.find_one({"task_id": receipt.get("task_id")})
    if task is None:
        raise HTTPException(status_code=404, detail={"code": "TASK_NOT_FOUND", "message": "Receipt task does not exist."})
    updated = await _process_receipt(database, settings, task, receipt, str(receipt.get("reason", "")))
    return {
        "receipt_id": receipt_id,
        "status": "PROCESSED" if updated else "ALREADY_PROCESSED",
        "reputation_updated": updated,
        "duplicate": not updated,
    }


async def process_pending_receipts(database: AsyncDatabase, settings: Settings) -> int:
    processed = 0
    cursor = database.receipts.find({"status": "PENDING_SCORE"})
    async for receipt in cursor:
        task = await database.tasks.find_one({"task_id": receipt["task_id"]})
        if task is None:
            continue
        try:
            if await _process_receipt(database, settings, task, receipt, receipt.get("reason", "")):
                processed += 1
        except HTTPException:
            continue
    return processed


async def submit_review(
    database: AsyncDatabase,
    request: dict[str, Any],
    *,
    event_id: str | None = None,
    report: dict[str, Any] | None = None,
) -> dict[str, Any]:
    reviewer_id = request["reviewer_agent_id"]
    target_id = request["target_agent_id"]
    task_id = request["task_id"]
    receipt_id = request.get("receipt_id")

    reviewer = await database.agents.find_one({"agent_id": reviewer_id})
    target = await database.agents.find_one({"agent_id": target_id})
    task = await database.tasks.find_one({"task_id": task_id})
    receipt = await database.receipts.find_one({"receipt_id": receipt_id}) if receipt_id else None
    reviewer_assignment = await database.task_assignments.find_one({"task_id": task_id, "agent_id": reviewer_id})
    target_assignment = await database.task_assignments.find_one({"task_id": task_id, "agent_id": target_id})

    assignments = (task.get("assignments") or {}) if task else {}
    reviewer_participated = bool(
        (reviewer_assignment is not None and reviewer_assignment.get("status") in {"active", "closed"})
        or (reviewer_id == assignments.get("planner"))
    )
    target_participated = bool(
        target_assignment is not None and target_assignment.get("status") in {"active", "closed"}
    )

    if reviewer_id == target_id:
        reason = "SELF_REVIEW"
    elif reviewer is not None and target is not None and reviewer.get("owner_id") == target.get("owner_id"):
        reason = "SAME_OWNER"
    elif (
        reviewer is None
        or target is None
        or reviewer.get("key_status") != "active"
        or task is None
        or _is_synthetic_task(task)
        or task.get("cancellation_enforced")
        or task.get("status") != "COMPLETED"
        or not reviewer_participated
        or not target_participated
        or receipt is None
        or receipt.get("status") != "PROCESSED"
        or receipt.get("task_id") != task_id
        or receipt.get("agent_id") != target_id
    ):
        reason = "REVIEW_NOT_ELIGIBLE"
    else:
        reason = "REVIEW_RECORDED"

    is_eligible = reason == "REVIEW_RECORDED"
    document = {
        "review_id": f"REV-{uuid4()}",
        "reviewer_agent_id": reviewer_id,
        "target_agent_id": target_id,
        "reviewer_owner_id": reviewer["owner_id"] if reviewer else None,
        "target_owner_id": target["owner_id"] if target else None,
        "task_id": task_id,
        "receipt_id": receipt_id,
        "text": request["text"],
        "status": "RECORDED" if is_eligible else "REJECTED",
        "reason": reason,
        "created_at": utc_now(),
    }
    try:
        await database.review_attempts.insert_one(document)
    except DuplicateKeyError:
        document["status"] = "REJECTED"
        document["reason"] = "DUPLICATE_REVIEW"
    if document["status"] == "RECORDED":
        await append_event(
            database,
            task_id=task_id,
            actor=reviewer_id,
            label="Eligible review recorded",
            event_type="REVIEW_ATTEMPT",
            event_status="RECORDED",
            reason=document["reason"],
            details=f"Review linked to verified receipt {receipt_id}. Reputation impact: none.",
            reputation_impact="none",
            event_id=event_id,
        )
    else:
        await append_event(
            database,
            task_id=task_id,
            actor=reviewer_id,
            label="Fake or ineligible review rejected",
            event_type="FAKE_REVIEW_REJECTED",
            event_status="REJECTED",
            reason=document["reason"],
            details=f"Review targeting {target_id} rejected ({document['reason']}). Reputation impact: none.",
            reputation_impact="none",
            report=report,
            event_id=event_id,
        )
    return {key: value for key, value in document.items() if key != "_id"}

