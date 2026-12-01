import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Every file that updates a ticket row and mentions a stage or status is classified here.
 * A dependency gate is only as strong as its weakest stage writer, so a new writer fails this test
 * until someone decides whether it needs the gate (add it to GATED and call the gate) or why it
 * does not (add it to EXEMPT with the reason).
 */
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../../../..');

const GATED: Record<string, RegExp> = {
  'apps/backend/src/zero/mutators.ts': /enforceDependencyGate\(/,
  'apps/backend/src/database/repositories/ticketRepository.ts': /assertDependencyGate\(/,
  'apps/backend/src/services/ticketService.ts': /assertDependencyGate\(/,
};

const EXEMPT: Record<string, string> = {
  'packages/shared/src/zero/mutators.ts': 'client-side optimistic copy of the Zero mutators; the server mutator is authoritative and gated',
  'apps/backend/src/bypassAcl/transactions/ticketStageTransitionService.ts': 'transaction body run after the gate in the transition service',
  'apps/backend/src/bypassAcl/transactions/ticketRepository.ts': 'transaction bodies run after the gate in TicketRepository.updateTicketStage',
  'apps/backend/src/apps/controllers/ticketController.ts': 'stage and status go through ticketService and TicketRepository, which are gated; the other updates are assignment',
  'apps/backend/src/controllers/ticketController.ts': 'assignment only',
  'apps/backend/src/bypassAcl/transactions/controllersTicketController.ts': 'ticket creation, merge and board transfer (transfer resets to the first stage and is not gated)',
  'apps/backend/src/bypassAcl/transactions/emailService.ts': 'ticket creation',
  'apps/backend/src/bypassAcl/transactions/boardConfigCopyService.ts': 'board configuration copy remaps stages for an admin migration',
  'apps/backend/src/bypassAcl/transactions/jiraMigrationController.ts': 'historical Jira import',
  'apps/backend/src/bypassAcl/transactions/stageReconstructionService.ts': 'repair tool that rebuilds stage history',
  'apps/backend/src/bypassAcl/transactions/ticketStageBackfill.ts': 'one-off backfill',
  'apps/backend/src/channelsDesk/desk.ts': 'assignment only',
  'apps/backend/src/database/repositories/workflows.ts': 'generic repository update with no callers that write a stage',
  'apps/backend/src/migration/slack/slackJiraffeService.ts': 'historical import',
  'apps/backend/src/services/emailService.ts': 'assignment only',
  'apps/backend/src/services/flowCascadeService.ts': 'FLOW boards, whose stages the flow engine drives and the gate never locks',
  'apps/backend/src/services/jiraMigrationImportService.ts': 'historical Jira import, which passes skipGate explicitly',
  'apps/backend/src/services/tickets/syncStageOverdueFlag.ts': 'only recomputes the overdue flag',
  'apps/backend/src/workers/emailClassificationWorker.ts': 'classification fields only',
};

const UPDATE_CALL = /\.ticket\.(update|updateMany|upsert)\(|mutate\.tickets\.(update|upsert)\(|ticket\.update\(|tickets\.update\(/;
const STAGE_FIELD = /stageName|statusV2/;

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === 'generated') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      walk(full, out);
    } else if (full.endsWith('.ts') && !full.endsWith('.test.ts') && !full.includes('/tests/')) {
      out.push(full);
    }
  }
}

function stageWriters(): string[] {
  const files: string[] = [];
  walk(join(repoRoot, 'apps/backend/src'), files);
  walk(join(repoRoot, 'packages/shared/src'), files);
  return files
    .filter((file) => {
      const text = readFileSync(file, 'utf8');
      return UPDATE_CALL.test(text) && STAGE_FIELD.test(text);
    })
    .map((file) => relative(repoRoot, file))
    .sort();
}

test('every file that updates tickets with a stage or status is classified for the dependency gate', () => {
  const unclassified = stageWriters().filter((file) => !(file in GATED) && !(file in EXEMPT));
  assert.deepEqual(
    unclassified,
    [],
    `New ticket writer(s) need a decision about the dependency gate. Call assertDependencyGate and ` +
      `add them to GATED, or add them to EXEMPT with a reason: ${unclassified.join(', ')}`,
  );
});

test('every classified file still exists, so the list cannot rot', () => {
  const present = new Set(stageWriters());
  const stale = [...Object.keys(GATED), ...Object.keys(EXEMPT)].filter((file) => !present.has(file));
  assert.deepEqual(stale, [], `Remove files that no longer write ticket stages: ${stale.join(', ')}`);
});

test('every gated writer still calls the gate', () => {
  for (const [file, marker] of Object.entries(GATED)) {
    const text = readFileSync(join(repoRoot, file), 'utf8');
    assert.match(text, marker, `${file} is listed as gated but no longer calls the dependency gate`);
  }
});

test('the Zero mutators gate all three stage-moving paths', () => {
  const text = readFileSync(join(repoRoot, 'apps/backend/src/zero/mutators.ts'), 'utf8');
  const calls = text.match(/await enforceDependencyGate\(/g) ?? [];
  assert.equal(calls.length, 3, 'ticket.update, nonLinear.transition and ticketStageRequest.upsert must each gate');
});
