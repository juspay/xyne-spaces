# Claw services and Redis

With `REDIS_IAM_AUTH=true`, claw-auth, the runtime and the MCP service log in to Redis with Google IAM;
otherwise they use `REDIS_PASSWORD`, if one is set. The rules below need IAM, which gives each service a user of its own.

| | claw-auth, runtime, MCP service | Data plane |
|---|---|---|
| Server | `REDIS_HOST`, `REDIS_PORT` | `CLAW_DATA_PLANE_REDIS_URL` (`rediss://<host>:<port>`) |
| IAM login | `REDIS_IAM_AUTH=true`; the service account's email is looked up | `CLAW_DATA_PLANE_REDIS_IAM_USER` (the email) |
| The server's CA; TLS is always on with IAM | `REDIS_TLS_CA` (base64 of the PEM) | `CLAW_DATA_PLANE_REDIS_CA` (PEM) |

Each service has its own service account, which needs `roles/memorystore.dbConnectionUser` on this
instance only. Its email is the ACL user's name. Give the server's `default` user no access: an
account without a rule of its own gets that user's.

Access tokens last about an hour. The services renew them, and each new connection uses the newest.

On a server with one ACL user per service, each user needs the keys and channels below. **A new key
or channel goes in this list, and in the deployment's rules, in the same change.**

## claw-auth

| Kind | Names |
|---|---|
| Queues, `bull:<name>:*` | `agent-memory-backfill`, `agent-run-recovery`, `agent-scheduled-jobs`, `daily-brief`, `digital-twin-backfill`, `entity-type-discovery`, `eval-generation`, `eval-import`, `eval-judge`, `proactive-inbox-ingest`, `proactive-inbox-tick`, `provider-capacity-retry`, `run-execution`, `search-eval-run`, `usage-pattern-sync` |
| Keys, `claw:<name>:*` | `agent-conv`, `agent-runq`, `approved-run`, `busy`, `busymeta`, `channel`, `cron-leader`, `daily-brief`, `data-plane-run`, `data-plane-run-lock`, `design-share-msg`, `device-capabilities`, `mcp-tool-names`, `mq`, `oauth`, `oauth-refresh`, `page-panel`, `result-stream`, `run-user-token`, `schedjob`, `usage-patterns` |
| Keys, `<name>:*` | `agent-chat`, `approval-retry`, `artifact-app-agents`, `artifact-app-storage`, `automation-run-dedup`, `automation-step-dedup`, `capacity-retry-cancel`, `capacity-retry-ctx`, `claw-session-lock`, `daily_brief`, `eval`, `eval-generation`, `eval-import`, `eval-judge`, `fast-mode`, `flow-action`, `gh-device`, `local-harness-deliver`, `local-harness-fallback`, `local-harness-interrupt`, `local-harness-no-fallback`, `metrics`, `pending-question`, `plan-active-card`, `plan-exec-meta`, `plan-last-todos`, `run-recordings`, `run-recovery`, `run-recovery-session`, `run-stream`, `sdlc-run`, `search-eval-run`, `service-assertion`, `session`, `session-by-conv`, `slack-oauth-state`, `spaces-bot-notes`, `spaces-delegation-replay`, `spaces-event-replay`, `spaces-sig-replay`, `ui-widget-delivery` |
| Other keys | `twin-active-runs`, `run-recovery-running`, `claw-dp:transit:*`, `claw-dp:streaming:*`, `claw-dp:unfinished:*` |
| Read only | `claw:run-owner:*` |
| Channels | `agent-chat:events`, `run-stream:events`, `claw:channel:control`, `claw:mcp:*` |
| Channels, also subscribed by pattern | `claw:agent-conv:*`, `claw:device-push:*`, `claw:live:*`, `claw:page-panel:*` |

## Runtime

| Kind | Names |
|---|---|
| Queue | `bull:run-execution:*` (shared with claw-auth) |
| Keys | `claw:run-owner:*`, `claw:pod-alive:*`, `claw:pod-addr:*`, `service-assertion:*` |
| Channel | `claw:run-control` |

## MCP service

Keys `claw-mcp:*`, channel `claw-mcp:close`.

## Data plane

Keys `claw-dp:*`, channel `claw-dp:cancel`.

## Commands

All four run Lua scripts (`EVAL`, `EVALSHA`), and ioredis and BullMQ call `INFO` on connect. Every
other command is an ordinary key, transaction or pub/sub one, so this set is enough:

```
+@all -@admin -@dangerous +info -script -function -scan -randomkey -dbsize -cluster -pubsub
-client +client|setname +client|setinfo
```

No service lists the server's keys (`SCAN`, `KEYS`). To find keys again later, keep an index of them,
as `run-recovery-running` does. BullMQ's `removeOrphanedJobs` scans, so it can't be used.

Set `maxmemory-policy` to `noeviction`: BullMQ needs it, and so do the data plane's records.

A pattern subscription is allowed only when the rule holds the same pattern, letter for letter.
