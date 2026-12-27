from contextlib import asynccontextmanager
import re
from typing import Annotated, Any

from fastapi import Depends, FastAPI, HTTPException, Request, status
from fastapi.middleware.cors import CORSMiddleware
from pymongo.asynchronous.database import AsyncDatabase

from agenttrust.api import service
from agenttrust.api.schemas import AgentCreate, AgentMessageEnvelope, KeyProof, PauseTask, ReviewCreate, TaskCreate
from agenttrust.api.security import (
    auditor_key_id,
    encoded_public_key,
    load_auditor_public_key,
    require_demo_admin,
    require_teacher,
)
from agenttrust.database.client import open_database
from agenttrust.settings import Settings


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = Settings()
    handle = await open_database(settings)
    try:
        app.state.settings = settings
        app.state.database_handle = handle
        app.state.database = handle.database
        await service.initialize_demo_data(handle.database)
        yield
    finally:
        await handle.close()


app = FastAPI(
    title="AgentTrust API",
    version="1.0.0",
    description="Backend API for the AgentTrust local-first verified collaboration prototype.",
    lifespan=lifespan,
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_credentials=True,
    allow_methods=["GET", "POST", "PATCH"],
    allow_headers=["Authorization", "Content-Type"],
)

TeacherDep = Annotated[str, Depends(require_teacher)]
AdminDep = Annotated[str, Depends(require_demo_admin)]


def _database(request: Request) -> AsyncDatabase:
    database = getattr(request.app.state, "database", None)
    if database is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={"code": "DATABASE_UNAVAILABLE", "message": "Backend database is not initialized."},
        )
    return database


@app.get("/health")
async def health(request: Request) -> dict[str, Any]:
    settings: Settings | None = getattr(request.app.state, "settings", None)
    return {
        "status": "ok" if getattr(request.app.state, "database", None) is not None else "starting",
        "service": "agenttrust-api",
        "mode": settings.agent_mode if settings else "mock",
        "teacher_auth_configured": bool(settings and settings.teacher_demo_token),
        "demo_admin_auth_configured": bool(settings and settings.demo_admin_token),
        "auditor_signing_configured": bool(
            settings
            and settings.auditor_private_key
            and settings.auditor_public_key
            and settings.auditor_key_id
        ),
        "groq_configured": bool(settings and settings.groq_api_key),
    }


@app.get("/api/v1/dashboard")
async def get_dashboard(
    _: TeacherDep,
    request: Request,
    database: Annotated[AsyncDatabase, Depends(_database)],
) -> dict[str, Any]:
    return await service.dashboard(database, request.app.state.settings.agent_mode)


@app.get("/api/v1/agents")
async def list_agents(
    _: TeacherDep,
    database: Annotated[AsyncDatabase, Depends(_database)],
    q: str | None = None,
    status_filter: str | None = None,
    capability: str | None = None,
    limit: int = 100,
    offset: int = 0,
) -> dict[str, Any]:
    if not 1 <= limit <= 500 or offset < 0:
        raise HTTPException(status_code=422, detail={"code": "INVALID_PAGINATION", "message": "limit must be 1..500 and offset must be non-negative."})
    filters: dict[str, Any] = {}
    if q:
        filters["$or"] = [
            {"agent_id": {"$regex": re.escape(q), "$options": "i"}},
            {"display_name": {"$regex": re.escape(q), "$options": "i"}},
        ]
    if status_filter:
        filters["status"] = status_filter.lower()
    if capability:
        filters["capabilities"] = capability
    cursor = database.agents.find(filters).sort("agent_id", 1).skip(offset).limit(limit)
    agents = await cursor.to_list(length=limit)
    total = await database.agents.count_documents(filters)
    return {"items": [service._agent_view(agent) for agent in agents], "total": total, "limit": limit, "offset": offset}


@app.get("/api/v1/agents/{agent_id}")
async def get_agent(
    agent_id: str,
    _: TeacherDep,
    database: Annotated[AsyncDatabase, Depends(_database)],
) -> dict[str, Any]:
    agent = await database.agents.find_one({"agent_id": agent_id})
    if agent is None:
        raise HTTPException(status_code=404, detail={"code": "AGENT_NOT_FOUND", "message": "Agent does not exist."})
    return service._agent_view(agent)


@app.post("/api/v1/agents/register", status_code=201)
async def register_agent(
    payload: AgentCreate,
    _: TeacherDep,
    database: Annotated[AsyncDatabase, Depends(_database)],
) -> dict[str, Any]:
    return await service.register_agent(database, payload)


