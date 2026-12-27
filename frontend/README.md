# AgentTrust frontend

Responsive React + TypeScript + Vite frontend based on the mockups in `../UI`. It uses the FastAPI service for registry, task, audit, review, security, and reputation data. It does not keep a local simulation store.

Use Node.js 22 or newer (required by the installed Vite 8 toolchain):

```sh
npm install
npm run dev
npm run build
```

The Vite development server proxies `/api` and `/health` to `http://127.0.0.1:8000`. Configure and start the backend using [`backend/README.md`](../backend/README.md). On connection, provide the backend-configured teacher and optional demo-admin bearer tokens. The frontend stores them in memory only; reload clears them. Never put tokens, API keys, or private keys in source or `VITE_` variables.

## Backend/demo boundary

The task workflow, state transitions, artifacts, pause/cancel/approval actions, event history, mathematical verification, receipts, and reputation are persisted and enforced by the backend. The UI displays the configured `mock` or `groq` agent mode and uses the backend-provided reputation score. In Groq mode, Planner/Writer/Solver requests and the API key remain backend-side; prompts are sent to Groq, but role agents are not separate signed identities and do not use the broker as registered runtimes. Mock profiles and security scenarios are synthetic and are not proof of production security or real-world identity. Agent registration remains pending until a key challenge is signed and proved through the backend.

Keep `AGENT_MODE=mock` for offline use. Enabling `groq` requires backend `GROQ_API_KEY` and a model supporting the configured strict structured outputs. Provider failures are surfaced to the user; no mock fallback is implied.

Canary qualification remains an explicitly browser-local utility and does not affect backend reputation.
