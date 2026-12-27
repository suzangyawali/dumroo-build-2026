import json

import pytest
from fastapi import HTTPException

from agenttrust.agents.groq import structured_completion
from agenttrust.agents.planner import PlanOutput
from agenttrust.agents.writer import generate_worksheet
from agenttrust.settings import Settings


class FakeResponse:
    def __init__(self, status_code: int, content: str | None = None):
        self.status_code = status_code
        self.is_success = 200 <= status_code < 300
        self.content = content

    def json(self):
        return {"choices": [{"message": {"content": self.content}}]}


class FakeClient:
    def __init__(self, responses):
        self.responses = iter(responses)
        self.requests = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, traceback):
        return None

    async def post(self, url, *, headers, json):
        self.requests.append({"url": url, "headers": headers, "json": json})
        return next(self.responses)


def groq_settings(**changes):
    values = {
        "agent_mode": "groq",
        "groq_api_key": "test-key",
        "groq_timeout_seconds": 1,
        "groq_max_retries": 1,
    }
    values.update(changes)
    return Settings(_env_file=None, mongodb_uri="mongodb://localhost:27017", **values)


@pytest.mark.asyncio
async def test_groq_structured_completion_retries_transient_error_and_validates(monkeypatch):
    client = FakeClient([
        FakeResponse(503),
        FakeResponse(200, json.dumps({
            "title": "Linear equations worksheet",
            "summary": "Generate and independently verify five equations.",
            "steps": ["Create questions", "Solve independently"],
        })),
    ])
    monkeypatch.setattr("agenttrust.agents.groq.httpx.AsyncClient", lambda **kwargs: client)

    async def no_wait(_):
        return None

    monkeypatch.setattr("agenttrust.agents.groq.asyncio.sleep", no_wait)
    result = await structured_completion(
        groq_settings(),
        role="planner",
        system_prompt="Return a plan.",
        user_prompt='{"topic":"linear equations"}',
        response_model=PlanOutput,
    )

    assert result.title == "Linear equations worksheet"
    assert len(client.requests) == 2
    assert client.requests[0]["json"]["response_format"]["json_schema"]["strict"] is True
    assert client.requests[0]["headers"]["Authorization"] == "Bearer test-key"


@pytest.mark.asyncio
async def test_groq_mode_without_key_fails_explicitly():
    settings = groq_settings(groq_api_key=None)

    with pytest.raises(HTTPException) as error:
        await structured_completion(
            settings,
            role="planner",
            system_prompt="Return a plan.",
            user_prompt="{}",
            response_model=PlanOutput,
        )

    assert error.value.status_code == 503
    assert error.value.detail["code"] == "GROQ_NOT_CONFIGURED"


@pytest.mark.asyncio
async def test_writer_schema_matches_requested_count_and_equation_types(monkeypatch):
    content = json.dumps({
        "questions": [
            {"kind": "Linear", "question": "2x + 3 = 11", "answer": "x=4"},
            {"kind": "Quadratic", "question": "x² - 5x + 6 = 0", "answer": "x=2, x=3"},
            {"kind": "Linear", "question": "3 * x - 3 = 6", "answer": "x=3"},
            {"kind": "Quadratic", "question": "2x^2 - 10x + 12 = 0", "answer": "x=2, x=3"},
            {"kind": "Linear", "question": "x + 5 = 9", "answer": "x=4"},
        ],
    })
    client = FakeClient([FakeResponse(200, content)])
    monkeypatch.setattr("agenttrust.agents.groq.httpx.AsyncClient", lambda **kwargs: client)

    worksheet = await generate_worksheet(
        groq_settings(),
        topic="algebra",
        difficulty="Beginner",
        count=5,
        types=["Linear", "Quadratic"],
        plan=None,
    )

    schema = client.requests[0]["json"]["response_format"]["json_schema"]["schema"]
    question_schema = schema["$defs"]["TaskWorksheetQuestion"]
    assert [question.kind for question in worksheet.questions] == [
        "Linear",
        "Quadratic",
        "Linear",
        "Quadratic",
        "Linear",
    ]
    assert schema["properties"]["questions"]["minItems"] == 5
    assert schema["properties"]["questions"]["maxItems"] == 5
    assert question_schema["properties"]["kind"]["enum"] == ["Linear", "Quadratic"]
    assert "Multiplication may be explicit (`2*x`) or implicit (`2x`)" in client.requests[0]["json"]["messages"][0]["content"]
    assert "`x²` is accepted" in client.requests[0]["json"]["messages"][0]["content"]
    assert "explicit (2*x) or implicit (2x)" in question_schema["properties"]["question"]["description"]
    prompt = json.loads(client.requests[0]["json"]["messages"][1]["content"])
    assert prompt["difficulty"] == "Beginner"
    assert prompt["required_type_order"] == "Linear -> Quadratic -> Linear -> Quadratic -> Linear"


@pytest.mark.parametrize(
    ("content", "expected_path"),
    [
        ("{not-json", "$"),
        (
            json.dumps({"questions": [{"kind": "Linear", "question": "2*x + 3 = 11"}]}),
            "questions.0.answer",
        ),
        (
            json.dumps({"questions": [{"kind": 7, "question": "2*x + 3 = 11", "answer": "x=4"}]}),
            "questions.0.kind",
        ),
        (
            json.dumps({
                "questions": [
                    {"kind": "Linear", "question": "2*x + 3 = 11", "answer": "x=4"},
                    {"kind": "Linear", "question": "3*x + 2 = 11", "answer": "x=3"},
                ],
            }),
            "questions",
        ),
        (
            json.dumps({
                "questions": [{
                    "kind": "Linear",
                    "question": "2*x + 3 = 11",
                    "answer": "x=4",
                    "unexpected": True,
                }],
            }),
            "questions.0.unexpected",
        ),
    ],
)
@pytest.mark.asyncio
async def test_writer_reports_malformed_partial_and_extra_fields_without_echoing_output(
    monkeypatch,
    content,
    expected_path,
):
    client = FakeClient([FakeResponse(200, content)])
    monkeypatch.setattr("agenttrust.agents.groq.httpx.AsyncClient", lambda **kwargs: client)

    with pytest.raises(HTTPException) as error:
        await generate_worksheet(
            groq_settings(),
            topic="algebra",
            difficulty="Beginner",
            count=1,
            types=["Linear"],
            plan=None,
        )

    assert error.value.detail["code"] == "GROQ_INVALID_RESPONSE"
    assert expected_path in [item["path"] for item in error.value.detail["validation_errors"]]
    assert all("input" not in item for item in error.value.detail["validation_errors"])
