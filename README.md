
# Dumroo Build 2026

AgentTrust is a controlled demonstration of capability-based agent discovery, task coordination, verification, and reputation.

## Current implementation

- [`frontend/`](./frontend/README.md): responsive React interface. The workflow and security demonstrations are browser-only simulations.
- [`backend/`](./backend/README.md): MongoDB Atlas-oriented persistence foundation with async PyMongo, settings, collection indexes, and tests. API endpoints are not implemented yet.

## Database setup

See the [backend setup guide](./backend/README.md). Database configuration and credentials remain on the backend; the frontend does not connect directly to MongoDB.

## Development approach

Backend work will follow red-green-refactor. Implement and test the database foundation first, then add one API endpoint at a time. Do not present local frontend simulations as actual backend execution.

## Author

**Sujan Gyawali**

- GitHub: [@suzangyawali](https://github.com/suzangyawali)

## License

To be decided.
