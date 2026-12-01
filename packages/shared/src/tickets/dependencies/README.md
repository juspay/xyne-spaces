# Ticket dependencies (XYNE-67487)

Typed, stage-aware dependencies between tickets. A ticket can block another, lock a chosen stage
of it, and clear automatically when the blocker reaches a chosen stage. Sub-tickets use the same
model. Design: the "Ticket Dependencies" design doc and PRD.

Dependencies are on for every workspace; there is no feature flag. The schema and this module are
inert until a BLOCKS row exists, and a ticket with no edges is never gated.

## The model

One edge says: the **dependent** cannot enter its **gated stage** until the **blocker** reaches
its **satisfied-when stage**. Two tables hold edges and nothing new was added:

| Edge | Stored in | Blocker | Dependent |
| --- | --- | --- | --- |
| BLOCKS | `ticket_reference_mappings`, `relationType = 'BLOCKS'` | `sourceTicketId` | `targetTicketId` |
| CHILD (sub-ticket) | `ticket_sub_ticket_mappings` | `SubTicket.mappedTicketId` | `ticketId` (the parent) |

Both gain nullable gating columns. Null means the defaults: soft, gate the dependent's terminal
stages, clear at the blocker's COMPLETED stage (any terminal stage for a sub-ticket). A BLOCKS row
never replaces a LINKED row for the same pair; they sit side by side.

`toEdges` normalizes both into one `DependencyEdge`, and everything else reads only that.

## What is in this module

| File | Purpose |
| --- | --- |
| `index.ts` | Pure rules: `toEdges`, `lockedStageIds`, `meetsSatisfiedWhen`, `effectiveStrength`, `dependencyGate`, `blockerReadyDate`, `deriveDependencyState`, `findCycle` |
| `context.ts` | `buildDependencyContext`: one builder for the board, stage, transition and visit lookups the rules need |
| `gate.ts` | Target-stage resolution (including a status-only completion), `evaluateDependencyGate`, `decideDependencyGate` (soft, hard, automation, admin), the gate error codec, `dependencyLatenessDays` |
| `types.ts` | Shared types |

All of it is pure and has no I/O, so the server, the Zero mutators and the dashboard apply the same
rules.

## Where it is enforced

Every writer that changes an existing ticket's stage calls `assertDependencyGate` before it
writes (`apps/backend/src/bypassAcl/transactions/dependencyGate.ts`):

- Zero mutators: `ticket.update`, `nonLinear.transition`, `ticketStageRequest.upsert` (the approved
  move is gated when it executes, not when it is requested).
- `TicketRepository.updateTicketStage` and `updateTicketFields` (automations, PR webhooks, REST/SDK).
- `TicketStageTransitionService.transitionTicket` and `TicketService.updateTicket`.

Rules that matter:

- **Soft** gate: the move needs a reason. **Hard** gate: refused, for everyone including admins;
  the way past it is to remove or soften the dependency (editing a hard edge needs an admin).
  Board policy can only make an edge stricter.
- **Automations** pass a soft gate with the reason "automation" when the board policy is PROCEED
  (default) and stop at a hard one.
- A **status-only** move to COMPLETED or CANCELLED counts as entering that terminal stage.
- Moving **backwards** is never gated. FLOW boards are never gated. A board transfer is not gated.
- A person's override is stamped on the edge **after** the move commits (`clearance.commit()`), so
  a failed move leaves no override behind. It is remembered: the soft gate is not asked again at
  later stages, and the edge stops counting as Blocked or Gated later (it stays listed). Editing the
  edge clears the override, and a hard edge ignores it. An automation passing a gate is logged but
  not remembered, so it cannot pre-clear the gate for the next person.

- **Satisfaction** is stamped when a blocker moves, and also when an edge is created, edited or
  imported, because a blocker that is already finished will never "move into" the satisfying stage.
  A write that only sets a terminal status counts as entering the first stage with that status
  (`resolveEnteredStage`). The gate and the read also apply `withCurrentSatisfaction`, so an edge whose
  blocker already meets its rule never gates, even if its stamp is missing. On a NON_LINEAR board only
  the blocker's current stage is known, so a stage it passed through earlier does not count, and an edge
  that waits for one specific stage needs the blocker to be there.
