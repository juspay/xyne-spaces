# Generated sandbox environments

A Claw admin asks for an environment in the dashboard, a Claw admin approves it, and claw-auth writes its deploy files.
Nothing applies them: a person adds them to the deploy repo and applies them. Every download has its own
`apply-notes.md` with the exact steps.

`platform.json` holds what a person cannot choose. This public copy has the form's lists only, so nothing is generated
from it; the private deploy repo puts its own file in its place. `platform.example.json` is a filled-in one with made-up
values. The code that reads it, and says what each value is:
`apps/xyne-claw-auth/backend/src/lib/sandbox-environment/platform.ts`.

A value may be left for the deploy repo to fill in when a file is applied: `{name:git_gateway}`. The machines, the images
and the service addresses can be given that way, so the real ones stay in that repo. Every word used like that must be on
`lists.placeholderWords` (`name:` for one that takes a key, `project_id` for one that does not): a person's text that
holds one is refused.

## Once per cluster, before the first generated environment

| Where | What | Why |
|---|---|---|
| The git gateway's own network rule | Let in pods that carry the label `xyne.ai/generated-environment`, on the gateway's port | Every generated sandbox and builder has the label, so no later environment needs a change here |
| The git gateway's Role in the sandbox namespace | `get` on `jobs` (group `batch`), nothing more | It reads a builder's signed build note from the Job that owns the calling pod |
| The proxy's config | Has the lists `CONNECT` and `SSL_ports`, and ends with `http_access deny all` | The lines of each environment use both |

A generated pod needs no shared network rule: each environment brings two complete ones, one for its sandboxes and one
for its builder.

If the cluster has a rule on which snapshots a disk may be copied from, each environment adds its own snapshot's exact
name to it, never a pattern: a name nobody approved stays refused. The environment's `apply-notes.md` gives the name.
