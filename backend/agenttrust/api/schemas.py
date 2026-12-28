from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, SecretStr, StringConstraints, model_validator
from typing_extensions import Annotated

TaskStatus = Literal[
    "CREATED",
    "DISCOVERING",
    "ASSIGNED",
    "RUNNING",
    "VERIFYING",
    "AWAITING_APPROVAL",
    "COMPLETED",
    "FAILED",
    "CANCELLED",
]


class APIModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class TaskCreate(APIModel):
    topic: Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=120)]
    difficulty: Literal["Beginner", "Intermediate", "Advanced"]
    count: int = Field(ge=1, le=20)
    types: list[Literal["Linear", "Quadratic"]] = Field(min_length=1, max_length=2)


class PauseTask(APIModel):
    paused: bool


class AgentCreate(APIModel):
    id: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=64, pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]*$")]
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=100)]
    owner: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=64)]
    capabilities: list[Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)]] = Field(min_length=1, max_length=30)
    permissions: list[Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)]] = Field(default_factory=list, max_length=30)


class KeyProof(APIModel):
    challenge_id: str = Field(min_length=16, max_length=64)
    key_id: str = Field(min_length=8, max_length=64)
    public_key: str = Field(min_length=40, max_length=64)
    signature: str = Field(min_length=80, max_length=128)


class AgentMessageEnvelope(APIModel):
    message_id: str = Field(min_length=8, max_length=128)
    sender_id: str = Field(min_length=3, max_length=64)
    recipient_id: str = Field(min_length=3, max_length=64)
    task_id: str = Field(min_length=3, max_length=64)
    grant_id: str = Field(min_length=8, max_length=128)
    nonce: str = Field(min_length=16, max_length=128)
    issued_at: datetime
    expires_at: datetime
    payload_hash: str = Field(pattern=r"^sha256:[0-9a-f]{64}$")
    payload: dict[str, object]
    signature: str = Field(min_length=80, max_length=128)

    @model_validator(mode="after")
    def require_aware_timestamps(self) -> "AgentMessageEnvelope":
        if self.issued_at.tzinfo is None or self.expires_at.tzinfo is None:
            raise ValueError("Message timestamps must include a timezone.")
        return self


class UnifiedSessionRequest(APIModel):
    teacher_demo_token: SecretStr
    demo_admin_token: SecretStr


class ReviewCreate(APIModel):
    reviewer_agent_id: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=64)]
    task_id: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=64)]
    receipt_id: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)] | None = None
    target_agent_id: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=64)]
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1_000)]


class TaskResponse(APIModel):
    id: str
    title: str
    status: TaskStatus
    paused: bool
    cancellationEnforced: bool
    topic: str
    difficulty: str
    count: int
    types: list[str]
    assignments: dict[str, str]
    questions: list[str]
    answerKey: list[str]
    solverAnswers: list[str]
    verification: Literal["PASS", "FAIL", "INCONCLUSIVE"] | None = None