@app.post("/api/v1/agents/{agent_id}/key-challenge")
async def create_agent_key_challenge(
    agent_id: str,
    _: TeacherDep,
    database: Annotated[AsyncDatabase, Depends(_database)],
) -> dict[str, str]:
    return await service.create_key_challenge(database, agent_id)


@app.post("/api/v1/agents/{agent_id}/prove-key")
async def prove_agent_key(
    agent_id: str,
    payload: KeyProof,
    _: TeacherDep,
    database: Annotated[AsyncDatabase, Depends(_database)],
) -> dict[str, Any]:
    return await service.prove_agent_key(database, agent_id, payload)


@app.get("/api/v1/agents/{agent_id}/reputation")
async def get_reputation(
    agent_id: str,
    _: TeacherDep,
    database: Annotated[AsyncDatabase, Depends(_database)],
) -> dict[str, Any]:
    agent = await database.agents.find_one({"agent_id": agent_id})
    if agent is None:
        raise HTTPException(status_code=404, detail={"code": "AGENT_NOT_FOUND", "message": "Agent does not exist."})
    return {
        "agent_id": agent_id,
        "skill": agent.get("skill", "general"),
        "passes": agent.get("passes", 0),
        "fails": agent.get("fails", 0),
        "score": service._score(agent.get("passes", 0), agent.get("fails", 0)),
    }


@app.get("/api/v1/agents/{agent_id}/reputation/history")
async def get_reputation_history(
    agent_id: str,
    _: TeacherDep,
    database: Annotated[AsyncDatabase, Depends(_database)],
) -> dict[str, Any]:
    events = await database.reputation_events.find({"agent_id": agent_id}).sort("created_at", -1).to_list(length=500)
    return {"items": [{
        "task_id": event["task_id"],
        "receipt_id": event["source_receipt_id"],
        "skill": event["skill"],
        "outcome": event["outcome"],
        "before": event["score_before"],
        "after": event["score_after"],
        "reason": event["reason"],
        "created_at": service._iso_utc(event["created_at"]),
    } for event in events]}


@app.get("/api/v1/agents/{agent_id}/reviews")
async def get_agent_reviews(
    agent_id: str,
    _: TeacherDep,
    database: Annotated[AsyncDatabase, Depends(_database)],
) -> dict[str, Any]:
    reviews = await database.review_attempts.find({"target_agent_id": agent_id}).sort("created_at", -1).to_list(length=500)
    return {"items": [{key: value for key, value in item.items() if key != "_id"} for item in reviews]}


@app.post("/api/v1/tasks", status_code=201)
async def create_task(
    payload: TaskCreate,
    issuer_id: TeacherDep,
    request: Request,
    database: Annotated[AsyncDatabase, Depends(_database)],
) -> dict[str, Any]:
    return await service.create_task(database, issuer_id, payload, request.app.state.settings.agent_mode)


@app.get("/api/v1/tasks/{task_id}")
async def get_task(
    task_id: str,
    _: TeacherDep,
    database: Annotated[AsyncDatabase, Depends(_database)],
) -> dict[str, Any]:
    task = await database.tasks.find_one({"task_id": task_id})
    if task is None:
        raise HTTPException(status_code=404, detail={"code": "TASK_NOT_FOUND", "message": "Task does not exist."})
    return service._task_view(task)


@app.get("/api/v1/tasks/{task_id}/assignments")
async def get_task_assignments(
    task_id: str,
    _: TeacherDep,
    database: Annotated[AsyncDatabase, Depends(_database)],
) -> dict[str, Any]:
    task = await database.tasks.find_one({"task_id": task_id})
    if task is None:
        raise HTTPException(status_code=404, detail={"code": "TASK_NOT_FOUND", "message": "Task does not exist."})
    assignments = await database.task_assignments.find({"task_id": task_id}).sort("role", 1).to_list(length=20)
    return {"items": [{
        "agent_id": item["agent_id"],
        "role": item["role"],
        "grant_id": item["grant_id"],
        "allowed_actions": item["allowed_actions"],
        "status": item["status"],
        "expires_at": service._iso_utc(item["expires_at"]),
    } for item in assignments]}


@app.post("/api/v1/tasks/{task_id}/start")
async def start_task(
    task_id: str,
    _: TeacherDep,
    request: Request,
    database: Annotated[AsyncDatabase, Depends(_database)],
) -> dict[str, Any]:
    return await service.start_task(database, request.app.state.settings, task_id)


