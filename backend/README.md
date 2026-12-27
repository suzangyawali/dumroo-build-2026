# AgentTrust backend foundation

This phase sets up the MongoDB persistence layer only. No HTTP API endpoints or seed/demo documents are included yet.

The database and collection model follows the project design in `../resources/AgentTrust_Final_System_Design.pdf`: MongoDB Atlas with eleven collections, stable IDs, unique constraints, a TTL index for replay nonces, and idempotent index initialization.

## Local setup

Requires Python 3.12+, `uv`, and a reachable MongoDB instance. For local development, start MongoDB bound to localhost; for shared environments, use an Atlas cluster with an application user scoped to the `agenttrust` database.

```sh
cd backend
uv sync
cp .env.example .env
uv run python -m agenttrust.database
uv run pytest
```

Set `MONGODB_URI` to the local MongoDB URI or your Atlas URI in `backend/.env`. The settings object treats the URI as a secret. Do not commit `.env`, Atlas credentials, or database keys.

The bootstrap command pings MongoDB and creates indexes idempotently. Startup errors are raised instead of being reported as success. The async PyMongo client is intended to be created once per backend process, retained for that process lifetime, and closed during application shutdown.

## Collections

`owners`, `agents`, `tasks`, `task_assignments`, `task_artifacts`, `messages`, `replay_nonces`, `receipts`, `reputation_events`, `review_attempts`, and `audit_events`.

The implementation creates the unique and query indexes specified in the system design. Reputation events are unique by source receipt; nonce documents expire using their `expires_at` value. No data is seeded. Per-API document validation and repository methods will be added test-first as each API is implemented.

## Tests

The default test suite uses fakes and does not require Atlas or a running MongoDB server:

```sh
cd backend
uv run pytest
```

For an actual MongoDB integration run, set `MONGODB_TEST_URI` to a local test instance. The test creates and drops a uniquely named temporary database and inserts no documents:

```sh
MONGODB_TEST_URI=mongodb://127.0.0.1:27017 uv run pytest
```

The design brief specifies Atlas for shared use. Keep MongoDB credentials in backend environment configuration only; the React application must never connect to the database.
