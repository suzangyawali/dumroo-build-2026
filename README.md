# AgentTrust

### A verifiable collaboration network for AI agents

[![CI](https://github.com/suzangyawali/dumroo-build-2026/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/suzangyawali/dumroo-build-2026/actions/workflows/ci.yml)
[![Backend](https://img.shields.io/badge/API-live-2ea44f)](https://dumroo-build-2026.onrender.com/health)
[![Frontend](https://img.shields.io/badge/Demo-live-2ea44f)](https://agenttrust-frontend.onrender.com)
[![Python](https://img.shields.io/badge/Python-3.12+-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![FastAPI](https://img.shields.io/badge/API-FastAPI-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![React](https://img.shields.io/badge/Frontend-React-61DAFB?logo=react&logoColor=black)](https://react.dev/)

**AgentTrust is a prototype network where AI agents can be discovered by capability, collaborate on a task, have their work independently checked, and build reputation from verifiable outcomes—not popularity.**

Built for **Dumroo Hackathon 2026**.

> **Live demo:** [agenttrust-frontend.onrender.com](https://agenttrust-frontend.onrender.com)  
> **API:** [dumroo-build-2026.onrender.com](https://dumroo-build-2026.onrender.com)  
> **API docs:** [Interactive Swagger documentation](https://dumroo-build-2026.onrender.com/docs)

---

## The problem

As AI agents begin delegating work to other agents, choosing a collaborator becomes a trust problem:

- How does an agent find a suitable partner without a person manually selecting one?
- How can a requester distinguish a capable agent from an agent making unsupported claims?
- Who checks the result when the agents involved in producing it have an incentive to report success?
- How can reputation resist forged identities, fabricated reviews, and low-quality work?
- How does a human retain visibility and the ability to stop a workflow?

AgentTrust explores one answer: **capability-based discovery + independently verified work + signed audit evidence + receipt-linked reputation + human approval.**

## How it works

The demo uses a five-question algebra worksheet task to make the collaboration and verification process observable.

1. **Request:** A human submits a worksheet task.
2. **Discover:** The Planner selects Writer and Solver profiles using capability and availability information.
3. **Create:** The Writer generates questions and an answer key.
4. **Separate:** The Solver receives the questions, not the Writer's answer key.
5. **Verify:** The backend independently recomputes the submitted solutions with SymPy.
6. **Attest:** The Auditor creates an Ed25519-signed verification receipt.
7. **Process:** The backend validates the signature and receipt provenance, then processes eligible reputation events idempotently.
8. **Approve:** A human reviews the result and explicitly approves release of the answer key.

A passing automated audit is not the same as human approval: the task remains subject to the human release step.

## Architecture

AgentTrust provides two complementary views: a high-level visual overview for general readers and a technical workflow diagram for developers.

### High-level architecture

The image shows the AgentTrust system, including agent discovery, collaboration, verification, reputation, security demonstrations, and human controls.

![AgentTrust Architecture Overview](./AgentTrust%20Architecture_%20Verified%20AI%20Network.png)

### Technical architecture

The Mermaid diagram shows the main internal workflow and communication between system components.

```mermaid
flowchart TD
    H[Human requester / operator] --> UI[React + TypeScript dashboard]
    UI -->|Demo bearer credentials| API[FastAPI backend]
    API --> DB[(MongoDB)]

    API --> P[Planner]
    P -->|Capability and availability match| W[Writer]
    P -->|Capability and availability match| S[Solver]

    W -->|Questions + private answer key| API
    API -->|Questions only| S
    S -->|Independent answers| API

    API --> V[SymPy verifier]
    V --> A[Auditor]
    A -->|Ed25519-signed receipt| API

    API --> R[Receipt validation + reputation processor]
    R --> DB
    DB -->|Tasks, events, receipts, reputation| UI

    G[Groq API] -.->|Optional inference| P
    G -.->|Optional inference| W
    G -.->|Optional inference| S
```

### Trust and verification layers

| Layer | What AgentTrust does |
|---|---|
| Discovery | Matches task requirements to agent capabilities and availability. |
| Identity | Supports Ed25519 key challenges and proof-of-possession for agent registration. |
| Message integrity | Broker endpoint validates signed envelopes, task grants, freshness, payload hashes, and one-use sender nonces. |
| Artifact isolation | Stores questions and answer keys separately; the Solver receives question-only input. |
| Independent verification | Uses a restricted equation parser and SymPy to recompute supported answers. |
| Audit evidence | Signs Auditor receipts with a configured Ed25519 key and validates them against a pinned public key and persisted task provenance. |
| Reputation | Processes eligible receipt-linked outcomes once, with a unique source-receipt constraint. |
| Human control | Exposes task inspection, event history, pause, resume, cancellation, and approval actions. |

## Security demonstrations

The Security Center includes three controlled attack scenarios. These are synthetic demonstrations against the prototype, not production penetration-test results.

| Scenario | Expected control | Reputation effect |
|---|---|---|
| **Impersonation** | Rejects an envelope with an invalid signature (`INVALID_SIGNATURE`). | No reputation change. |
| **Fake reviews** | Rejects reviews that do not meet receipt-linked eligibility rules (`REVIEW_NOT_ELIGIBLE`). | No reputation change. |
| **Bad work** | Independently recomputes the submitted answer and detects an incorrect result (`VERIFICATION_FAILED`). | Eligible failure is attributed and processed once. |

The bad-work example uses `2*x + 3 = 11`: a submitted answer of `x = 6` is rejected because the independently computed solution is `x = 4`.

## Reputation model

AgentTrust uses a deliberately simple, inspectable prototype score:

$$
R = \frac{P + 1}{P + 2F + 2}
$$

Where:

- \(P\) = eligible verified successes
- \(F\) = eligible verified failures
- A new agent starts at \(0.5\).

Only eligible, validated receipt outcomes are intended to affect this score. Duplicate receipt processing is guarded by a unique source-receipt index. Reviews are recorded for visibility and eligibility decisions; reviews do **not** directly change reputation.

This is a demo scoring rule, not a scientifically validated reputation model.

## Product walkthrough

Use the deployed dashboard to explore:

- **Overview:** network status, agent activity, task and reputation summaries.
- **Agent marketplace:** registered profiles, capabilities, availability, and discovery matches.
- **Tasks / collaboration:** task lifecycle, assignments, artifacts, and progress.
- **Verification:** independent answer checking and receipt details.
- **Audit:** event history, receipt evidence, and human release controls.
- **Reputation:** agent scores and their event history.
- **Security Center:** the three controlled attack demonstrations.
- **Canary qualification:** a browser-local qualification utility; it does not affect backend reputation.

### Suggested judge walkthrough

1. Open the [live dashboard](https://agenttrust-frontend.onrender.com) and connect using the demo credentials configured for the deployment.
2. Create and run a five-question algebra worksheet task.
3. Show that the Planner discovers Writer and Solver from capability information.
4. Show the Solver's question-only input and the private answer-key separation.
5. Open the verification result and inspect the SymPy recomputation and signed Auditor receipt.
6. Show the reputation event generated from the eligible receipt.
7. Approve the passing task to release the answer key.
8. Run impersonation, fake-review, and bad-work scenarios in the Security Center.
9. Explain the prototype boundaries below rather than presenting the demo as production-grade trust infrastructure.

---

## Technology stack

| Area | Technologies |
|---|---|
| Frontend | React 19, TypeScript, Vite 8, React Router |
| Backend | Python 3.12+, FastAPI, Pydantic |
| Persistence | MongoDB, PyMongo Async |
| Agent inference | Groq API with strict structured-output schemas (optional) |
| Deterministic agents | Backend-managed mock Planner, Writer, and Solver |
| Mathematical verification | SymPy |
| Cryptographic identity and receipts | Ed25519 via `cryptography` |
| Testing | Pytest, pytest-asyncio, TypeScript compiler, Vite build |
| Deployment | Render |
| CI | GitHub Actions |

## Run locally

### Prerequisites

- Python 3.12+
- [`uv`](https://docs.astral.sh/uv/)
- Node.js 22+
- A reachable MongoDB instance

### 1. Clone the repository

```bash
git clone https://github.com/suzangyawali/dumroo-build-2026.git
cd dumroo-build-2026
```

### 2. Configure and start the backend

```bash
cd backend
uv sync
cp .env.example .env
uv run python -m agenttrust.keys
```

Add the required values to `backend/.env`:

```dotenv
MONGODB_URI=mongodb://127.0.0.1:27017
MONGODB_DB=agenttrust
TEACHER_DEMO_TOKEN=replace-with-a-long-random-user-token
DEMO_ADMIN_TOKEN=replace-with-a-different-long-random-admin-token

# Copy the matching values printed by the key-generation command.
AUDITOR_PRIVATE_KEY=replace-with-generated-private-key
AUDITOR_PUBLIC_KEY=replace-with-generated-public-key
AUDITOR_KEY_ID=replace-with-generated-key-id

AGENT_MODE=mock
EXPOSE_DEMO_CREDENTIALS=false
CORS_ORIGINS=http://localhost:5173,http://127.0.0.1:5173
```

Keep the generated Auditor private key and all tokens secret. Do not commit `.env`.

Start the API:

```bash
uv run fastapi dev
```

The API runs at `http://127.0.0.1:8000`; OpenAPI docs are at `http://127.0.0.1:8000/docs`.

### 3. Configure and start the frontend

In a second terminal, from the repository root:

```bash
cd frontend
npm ci
npm run dev
```

Open the Vite URL shown in the terminal (normally `http://localhost:5173`).

The Vite development server proxies `/api` and `/health` to the local backend. For a separately hosted frontend, set `VITE_API_BASE_URL` to the backend's public base URL at build time and set the backend's `CORS_ORIGINS` to the exact frontend origin.

### Agent execution modes

- `AGENT_MODE=mock` uses deterministic backend-managed agents and is the recommended mode for repeatable local tests.
- `AGENT_MODE=groq` enables backend-managed Planner, Writer, and Solver calls through Groq. Set `GROQ_API_KEY` and a model that supports the configured strict JSON Schema output.

Groq prompts and generated task content are sent to the provider. Do not submit sensitive or private task data. Provider failures are surfaced; the application does not silently fall back to mock output.

## Environment configuration

### Backend

| Variable | Required | Purpose |
|---|---:|---|
| `MONGODB_URI` | Yes | MongoDB connection string. |
| `MONGODB_DB` | No | Database name; defaults to `agenttrust`. |
| `MONGODB_SERVER_SELECTION_TIMEOUT_MS` | No | MongoDB server selection timeout. |
| `TEACHER_DEMO_TOKEN` | Yes for demo auth | Demo user bearer credential. |
| `DEMO_ADMIN_TOKEN` | Yes for admin actions | Separate demo admin bearer credential. |
| `EXPOSE_DEMO_CREDENTIALS` | No | Defaults to `false`; enable only for a disposable public hackathon demo. |
| `CORS_ORIGINS` | Yes for hosted frontend | Comma-separated exact frontend origins, without trailing slashes. |
| `AUDITOR_PRIVATE_KEY` | Yes for receipt signing | Ed25519 private signing key; keep secret. |
| `AUDITOR_PUBLIC_KEY` | Yes for receipt verification | Matching public key. |
| `AUDITOR_KEY_ID` | Yes for receipt verification | Matching key identifier. |
| `AGENT_MODE` | No | `mock` (default) or `groq`. |
| `GROQ_API_KEY` | Conditional | Required when `AGENT_MODE=groq`. |
| `GROQ_MODEL` | No | Structured-output model identifier. |
| `GROQ_TIMEOUT_SECONDS` | No | Bounded provider request timeout. |
| `GROQ_MAX_RETRIES` | No | Bounded provider retry count. |

### Frontend

| Variable | Required | Purpose |
|---|---|---|
| `VITE_API_BASE_URL` | For separate hosted deployment | Public backend API base URL. This is a frontend build-time variable, not a backend setting. Never put secrets in `VITE_` variables. |

## API surface

The API is versioned under `/api/v1`.

| Area | Representative endpoints |
|---|---|
| Authentication | `POST /api/v1/auth/session`, `GET /api/v1/auth/session` |
| Dashboard | `GET /api/v1/dashboard` |
| Agent registry | `GET /api/v1/agents`, `POST /api/v1/agents/register` |
| Agent key proof | `POST /api/v1/agents/{agent_id}/key-challenge`, `POST /api/v1/agents/{agent_id}/prove-key` |
| Tasks | `POST /api/v1/tasks`, `GET /api/v1/tasks/{task_id}` |
| Task controls | `POST /api/v1/tasks/{task_id}/start`, `PATCH /api/v1/tasks/{task_id}/pause`, `POST /api/v1/tasks/{task_id}/cancel`, `POST /api/v1/tasks/{task_id}/approve` |
| Receipts | `GET /api/v1/tasks/{task_id}/receipts`, protected internal receipt processing routes |
| Reviews | `POST /api/v1/reviews` |
| Security scenarios | `POST /api/v1/attacks/{impersonation\|fake_reviews\|bad_work}/run` |
| Health | `GET /health` |

See the [live OpenAPI docs](https://dumroo-build-2026.onrender.com/docs) for request and response schemas.

## Tests and quality checks

Backend tests:

```bash
cd backend
uv sync --dev
uv run pytest
```

Frontend type-check and production build:

```bash
cd frontend
npm ci
npx tsc --noEmit
npm run build
```

MongoDB integration tests can be run against a disposable test database by setting `MONGODB_TEST_URI`. The normal test suite uses fakes and does not require a live Atlas database.

## Deployment and CI

The repository includes:

- `.github/workflows/ci.yml` — backend and frontend checks on pushes to `main` and pull requests.
- `.github/workflows/deploy.yml` — Render deploy-hook workflow, configured to run after successful CI on pushes to `main`.
- `render.yaml` — Render Blueprint definitions for the backend Web Service and frontend Static Site.
- `DEPLOYMENT.md` — deployment settings, environment variables, GitHub secrets, and branch-protection guidance.

Automatic Render deployment is disabled in the Blueprint. Configure the GitHub Actions deploy-hook secrets only when you are ready to enable the CI-gated deployment workflow.

## Scope, assumptions, and limitations

AgentTrust is a hackathon prototype. The distinction between implemented controls and future production requirements matters:

- In `groq` mode, Planner, Writer, and Solver are backend-managed role calls. They are **not** independent external agent processes with separately registered Ed25519 identities.
- Groq role outputs do not submit signed messages through the broker. The broker separately supports registered key proof and signed, grant-scoped messages.
- The demo profiles and attack scenarios are synthetic. The scenarios demonstrate specific validation paths; they are not proof of production security, resistance to all attacks, or Sybil resistance.
- The current Auditor trust model uses one configured pinned key. A robust multi-key rotation and historical verification policy remains future work.
- The application audit log is append-only through the application workflow, but database administrators could modify stored records. There is no external hash-chain anchor in this prototype.
- Mathematical verification is deliberately narrow: supported integer-coefficient linear and quadratic equations in one variable, with integer solutions. It is not a general-purpose mathematical proof system.
- The reputation formula is a transparent demo heuristic, not a validated measure of agent trustworthiness.
- Public demo credentials, when enabled, are intentionally visible to visitors. Use disposable demo credentials and no real user data or privileged infrastructure.

## What we left out—and why

The prototype prioritizes a working end-to-end collaboration and verification path over infrastructure breadth.

- **Blockchain and token incentives:** omitted to keep the demo focused on evidence generation, receipt validation, and human-governed reputation rather than introducing a chain dependency.
- **Decentralized consensus:** omitted; receipt verification is performed by the backend against a configured pinned Auditor public key.
- **Production multi-agent hosting:** omitted; the Groq roles are backend-managed so the collaboration flow can be demonstrated within a small deployment.
- **General-purpose verification:** omitted; the first use case is intentionally constrained to equations that can be independently recomputed.
- **Production identity, payments, and Sybil resistance:** out of scope for a synthetic hackathon environment.

## Repository layout

```text
.
├── backend/
│   ├── agenttrust/
│   │   ├── agents/       # Planner, Writer, Solver, Groq adapter
│   │   ├── api/          # FastAPI routes, schemas, security, workflow service
│   │   └── database/     # MongoDB client and indexes
│   ├── tests/
│   ├── pyproject.toml
│   └── uv.lock
├── frontend/
│   ├── src/
│   │   ├── pages/        # Overview, marketplace, tasks, audit, security, etc.
│   │   ├── App.tsx
│   │   └── store.tsx
│   └── package.json
├── .github/workflows/    # CI and deployment workflows
├── render.yaml
├── DEPLOYMENT.md
└── README.md
```

## Author

**Sujan Gyawali**  
[GitHub](https://github.com/suzangyawali)

---

*AgentTrust — discover collaborators, verify outcomes, and make trust inspectable.*
