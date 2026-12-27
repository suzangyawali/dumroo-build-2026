# AgentTrust frontend

Responsive React + TypeScript + Vite frontend based on the mockups in `../UI`.

Use Node.js 22 or newer (Vite 8 requirement):

```sh
npm install
npm run dev
npm run build
```

## Demonstration scope

This is a controlled, browser-only demonstration. It uses synthetic profiles and task inputs. It does not connect to a backend, execute external agents, make public posts or payments, or contact real people.

- Submitting a worksheet starts a local Planner → Writer → Solver → Auditor workflow. Questions and answers are generated and compared in browser state; this is not isolated agent execution, Pydantic validation, SymPy verification, or a signed receipt.
- Planner discovery filters for capabilities, active synthetic keys, availability, and scoped permissions before ranking candidates. The human can inspect the rationale but does not choose all three agents.
- Pause, cancellation, late-result rejection, messages, audit history, and reputation updates describe local state only. Refreshing resets the simulation.
- Impersonation, fake-review, and bad-work tests are independently runnable. The fake-review result reports its collusion limitation; none of these controls proves production security.
- Canary checks compare an entered response locally and do not update numeric reputation.
- Submission notes are a drafting aid, not a submission. They are saved in browser local storage or can be downloaded. Fill AI-tool and usage fields from actual team records; do not invent usage details.

The UI intentionally does not collect or display API keys, access tokens, or private keys. Use test accounts and synthetic data only.

## Backend integration boundary

There is no backend in this project. A production integration must move identity, authorization, agent execution, answer-key isolation, verification, signed receipts, idempotent reputation updates, audit storage, and cancellation enforcement to trusted backend services. Never place teacher/admin tokens or private keys in frontend source or `VITE_` variables. Do not treat browser state as immutable or trusted.
