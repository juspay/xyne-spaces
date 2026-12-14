# Second brain

A per-user wiki that an LLM builds from documents you upload, based on Karpathy's
"LLM Wiki" pattern. Files on disk are the source of truth; Vespa holds the searchable copy;
xyne-claw agents query it with `brain-search` (optionally scoped to a folder), `brain-read-page` and
`brain-list-folders`.

```
upload ──▶ raw/<sourceId>.md (never edited) ──▶ brain_source in Vespa (chunked, searchable)
                │
        "Build wiki" ── Claude Code (headless) reads the source, writes wiki/<type>/<docId>.md
                │
        validator ── fixes ──▶ brain_page in Vespa (one embedding per page) ──▶ xyne-claw tools
```

## Run it

1. Vespa must have the `brain_page` / `brain_source` schemas and the `brain-embedder`
   component (gte-base-en-v1.5). `pnpm services:vespa` (vespa-core/scripts/deploy-dev.sh)
   downloads the model and deploys them.
2. The compile step runs a coding agent headless with your own login — Claude Code (`claude`)
   by default, or Codex (`BRAIN_AGENT=codex`, sign in with `codex login`; its shell is sandboxed
   to the brain folder and your own Codex config/MCP servers are not loaded). Check it works:
   ```bash
   claude -p "say ok"
   ```
   If it says the session expired, run `claude` and use `/login`.
3. Start the app:
   ```bash
   pnpm --filter xyne-second-brain start
   ```
   Open http://127.0.0.1:3077, set **Owner** to your xyne-spaces user id, drop files or a
   folder, press **Build wiki**, and watch the **Activity** tab.

### Importing a Xyne Spaces channel

One thread = one source: its messages plus the ticket and call attached to it. Sign in once
with the Spaces MCP (`XYNE_SPACES_BASE_URL=https://juspay.spaces.xyne.ai node
packages/xyne-spaces-mcp/dist/index.js login`), then paste a channel id into **Import** in the
UI, or:

```bash
pnpm --filter xyne-second-brain import-spaces <userId> <channelId> 20
```

Bot-only threads, membership notices and "+1 / thanks" threads are skipped. The channel becomes
a folder (`kind: channel`), so searches can be scoped to it.

Uploading a folder keeps its structure: every folder becomes a `brain_folder` record with a
stable `docId` (`fd_…`). Sources carry `folderIds` (their folder plus every ancestor) and pages
inherit the folders of the sources they were built from, so "search only `notes/ml`" is one
filter (`folderIds contains "fd_…"`) and covers subfolders. Use the folder menu in the UI, or
`folder=<docId or path>` on `/api/search` and `/internal/v1/search`.

Brains live in `~/Documents/second-brain/brains/<userId>/` — open that folder in Obsidian to
browse the graph. Supported uploads: markdown, text, HTML, code, CSV/JSON/YAML (no PDF yet).

## Environment

| Variable | Default | Purpose |
|---|---|---|
| `BRAIN_ROOT` | `~/Documents/second-brain/brains` | Where each user's brain folder lives |
| `BRAIN_DEFAULT_USER_ID` | `local-user` | Owner the UI starts with (use your Spaces user id) |
| `BRAIN_PORT` / `BRAIN_HOST` | `3077` / `127.0.0.1` | HTTP server |
| `VESPA_FEED_URL` / `VESPA_QUERY_URL` | `http://localhost:8080` / `:8081` | Vespa endpoints |
| `VESPA_NAMESPACE` | `namespace` | Same as the backend |
| `BRAIN_ORG_ID` / `BRAIN_WORKSPACE_ID` | empty | Stamped on every document |
| `BRAIN_AGENT` | `claude` | Compile agent: `claude` (Claude Code) or `codex` (OpenAI Codex CLI, ChatGPT sign-in via `codex login`) |
| `BRAIN_CODEX_MODEL` / `BRAIN_CODEX_EFFORT` | model from `~/.codex/config.toml` / `medium` | Codex model and reasoning effort |
| `BRAIN_CLAUDE_BIN` | `claude` | Claude Code CLI used for compiling |
| `BRAIN_CLAUDE_MODEL` | CLI default | e.g. `opus` |
| `BRAIN_MAX_BUDGET_USD` | none | Per-run spend cap passed to the CLI |
| `BRAIN_FIX_ROUNDS` | `2` | Validator → agent fix-up rounds per source |
| `BRAIN_S2S_KEY` | empty | Enables `/internal/v1/*` for xyne-claw (Bearer token) |

xyne-claw needs `SECOND_BRAIN_URL=http://127.0.0.1:3077` and `SECOND_BRAIN_S2S_KEY` set to the
same key. The tools are added to every run whose agent config carries a `spacesUserId`.

## On disk

```
brains/<userId>/
├── SCHEMA.md            rules the compile agent follows (rewritten by the app on start)
├── index.md             generated catalog, one line per page
├── log.md               append-only history: "## [YYYY-MM-DD] kind | title"
├── raw/
│   ├── s_<sha12>.md         uploaded source as text, never edited
│   └── s_<sha12>.meta.yaml  title, origin, hash, ingest time, folderIds
├── wiki/<pageType>/<docId>.md   pageType: entity | concept | summary | comparison | synthesis
└── .brain/
    ├── state.json       per-source build status
    └── folders.json     folder docId → name, path, parentId, ancestorIds
```

Pages have two shapes (design: knowledge-shape): **things** (`wiki/thing/`, anything you'd
refer to again — person, tool, project, track, ticket …) and **events** (`wiki/event/`,
something that happened and changed something — decision, incident, meeting, status …).
`kind` is a free field. Bodies are prose; every fact carries a footnote
`[^n]: s_<id> L10-24 · 2026-12-07`; links are `[anchor][n]` + `[n]: [[docId|Title]]`.
A script owns the sections between `<!-- generated -->` markers: a project's **Tracks** table
and **Logbook**, a thing's **Timeline**, an event's **Led to** — all built from events.
Only the prose is embedded (≤ 1,200 words, never chunked).

## Guard rails

- The agent gets only Read/Write/Edit/Glob/Grep inside the brain folder plus three read-only
  search tools (`find_page`, `search_pages`, `search_sources`). No shell, no web.
- Anything it writes outside `wiki/` is restored afterwards; deleted pages are restored; edits
  to `status: validated` pages outside `## Contradictions` / `sources` are reverted.
- Every changed page is validated (docId = file name, folder = type, kind, non-generic title,
  8–40-word one-liner, event date/affects/state, footnotes → real sources, links → real pages,
  word limit). Problems go back to the agent for up to
  `BRAIN_FIX_ROUNDS` rounds; pages that still fail are kept on disk but not indexed.
- Every Vespa query filters on `ownerId`; the internal API needs the service key.

## Commands

```bash
pnpm --filter xyne-second-brain test        # unit tests
pnpm --filter xyne-second-brain typecheck
pnpm --filter xyne-second-brain reindex <userId>       # rebuild Vespa from disk
npx tsx src/cli.ts add <userId> <file...>             # add sources without the UI
npx tsx src/cli.ts build <userId>                     # compile pending sources
npx tsx src/cli.ts check <userId>                     # run the page validator
npx tsx src/cli.ts derive <userId>                    # rebuild Tracks / Logbook / Timeline
```
