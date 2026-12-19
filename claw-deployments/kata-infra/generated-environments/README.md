# Generated sandbox environments

An org admin asks for an environment in the dashboard, another admin of the same org approves it with their passkey, and
claw-auth writes its deploy files.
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

A request makes one choice about the network: its sandboxes reach the package sites the cluster already lets a workspace
reach, or no site at all. Git works either way, through the git gateway. There is nothing about sites or ports in this
file, in a request or in a generated file: the pods use the classes of the hand-written templates (`ws` or `git` for a
sandbox, `bake` for a builder), and the lists of sites are in the gatekeeper's own config and nowhere else.

A builder's class reaches the npm registry, and no site that serves Ruby, Rust or Python packages, or yarn's own
registry (`registry.yarnpkg.com`). So packages for those languages, and those a `yarn.lock` takes from yarn's own
registry, are not put on the disk: the build skips them, says so in its log and goes on. A sandbox on the package sites can install the Rust and Python ones
itself, when it runs.

`cluster.gatewayOrgsSetUpByHand` names the git orgs whose token an operator put on the git gateway by hand, as
`<host>/<org>`: a GitHub owner, or a Bitbucket project key, on one of `cluster.gatewayGitHosts`. It is required. An empty
list says there are none: the first request for an org then brings that org's token. When the list is not empty,
`cluster.gatewayLoginsClawOrg` is the id of the Claw org those tokens are for. The gateway has the same id in
`GIT_GATEWAY_LOGINS_CLAW_ORG`, and uses them for that org's sandboxes only.

Every token that came with a request belongs to the Claw org that asked, and the gateway uses it for that org's sandboxes
only. Two Claw orgs that use the same GitHub owner each have their own token for it.

The browser of the person who types that token encrypts it with the git gateway's public key, and only the gateway can open
it: claw-auth, the data plane and the vault pass it on closed. The public key is part of the dashboard's build
(`VITE_GIT_ORG_TOKEN_PUBLIC_KEY`, `<key version>:<public key, DER in base64 on one line>`). A dashboard built without it takes
no token. After the approval, "Copy for gateway" downloads the encrypted file that an operator puts on the gateway.

`cluster.builderGitHosts` says how a builder clones from each git host: the name ssh connects to (on port 443, the one
port the proxy lets through), the host's public keys, and, in `keys`, each Claw org's own git key: under the org's id, the
name of the Secret that holds it and the key's item in it. The key is never in this file, in a generated file or in
claw-auth. A host's public keys come from its owner over a channel you trust
(GitHub: `https://api.github.com/meta`), never from `ssh-keyscan` alone.

A key reads everything its owner can read, so it clones for the one Claw org it is named for. An org that is not in a
host's `keys` gets no environment built from that host: the form says so, and the request is refused when it is sent and
when it is approved. To let another org in, its own key goes into a Secret of its own, and one line goes in here; a Secret
named for two orgs is refused. The file `apply-notes.md` of each environment names the Claw org, its repositories and
its key: read it before applying.

A builder Job has two steps. `clone` runs first and is the only one that mounts the key: it copies it to a memory folder,
clones the environment's repositories, and removes it. `build` runs the repositories' own code and has no key. Sandboxes
have none either: their git goes through the git gateway.

## Once per cluster, before the first generated environment

| Where | What | Why |
|---|---|---|
| A Secret in the sandbox namespace | For each Claw org and host in `cluster.builderGitHosts`, that org's own git key, under the names given there. Put there by hand; a key needs to read the repositories that org's environments are built from, and nothing more | A builder's `clone` step clones with it |

A generated environment brings no network rule and opens no port: the cluster's rules for the classes above hold its pods
as they hold the hand-written ones.

If the cluster has a rule on which snapshots a disk may be copied from, each environment adds its own snapshot's exact
name to it, never a pattern: a name nobody approved stays refused. The environment's `apply-notes.md` gives the name.
