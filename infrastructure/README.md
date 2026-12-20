# Infrastructure

Infrastructure is kept separate from application code. The current setup runs each service directly for fast local development.

- `configuration/` contains non-secret shared configuration.
- `docker/` is reserved for container definitions once the local service setup is validated.
- `mongodb/` documents the selected application database; MongoDB is used instead of the PostgreSQL shown in the reference image to preserve the requested MERN architecture.
- `redis/` is reserved for a future background-job queue if analysis workloads require it.

The application does not yet require MongoDB or Redis to start. Add and validate infrastructure alongside the feature that first depends on it.