@app.post("/api/v1/tasks/{task_id}/advance")
async def advance_task(
    task_id: str,
    _: TeacherDep,
    request: Request,
    database: Annotated[AsyncDatabase, Depends(_database)],
) -> dict[str, Any]:
    return await service.advance_task(database, request.app.state.settings, task_id)


@app.patch("/api/v1/tasks/{task_id}/pause")
async def pause_task(
    task_id: str,
    payload: PauseTask,
    _: TeacherDep,
    database: Annotated[AsyncDatabase, Depends(_database)],
) -> dict[str, Any]:
    return await service.set_paused(database, task_id, payload.paused)


@app.post("/api/v1/tasks/{task_id}/cancel")
async def cancel_task(
    task_id: str,
    _: TeacherDep,
    database: Annotated[AsyncDatabase, Depends(_database)],
) -> dict[str, Any]:
    return await service.cancel_task(database, task_id)


@app.post("/api/v1/tasks/{task_id}/approve")
async def approve_task(
    task_id: str,
    _: TeacherDep,
    database: Annotated[AsyncDatabase, Depends(_database)],
) -> dict[str, Any]:
    return await service.approve_task(database, task_id)


@app.get("/api/v1/tasks/{task_id}/events")
async def get_task_events(
    task_id: str,
    _: TeacherDep,
    database: Annotated[AsyncDatabase, Depends(_database)],
) -> dict[str, Any]:
    events = await database.audit_events.find({"task_id": task_id}).sort("timestamp", 1).to_list(length=1_000)
    return {"items": [{
        "id": item["event_id"],
        "time": service._iso_utc(item["timestamp"]),
        "actor": item["actor_id"],
        "label": item["label"],
        "type": item["event_type"],
        "status": item.get("status", "ACCEPTED"),
        "reason": item.get("reason"),
        "details": item.get("details"),
        "reputation_impact": item.get("reputation_impact"),
    } for item in events]}


@app.post("/api/v1/internal/messages")
async def accept_agent_message(
    payload: AgentMessageEnvelope,
    database: Annotated[AsyncDatabase, Depends(_database)],
) -> dict[str, Any]:
    return await service.accept_agent_message(database, payload)


@app.post("/api/v1/reviews", status_code=201)
async def submit_review(
    payload: ReviewCreate,
    _: TeacherDep,
    database: Annotated[AsyncDatabase, Depends(_database)],
) -> dict[str, Any]:
    return await service.submit_review(database, payload.model_dump())


@app.post("/api/v1/attacks/{name}/run")
async def run_attack(
    name: str,
    _: AdminDep,
    database: Annotated[AsyncDatabase, Depends(_database)],
    request: Request,
) -> dict[str, Any]:
    return await service.run_attack(database, request.app.state.settings, name.lower().replace("-", "_"))


@app.post("/api/v1/internal/receipts/process")
async def recover_pending_receipts(
    _: AdminDep,
    request: Request,
    database: Annotated[AsyncDatabase, Depends(_database)],
) -> dict[str, int]:
    return {"processed": await service.process_pending_receipts(database, request.app.state.settings)}


@app.post("/api/v1/internal/audit/{task_id}")
async def audit_task(
    task_id: str,
    _: AdminDep,
    request: Request,
    database: Annotated[AsyncDatabase, Depends(_database)],
) -> dict[str, Any]:
    task = await database.tasks.find_one({"task_id": task_id})
    if task is None:
        raise HTTPException(status_code=404, detail={"code": "TASK_NOT_FOUND", "message": "Task does not exist."})
    if service._is_synthetic_task(task):
        raise HTTPException(status_code=409, detail={"code": "INVALID_TASK_STATE", "message": "Synthetic security scenario tasks cannot be audited via this route."})
    if task["status"] != "VERIFYING":
        raise HTTPException(status_code=409, detail={"code": "INVALID_TASK_STATE", "message": "Only VERIFYING tasks can be audited."})
    return await service.advance_task(database, request.app.state.settings, task_id)


@app.get("/api/v1/security/auditor-key")
async def auditor_public_key(request: Request) -> dict[str, str]:
    settings: Settings = request.app.state.settings
    encoded = encoded_public_key(load_auditor_public_key(settings))
    return {"key_id": auditor_key_id(settings), "public_key": encoded}

