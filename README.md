# Dumroo Build 2026

AgentTrust is a controlled demonstration of capability-based agent discovery, task coordination, independent verification, and reputation.

## Current implementation

- [`frontend/`](./frontend/README.md): responsive React interface connected to the backend API. Canary qualification remains browser-local.
- [`backend/`](./backend/README.md): FastAPI service, MongoDB persistence, backend task orchestration, Ed25519 registration proof and broker checks, SymPy verification, signed auditor receipts, idempotent reputation processing, review eligibility, and security demo routes.
- [`resources/`](./resources): [original AgentTrust system design](./resources/AgentTrust_Final_System_Design.pdf) and research references.

Set `AGENT_MODE=mock` for the deterministic offline demo or explicitly configure backend `AGENT_MODE=groq` and `GROQ_API_KEY` for backend-managed Groq inference. Groq mode sends task prompts and question-only Solver input to the provider; it does not create independent signed agent identities. Read the backend scope/security notes before treating demo outcomes as real-world evidence.

## Architecture

```mermaid
flowchart LR
  UI[React UI] -->|teacher/admin bearer token| API[FastAPI API]
  API --> DB[(MongoDB)]
  API --> AUD[Auditor: SymPy + pinned Ed25519 key]
  API -->|AGENT_MODE=mock| MOCK[Deterministic agents]
  API -->|AGENT_MODE=groq| GROQ[Groq structured-output API]
  GROQ -->|Planner / Writer / Solver results| API
  API -->|dashboard, tasks, receipts, backend score| UI
```

The backend owns workflow transitions, role-specific artifact visibility, independent answer checking, receipt provenance, and reputation. Groq agent roles run inside the backend; the separately signed broker API remains available for external runtimes but is not used as a claim of Groq identity.

## Judge walkthrough

1. Connect the UI with backend teacher/admin tokens and show the reported execution mode.
2. Create and run a worksheet; show automatic discovery, the Solver's question-only view, and persisted task events.
3. Show the Auditor's independent SymPy result, signed receipt, and backend-computed reputation score.
4. Approve a passing task to release the answer key; use the bad-work scenario to show a valid failure receipt and rejected work.
5. In the audit view, show reason-coded security outcomes and clarify that seeded profiles and scenarios are synthetic. For a live Groq demo, disclose that prompts are sent to Groq and roles are backend-managed rather than independently signed.

## Run locally

Follow [backend setup](./backend/README.md), configure backend-only MongoDB/tokens/auditor signing key, and start FastAPI. Then run the frontend using the commands in [frontend setup](./frontend/README.md). MongoDB credentials and all bearer tokens remain backend-side; the frontend only holds entered demo bearer tokens in memory for API requests.

## Author

**Sujan Gyawali**

- GitHub: [@suzangyawali](https://github.com/suzangyawali)

## License

To be decided.
