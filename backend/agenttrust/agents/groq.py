import asyncio
import json
from typing import TypeVar

import httpx
from fastapi import HTTPException
from pydantic import BaseModel, ValidationError

from agenttrust.settings import Settings

ResponseModel = TypeVar("ResponseModel", bound=BaseModel)
GROQ_CHAT_COMPLETIONS_URL = "https://api.groq.com/openai/v1/chat/completions"


async def structured_completion(
    settings: Settings,
    *,
    role: str,
    system_prompt: str,
    user_prompt: str,
    response_model: type[ResponseModel],
) -> ResponseModel:
    if settings.agent_mode != "groq":
        raise HTTPException(
            status_code=409,
            detail={"code": "AGENT_MODE_MISMATCH", "message": "Groq agents are only available when AGENT_MODE=groq."},
        )
    if settings.groq_api_key is None:
        raise HTTPException(
            status_code=503,
            detail={"code": "GROQ_NOT_CONFIGURED", "message": "Set GROQ_API_KEY on the backend to run Groq agents."},
        )
    request_body = {
        "model": settings.groq_model,
        "temperature": 0,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        "response_format": {
            "type": "json_schema",
            "json_schema": {
                "name": f"{role}_output",
                "strict": True,
                "schema": response_model.model_json_schema(),
            },
        },
    }
    async with httpx.AsyncClient(timeout=settings.groq_timeout_seconds) as client:
        for attempt in range(settings.groq_max_retries + 1):
            try:
                response = await client.post(
                    GROQ_CHAT_COMPLETIONS_URL,
                    headers={"Authorization": f"Bearer {settings.groq_api_key.get_secret_value()}"},
                    json=request_body,
                )
            except httpx.TransportError as error:
                if attempt < settings.groq_max_retries:
                    await asyncio.sleep(0.25 * (2**attempt))
                    continue
                raise HTTPException(
                    status_code=502,
                    detail={"code": "GROQ_UNAVAILABLE", "message": f"Groq {role} request timed out or could not connect."},
                ) from error
            if response.status_code == 429 or response.status_code >= 500:
                if attempt < settings.groq_max_retries:
                    await asyncio.sleep(0.25 * (2**attempt))
                    continue
                raise HTTPException(
                    status_code=503 if response.status_code == 429 else 502,
                    detail={"code": "GROQ_UNAVAILABLE", "message": f"Groq {role} request failed after bounded retries (HTTP {response.status_code})."},
                )
            if not response.is_success:
                raise HTTPException(
                    status_code=502,
                    detail={"code": "GROQ_REQUEST_REJECTED", "message": f"Groq rejected the {role} request (HTTP {response.status_code}). Check the configured model and structured-output support."},
                )
            try:
                payload = response.json()
                content = payload["choices"][0]["message"]["content"]
                parsed = json.loads(content) if isinstance(content, str) else content
            except (KeyError, IndexError, TypeError, ValueError) as error:
                raise HTTPException(
                    status_code=502,
                    detail={
                        "code": "GROQ_INVALID_RESPONSE",
                        "message": f"Groq returned malformed structured output for the {role} role.",
                        "validation_errors": [{
                            "path": "$",
                            "type": "malformed_response",
                            "message": "Return one valid JSON object matching the requested schema.",
                        }],
                    },
                ) from error
            try:
                return response_model.model_validate(parsed)
            except ValidationError as error:
                validation_errors = [
                    {
                        "path": ".".join(str(part) for part in item["loc"]) or "$",
                        "type": item["type"],
                        "message": item["msg"],
                    }
                    for item in error.errors(include_input=False, include_context=False)
                ]
                raise HTTPException(
                    status_code=502,
                    detail={
                        "code": "GROQ_INVALID_RESPONSE",
                        "message": f"Groq returned structured output that did not match the {role} schema.",
                        "validation_errors": validation_errors,
                    },
                ) from error
