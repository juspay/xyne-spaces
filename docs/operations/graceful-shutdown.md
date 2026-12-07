# Coordinated service shutdown

## Contract

The process owning a resource also owns its shutdown. On SIGTERM or SIGINT:

1. Reject new work and stop local consumers, polling and timer admission.
2. Join admitted handlers, jobs, callbacks and result publication. A closed HTTP
   socket is not evidence that its asynchronous handler finished.
3. Keep producer queues, leases, tool sessions, database and Redis alive through
   the join. Release leadership only after owned work finishes.
4. Close callers before their dependencies; flush telemetry last.
5. Exit non-zero on incomplete joins or close failures, under an absolute deadline.

Bull uses **local** pause, never global queue pause: other replicas must continue
processing. BullMQ `pause(true)` followed by `pause(false)` does not join an
already-paused worker; its `close()` does. Producer queues remain available while
worker close joins processors. Lazy queue/worker registrations during drain are
paused and included in final disposal.

Claw and Auth own shared tool teardown. The Kata SDK no longer installs process
signal handlers. Admission drain stops idle claim/Playwright sweepers, but claims
and MCP transports are disposed only after callers join. Failed claim deletion is
retryable and is not reported as successful destruction.

OCR joins detached jobs through result publication. After its drain allowance it
cancels pending jobs, attempts failure publication and releases admission with
Redis still available, then exits non-zero. This is not durable resumption after
SIGKILL, eviction or host loss; do not claim exactly-once delivery.

## Budgets and deployment

Checked-in role grace periods are 60s for backend, worker and Auth, 1020s for Claw,
120s for OCR and 30s for edge. Backend/worker/Auth use a 55s hard deadline; Claw
uses its configured run-drain and fatal-flush allowances plus 60s. OCR gives HTTP
10s, detached work 90s, and lifespan cleanup an absolute 100s. Edge app/launcher
use 25s/28s bounds; TEI and workspace agent use 25s. The standalone Claw manifest
must use the same readiness and grace contract as Helm.

The common Helm chart permits arbitrary lifecycle hooks. Any production preStop
hook consumes the pod's existing grace, not additional time. Verify rendered
values: grace must exceed preStop plus the process deadline with scheduling
margin. If run-drain settings are increased, increase Claw grace accordingly.

Roll out one role at a time. Drain Claw before disrupting Auth or tool backends
that admitted Claw work still needs. Keep Redis, Postgres, storage, model servers
and other dependencies available through callers' drains. Deploy manifests and
images together; no database migration or backfill is introduced here.

## Validation before production rollout

Run `tools/shutdown-tests` (instructions in its README), existing Kata tests,
OCR async-job tests and service typechecks. Integration tests start an isolated
Redis child; they explicitly skip when Redis is unavailable. Process tests send
real SIGTERM, including a repeated signal and an unrecoverable upstream timeout.

In staging, terminate each role during an active request/job/tool/OCR publication,
including a disconnected client, lazy consumer, worker startup and lease renewal.
Confirm readiness/admission closes, another replica keeps working, accepted work
persists or records interruption, tools survive through their callers, and exit
status is non-zero when grace is insufficient. Inspect run records, Redis job
state, logs, child processes and claims after exit. Repeat with Redis/DB/network
failures and a deliberately short Kubernetes grace. These pod-level checks are
not established by source review or the local process tests.

Rollback images and corresponding deployment/readiness/grace changes together.
Inspect durable side effects before replaying interrupted work: this patch does
not provide exactly-once execution. External images (including LiveKit,
Streamgres, Zero and infrastructure dependencies) require their own verification;
unchanged source or supplied grace is not a runtime certification.
