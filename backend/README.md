# AgentTrust backend

The backend is a single FastAPI service implementing the AgentTrust prototype API and a MongoDB persistence layer. It owns task state, discovery, private artifacts, mathematical verification, signed auditor receipts, idempotent reputation updates, reviews, and append-only application audit events. `AGENT_MODE` explicitly selects deterministic `mock` agents (the default) or backend-managed `groq` Planner/Writer/Solver calls.

## Local setup

Requires Python 3.12+, `uv`, and a reachable MongoDB instance.

```sh
cd backend
uv sync
cp .env.example .env
uv run python -m agenttrust.keys
```

Set `MONGODB_URI`, `TEACHER_DEMO_TOKEN`, and `DEMO_ADMIN_TOKEN` in `backend/.env`; use different long random values for the two tokens. For a new installation, copy all three values printed by `uv run python -m agenttrust.keys` into this backend-only file: `AUDITOR_PRIVATE_KEY`, `AUDITOR_PUBLIC_KEY`, and `AUDITOR_KEY_ID`. If you already have `AUDITOR_PRIVATE_KEY`, preserve it and run `uv run python -m agenttrust.keys --derive-public` to print only the matching public key and key ID. The private key signs receipts; verification trusts only the configured public key and matching key ID, never a key supplied by a receipt.

Keep `AGENT_MODE=mock` for deterministic, offline demonstrations. To enable inference, set `AGENT_MODE=groq`, add `GROQ_API_KEY`, and choose a Groq model that supports strict JSON Schema output (the example is `openai/gpt-oss-20b`). `GROQ_TIMEOUT_SECONDS` and `GROQ_MAX_RETRIES` are bounded settings. Groq credentials and task prompts stay on the backend, but task topic, generated worksheet questions, and Solver input are sent to Groq. Do not send sensitive/private task data. The Writer schema constrains the requested count and allowed equation kinds; a single correction attempt is made for invalid Writer output. Before persistence, the backend parses restricted integer-coefficient linear and quadratic equations (including common spacing, implicit multiplication, and `x²` notation), checks type order and independently computed answers, and enforces the configured difficulty range (Beginner 1–9, Intermediate 10–25, Advanced 26–50). Questions are routed to the Solver separately from the Auditor-only answer key. Provider errors and invalid structured responses fail the current stage explicitly; there is no silent mock fallback or reputation penalty for provider failures. A valid but incorrect Writer/Solver result is independently audited and may create a failure receipt.

Never put tokens, API keys, or the Auditor private key in frontend code, `VITE_` variables, source control, or screenshots. Key rotation requires updating the private key, pinned public key, and key ID together. The prototype currently supports one active pinned Auditor key; receipt verification for older keys requires a planned key-rotation policy.

Start the service:

```sh
uv run fastapi dev
```

The API is at `http://127.0.0.1:8000`, interactive OpenAPI docs are at `/docs`, and `/health` reports database/API readiness and whether required demo credentials and receipt signing are configured. Startup pings MongoDB, creates the declared indexes, and idempotently initializes explicitly marked mock agent/owner profiles. It does not create tasks or reputation evidence.

Start the frontend in a second terminal:

```sh
cd frontend
npm install
npm run dev
```

The Vite development server proxies `/api` and `/health` to port 8000. The connection screen accepts the teacher and demo-admin tokens at runtime; they remain in React memory and are cleared on page reload. If you connected with only the teacher token, open the top-right Demo teacher profile menu and enter the exact `DEMO_ADMIN_TOKEN` value from this backend's `.env`; the admin token can be added or replaced without reconnecting.

## API features

All application routes are under `/api/v1`. Teacher routes require `Authorization: Bearer <TEACHER_DEMO_TOKEN>`; deterministic attack runs and internal receipt recovery/audit routes require the separate `DEMO_ADMIN_TOKEN`.

- `GET /dashboard`, `/agents`, `/agents/{id}`, agent reputation/history and review views
- `POST /agents/register` registers a pending profile; `/agents/{id}/key-challenge` and `/agents/{id}/prove-key` verify Ed25519 possession before activation.
- `POST /tasks`, task inspection/events, start, pause/resume, cancel, advance, and approve
- `POST /reviews` records receipt-linked review eligibility decisions; reviews never change scores.
- `POST /internal/messages` verifies the signed envelope, task grant, message freshness, payload hash and one-use sender nonce. Solver question reads return question content only.
- `POST /attacks/{impersonation|fake_reviews|bad_work}/run` records synthetic backend security scenarios.
- `POST /internal/audit/{task_id}` and `/internal/receipts/process` support protected verification and recovery operations.
- `GET /security/auditor-key` returns only the public verification key.

The task workflow advances through server-validated states and issues short-lived task grants. Questions and the answer key are stored in separate MongoDB artifacts; the Solver receives questions only. At audit, the backend validates output shape, recomputes supported equations using SymPy, signs receipts with the configured Ed25519 Auditor key, verifies the signature against the pinned key, checks receipt provenance against the persisted task, assignments, and artifacts, and processes each receipt once using a unique source-receipt index. Only a passing task can be approved for release. Task controls and audit/reputation records survive page reloads. Reputation scores are computed and returned by the backend.

## Scope and security boundary

This is the hackathon/local demo, not production authentication or a production multi-agent runtime. The demo profiles and orchestration are synthetic. In Groq mode, role calls are backend-managed and do not have separate registered agent keys; they do not submit signed messages through the broker. The broker independently supports Ed25519-proved keys and signed, grant-scoped, nonce-protected messages. Do not treat synthetic profiles or attack scenarios as evidence of production security or Sybil resistance. The Auditor private key must be protected as a backend secret.

## Tests

```sh
uv run pytest
```

The default test suite uses fakes and does not need Atlas. For MongoDB index and collection integration tests, set `MONGODB_TEST_URI` to a disposable local/test instance:

```sh
MONGODB_TEST_URI=mongodb://127.0.0.1:27017 uv run pytest
```

The integration test creates and drops a uniquely named temporary database and inserts no documents.