- **Going forward only:** sub-ticket links that existed before dependencies are marked satisfied by the
  `settle_existing_sub_ticket_dependencies` migration, so they never gate. New links start unsatisfied.
- Changing, removing or satisfying a **hard** edge needs a workspace admin, whatever the new settings say.

`tests/dependencies/stageWriters.test.ts` fails when a new file writes a ticket stage without being
classified as gated or exempt. Add the gate call or an exemption with a reason.

## After a stage move

`onTicketStageEntered` (and `onTicketEtaChanged`, `onTicketArchived`) run after commit, are
idempotent and never throw:

- A blocker that reaches its satisfied-when stage stamps `satisfiedAt` (latched: it never un-sets).
- A BLOCKS blocker that is cancelled or archived stamps `reviewNeededAt` instead of unblocking.
- A change to a stage or due date that flips a dependent's At-risk state notifies its people.

They are called from the ticket side-effect handler (every Zero move) and from each non-Zero
writer. Notices use generic text and never name the other ticket, because the people reading a
thread may not be able to read it.

## Privacy

Zero cannot hide a column, so a raw BLOCKS row would reveal the id of a ticket the viewer cannot
read. BLOCKS rows are therefore **not synced** to clients. The dashboard reads state through
`POST /tickets/dependencies/read`, which computes it server-side and replaces any endpoint the
viewer cannot read with an opaque id and no stage or free text. The gate preview, the filter and
the cancel-open-children endpoints follow the same rule: restricted tickets are counted, never
described.

## Live updates without syncing links

Edges are not synced, but the dashboard is still live. Every edge write, every satisfaction stamp
and every sub-ticket link or unlink bumps `updatedAt` on the tickets at both ends
(`touchTickets`). Zero delivers that to exactly the people who can read each ticket, and the
dashboard re-reads dependency state when a ticket it shows changes. It also watches the tickets on
the far side of an edge through Zero, which only returns tickets the viewer can read, so a blocker
moving anywhere refreshes the board at once. Nothing about a hidden ticket is ever sent.

## Compatibility with existing relationships

- LINKED, DUPLICATE_*, MERGED_INTO and sub-tickets behave exactly as before.
- The generic `ticketReference.*` Zero mutators refuse BLOCKS, and refuse converting to or from it.
- Merging a ticket re-points its BLOCKS edges to the merge target; an edge that would become a
  self-loop or a duplicate is removed. Unmerging does not restore them.
- Jira `blocks` links import as BLOCKS tagged `origin = 'IMPORT'` (they used to import as LINKED);
  only imported BLOCKS rows are ever removed by a Jira
  re-sync, and satisfaction is settled right after import.

## Known limits

- The dependency filter returns at most 2000 ids; beyond that the bar says so.
- Group-by and sort on dependency state are not offered; the Dependency column and filter cover it.
- Cycle checks load the workspace's open edges under the existing sub-ticket advisory lock. That is
  fine at current scale; a very large graph would want a bounded walk.
- The release-board roll-up and spillover, the Timeline view, process rules that create blockers,
  and escalation for long blocks are v2.

## Rollout

1. Apply the expand-only migration (`20261126160000_ticket_dependency_columns`) and deploy. Nothing
   changes for tickets that have no dependency.
2. Announce that a parent with open sub-tickets now shows a soft warning when someone closes it.
   This is the one visible change to existing data.

To back out, revert the deploy. Rows already created stay in the database; leave the nullable
columns in place.

## Validation

```sh
pnpm --filter @xyne/shared build
(cd packages/shared && node --test test/*.test.mjs)
(cd apps/backend && pnpm test:ticket-dependency-compatibility && pnpm test:ticket-dependency-transport)
(cd apps/dashboard && pnpm exec vitest run src/components/Tickets/Dependencies)
pnpm --filter xyne-spaces-backend typecheck
pnpm --filter xyne-spaces-dashboard typecheck
```

The backend transport suite loads backend config, so it needs `.env.local` (or CI's environment).
The backend and dashboard tests exercise the rules, the decision policy, the redaction, the writer
allowlist and the dialog flow. They are not authorization or concurrency tests against a live
database: those, and a walk-through of the dialogs in a browser, still need a staging workspace.
